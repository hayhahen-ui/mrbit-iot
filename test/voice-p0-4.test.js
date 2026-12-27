'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const limits = require('../server/limits');
const speech = require('../server/speech');
const { openDeepgram } = require('../server/deepgram');
const { createServer } = require('../server/gateway');

const ROOT = path.resolve(__dirname, '..');
const token = () => crypto.randomBytes(24).toString('hex');
const pcmFrame = (fill = 0) => {
  const buf = Buffer.alloc(limits.FRAME_BYTES);
  for (let i = 0; i < buf.length; i += 2) buf.writeInt16LE(fill, i);
  return buf;
};
const acFrame = () => {
  const buf = Buffer.alloc(limits.FRAME_BYTES);
  for (let i = 0; i < 320; i++) buf.writeInt16LE(Math.round(2000 * Math.sin(i / 8)), i * 2);
  return buf;
};
const finalMsg = (text, start, duration) => ({
  type: 'Results',
  is_final: true,
  ...(start === undefined ? {} : { start }),
  ...(duration === undefined ? {} : { duration }),
  channel: { alternatives: [{ transcript: text }] }
});

function fakeDgFixture(t, options = {}) {
  const sockets = [];
  class Socket extends EventEmitter {
    readyState = 0;
    bufferedAmount = 0;
    writes = [];
    constructor() { super(); sockets.push(this); }
    send(data) { this.writes.push(data); }
    terminate() { this.readyState = 3; this.emit('close', 1006); }
    open() { this.readyState = 1; this.emit('open'); }
    message(value) { this.emit('message', Buffer.from(JSON.stringify(value))); }
  }
  const stream = openDeepgram('fixture-key', 'vi', 20000, Socket, options);
  t.after(() => stream.cancel());
  return { sockets, stream };
}

function encodeClientFrame(message) {
  const data = Buffer.isBuffer(message) ? message : Buffer.from(JSON.stringify(message));
  const opcode = Buffer.isBuffer(message) ? 2 : 1;
  const header = Buffer.alloc(data.length < 126 ? 2 : 4);
  header[0] = 128 | opcode;
  header[1] = 128 | (data.length < 126 ? data.length : 126);
  if (data.length >= 126) header.writeUInt16BE(data.length, 2);
  const mask = crypto.randomBytes(4);
  return Buffer.concat([header, mask, data.map((v, i) => v ^ mask[i % 4])]);
}

async function wsHarness(t, { env = {}, ...options } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iot-p0-4-'));
  const deviceKey = token();
  const file = path.join(dir, 'journal.jsonl');
  const server = createServer({
    env: {
      WS_ALLOW_LOOPBACK: '1',
      JOURNAL_FILE: file,
      DEVICE_TOKENS: 'board:' + deviceKey,
      TRANSLATE_RATE_LIMIT_MAX: '500',
      TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '1000',
      WS_RATE_LIMIT_PER_MINUTE: '1000',
      ...env
    },
    fetchImpl: async () => { throw new Error('unexpected network'); },
    ...options
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });

  const headers = { 'Device-Id': 'board', Authorization: 'Bearer ' + deviceKey };
  const health = async () => (await fetch(`http://127.0.0.1:${port}/healthz`)).json();

  function connect() {
    return new Promise((resolve, reject) => {
      const nonce = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/ws/audio',
        agent: false,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          ...headers,
          'Sec-WebSocket-Key': nonce,
          'Sec-WebSocket-Version': '13'
        }
      });
      req.on('error', reject);
      req.on('response', res => { res.resume(); resolve({ status: res.statusCode }); });
      req.on('upgrade', (res, socket, head) => {
        socket.setTimeout(5000, () => socket.destroy(new Error('WS timeout')));
        const iter = socket[Symbol.asyncIterator]();
        let data = head;
        async function read(n) {
          while (data.length < n) {
            const next = await iter.next();
            assert.ok(!next.done, 'unexpected EOF');
            data = Buffer.concat([data, next.value]);
          }
          const out = data.subarray(0, n);
          data = data.subarray(n);
          return out;
        }
        async function next() {
          const [first, length] = await read(2);
          const payload = await read(length === 126 ? (await read(2)).readUInt16BE() : length);
          if (first === 129) return JSON.parse(payload.toString('utf8'));
          if (first === 130) return payload;
          return { op: first & 15, payload };
        }
        resolve({
          status: res.statusCode,
          next,
          close: () => socket.destroy(),
          send: (...items) => socket.write(Buffer.concat(items.map(encodeClientFrame)))
        });
      });
      req.end();
    });
  }

  return { server, connect, health };
}

// ---------------------------------------------------------------------------
// P0 #1: ASR final overlap dedupe & merge
// ---------------------------------------------------------------------------
test('P0-1: Deepgram dedupes/merges overlapping finals (jittered, revised, partial, out-of-order, CJK) without dropping new speech', async t => {
  // Case A: sliding-window overlap + replayed middle segment + jittered duplicate + non-overlapping repeat
  {
    const { sockets, stream } = fakeDgFixture(t);
    const [ws] = sockets;
    ws.open();
    // 200 frames = 4.00s
    for (let i = 0; i < 200; i++) stream.send(pcmFrame(i & 0x7f));
    const done = stream.finish(new AbortController().signal, 1000);
    // Out-of-order arrival: window 2 before window 1
    ws.message(finalMsg('chào bạn khỏe không', 0.8, 1.4));
    ws.message(finalMsg('xin chào bạn', 0.0, 1.2));
    // Replayed/jittered duplicate of middle segment
    ws.message(finalMsg('chào bạn khỏe không', 0.82, 1.38));
    // Shorter contained sub-segment
    ws.message(finalMsg('bạn khỏe', 1.1, 0.5));
    // Overlapping extension
    ws.message(finalMsg('khỏe không tôi khỏe', 1.6, 1.4));
    // Non-overlapping genuine repetition at boundary 3.0s
    ws.message(finalMsg('khỏe', 3.0, 1.0));
    ws.message({ type: 'Metadata', duration: 4.0 });
    assert.equal(await done, 'xin chào bạn khỏe không tôi khỏe khỏe');
  }

  // Case B: revision at identical start extends text instead of dropping longer final
  {
    const { sockets, stream } = fakeDgFixture(t);
    const [ws] = sockets;
    ws.open();
    for (let i = 0; i < 50; i++) stream.send(pcmFrame(1));
    const done = stream.finish(new AbortController().signal, 1000);
    ws.message(finalMsg('xin', 0.0, 0.4));
    ws.message(finalMsg('xin chào', 0.0, 1.0));
    ws.message(finalMsg('xin chào', 0.0, 1.0));
    ws.message({ type: 'Metadata', duration: 1.0 });
    assert.equal(await done, 'xin chào');
  }

  // Case C: acoustic window overlap with distinct words preserves new speech
  {
    const { sockets, stream } = fakeDgFixture(t);
    const [ws] = sockets;
    ws.open();
    for (let i = 0; i < 50; i++) stream.send(pcmFrame(2));
    const done = stream.finish(new AbortController().signal, 1000);
    ws.message(finalMsg('xin', 0.0, 0.55));
    ws.message(finalMsg('chào', 0.5, 0.5));
    ws.message({ type: 'Metadata', duration: 1.0 });
    assert.equal(await done, 'xin chào');
  }

  // Case D: adjacent non-overlapping identical words stay repeated
  {
    const { sockets, stream } = fakeDgFixture(t);
    const [ws] = sockets;
    ws.open();
    for (let i = 0; i < 50; i++) stream.send(pcmFrame(3));
    const done = stream.finish(new AbortController().signal, 1000);
    ws.message(finalMsg('no', 0.0, 0.5));
    ws.message(finalMsg('no', 0.5, 0.5));
    ws.message({ type: 'Metadata', duration: 1.0 });
    assert.equal(await done, 'no no');
  }

  // Case E: CJK (no spaces) overlapping finals merge without duplication
  {
    const { sockets, stream } = fakeDgFixture(t);
    const [ws] = sockets;
    ws.open();
    for (let i = 0; i < 125; i++) stream.send(pcmFrame(4)); // 2.50s
    const done = stream.finish(new AbortController().signal, 1000);
    ws.message(finalMsg('你好世界', 0.0, 1.5));
    ws.message(finalMsg('世界很好', 1.0, 1.5));
    ws.message(finalMsg('好世', 0.5, 0.5));
    ws.message({ type: 'Metadata', duration: 2.5 });
    assert.equal(await done, '你好世界很好');
  }

  // Case F: mixed stream preserves untimed repeats, merges bridging timed overlap without reordering across untimed
  {
    const { sockets, stream } = fakeDgFixture(t);
    const [ws] = sockets;
    ws.open();
    for (let i = 0; i < 150; i++) stream.send(pcmFrame(5)); // 3.00s
    const done = stream.finish(new AbortController().signal, 1000);
    ws.message(finalMsg('one two', 0.0, 1.0));
    ws.message(finalMsg('um'));
    ws.message(finalMsg('um'));
    ws.message(finalMsg('three four', 1.5, 1.5));
    ws.message(finalMsg('two three', 0.7, 1.2));
    ws.message({ type: 'Metadata', duration: 3.0 });
    assert.equal(await done, 'one two three four um um');
  }
});

test('P0-1: result_limit byte tracking reflects deduped/merged size rather than inflating on duplicates', async t => {
  const { sockets, stream } = fakeDgFixture(t);
  const [ws] = sockets;
  ws.open();
  for (let i = 0; i < 50; i++) stream.send(pcmFrame(1)); // 1.0s
  const done = stream.finish(new AbortController().signal, 1000);
  const chunk = 'alpha '.repeat(500).trim(); // ~3 KB each; 30 duplicates would exceed 64 KB if miscounted
  for (let i = 0; i < 30; i++) ws.message(finalMsg(chunk, 0.0, 1.0));
  ws.message({ type: 'Metadata', duration: 1.0 });
  assert.equal(await done, chunk);
});

test('P0-1: web/index.html conversation ASR dedupes capitalization/punctuation revisions and sliding overlaps', async () => {
  const html = await fs.readFile(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const makeEl = () => ({
    value: 'vi',
    textContent: '',
    innerHTML: '',
    disabled: false,
    dataset: {},
    className: '',
    listeners: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    appendChild(child) { this.children.push(child); return child; },
    setAttribute() {},
    scrollIntoView() {},
    click() { this.listeners.click?.({ preventDefault() {} }); }
  });
  const elements = new Map();
  const getEl = id => {
    if (!elements.has(id)) elements.set(id, makeEl());
    return elements.get(id);
  };
  const mics = [];
  class FakeMic {
    constructor() { mics.push(this); }
    start() {}
    abort() {}
    stop() {}
    emitFinals(...texts) {
      this.onresult({
        results: texts.map(t => Object.assign([{ transcript: t }], { isFinal: true }))
      });
    }
  }
  const ctx = {
    console,
    Math,
    Date,
    Object,
    Array,
    String,
    Number,
    JSON,
    RegExp,
    Error,
    Promise,
    AbortController,
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    navigator: { userAgent: 'test', languages: ['vi'], maxTouchPoints: 0 },
    location: { protocol: 'https:', host: 'example.test' },
    document: {
      getElementById: getEl,
      createElement: makeEl,
      addEventListener() {}
    },
    window: null,
    SpeechRecognition: FakeMic,
    webkitSpeechRecognition: FakeMic,
    speechSynthesis: { cancel() {}, speak() {}, resume() {}, pause() {}, getVoices: () => [], addEventListener() {} },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    fetch: async () => ({ ok: true, json: async () => ({}) })
  };
  ctx.window = ctx;
  getEl('source').value = 'vi';
  getEl('target').value = 'ko';
  getEl('conv-partner-lang').value = 'ko';
  vm.runInNewContext(script, ctx);

  getEl('btn-conv-mic').click();
  const mic = mics[0];
  // Case 1: capitalization/punctuation revision extends cleanly without duplicating prior phrase
  mic.emitFinals('xin chào');
  assert.equal(getEl('conv-interim').textContent, 'Đã nghe: xin chào');
  mic.emitFinals('Xin chào, bạn');
  assert.equal(getEl('conv-interim').textContent, 'Đã nghe: xin chào bạn');
  // Case 2: shorter re-emit is ignored
  mic.emitFinals('xin chào');
  assert.equal(getEl('conv-interim').textContent, 'Đã nghe: xin chào bạn');
  // Case 3: sliding-window overlap appends only new tail
  mic.emitFinals('xin chào bạn khỏe');
  assert.equal(getEl('conv-interim').textContent, 'Đã nghe: xin chào bạn khỏe');
  // Case 4: genuine repeat in same results array is kept
  mic.emitFinals('xin chào bạn khỏe khỏe');
  assert.equal(getEl('conv-interim').textContent, 'Đã nghe: xin chào bạn khỏe khỏe');
  // Case 5: unrelated new text is appended
  mic.emitFinals('tạm biệt');
  assert.equal(getEl('conv-interim').textContent, 'Đã nghe: xin chào bạn khỏe khỏe tạm biệt');
});

// ---------------------------------------------------------------------------
// P0 #2: Duration tolerance boundaries
// ---------------------------------------------------------------------------
test('P0-2: validateAudioDuration enforces explicit max(50ms, min(500ms, 5%)) tolerance with IEEE-754 boundary safety', () => {
  // 1 frame (0.02s): floor tolerance = 0.05s
  assert.equal(limits.durationToleranceSec(0.02), 0.05);
  assert.equal(limits.validateAudioDuration(0.02, 0.06).ok, true);
  assert.equal(limits.validateAudioDuration(0.02, 0.07).ok, true);
  assert.deepEqual(
    { ok: limits.validateAudioDuration(0.02, 0.071).ok, reason: limits.validateAudioDuration(0.02, 0.071).reason },
    { ok: false, reason: 'duration_mismatch' }
  );
  assert.equal(limits.validateAudioDuration(0.02, 0).reason, 'duration_short');
  assert.equal(limits.validateAudioDuration(0.02, -0.01).reason, 'duration_short');
  assert.equal(limits.validateAudioDuration(0.02, NaN).reason, 'missing_metadata');

  // 0.60s (30 frames): floor tolerance = 0.05s (IEEE-754: 0.65 - 0.60 > 0.05 without eps!)
  assert.equal(limits.validateAudioDuration(0.6, 0.55).ok, true);
  assert.equal(limits.validateAudioDuration(0.6, 0.65).ok, true);
  assert.equal(limits.validateAudioDuration(0.6, 0.549).reason, 'duration_short');
  assert.equal(limits.validateAudioDuration(0.6, 0.30).reason, 'duration_short'); // previously passed under 50%!
  assert.equal(limits.validateAudioDuration(0.6, 0.651).reason, 'duration_mismatch');

  // 1.00s: tolerance = 0.05s
  assert.equal(limits.validateAudioDuration(1.0, 0.95).ok, true);
  assert.equal(limits.validateAudioDuration(1.0, 1.05).ok, true);
  assert.equal(limits.validateAudioDuration(1.0, 0.94).reason, 'duration_short');
  assert.equal(limits.validateAudioDuration(1.0, 1.06).reason, 'duration_mismatch');

  // 10.0s: 5% = 0.50s (capped at 0.50s)
  assert.equal(limits.durationToleranceSec(10.0), 0.5);
  assert.equal(limits.validateAudioDuration(10.0, 9.5).ok, true);
  assert.equal(limits.validateAudioDuration(10.0, 10.5).ok, true);
  assert.equal(limits.validateAudioDuration(10.0, 9.49).reason, 'duration_short');
  assert.equal(limits.validateAudioDuration(10.0, 5.0).reason, 'duration_short'); // previously passed under 50%!
  assert.equal(limits.validateAudioDuration(10.0, 10.51).reason, 'duration_mismatch');

  // 30.0s: capped at 0.50s (not 15s!)
  assert.equal(limits.durationToleranceSec(30.0), 0.5);
  assert.equal(limits.validateAudioDuration(30.0, 29.5).ok, true);
  assert.equal(limits.validateAudioDuration(30.0, 30.5).ok, true);
  assert.equal(limits.validateAudioDuration(30.0, 29.49).reason, 'duration_short');
  assert.equal(limits.validateAudioDuration(30.0, 30.51).reason, 'duration_mismatch');
});

test('P0-2: openDeepgram accepts durations just inside tolerance and rejects just outside', async t => {
  for (const { frames, metaDuration, finalDur, expectedOk, expectedReason } of [
    { frames: 1, metaDuration: 0.06, finalDur: 0.02, expectedOk: true },
    { frames: 30, metaDuration: 0.55, finalDur: 0.60, expectedOk: true },
    { frames: 30, metaDuration: 0.65, finalDur: 0.60, expectedOk: true },
    { frames: 30, metaDuration: 0.54, finalDur: 0.60, expectedOk: false, expectedReason: 'duration_short' },
    { frames: 30, metaDuration: 0.30, finalDur: 0.60, expectedOk: false, expectedReason: 'duration_short' },
    { frames: 30, metaDuration: 0.66, finalDur: 0.60, expectedOk: false, expectedReason: 'duration_mismatch' },
    // Final coverage boundary for 1.00s (50 frames): 90% - 5ms = 0.895s
    { frames: 50, metaDuration: 1.00, finalDur: 0.896, expectedOk: true },
    { frames: 50, metaDuration: 1.00, finalDur: 0.894, expectedOk: false, expectedReason: 'duration_short' }
  ]) {
    const { sockets, stream } = fakeDgFixture(t);
    const [ws] = sockets;
    ws.open();
    for (let i = 0; i < frames; i++) stream.send(pcmFrame(i & 0x7f));
    const done = stream.finish(new AbortController().signal, 1000);
    ws.message(finalMsg('hello', 0, finalDur));
    ws.message({ type: 'Metadata', duration: metaDuration });
    const out = await done;
    if (expectedOk) {
      assert.equal(out, 'hello', `frames=${frames} meta=${metaDuration} final=${finalDur}`);
      assert.equal(stream.reason(), null);
    } else {
      assert.equal(out, null, `frames=${frames} meta=${metaDuration} final=${finalDur}`);
      assert.equal(stream.reason(), expectedReason);
    }
  }
});

// ---------------------------------------------------------------------------
// P0 #3: Transparent 100-turn session renewal & failure safety
// ---------------------------------------------------------------------------
test('P0-3: default 100-turn limit transparently renews at turn 101 while preserving state and dedupe window', async t => {
  const h = await wsHarness(t, {
    asr: () => 'xin chào'
  });
  const ws = await h.connect();
  assert.equal(ws.status, 101);
  ws.send({ type: 'hello', version: 6, source: 'vi', target: 'ko', audio_params: limits.AUDIO });
  const ack = await ws.next();
  assert.equal(ack.type, 'hello');
  assert.equal(ack.max_turns, 100);
  assert.equal(ack.auto_renew, true);
  assert.equal(ack.max_frames, limits.WS_MAX_AUDIO_FRAMES_MAX);
  assert.equal(ack.turn_timeout_ms, limits.WS_TURN_TIMEOUT_MS_DEFAULT);

  const initialSessionId = ack.session_id;
  const pcm = acFrame();
  let sid99 = null;
  let sid100 = null;
  let sid101 = null;

  for (let i = 1; i <= 101; i++) {
    // Flip direction at turn 50 to prove conversation language state survives renewal at turn 101.
    const src = i >= 50 ? 'ko' : 'vi';
    const dst = i >= 50 ? 'vi' : 'ko';
    const tid = `turn-${i}`;
    ws.send(
      { type: 'listen', state: 'start', turn_id: tid, source: src, target: dst },
      pcm,
      { type: 'listen', state: 'stop', turn_id: tid, frame_count: 1 }
    );
    const stt = await ws.next();
    assert.equal(stt.type, 'stt', `turn ${i}`);
    assert.equal(stt.turn_id, tid);
    assert.equal(stt.source, src);
    const tr = await ws.next();
    assert.equal(tr.type, 'translation');
    assert.equal(tr.target, dst);
    const tts = await ws.next();
    assert.equal(tts.type, 'tts');
    if (i === 99) sid99 = stt.session_id;
    if (i === 100) sid100 = stt.session_id;
    if (i === 101) sid101 = stt.session_id;
  }

  assert.equal(sid99, initialSessionId);
  assert.equal(sid100, initialSessionId);
  assert.notEqual(sid101, initialSessionId);

  // Replaying turn-100 across the renewal boundary must still be rejected as duplicate_turn.
  ws.send({ type: 'listen', state: 'start', turn_id: 'turn-100', source: 'ko', target: 'vi' });
  const dup = await ws.next();
  assert.equal(dup.code, 'duplicate_turn');
  assert.equal(dup.session_id, sid101);

  const health = await h.health();
  assert.equal(health.sessionRenewals, 1);
  assert.equal(health.sessionRenewalFailures, 0);
  ws.close();
});

test('P0-3: multi-renewal prunes bounded seenClientTurns past 2*maxTurns and handles renewal failure safely', async t => {
  let failNextRenew = false;
  const h = await wsHarness(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '3' },
    asr: () => 'hello',
    onSessionRenew: () => {
      if (failNextRenew) throw new Error('renew_store_down');
    }
  });
  const ws = await h.connect();
  ws.send({ type: 'hello', version: 6, source: 'vi', target: 'en', audio_params: limits.AUDIO });
  const ack = await ws.next();
  const sids = [];
  const pcm = acFrame();

  for (let i = 1; i <= 3; i++) {
    ws.send(
      { type: 'listen', state: 'start', turn_id: `m${i}` },
      pcm,
      { type: 'listen', state: 'stop', turn_id: `m${i}`, frame_count: 1 }
    );
    sids.push((await ws.next()).session_id);
    await ws.next();
    await ws.next();
  }
  assert.equal(new Set(sids).size, 1);

  // Turn 4 triggers renewal failure: returns 503 safely, leaves prior session_id and state intact
  failNextRenew = true;
  ws.send(
    { type: 'listen', state: 'start', turn_id: 'm4' },
    pcm,
    { type: 'listen', state: 'stop', turn_id: 'm4', frame_count: 1 }
  );
  const err = await ws.next();
  assert.equal(err.type, 'error');
  assert.equal(err.code, 'session_renewal_failed');
  assert.equal(err.status, 503);
  assert.equal(err.session_id, ack.session_id);

  // Once renewal recovers, turns 5..10 renew transparently past 2*maxTurns (6)
  failNextRenew = false;
  let lastSid = ack.session_id;
  const seenSids = new Set([ack.session_id]);
  for (let i = 5; i <= 10; i++) {
    ws.send(
      { type: 'listen', state: 'start', turn_id: `m${i}` },
      pcm,
      { type: 'listen', state: 'stop', turn_id: `m${i}`, frame_count: 1 }
    );
    const stt = await ws.next();
    assert.equal(stt.type, 'stt', `turn m${i}`);
    lastSid = stt.session_id;
    seenSids.add(lastSid);
    await ws.next();
    await ws.next();
  }
  assert.equal(seenSids.size, 3); // gen 1 (m1-m3), gen 2 (m5-m7), gen 3 (m8-m10)

  // Latest turn_id is still rejected as duplicate_turn
  ws.send({ type: 'listen', state: 'start', turn_id: 'm10' });
  assert.equal((await ws.next()).code, 'duplicate_turn');

  const health = await h.health();
  assert.equal(health.sessionRenewals, 2);
  assert.equal(health.sessionRenewalFailures, 1);
  ws.close();
});

test('P0-3: WS_MAX_SESSION_RENEWALS caps renewals safely with session_turn_limit', async t => {
  const h = await wsHarness(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '2', WS_MAX_SESSION_RENEWALS: '1' },
    asr: () => 'ok'
  });
  const ws = await h.connect();
  ws.send({ type: 'hello', version: 6, source: 'vi', target: 'en', audio_params: limits.AUDIO });
  await ws.next();
  const pcm = acFrame();

  for (let i = 1; i <= 4; i++) {
    ws.send(
      { type: 'listen', state: 'start', turn_id: `c${i}` },
      pcm,
      { type: 'listen', state: 'stop', turn_id: `c${i}`, frame_count: 1 }
    );
    assert.equal((await ws.next()).type, 'stt');
    await ws.next();
    await ws.next();
  }
  ws.send(
    { type: 'listen', state: 'start', turn_id: 'c5' },
    pcm,
    { type: 'listen', state: 'stop', turn_id: 'c5', frame_count: 1 }
  );
  const err = await ws.next();
  assert.equal(err.code, 'session_turn_limit');
  assert.equal(err.status, 429);
  assert.equal((await h.health()).sessionRenewals, 1);
  assert.equal((await h.health()).sessionRenewalFailures, 1);
  ws.close();
});

test('P0-3: streaming first-PCM renewal failure keeps socket healthy and bills the frame once', async t => {
  let streamCreated = 0;
  let blockRenew = true;
  const { Socket } = await new Promise(resolve => resolve({
    Socket: class extends EventEmitter {
      readyState = 1;
      bufferedAmount = 0;
      constructor() { super(); streamCreated++; setImmediate(() => this.emit('open')); }
      send() {}
      terminate() { this.readyState = 3; }
    }
  }));
  const h = await wsHarness(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '1', ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'valid-dg-key' },
    deepgramSocket: Socket,
    onSessionRenew: () => { if (blockRenew) return false; }
  });
  const ws = await h.connect();
  ws.send({ type: 'hello', version: 6, source: 'vi', target: 'en', audio_params: limits.AUDIO });
  await ws.next();
  const pcm = acFrame();

  ws.send({ type: 'listen', state: 'start', turn_id: 's1' }, pcm);
  // Wait briefly for socket open, then finish turn 1 with Metadata
  await new Promise(resolve => setTimeout(resolve, 15));
  ws.send({ type: 'listen', state: 'stop', turn_id: 's1', frame_count: 1 });
  // Cancel via abort since dummy socket won't send Metadata; turn 1 is already reserved!
  ws.send({ type: 'abort', turn_id: 's1' });
  await ws.next(); // tts stop
  assert.equal(streamCreated, 1);

  // Turn 2 hits blocked renewal on FIRST PCM frame before starting a new Deepgram stream
  ws.send({ type: 'listen', state: 'start', turn_id: 's2' }, pcm);
  const err = await ws.next();
  assert.equal(err.code, 'session_renewal_failed');
  assert.equal(err.turn_id, 's2');
  assert.equal(streamCreated, 1); // upstream stream was NOT opened
  ws.close();
});

test('P0-3: session renewal during server.drain() fails safely with server_draining and close 1001', async t => {
  const logs = [];
  const h = await wsHarness(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '1' },
    asr: () => 'ok',
    logger: line => logs.push(line)
  });
  const ws = await h.connect();
  ws.send({ type: 'hello', version: 6, source: 'vi', target: 'en', audio_params: limits.AUDIO });
  await ws.next();
  const pcm = acFrame();

  // Complete turn 1 so turns === maxTurns (1).
  ws.send(
    { type: 'listen', state: 'start', turn_id: 'd1' },
    pcm,
    { type: 'listen', state: 'stop', turn_id: 'd1', frame_count: 1 }
  );
  assert.equal((await ws.next()).type, 'stt');
  await ws.next();
  await ws.next();

  // Start turn 2 (recording open before drain begins), then initiate drain before stop triggers renewal.
  ws.send({ type: 'listen', state: 'start', turn_id: 'd2' }, pcm, { type: 'ping' });
  assert.equal((await ws.next()).type, 'pong');
  const draining = h.server.drain({ timeoutMs: 2000 });
  ws.send({ type: 'listen', state: 'stop', turn_id: 'd2', frame_count: 1 });
  const err = await ws.next();
  assert.equal(err.type, 'error');
  assert.equal(err.code, 'server_draining');
  assert.equal(err.status, 503);
  assert.equal(err.turn_id, 'd2');
  const close = await ws.next();
  assert.equal(close.op, 8);
  assert.equal(close.payload.readUInt16BE(), 1001);
  await draining;
  assert.equal(logs.some(line => line.includes('session=renewed')), false);
});

// ---------------------------------------------------------------------------
// P0 #4: Limits aligned across server, config, render.yaml, and firmware
// ---------------------------------------------------------------------------
test('P0-4: limits agree across server/limits.js, speech.js, .env.example, render.yaml, and firmware headers', async () => {
  const parseEnv = text => Object.fromEntries(
    text.split(/\r?\n/)
      .filter(line => line && !line.trim().startsWith('#') && line.includes('='))
      .map(line => {
        const i = line.indexOf('=');
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      })
  );
  const grabNum = (text, re, label) => {
    const m = re.exec(text);
    assert.ok(m, `missing ${label}`);
    return Number(m[1]);
  };

  const envEx = parseEnv(await fs.readFile(path.join(ROOT, '.env.example'), 'utf8'));
  const renderYaml = await fs.readFile(path.join(ROOT, 'render.yaml'), 'utf8');
  const fwCfg = await fs.readFile(path.join(ROOT, 'firmware', 'include', 'config.h'), 'utf8');
  const fwWsFrame = await fs.readFile(path.join(ROOT, 'firmware', 'include', 'ws_frame.h'), 'utf8');
  const hostCfg = await fs.readFile(path.join(ROOT, 'firmware', 'host-protocol', 'include', 'config.h'), 'utf8');
  const hostApp = await fs.readFile(path.join(ROOT, 'firmware', 'host-protocol', 'include', 'app_protocol.h'), 'utf8');

  // server/speech.js re-exports single source of truth from server/limits.js
  assert.deepEqual(speech.AUDIO, limits.AUDIO);
  assert.equal(speech.FRAME_BYTES, limits.FRAME_BYTES);
  assert.equal(limits.FRAME_BYTES, 640);
  assert.equal(limits.PCM_BYTES_PER_SEC, 32000);
  assert.equal(limits.WS_FRAMES_PER_SECOND, 50);

  // Audio duration / max_frames alignment
  assert.equal(Number(envEx.WS_MAX_AUDIO_SECONDS), limits.WS_MAX_AUDIO_SECONDS_DEFAULT);
  assert.equal(limits.WS_MAX_AUDIO_SECONDS_DEFAULT, limits.WS_MAX_AUDIO_SECONDS_MAX);
  assert.equal(grabNum(fwCfg, /kGatewayMaxAudioSeconds\s*=\s*(\d+)/, 'fw kGatewayMaxAudioSeconds'), limits.WS_MAX_AUDIO_SECONDS_MAX);
  assert.equal(grabNum(hostCfg, /#define\s+AUDIO_GATEWAY_MAX_SECONDS\s+(\d+)U/, 'host AUDIO_GATEWAY_MAX_SECONDS'), limits.WS_MAX_AUDIO_SECONDS_MAX);
  assert.ok(grabNum(fwCfg, /kMaxRecordMs\s*=\s*(\d+)/, 'fw kMaxRecordMs') <= limits.WS_MAX_AUDIO_SECONDS_DEFAULT * 1000);
  assert.equal(
    grabNum(fwCfg, /kMaxRecordMs\s*=\s*(\d+)/, 'fw kMaxRecordMs'),
    grabNum(hostCfg, /#define\s+AUDIO_MAX_TURN_MS\s+(\d+)U/, 'host AUDIO_MAX_TURN_MS')
  );

  // Turn timeout / stage budget alignment
  assert.equal(Number(envEx.WS_TURN_TIMEOUT_MS), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(Number(envEx.WS_TURN_DEADLINE_MS), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(grabNum(renderYaml, /key:\s*WS_TURN_TIMEOUT_MS\s*\n\s*value:\s*"?(\d+)"?/, 'render WS_TURN_TIMEOUT_MS'), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(grabNum(fwCfg, /kGatewayTurnTimeoutDefaultMs\s*=\s*(\d+)/, 'fw kGatewayTurnTimeoutDefaultMs'), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(grabNum(fwCfg, /kGatewayTurnTimeoutMaxMs\s*=\s*(\d+)/, 'fw kGatewayTurnTimeoutMaxMs'), limits.WS_TURN_TIMEOUT_MS_MAX);
  assert.equal(grabNum(hostCfg, /#define\s+WS_TURN_TIMEOUT_DEFAULT_MS\s+(\d+)U/, 'host WS_TURN_TIMEOUT_DEFAULT_MS'), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(grabNum(hostCfg, /#define\s+WS_TURN_TIMEOUT_MAX_MS\s+(\d+)U/, 'host WS_TURN_TIMEOUT_MAX_MS'), limits.WS_TURN_TIMEOUT_MS_MAX);
  const fwAwait = grabNum(fwCfg, /kResultTimeoutMs\s*=\s*(\d+)/, 'fw kResultTimeoutMs');
  const hostAwait = grabNum(hostCfg, /#define\s+APP_AWAIT_TIMEOUT_MS\s+(\d+)U/, 'host APP_AWAIT_TIMEOUT_MS');
  assert.equal(fwAwait, hostAwait);
  assert.ok(limits.WS_TURN_TIMEOUT_MS_DEFAULT < fwAwait && fwAwait < 30000);

  // Stage budgets fit within turn deadline
  assert.ok(Number(envEx.DEEPGRAM_TIMEOUT_MS) <= Number(envEx.ASR_TIMEOUT_MS));
  assert.ok(Number(envEx.ASR_TIMEOUT_MS) + Number(envEx.WS_TRANSLATE_MS) + Number(envEx.WS_TTS_MS) <= Number(envEx.WS_TURN_TIMEOUT_MS));
  assert.ok(Number(envEx.TRANSLATE_TOTAL_TIMEOUT_MS) <= Number(envEx.WS_TURN_TIMEOUT_MS));
  assert.ok(Number(envEx.SPEECH_TIMEOUT_MS) <= Number(envEx.WS_TURN_TIMEOUT_MS));

  // WebSocket frame / text / binary / heartbeat / session turn alignment
  assert.equal(Number(envEx.WS_MAX_FRAME_BYTES), limits.WS_MAX_FRAME_BYTES_DEFAULT);
  assert.equal(grabNum(hostCfg, /#define\s+WS_FRAME_MAX\s+(\d+)/, 'host WS_FRAME_MAX'), limits.WS_MAX_FRAME_BYTES_DEFAULT);
  assert.equal(grabNum(hostCfg, /#define\s+WS_RX_TEXT_MAX\s+(\d+)/, 'host WS_RX_TEXT_MAX'), limits.WS_RX_TEXT_MAX_BYTES);
  assert.equal(grabNum(hostCfg, /#define\s+WS_TEXT_MAX\s+(\d+)/, 'host WS_TEXT_MAX'), limits.WS_TX_TEXT_MAX_BYTES);
  assert.equal(grabNum(fwWsFrame, /kMaxTextPayload\s*=\s*(\d+)/, 'fw kMaxTextPayload'), limits.WS_TX_TEXT_MAX_BYTES);
  assert.equal(grabNum(hostCfg, /#define\s+WS_TX_BINARY_MAX\s+(\d+)/, 'host WS_TX_BINARY_MAX'), limits.WS_TX_BINARY_MAX_BYTES);
  assert.equal(grabNum(fwWsFrame, /kMaxBinaryPayload\s*=\s*(\d+)/, 'fw kMaxBinaryPayload'), limits.WS_TX_BINARY_MAX_BYTES);

  assert.equal(Number(envEx.WS_HEARTBEAT_MS), limits.WS_HEARTBEAT_MS_DEFAULT);
  assert.equal(grabNum(fwCfg, /kWsTimeoutMs\s*=\s*(\d+)/, 'fw kWsTimeoutMs'), limits.WS_HEARTBEAT_MS_DEFAULT);
  assert.equal(grabNum(hostCfg, /#define\s+WS_HEARTBEAT_MS\s+(\d+)U/, 'host WS_HEARTBEAT_MS'), limits.WS_HEARTBEAT_MS_DEFAULT);
  assert.equal(Number(envEx.WS_PCM_IDLE_MS), limits.WS_PCM_IDLE_MS_DEFAULT);
  assert.equal(Number(envEx.WS_DRAIN_TIMEOUT_MS), limits.WS_DRAIN_TIMEOUT_MS_DEFAULT);
  assert.equal(grabNum(renderYaml, /key:\s*WS_DRAIN_TIMEOUT_MS\s*\n\s*value:\s*"?(\d+)"?/, 'render WS_DRAIN_TIMEOUT_MS'), limits.WS_DRAIN_TIMEOUT_MS_DEFAULT);

  assert.equal(Number(envEx.WS_MAX_TURNS_PER_SESSION), limits.WS_MAX_TURNS_PER_SESSION_DEFAULT);
  assert.equal(envEx.WS_SESSION_AUTO_RENEW, '1');
  assert.equal(grabNum(fwCfg, /kMaxTurnsPerSession\s*=\s*(\d+)/, 'fw kMaxTurnsPerSession'), limits.WS_MAX_TURNS_PER_SESSION_DEFAULT);
  assert.equal(grabNum(hostCfg, /#define\s+WS_MAX_TURNS_PER_SESSION\s+(\d+)U/, 'host WS_MAX_TURNS_PER_SESSION'), limits.WS_MAX_TURNS_PER_SESSION_DEFAULT);

  assert.equal(grabNum(fwCfg, /kMaxTextChars\s*=\s*(\d+)/, 'fw kMaxTextChars'), limits.MAX_TEXT_LENGTH);
  assert.equal(grabNum(hostCfg, /#define\s+APP_MAX_TEXT_CHARS\s+(\d+)/, 'host APP_MAX_TEXT_CHARS'), limits.MAX_TEXT_LENGTH);
  assert.ok(grabNum(hostApp, /#define\s+APP_TEXT_MAX\s+(\d+)/, 'host APP_TEXT_MAX') > limits.MAX_TEXT_LENGTH);
});
