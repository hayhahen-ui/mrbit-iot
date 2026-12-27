'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');

const limits = require('../server/limits');
const { openDeepgram } = require('../server/deepgram');
const { createServer } = require('../server/gateway');

const ROOT = path.join(__dirname, '..');
const FRAME_BYTES = limits.FRAME_BYTES;

function makePcmFrame(amp = 2000) {
  const buf = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i += 2) {
    buf.writeInt16LE((i / 2) % 2 === 0 ? amp : -amp, i);
  }
  return buf;
}

function createFakeDeepgramSocket() {
  const sockets = [];
  class FakeSocket extends EventEmitter {
    static OPEN = WebSocket.OPEN;
    static CONNECTING = WebSocket.CONNECTING;
    static CLOSED = WebSocket.CLOSED;
    constructor() {
      super();
      this.readyState = WebSocket.CONNECTING;
      this.bufferedAmount = 0;
      this.sent = [];
      sockets.push(this);
    }
    open() {
      this.readyState = WebSocket.OPEN;
      this.emit('open');
    }
    send(data, cb) {
      this.sent.push(data);
      cb?.();
    }
    message(obj) {
      this.emit('message', Buffer.from(JSON.stringify(obj)));
    }
    close(code = 1000) {
      this.readyState = WebSocket.CLOSED;
      this.emit('close', code);
    }
    terminate() {
      this.readyState = WebSocket.CLOSED;
    }
  }
  return { FakeSocket, sockets };
}

async function runDeepgramScenario({ framesCount = 50, finals = [], metadataDuration, options = {} }) {
  const { FakeSocket, sockets } = createFakeDeepgramSocket();
  const stream = openDeepgram('dg-test-key-12345', 'vi', 2000, FakeSocket, options);
  const ws = sockets[0];
  ws.open();
  const frame = makePcmFrame();
  for (let i = 0; i < framesCount; i++) stream.send(frame);
  const resultPromise = stream.finish(new AbortController().signal, 2000);
  for (const seg of finals) {
    const msg = {
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: seg.text }] }
    };
    if (seg.start !== undefined) msg.start = seg.start;
    if (seg.duration !== undefined) msg.duration = seg.duration;
    ws.message(msg);
  }
  if (metadataDuration !== undefined) {
    ws.message({ type: 'Metadata', duration: metadataDuration });
  }
  const text = await resultPromise;
  return { text, reason: stream.reason() };
}

async function startGateway(t, extra = {}) {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mrbit-p0-4-'));
  const journalFile = path.join(tmpDir, 'journal.jsonl');
  const logs = [];
  const token = 'device-secret-token-123456';
  const env = {
    NODE_ENV: 'test',
    WS_ALLOW_LOOPBACK: '1',
    DEVICE_TOKENS: `dev1:${token}`,
    JOURNAL_FILE: journalFile,
    ASR_PROVIDER: 'groq',
    GROQ_API_KEY: 'gsk-fake-key-123456',
    TTS_PROVIDER: 'none',
    TRANSLATE_PROVIDER: 'none',
    WS_RATE_LIMIT_PER_MINUTE: '1000',
    WS_UPGRADE_RATE_LIMIT_PER_MINUTE: '100',
    TRANSLATE_RATE_LIMIT_MAX: '1000',
    TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '10000',
    ...extra.env
  };
  const server = createServer({
    env,
    asr: extra.asr || (async () => 'xin chào'),
    tts: extra.tts,
    logger: (line) => logs.push(String(line)),
    onSessionRenew: extra.onSessionRenew
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(async () => {
    await new Promise((resolve) => server.close(() => resolve()));
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  async function connect() {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/audio`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Device-Id': 'dev1'
      }
    });
    const queue = [];
    const waiters = [];
    ws.on('message', (data, isBinary) => {
      const parsed = isBinary ? { binary: data } : JSON.parse(data.toString());
      if (waiters.length) waiters.shift()(parsed);
      else queue.push(parsed);
    });
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    t.after(() => {
      try { ws.close(); } catch (_) {}
    });
    return {
      ws,
      sendJson(obj) {
        ws.send(JSON.stringify(obj));
      },
      sendBinary(buf) {
        ws.send(buf);
      },
      async next(timeoutMs = 3000) {
        if (queue.length) return queue.shift();
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('ws_next_timeout')), timeoutMs);
          timer.unref?.();
          waiters.push((msg) => {
            clearTimeout(timer);
            resolve(msg);
          });
        });
      }
    };
  }

  return {
    port,
    logs,
    connect,
    health: async () => (await fetch(`http://127.0.0.1:${port}/healthz`)).json()
  };
}

// ---------- P0 #1: ASR final overlap ----------

test('P0-1: Deepgram merges sliding-window word overlaps (in-order, out-of-order, chained, punctuation)', async () => {
  const inOrder = await runDeepgramScenario({
    framesCount: 100, // 2.0s
    metadataDuration: 2.0,
    finals: [
      { text: 'Xin chào, bạn', start: 0, duration: 1.2 },
      { text: 'chào bạn khỏe?', start: 0.8, duration: 1.2 }
    ]
  });
  assert.equal(inOrder.reason, null);
  assert.equal(inOrder.text, 'Xin chào, bạn khỏe?');

  const outOfOrder = await runDeepgramScenario({
    framesCount: 100,
    metadataDuration: 2.0,
    finals: [
      { text: 'chào bạn khỏe', start: 0.8, duration: 1.2 },
      { text: 'xin chào bạn', start: 0, duration: 1.2 }
    ]
  });
  assert.equal(outOfOrder.reason, null);
  assert.equal(outOfOrder.text, 'xin chào bạn khỏe');

  const chained = await runDeepgramScenario({
    framesCount: 125, // 2.5s
    metadataDuration: 2.5,
    finals: [
      { text: 'xin chào', start: 0, duration: 1.0 },
      { text: 'em', start: 1.1, duration: 0.3 },
      { text: 'bạn khỏe', start: 1.5, duration: 1.0 },
      { text: 'chào em bạn', start: 0.6, duration: 1.3 }
    ]
  });
  assert.equal(chained.reason, null);
  assert.equal(chained.text, 'xin chào em bạn khỏe');
});

test('P0-1: Deepgram merges CJK Han overlap and preserves genuine repeats', async () => {
  const cjk = await runDeepgramScenario({
    framesCount: 125, // 2.5s
    metadataDuration: 2.5,
    finals: [
      { text: '你好世界', start: 0, duration: 1.5 },
      { text: '世界很好', start: 1.0, duration: 1.5 }
    ]
  });
  assert.equal(cjk.reason, null);
  assert.equal(cjk.text, '你好世界很好');

  const adjacentRepeat = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 1.0,
    finals: [
      { text: 'chào', start: 0, duration: 0.5 },
      { text: 'chào', start: 0.5, duration: 0.5 }
    ]
  });
  assert.equal(adjacentRepeat.reason, null);
  assert.equal(adjacentRepeat.text, 'chào chào');

  const overlapRepeat = await runDeepgramScenario({
    framesCount: 60, // 1.2s
    metadataDuration: 1.2,
    finals: [
      { text: 'một hai', start: 0, duration: 0.8 },
      { text: 'hai hai', start: 0.4, duration: 0.8 }
    ]
  });
  assert.equal(overlapRepeat.reason, null);
  assert.equal(overlapRepeat.text, 'một hai hai');
});

test('P0-1: Deepgram still rejects unrelated partial overlaps and conflicting same ranges as ambiguous_final', async () => {
  const unrelated = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 1.0,
    finals: [
      { text: 'xin', start: 0, duration: 0.6 },
      { text: 'chào', start: 0.4, duration: 0.6 }
    ]
  });
  assert.equal(unrelated.text, null);
  assert.equal(unrelated.reason, 'ambiguous_final');

  const conflict = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 1.0,
    finals: [
      { text: 'xin', start: 0, duration: 1.0 },
      { text: 'chào', start: 0, duration: 1.0 }
    ]
  });
  assert.equal(conflict.text, null);
  assert.equal(conflict.reason, 'ambiguous_final');
});

test('P0-1: Duplicate timed final at result_limit boundary does not fail with result_limit', async () => {
  // maxReplayBytes = 1280 => maxChunks = 2 (allows 1 stored final without triggering finals.length >= maxChunks)
  const dup = await runDeepgramScenario({
    framesCount: 2,
    metadataDuration: 0.04,
    options: { maxReplayBytes: 1280 },
    finals: [
      { text: 'xin', start: 0, duration: 0.04 },
      { text: 'xin', start: 0, duration: 0.04 }
    ]
  });
  assert.equal(dup.reason, null);
  assert.equal(dup.text, 'xin');
});

test('P0-1: web/index.html rec.onresult merges overlaps, handles casing, and keeps prevFinal on shorter re-emit', () => {
  const html = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
  // Verify every inline script compiles cleanly in V8 without syntax errors
  for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    const code = match[1].trim();
    if (code) new vm.Script(code);
  }
  const startIdx = html.indexOf('rec.onresult = function (event) {');
  const endIdx = html.indexOf('rec.onerror = function (event) {', startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx, 'rec.onresult block not found');
  const handlerSrc = html.slice(startIdx, endIdx);

  const conv = { active: true, sessionId: 1, recognition: null, accumulated: '', interimText: '' };
  const rec = {};
  conv.recognition = rec;
  const ctx = {
    session: 1,
    conv,
    rec,
    recFinalText: '',
    convLatestEl: { dataset: {} },
    convInterimEl: { textContent: '' },
    clearLatestConversation() {},
    resetSilenceTimer() {}
  };
  vm.runInNewContext(handlerSrc, ctx);

  function emitFinal(transcript) {
    rec.onresult({ results: [{ isFinal: true, 0: { transcript } }] });
  }

  emitFinal('Xin chào, bạn');
  assert.equal(conv.accumulated, 'Xin chào, bạn');
  // Shorter contained re-emit must not append AND must not shrink recFinalText
  emitFinal('xin chào');
  assert.equal(conv.accumulated, 'Xin chào, bạn');
  // Subsequent sliding-window emission overlaps 'chào bạn' (would duplicate 'bạn' if recFinalText shrank)
  emitFinal('xin chào bạn khỏe');
  assert.equal(conv.accumulated, 'Xin chào, bạn khỏe');
  // Sliding-window shift dropping leading word
  emitFinal('bạn khỏe không?');
  assert.equal(conv.accumulated, 'Xin chào, bạn khỏe không?');
  // Non-overlapping brand new sentence appends fully
  emitFinal('Hôm nay trời đẹp');
  assert.equal(conv.accumulated, 'Xin chào, bạn khỏe không? Hôm nay trời đẹp');
});

// ---------- P0 #2: Duration tolerance ----------

test('P0-2: validateAudioDuration and finalTailToleranceSec boundary checks', () => {
  assert.equal(limits.validateAudioDuration(1.0, 1.0).ok, true);
  // Exact 5ms IEEE-754 boundary (1.005 - 1.0 = 0.0050000000000001155)
  assert.equal(limits.validateAudioDuration(1.0, 1.005).ok, true);
  assert.equal(limits.validateAudioDuration(1.0, 0.995).ok, true);
  assert.deepEqual(limits.validateAudioDuration(1.0, 1.006), {
    ok: false, reason: 'duration_mismatch', toleranceSec: 0.005
  });
  assert.deepEqual(limits.validateAudioDuration(1.0, 0.994), {
    ok: false, reason: 'duration_short', toleranceSec: 0.005
  });
  assert.equal(limits.validateAudioDuration(1.0, 0).reason, 'duration_short');
  assert.equal(limits.validateAudioDuration(1.0, -0.01).reason, 'duration_short');
  assert.equal(limits.validateAudioDuration(1.0, Number.NaN).reason, 'missing_metadata');
  assert.equal(limits.validateAudioDuration(0, 0).ok, true);
  assert.equal(limits.validateAudioDuration(0, -0.01).reason, 'duration_short');

  assert.ok(Math.abs(limits.finalTailToleranceSec(0.1) - 0.015) < 1e-12);
  assert.ok(Math.abs(limits.finalTailToleranceSec(0.2) - 0.025) < 1e-12);
  assert.ok(Math.abs(limits.finalTailToleranceSec(1.0) - 0.025) < 1e-12);
  assert.ok(Math.abs(limits.finalTailToleranceSec(15.0) - 0.025) < 1e-12);
});

test('P0-2: openDeepgram enforces Metadata duration tolerance and tail tolerance at boundaries', async () => {
  const exactPlus5ms = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 1.005,
    finals: [{ text: 'ok', start: 0, duration: 1.0 }]
  });
  assert.equal(exactPlus5ms.reason, null);
  assert.equal(exactPlus5ms.text, 'ok');

  const exactMinus5ms = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 0.995,
    finals: [{ text: 'ok', start: 0, duration: 0.995 }]
  });
  assert.equal(exactMinus5ms.reason, null);

  const over6ms = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 1.006,
    finals: [{ text: 'too long', start: 0, duration: 1.0 }]
  });
  assert.equal(over6ms.text, null);
  assert.equal(over6ms.reason, 'duration_mismatch');

  const short6ms = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 0.994,
    finals: [{ text: 'too short', start: 0, duration: 0.994 }]
  });
  assert.equal(short6ms.text, null);
  assert.equal(short6ms.reason, 'duration_short');

  const oneFrameDrop = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 0.98,
    finals: [{ text: 'dropped', start: 0, duration: 0.98 }]
  });
  assert.equal(oneFrameDrop.text, null);
  assert.equal(oneFrameDrop.reason, 'duration_short');

  const tailInside = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 1.0,
    finals: [{ text: 'tail ok', start: 0, duration: 0.975 }]
  });
  assert.equal(tailInside.reason, null);
  assert.equal(tailInside.text, 'tail ok');

  const tailOutside = await runDeepgramScenario({
    framesCount: 50,
    metadataDuration: 1.0,
    finals: [{ text: 'tail short', start: 0, duration: 0.974 }]
  });
  assert.equal(tailOutside.text, null);
  assert.equal(tailOutside.reason, 'incomplete_final');
});

// ---------- P0 #3: Session 100-turn renewal ----------

test('P0-3: v6 session transparently renews at turn 101, preserves language, rejects retired IDs, and records health metrics', async (t) => {
  const renewEvents = [];
  const gw = await startGateway(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '100' },
    asr: async () => 'xin chào',
    onSessionRenew: (info) => {
      renewEvents.push(info);
      return true;
    }
  });
  const client = await gw.connect();
  const frame = makePcmFrame();
  client.sendJson({ type: 'hello', version: 6, source: 'vi', target: 'ko' });
  const hello = await client.next();
  assert.equal(hello.type, 'hello');
  assert.equal(hello.max_frames, limits.WS_MAX_AUDIO_FRAMES_DEFAULT);

  for (let i = 1; i <= 101; i++) {
    const turnId = String(i);
    client.sendJson({ type: 'listen', state: 'start', turn_id: turnId });
    client.sendBinary(frame);
    client.sendJson({ type: 'listen', state: 'stop', turn_id: turnId, frame_count: 1 });
    const stt = await client.next();
    assert.equal(stt.type, 'stt', `turn ${i} stt`);
    assert.equal(stt.turn_id, turnId);
    assert.equal(stt.source, 'vi');
    const tr = await client.next();
    assert.equal(tr.type, 'translation');
    assert.equal(tr.source, 'vi');
    assert.equal(tr.target, 'ko');
    const tts = await client.next();
    assert.equal(tts.type, 'tts');
  }

  assert.equal(renewEvents.length, 1);
  assert.equal(renewEvents[0].turns, 100);
  assert.equal(renewEvents[0].source, 'vi');
  assert.equal(renewEvents[0].target, 'ko');
  assert.notEqual(renewEvents[0].previousSessionId, renewEvents[0].nextSessionId);

  // Retired IDs from before renewal must still be rejected as duplicate_turn
  client.sendJson({ type: 'listen', state: 'start', turn_id: '99' });
  const dup = await client.next();
  assert.equal(dup.type, 'error');
  assert.equal(dup.code, 'duplicate_turn');
  assert.equal(dup.turn_id, '99');

  const health = await gw.health();
  assert.equal(health.sessionRenewals, 1);
  assert.equal(health.sessionRenewalFailures, 0);
  assert.ok(gw.logs.some((line) => line.includes('session_renew ok')));
});

test('P0-3: v6 session prunes oldest opaque turn IDs across renewals without session_turn_limit', async (t) => {
  const gw = await startGateway(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '2' },
    asr: async () => 'hello'
  });
  const client = await gw.connect();
  const frame = makePcmFrame();
  client.sendJson({ type: 'hello', version: 6, source: 'vi', target: 'en' });
  await client.next();

  for (let i = 1; i <= 7; i++) {
    const turnId = `opaque-${i}`;
    client.sendJson({ type: 'listen', state: 'start', turn_id: turnId });
    client.sendBinary(frame);
    client.sendJson({ type: 'listen', state: 'stop', turn_id: turnId, frame_count: 1 });
    const stt = await client.next();
    assert.equal(stt.type, 'stt', `opaque turn ${i} failed: ${JSON.stringify(stt)}`);
    await client.next(); // translation
    await client.next(); // tts skipped
  }

  const health = await gw.health();
  assert.ok(health.sessionRenewals >= 3);
  assert.equal(health.sessionRenewalFailures, 0);
});

test('P0-3: renewal failure hook fails safely without corrupting session state and recovers on retry', async (t) => {
  let mode = 'throw';
  const gw = await startGateway(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '1' },
    asr: async () => 'ok',
    onSessionRenew: () => {
      if (mode === 'throw') throw new Error('renew boom');
      if (mode === 'reject') return { ok: false };
      return true;
    }
  });
  const client = await gw.connect();
  const frame = makePcmFrame();
  client.sendJson({ type: 'hello', version: 6, source: 'vi', target: 'en' });
  await client.next();

  // Turn 1 succeeds
  client.sendJson({ type: 'listen', state: 'start', turn_id: '1' });
  client.sendBinary(frame);
  client.sendJson({ type: 'listen', state: 'stop', turn_id: '1', frame_count: 1 });
  assert.equal((await client.next()).type, 'stt');
  await client.next();
  await client.next();

  // Turn 2 renewal throws
  client.sendJson({ type: 'listen', state: 'start', turn_id: '2' });
  const errThrow = await client.next();
  assert.equal(errThrow.type, 'error');
  assert.equal(errThrow.code, 'session_renewal_failed');
  assert.equal(errThrow.turn_id, '2');

  // Turn 2 renewal returns { ok: false }
  mode = 'reject';
  client.sendJson({ type: 'listen', state: 'start', turn_id: '2' });
  const errReject = await client.next();
  assert.equal(errReject.type, 'error');
  assert.equal(errReject.code, 'session_renewal_failed');
  assert.equal(errReject.turn_id, '2');

  // Prior turn ID must still be rejected as duplicate (state preserved across failed renewals)
  client.sendJson({ type: 'listen', state: 'start', turn_id: '1' });
  const dup = await client.next();
  assert.equal(dup.code, 'duplicate_turn');

  // Recovery: turn 2 succeeds once renewal hook succeeds
  mode = 'ok';
  client.sendJson({ type: 'listen', state: 'start', turn_id: '2' });
  client.sendBinary(frame);
  client.sendJson({ type: 'listen', state: 'stop', turn_id: '2', frame_count: 1 });
  const stt2 = await client.next();
  assert.equal(stt2.type, 'stt');
  assert.equal(stt2.turn_id, '2');
  await client.next();
  await client.next();

  const health = await gw.health();
  assert.equal(health.sessionRenewals, 1);
  assert.equal(health.sessionRenewalFailures, 2);
});

// ---------- P0 #4: Cross-layer limit alignment ----------

test('P0-4: limits align across server/limits.js, .env.example, render.yaml, C++ firmware, and C host-protocol', () => {
  const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const renderYaml = fs.readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');
  const fwConfig = fs.readFileSync(path.join(ROOT, 'firmware/include/config.h'), 'utf8');
  const wsFrame = fs.readFileSync(path.join(ROOT, 'firmware/include/ws_frame.h'), 'utf8');
  const hostConfig = fs.readFileSync(path.join(ROOT, 'firmware/host-protocol/include/config.h'), 'utf8');
  const hostApp = fs.readFileSync(path.join(ROOT, 'firmware/host-protocol/include/app_protocol.h'), 'utf8');

  const envVal = (key) => {
    const m = envExample.match(new RegExp(`^${key}=(.+)$`, 'm'));
    assert.ok(m, `.env.example missing ${key}`);
    return Number(m[1].trim());
  };
  const renderVal = (key) => {
    const m = renderYaml.match(new RegExp(`key: ${key}\\s+value: "([^"]+)"`, 'm'));
    assert.ok(m, `render.yaml missing ${key}`);
    return Number(m[1]);
  };
  const intConst = (src, pattern, label) => {
    const m = src.match(pattern);
    assert.ok(m, `missing ${label}`);
    return Number(m[1]);
  };

  assert.equal(envVal('WS_MAX_AUDIO_SECONDS'), limits.WS_MAX_AUDIO_SECONDS_DEFAULT);
  assert.equal(envVal('WS_MAX_FRAME_BYTES'), limits.WS_MAX_FRAME_BYTES_DEFAULT);
  assert.equal(envVal('WS_PCM_IDLE_MS'), limits.WS_PCM_IDLE_MS_DEFAULT);
  assert.equal(envVal('WS_TURN_TIMEOUT_MS'), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(envVal('WS_TURN_DEADLINE_MS'), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(envVal('WS_HEARTBEAT_MS'), limits.WS_HEARTBEAT_MS_DEFAULT);
  assert.equal(envVal('WS_MAX_TURNS_PER_SESSION'), limits.WS_MAX_TURNS_PER_SESSION_DEFAULT);
  assert.equal(envVal('WS_DRAIN_TIMEOUT_MS'), limits.WS_DRAIN_TIMEOUT_MS_DEFAULT);
  assert.equal(envVal('WS_STRAY_PCM_DROP_MS'), limits.WS_STRAY_PCM_DROP_MS_DEFAULT);
  assert.equal(envVal('DEEPGRAM_TIMEOUT_MS'), limits.DEEPGRAM_TIMEOUT_MS_DEFAULT);
  assert.equal(envVal('SPEECH_TIMEOUT_MS'), limits.SPEECH_TIMEOUT_MS_DEFAULT);

  assert.equal(renderVal('WS_TURN_TIMEOUT_MS'), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(renderVal('WS_DRAIN_TIMEOUT_MS'), limits.WS_DRAIN_TIMEOUT_MS_DEFAULT);

  assert.equal(intConst(fwConfig, /kGatewayMaxAudioSeconds\s*=\s*(\d+)/, 'kGatewayMaxAudioSeconds'), limits.WS_MAX_AUDIO_SECONDS_MAX);
  assert.equal(intConst(fwConfig, /kGatewayTurnTimeoutDefaultMs\s*=\s*(\d+)/, 'kGatewayTurnTimeoutDefaultMs'), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(intConst(fwConfig, /kGatewayTurnTimeoutMaxMs\s*=\s*(\d+)/, 'kGatewayTurnTimeoutMaxMs'), limits.WS_TURN_TIMEOUT_MS_MAX);
  assert.equal(intConst(fwConfig, /kMaxTurnsPerSession\s*=\s*(\d+)/, 'kMaxTurnsPerSession'), limits.WS_MAX_TURNS_PER_SESSION_DEFAULT);
  assert.equal(intConst(fwConfig, /kMaxTextChars\s*=\s*(\d+)/, 'kMaxTextChars'), limits.MAX_TEXT_LENGTH);
  assert.equal(intConst(fwConfig, /kWsTimeoutMs\s*=\s*(\d+)/, 'kWsTimeoutMs'), limits.WS_HEARTBEAT_MS_DEFAULT);
  assert.equal(intConst(wsFrame, /kMaxTextPayload\s*=\s*(\d+)/, 'kMaxTextPayload'), limits.WS_TX_TEXT_MAX_BYTES);
  assert.equal(intConst(wsFrame, /kMaxBinaryPayload\s*=\s*(\d+)/, 'kMaxBinaryPayload'), limits.WS_TX_BINARY_MAX_BYTES);

  assert.equal(intConst(hostConfig, /AUDIO_GATEWAY_MAX_SECONDS\s+(\d+)U/, 'AUDIO_GATEWAY_MAX_SECONDS'), limits.WS_MAX_AUDIO_SECONDS_MAX);
  assert.equal(intConst(hostConfig, /WS_TURN_TIMEOUT_DEFAULT_MS\s+(\d+)U/, 'WS_TURN_TIMEOUT_DEFAULT_MS'), limits.WS_TURN_TIMEOUT_MS_DEFAULT);
  assert.equal(intConst(hostConfig, /WS_TURN_TIMEOUT_MAX_MS\s+(\d+)U/, 'WS_TURN_TIMEOUT_MAX_MS'), limits.WS_TURN_TIMEOUT_MS_MAX);
  assert.equal(intConst(hostConfig, /WS_MAX_TURNS_PER_SESSION\s+(\d+)U/, 'WS_MAX_TURNS_PER_SESSION'), limits.WS_MAX_TURNS_PER_SESSION_DEFAULT);
  assert.equal(intConst(hostConfig, /APP_MAX_TEXT_CHARS\s+(\d+)/, 'APP_MAX_TEXT_CHARS'), limits.MAX_TEXT_LENGTH);
  assert.equal(intConst(hostConfig, /WS_HEARTBEAT_MS\s+(\d+)U/, 'WS_HEARTBEAT_MS'), limits.WS_HEARTBEAT_MS_DEFAULT);
  assert.equal(intConst(hostConfig, /WS_TEXT_MAX\s+(\d+)/, 'WS_TEXT_MAX'), limits.WS_TX_TEXT_MAX_BYTES);
  assert.equal(intConst(hostConfig, /WS_RX_TEXT_MAX\s+(\d+)/, 'WS_RX_TEXT_MAX'), limits.WS_RX_TEXT_MAX_BYTES);
  assert.equal(intConst(hostConfig, /WS_TX_BINARY_MAX\s+(\d+)/, 'WS_TX_BINARY_MAX'), limits.WS_TX_BINARY_MAX_BYTES);
  assert.equal(intConst(hostConfig, /WS_FRAME_MAX\s+(\d+)/, 'WS_FRAME_MAX'), limits.WS_MAX_FRAME_BYTES_DEFAULT);
  assert.ok(intConst(hostApp, /#define APP_TEXT_MAX (\d+)/, 'APP_TEXT_MAX') >= limits.MAX_TEXT_LENGTH);
});

test('P0-4: gateway clamps hello limits and clamps ASR stage timeout to remaining turn deadline', async (t) => {
  const gw = await startGateway(t, {
    env: {
      WS_MAX_AUDIO_SECONDS: '999',
      WS_TURN_TIMEOUT_MS: '60000'
    }
  });
  const c1 = await gw.connect();
  c1.sendJson({ type: 'hello', version: 6, source: 'vi', target: 'en' });
  const h1 = await c1.next();
  assert.equal(h1.max_frames, limits.WS_MAX_AUDIO_FRAMES_MAX);
  assert.equal(h1.turn_timeout_ms, limits.WS_TURN_TIMEOUT_MS_MAX);

  // ASR stage timeout (5000ms) must be clamped to turn deadline (150ms)
  const gwTight = await startGateway(t, {
    env: {
      WS_TURN_TIMEOUT_MS: '150',
      ASR_TIMEOUT_MS: '5000'
    },
    asr: async ({ signal }) => new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('should_not_finish')), 5000);
      timer.unref?.();
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason || new Error('aborted'));
      }, { once: true });
    })
  });
  const c2 = await gwTight.connect();
  c2.sendJson({ type: 'hello', version: 6, source: 'vi', target: 'en' });
  await c2.next();
  const t0 = Date.now();
  c2.sendJson({ type: 'listen', state: 'start', turn_id: '1' });
  c2.sendBinary(makePcmFrame());
  c2.sendJson({ type: 'listen', state: 'stop', turn_id: '1', frame_count: 1 });
  const msg = await c2.next(1500);
  const elapsed = Date.now() - t0;
  assert.equal(msg.type, 'error');
  assert.equal(msg.code, 'turn_timeout');
  assert.ok(elapsed < 1000, `expected clamped turn_timeout << 5000ms, got ${elapsed}ms`);
});
