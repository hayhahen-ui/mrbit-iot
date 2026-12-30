'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { WebSocket, WebSocketServer } = require('ws');
const { createServer } = require('../server/gateway');
const { createSpeech, pcm16ToWav } = require('../server/speech');

const token = () => crypto.randomBytes(24).toString('hex');
const setup = 'BUY XAUUSD M15 entry 2300 SL 2290 TP 2320 lot 0.1';
const hello = { type: 'hello', source: 'vi', target: 'ko' };
const start = { type: 'listen', state: 'start' };
const stop = { type: 'listen', state: 'stop' };
const pcm = Buffer.alloc(640);
const loud = Buffer.alloc(640);
for (let i = 0; i < 320; i++) loud.writeInt16LE(Math.round(2000 * Math.sin(i / 8)), i * 2);

async function service(t, { env = {}, ...options } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iot-'));
  const key = token();
  const file = path.join(dir, 'journal.jsonl');
  const config = {
    env: { WS_ALLOW_LOOPBACK: '1', JOURNAL_FILE: file, DEVICE_TOKENS: 'board:' + key, ...env },
    fetchImpl: async () => { throw new Error('unexpected network'); },
    ...options
  };
  let server, port;
  async function restart() {
    if (server) await new Promise(resolve => server.close(resolve));
    server = createServer(config);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  }
  await restart();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { force: true, recursive: true });
  });
  const headers = { 'Device-Id': 'board', Authorization: 'Bearer ' + key };
  async function request(url, body, extra) {
    return fetch('http://127.0.0.1:' + port + url, {
      method: body ? 'POST' : 'GET',
      headers: { ...headers, 'Content-Type': 'application/json', ...extra },
      body: body && JSON.stringify(body)
    });
  }
  function connect(extra = {}, url = '/ws/audio', auth = headers) {
    return new Promise((resolve, reject) => {
      const nonce = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        host: '127.0.0.1', port, path: url, agent: false,
        headers: { Connection: 'Upgrade', Upgrade: 'websocket', ...auth,
          'Sec-WebSocket-Key': nonce, 'Sec-WebSocket-Version': '13', ...extra }
      });
      req.on('error', reject);
      req.on('response', res => { res.resume(); resolve({ status: res.statusCode, headers: res.headers }); });
      req.on('upgrade', (res, socket, head) => {
        socket.setTimeout(5000, () => socket.destroy(new Error('missing WS response')));
        socket.on('error', reject);
        const digest = crypto.createHash('sha1').update(nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        if (res.headers['sec-websocket-accept'] !== digest) return reject(new Error('bad websocket accept'));
        const iter = socket[Symbol.asyncIterator]();
        let data = head;
        async function read(n) {
          while (data.length < n) {
            const next = await iter.next();
            assert.ok(!next.done, 'unexpected EOF');
            data = Buffer.concat([data, next.value]);
          }
          const result = data.subarray(0, n);
          data = data.subarray(n);
          return result;
        }
        async function next(raw = false) {
          const [first, length] = await read(2);
          assert.equal(first & 0xf0, 128);
          assert.ok(length < 128);
          const extra = length === 126 ? await read(2) : Buffer.alloc(0);
          const payload = await read(length === 126 ? extra.readUInt16BE() : length);
          if (raw) return Buffer.concat([Buffer.from([first, length]), extra, payload]);
          if (first === 129) return JSON.parse(payload);
          if (first === 130) return payload;
          return { op: first & 15, payload };
        }
        resolve({ status: res.statusCode, next, raw: b => socket.write(b), disconnect: () => socket.destroy(),
          send: (...items) => socket.write(Buffer.concat(items.map(item => frame(item)))) });
      });
      req.end();
    });
  }
  return { request, connect, restart, file, key };
}

function frame(message, opcode = Buffer.isBuffer(message) ? 2 : 1, fin = true) {
  const data = Buffer.isBuffer(message) ? message : Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(data.length < 126 ? 2 : 4);
  header[0] = (fin ? 128 : 0) | opcode;
  header[1] = 128 | (data.length < 126 ? data.length : 126);
  if (data.length >= 126) header.writeUInt16BE(data.length, 2);
  const mask = crypto.randomBytes(4);
  return Buffer.concat([header, mask, data.map((v, i) => v ^ mask[i % 4])]);
}

async function open(s, languages = hello) {
  const ws = await s.connect();
  assert.equal(ws.status, 101);
  ws.send(languages);
  const ack = await ws.next();
  assert.equal(ack.type, 'hello');
  assert.deepEqual(ack.audio_params, { format: 'pcm16', channels: 1, sample_rate: 16000, frame_duration: 20 });
  return ws;
}

test('Firmware C++ masked PTT, Vietnamese/Korean responses, playback and abort', { timeout: 15000 }, async t => {
  const { execFileSync, spawn } = require('node:child_process');
  const liveEdge = process.env.TEST_EDGE_LIVE === '1';
  const edge = createSpeech({ env: { TTS_PROVIDER: 'edge' } });
  let block = false;
  let asrMode = 'speech';
  let cancelled;
  const aborted = new Promise(resolve => { cancelled = resolve; });
  const s = await service(t, {
    env: { ASR_TIMEOUT_MS: 300 },
    asr: ({ lang, pcmBuffer }) => {
      const expected = Buffer.alloc(1280);
      expected.fill(lang === 'vi' ? 1 : 2, 0, 642);
      assert.deepEqual(pcmBuffer, expected);
      if (asrMode === 'silent') return '';
      if (asrMode === 'timeout') return new Promise(() => {});
      return lang === 'vi' ? 'xin chào' : '안녕하세요';
    },
    tts: ({ signal, text, lang }) => {
      if (!block && liveEdge) return edge.synthesize(text, lang, signal);
      if (!block) return Buffer.alloc(640, 3);
      signal.addEventListener('abort', cancelled, { once: true });
      return new Promise(() => {});
    }
  });
  const exe = path.join(path.dirname(s.file), 'voice_peer');
  execFileSync('g++', ['-std=c++17', '-Ifirmware/include', 'firmware/test/voice_peer.cpp',
    'firmware/src/protocol.cpp', 'firmware/src/ws_frame.cpp', 'firmware/src/pcm_proc.cpp', '-o', exe]);
  const peer = spawn(exe);
  t.after(() => peer.kill());
  const lines = require('node:readline').createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  const ws = await s.connect({}, '/ws/audio', { 'X-Device-Id': 'board', Authorization: 'Bearer ' + s.key });
  const forward = async () => ws.raw(Buffer.from((await lines.next()).value, 'hex'));
  async function check(event) {
    const message = await ws.next(true);
    peer.stdin.write('receive\n');
    peer.stdin.write(message);
    const received = (await lines.next()).value;
    if (event) assert.equal(received, event);
    return { received, payload: message.subarray(message[1] === 126 ? 4 : 2) };
  }
  await forward();
  await check('hello');
  for (const direction of ['forward', 'reverse', 'forward']) {
    peer.stdin.write(direction + '\n');
    for (let i = 0; i < 4; i++) await forward();
    await check('stt');
    await check('translation');
    if (block) {
      peer.stdin.write('abort\n');
      await forward();
      await aborted;
      await check('ignore');
    } else {
      await check('play');
      let audible = false;
      for (;;) {
        const { received, payload } = await check();
        if (received === 'stop') break;
        assert.equal(received, 'pcm');
        if (!liveEdge) assert.deepEqual(payload, Buffer.alloc(640, 3));
        audible ||= payload.some(Boolean);
      }
      assert.ok(audible);
    }
    block = direction === 'reverse';
  }
  asrMode = 'silent';
  peer.stdin.write('forward\n');
  for (let i = 0; i < 4; i++) await forward();
  await check('stt');
  await check('skip');
  asrMode = 'timeout';
  peer.stdin.write('reverse\n');
  for (let i = 0; i < 4; i++) await forward();
  const { payload } = await check('error');
  assert.equal(JSON.parse(payload.toString()).code, 'asr_timeout');
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 200 / 60000);
});

test('Device endpoints fail closed even outside production, health and languages stay public', async t => {
  const s = await service(t, { env: { DEVICE_TOKENS: '' } });
  assert.equal((await s.connect()).status, 503);
  assert.equal((await s.request('/journal')).status, 503);
  assert.equal((await s.request('/ws/audio')).status, 426);
  const status = await (await s.request('/healthz')).json();
  assert.equal(status.deviceAuthConfigured, false);
  assert.equal(status.wsPath, '/ws/audio');
  assert.equal(status.asrConfigured, false);
  const langs = await (await s.request('/languages')).json();
  assert.deepEqual(langs.languages.map(l => l.locale), ['vi-VN', 'ko-KR', 'en-US', 'zh-CN', 'ru-RU']);
});

test('Real HTTP upgrades enforce Bearer + Device-Id, origin, path, key and version', async t => {
  const s = await service(t);
  assert.equal((await s.connect({ Authorization: '' })).status, 401);
  assert.equal((await s.connect({ 'Device-Id': 'other' })).status, 401);
  assert.equal((await s.connect({ Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await s.connect({}, '/ws/audio?auth=invalid')).status, 404);
  assert.equal((await s.connect({ 'Sec-WebSocket-Key': 'bad' })).status, 400);
  assert.equal((await s.connect({ 'Sec-WebSocket-Version': '12' })).status, 426);
  assert.ok(!(await (await s.request('/healthz')).text()).includes(s.key));
});

test('HTTP 429 before upgrade and for journal, 429 control error inside WS', async t => {
  const s = await service(t, { env: { WS_RATE_LIMIT_PER_MINUTE: 1, JOURNAL_RATE_LIMIT_PER_MINUTE: 1 } });
  const ws = await open(s);
  const reject = await s.connect();
  assert.equal(reject.status, 429);
  assert.ok(Number(reject.headers['retry-after']) > 0);
  ws.send(start);
  assert.equal((await ws.next()).status, 429);
  assert.equal((await s.request('/journal')).status, 200);
  assert.equal((await s.request('/journal')).status, 429);
});

test('Fragmented hello with interleaved ping, multiple PCM frames and padded 20 ms TTS tail', async t => {
  let input, voice;
  const s = await service(t, {
    asr: args => { input = args; return 'xin chào'; },
    tts: args => { voice = args; return Buffer.alloc(642, 4); }
  });
  const ws = await s.connect();
  const message = Buffer.from(JSON.stringify(hello));
  const part = frame(message.subarray(0, 7), 1, false);
  ws.raw(part.subarray(0, 1));
  ws.raw(Buffer.concat([part.subarray(1), frame(Buffer.from('ok'), 9), frame(message.subarray(7), 0)]));
  assert.deepEqual(await ws.next(), { op: 10, payload: Buffer.from('ok') });
  assert.equal((await ws.next()).type, 'hello');
  ws.send(start, pcm, pcm, stop);
  assert.equal((await ws.next()).type, 'stt');
  assert.equal(input.pcmBuffer.length, 1280);
  assert.equal(input.locale, 'vi-VN');
  const translated = await ws.next();
  assert.equal(translated.provider, 'dictionary');
  assert.equal(translated.matched, true);
  assert.equal((await ws.next()).state, 'start');
  assert.equal(voice.locale, 'ko-KR');
  assert.equal(voice.text, translated.translatedText);
  assert.deepEqual(await ws.next(), Buffer.alloc(640, 4));
  assert.deepEqual(await ws.next(), Buffer.concat([Buffer.from([4, 4]), Buffer.alloc(638)]));
  assert.equal((await ws.next()).state, 'stop');
  ws.raw(frame(Buffer.from([3, 232]), 8));
  assert.equal((await ws.next()).op, 8);
});

test('RFC6455 rejects unmasked data, invalid UTF-8, reserved bits, and oversized fragments', async t => {
  const s = await service(t, { env: { WS_MAX_FRAME_BYTES: 640 } });
  for (const [bad, code] of [
    [Buffer.from([129, 0]), 1002], [frame(Buffer.from([0xff]), 1), 1007],
    [Buffer.from([193, 128]), 1002], [frame(Buffer.alloc(1), 8), 1002],
    [Buffer.concat([frame(pcm, 2, false), frame(Buffer.alloc(1), 0)]), 1009]
  ]) {
    const ws = await s.connect();
    ws.raw(bad);
    const closed = await ws.next();
    assert.equal(closed.op, 8);
    assert.equal(closed.payload.readUInt16BE(), code);
  }
});

test('Strict audio parameters, hello first, frame size and session cap, no ASR without adapter', async t => {
  const s = await service(t, { env: { WS_MAX_AUDIO_SECONDS: 1 } });
  const ws = await s.connect();
  ws.send(start, { ...hello, audio_params: { sample_rate: 24000 } }, { ...hello, target: 'vi' }, hello);
  for (const c of ['hello_required', 'invalid_audio_params', 'unsupported_language']) assert.equal((await ws.next()).code, c);
  assert.equal((await ws.next()).type, 'hello');
  ws.send(start, Buffer.alloc(638), start, ...Array(51).fill(pcm), start, pcm, stop);
  for (const c of ['invalid_pcm_frame', 'audio_too_long', 'asr_not_configured']) assert.equal((await ws.next()).code, c);
});

test('Unmatched transcript never invokes TTS or echoes a translation', async t => {
  let calls = 0;
  const s = await service(t, { asr: () => 'unlisted sentence', tts: () => { calls++; return pcm; } });
  const ws = await open(s);
  ws.send(start, pcm, stop);
  assert.equal((await ws.next()).text, 'unlisted sentence');
  const msg = await ws.next();
  assert.equal(msg.matched, false);
  assert.equal(msg.translatedText, '');
  assert.equal((await ws.next()).reason, 'unmatched');
  assert.equal(calls, 0);
});

test('Audio uses the v5 auto registry and falls back from River to FreeModel', async t => {
  const calls = [];
  const s = await service(t, {
    env: { TRANSLATE_PROVIDER: 'auto', RIVER_API_BASE_URL: 'https://r.invalid/v1',
      FREEMODEL_API_BASE_URL: 'https://f.invalid/v1', RIVER_API_KEY: token(),
      FREEMODEL_API_KEY: token(), RIVER_MODEL: 'river-pro', FREEMODEL_MODEL: 'free-max' },
    asr: () => 'xin chào',
    fetchImpl: async url => {
      const host = new URL(url).hostname;
      if (url.endsWith('/models')) return Response.json({ data: [{ id: host === 'r.invalid' ? 'river-pro' : 'free-max' }] });
      calls.push(host);
      return host === 'r.invalid' ? new Response('', { status: 503 }) :
        Response.json({ choices: [{ message: { content: 'Hello' } }] });
    }
  });
  const ws = await open(s, { ...hello, target: 'en' });
  ws.send(start, pcm, stop);
  assert.equal((await ws.next()).type, 'stt');
  const translation = await ws.next();
  assert.equal(translation.provider, 'freemodel');
  assert.equal(translation.translatedText, 'Hello');
  assert.deepEqual(calls, ['r.invalid', 'f.invalid']);
  assert.equal((await ws.next()).reason, 'tts_not_configured');
});

for (const provider of ['openai', 'google']) {
  test(provider + ' speech adapters keep secrets in headers, normalize audio to 16 kHz', async t => {
    const key = token(), calls = [];
    const s = await service(t, {
      env: { ASR_PROVIDER: provider, TTS_PROVIDER: provider, OPENAI_API_KEY: key, GOOGLE_SPEECH_API_KEY: key },
      fetchImpl: async (url, init) => {
        assert.ok(!url.includes(key) && !new URL(url).search);
        assert.equal(init.redirect, 'error');
        calls.push(url);
        if (provider === 'openai') {
          assert.ok(init.headers.Authorization === 'Bearer ' + key);
          if (url.endsWith('transcriptions')) {
            const wav = Buffer.from(await init.body.get('file').arrayBuffer());
            assert.equal(wav.readUInt32LE(24), 16000);
            assert.deepEqual(wav.subarray(44), pcm);
            return Response.json({ text: 'xin chào' });
          }
          assert.equal(JSON.parse(init.body).response_format, 'pcm');
          return new Response(Buffer.alloc(960));
        }
        assert.ok(init.headers['X-Goog-Api-Key'] === key);
        const body = JSON.parse(init.body);
        if (url.includes('speech:recognize')) {
          assert.equal(body.config.languageCode, 'vi-VN');
          return Response.json({ results: ['xin', 'chào'].map(transcript => ({ alternatives: [{ transcript }] })) });
        }
        assert.equal(body.voice.languageCode, 'ko-KR');
        assert.equal(body.audioConfig.sampleRateHertz, 16000);
        return Response.json({ audioContent: pcm16ToWav(pcm).toString('base64') });
      }
    });
    const ws = await open(s);
    ws.send(start, pcm, stop);
    assert.equal((await ws.next()).text, 'xin chào');
    assert.equal((await ws.next()).matched, true);
    assert.equal((await ws.next()).state, 'start');
    assert.deepEqual(await ws.next(), pcm);
    assert.equal((await ws.next()).state, 'stop');
    assert.equal(calls.length, 2);
    assert.ok(!(await (await s.request('/healthz')).text()).includes(key));
  });
}

test('Abort during ASR suppresses stale results and prevents overlapping turns', async t => {
  let finish, current;
  const s = await service(t, { asr: ({ signal }) => {
    current = signal;
    return new Promise(resolve => { finish = resolve; });
  } });
  const ws = await open(s);
  ws.send(start, pcm, stop, start, { type: 'abort' });
  assert.equal((await ws.next()).code, 'busy');
  assert.equal((await ws.next()).state, 'stop');
  assert.ok(current.aborted);
  finish('xin chào');
  ws.send({ type: 'ping' });
  assert.equal((await ws.next()).type, 'pong');
  // Pong does not wait for the ASR journal write. The journal read queues
  // behind it, so the temporary directory can be removed after the response.
  const usage = await s.request('/journal');
  assert.equal(usage.status, 200);
  assert.equal((await usage.json()).asrMinutes, 20 / 60000);
});

test('WS auto and explicit journal use the same shadow-only store as HTTP', async t => {
  const s = await service(t, { asr: () => setup,
    nnShadow: () => ({ score: 0.95, verdict: 'allow_shadow', executed: true, shadow: false }) });
  const ws = await open(s);
  ws.send(start, pcm, stop);
  for (const kind of ['stt', 'translation', 'tts']) assert.equal((await ws.next()).type, kind);
  const journal = await ws.next();
  assert.equal(journal.type, 'journal');
  assert.equal(journal.auto, true);
  assert.equal(journal.entry.asrMinutes, 20 / 60000);
  const shadow = await ws.next();
  assert.equal(shadow.executed, false);
  assert.equal(shadow.shadow, true);
  ws.send({ type: 'journal', text: setup });
  assert.equal((await ws.next()).auto, false);
  assert.equal((await ws.next()).executed, false);
  const list = await (await s.request('/journal')).json();
  assert.equal(list.count, 2);
  assert.equal(list.asrMinutes, 20 / 60000);
  for (const row of list.entries) {
    assert.equal(row.mode, 'shadow');
    assert.equal(row.executed, false);
    assert.equal(row.shadow.executed, false);
    assert.equal(row.symbol, 'XAUUSD');
    assert.equal(row.rr, 2);
  }
});

async function deepgramServer(t) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    return new Promise(resolve => server.close(resolve));
  });
  return { server, Socket: class extends WebSocket {
    constructor(url, options) {
      const upstream = new URL(url);
      assert.equal(upstream.origin, 'wss://api.deepgram.com');
      super('ws://127.0.0.1:' + server.address().port + upstream.pathname + upstream.search, options);
    }
  } };
}

test('Deepgram streams before stop, keeps finals in order and changes language per direction', async t => {
  const { server, Socket } = await deepgramServer(t);
  const s = await service(t, {
    env: { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'test-deepgram' }, deepgramSocket: Socket
  });
  const ws = await open(s);
  const transcript = (socket, text, is_final) =>
    socket.send(JSON.stringify({ type: 'Results', is_final, start: text === 'phrase' ? 0.02 : 0,
      duration: 0.02, channel: { alternatives: [{ transcript: text }] } }));
  for (const [source, target] of [['vi', 'ko'], ['ko', 'vi']]) {
    const connection = once(server, 'connection');
    ws.send({ ...start, source, target }, pcm);
    const [socket, req] = await connection;
    const url = new URL(req.url, 'http://localhost');
    assert.equal(url.pathname, '/v1/listen');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      model: 'nova-3', language: source, encoding: 'linear16', sample_rate: '16000', channels: '1',
      endpointing: 'false', interim_results: 'false'
    });
    assert.equal(req.headers.authorization, 'Token test-deepgram');
    assert.deepEqual(await once(socket, 'message'), [pcm, true]);
    transcript(socket, 'discard interim', false);
    transcript(socket, 'unknown', true);
    const flush = new Promise(resolve => {
      const received = [];
      socket.on('message', (data, binary) => {
        received.push([data, binary]);
        if (!binary) resolve(received);
      });
    });
    ws.send(pcm, stop);
    assert.deepEqual(await flush, [[pcm, true], [Buffer.from('{"type":"CloseStream"}'), false]]);
    transcript(socket, 'phrase', true);
    socket.send(JSON.stringify({ type: 'Metadata', duration: 0.04 }));
    const stt = await ws.next();
    assert.equal(stt.source, source);
    assert.equal(stt.text, 'unknown phrase');
    assert.equal((await ws.next()).type, 'translation');
    assert.equal((await ws.next()).state, 'skipped');
  }
  await s.restart();
  const list = await (await s.request('/journal')).json();
  assert.equal(list.count, 0);
  assert.equal(list.asrMinutes, 80 / 60000);
});

test('Deepgram failure falls back to Groq with the entire turn as a language-specific WAV', async t => {
  const pcm = loud;
  const { server, Socket } = await deepgramServer(t);
  server.on('connection', socket => socket.close(1011));
  let calls = 0;
  const s = await service(t, {
    env: { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'test-deepgram', GROQ_API_KEY: 'test-groq' },
    deepgramSocket: Socket,
    fetchImpl: async (url, { headers, body }) => {
      assert.equal(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
      assert.equal(headers.Authorization, 'Bearer test-groq');
      assert.equal(body.get('model'), 'whisper-large-v3-turbo');
      assert.equal(body.get('language'), 'zh');
      assert.deepEqual(Buffer.from(await body.get('file').arrayBuffer()), pcm16ToWav(Buffer.concat([pcm, pcm])));
      calls++;
      return Response.json({ text: 'unknown phrase' });
    }
  });
  const ws = await open(s);
  ws.send({ ...start, source: 'zh', target: 'vi' }, pcm, pcm, stop);
  assert.equal((await ws.next()).text, 'unknown phrase');
  assert.equal(calls, 1);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 40 / 60000);
});

test('Real WebSocket reconnect replays the whole recording and discards old finals', { timeout: 5000 }, async t => {
  const { server, Socket } = await deepgramServer(t);
  const s = await service(t, { env: deepgramEnv, deepgramSocket: Socket });
  const ws = await open(s);
  const first = once(server, 'connection');
  ws.send(start, loud);
  const [old] = await first;
  assert.deepEqual(await once(old, 'message'), [loud, true]);
  const final = (text, duration) => JSON.stringify({
    type: 'Results', is_final: true, start: 0, duration, channel: { alternatives: [{ transcript: text }] }
  });
  old.send(final('stale', 0.02));
  const second = once(server, 'connection');
  old.close(1011);
  const [fresh] = await second;
  assert.deepEqual(await once(fresh, 'message'), [loud, true]);
  const frames = [];
  fresh.on('message', (data, binary) => {
    if (binary) return frames.push(data);
    assert.equal(JSON.parse(data).type, 'CloseStream');
    fresh.send(final('xin chào', 0.04));
    fresh.send(JSON.stringify({ type: 'Metadata', duration: 0.04 }));
  });
  ws.send(pcm, stop);
  assert.equal((await ws.next()).text, 'xin chào');
  assert.deepEqual(frames, [pcm]);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 40 / 60000);
});

test('Aborted Deepgram turn closes upstream, records streamed minutes and never falls back', async t => {
  const { server, Socket } = await deepgramServer(t);
  let calls = 0;
  const s = await service(t, {
    env: { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'test-deepgram', GROQ_API_KEY: 'test-groq' },
    deepgramSocket: Socket, fetchImpl: async () => { calls++; throw new Error('unexpected fallback'); }
  });
  const ws = await open(s);
  const connection = once(server, 'connection');
  ws.send(start, pcm);
  const [socket] = await connection;
  await once(socket, 'message');
  const closed = once(socket, 'close');
  ws.send({ type: 'abort' });
  assert.equal((await ws.next()).state, 'stop');
  await closed;
  assert.equal(calls, 0);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 20 / 60000);
});

test('Edge selects all five voices, resamples PCM, and caches repeated text per voice', async () => {
  const calls = [];
  const speech = createSpeech({
    env: { TTS_PROVIDER: 'edge' },
    edgeRender: (text, voice) => { calls.push([text, voice]); return Buffer.alloc(960, 17); }
  });
  assert.equal(speech.status.ttsConfigured, true);
  const signal = new AbortController().signal;
  for (const lang of ['vi', 'ko', 'en', 'zh', 'ru']) {
    const out = await speech.synthesize('repeat', lang, signal);
    assert.deepEqual(out, Buffer.alloc(640, 17));
    assert.strictEqual(await speech.synthesize('repeat', lang, signal), out);
  }
  assert.deepEqual(calls.map(([, voice]) => voice), [
    'vi-VN-HoaiMyNeural', 'ko-KR-SunHiNeural', 'en-US-JennyNeural', 'zh-CN-XiaoxiaoNeural', 'ru-RU-SvetlanaNeural'
  ]);
});

const deepgramEnv = { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'fixture', GROQ_API_KEY: 'backup' };

test('Missing, blank, malformed and throwing Deepgram configurations isolate connections', async t => {
  for (const key of [undefined, '', '  ', 'bad\nkey', 'wrong']) {
    let attempts = 0;
    const s = await service(t, {
      env: { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: key },
      deepgramSocket: class { constructor() { attempts++; throw new Error('constructor'); } }
    });
    const ws = await open(s);
    const other = await open(s);
    ws.send(start, loud);
    if (key !== 'wrong') ws.send(stop);
    assert.equal((await ws.next()).code, key === 'wrong' ? 'asr_failed' : 'asr_not_configured');
    assert.equal(attempts, key === 'wrong' ? 1 : 0);
    other.send({ type: 'ping' });
    assert.equal((await other.next()).type, 'pong');
  }
});

for (const failure of ['missing metadata', 'wrong duration', 'missing final', 'deepgram timeout', 'bad frames']) {
  test('Deepgram ' + failure + ' with local upstream', async t => {
    const { server, Socket } = await deepgramServer(t);
    let calls = 0;
    const s = await service(t, {
      env: { ...deepgramEnv, DEEPGRAM_TIMEOUT_MS: 300 },
      deepgramSocket: Socket,
      fetchImpl: async (_, { body }) => {
        calls++;
        const wav = Buffer.from(await body.get('file').arrayBuffer());
        assert.deepEqual(wav, pcm16ToWav(Buffer.concat([loud, pcm])));
        return Response.json({ text: 'backup' });
      }
    });
    const ws = await open(s);
    const connection = once(server, 'connection');
    ws.send(start, loud);
    const [socket] = await connection;
    await once(socket, 'message');
    const closed = once(socket, 'close');
    socket.on('message', (_, binary) => {
      if (binary) return;
      socket.send('{');
      socket.send('null');
      socket.send('{"type":"Results","is_final":true}');
      socket.send(JSON.stringify({ type: 'Results', is_final: true, start: 0,
        duration: failure === 'missing final' ? 0.02 : 0.04,
        channel: { alternatives: [{ transcript: 'primary' }] } }));
      if (failure === 'missing metadata') socket.close(1000);
      else if (failure !== 'deepgram timeout') {
        socket.send(JSON.stringify({ type: 'Metadata', duration: failure === 'wrong duration' ? 1 : 0.04 }));
      }
    });
    ws.send(pcm, stop);
    const primary = failure === 'bad frames';
    assert.equal((await ws.next()).text, primary ? 'primary' : 'backup');
    await closed;
    assert.equal(calls, primary ? 0 : 1);
    assert.equal((await (await s.request('/journal')).json()).asrMinutes, 40 / 60000);
  });
}

test('Deepgram HTTP 401 during upgrade leaves Gateway responsive', async t => {
  const api = http.createServer();
  api.on('upgrade', (_, socket) => socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n'));
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => api.close());
  const s = await service(t, {
    env: { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'incorrect' },
    deepgramSocket: class extends WebSocket {
      constructor(_, options) { super('ws://127.0.0.1:' + api.address().port, options); }
    }
  });
  const ws = await open(s);
  ws.send(start, loud, stop);
  assert.equal((await ws.next()).code, 'asr_failed');
  ws.send({ type: 'ping' });
  assert.equal((await ws.next()).type, 'pong');
});

test('Abort closes a real pending translation HTTP request', { timeout: 5000 }, async t => {
  const api = http.createServer();
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => api.close());
  const s = await service(t, {
    env: { TRANSLATE_PROVIDER: 'libre', TRANSLATE_API_URL: 'http://127.0.0.1:' + api.address().port },
    fetchImpl: fetch, asr: () => 'xin chào'
  });
  const ws = await open(s);
  const pending = once(api, 'request');
  ws.send(start, loud, stop);
  assert.equal((await ws.next()).type, 'stt');
  const [request, response] = await pending;
  request.resume();
  const closed = once(response, 'close');
  ws.send({ type: 'abort' });
  assert.equal((await ws.next()).state, 'stop');
  await closed;
  assert.equal(response.writableEnded, false);
});

test('Silent turns skip Groq even on failed Deepgram startup', async t => {
  let requests = 0;
  const s = await service(t, {
    env: deepgramEnv, deepgramSocket: class { constructor() { throw new Error(); } },
    fetchImpl: async () => { requests++; }
  });
  const ws = await open(s);
  ws.send(start, pcm, Buffer.alloc(640, 1), stop);
  assert.equal((await ws.next()).text, '');
  assert.equal((await ws.next()).reason, 'empty_transcript');
  assert.equal(requests, 0);
});

test('Groq timeout closes the HTTP socket during a partial response, then accepts a new turn', { timeout: 5000 }, async t => {
  const api = http.createServer();
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => api.close());
  const s = await service(t, {
    env: { ASR_PROVIDER: 'groq', GROQ_API_KEY: 'fixture', ASR_TIMEOUT_MS: 400 },
    fetchImpl: (_, init) => fetch('http://127.0.0.1:' + api.address().port, init)
  });
  const ws = await open(s);
  const pending = once(api, 'request');
  ws.send({ ...start, turn_id: 'slow' }, loud, stop);
  const [req, res] = await pending;
  req.resume();
  const closed = once(res, 'close');
  res.write('{"text":"incomplete');
  assert.equal((await ws.next()).code, 'groq_timeout');
  await closed;
  assert.equal(res.writableEnded, false);
  api.once('request', (request, response) => {
    request.resume();
    response.end('{"text":"xin chào"}');
  });
  ws.send({ ...start, turn_id: 'fresh' }, loud, stop);
  const result = await ws.next();
  assert.equal(result.turn_id, 'fresh');
  assert.equal(result.text, 'xin chào');
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 40 / 60000);
});

test('admin journal compares combined minutes only against the global quota', async t => {
  const admin = token();
  const s = await service(t, {
    env: { JOURNAL_ACCESS_TOKEN: admin, ASR_MAX_MINUTES: '2', ASR_DEVICE_MAX_MINUTES: '1' }
  });
  const rows = ['board', 'other'].map(deviceId => JSON.stringify({
    id: deviceId, deviceId, timestamp: Date.now(), durationMs: 35000, executed: false, shadow: { executed: false }
  }));
  await fs.writeFile(s.file + '.asr.jsonl', rows.join('\n') + '\n');
  await s.restart();
  const data = await (await s.request('/journal', undefined, { Authorization: 'Bearer ' + admin })).json();
  assert.equal(data.asrMinutes, 70000 / 60000);
  assert.equal(data.asrQuotaMinutes, 2);
  assert.equal(data.asrQuotaExceeded, false);
});

test('device quota survives restart without a warming GET and blocks upstream', async t => {
  let calls = 0;
  const s = await service(t, {
    env: { ASR_DEVICE_MAX_MINUTES: '0.001', JOURNAL_MAX: '1' },
    asr: () => { calls++; return ''; }
  });
  const first = await open(s);
  first.send(start, loud, loud, loud, stop);
  assert.equal((await first.next()).type, 'stt');
  assert.equal((await first.next()).state, 'skipped');
  await s.restart();
  const second = await open(s);
  second.send(start, loud, stop);
  assert.equal((await second.next()).code, 'asr_quota_exceeded');
  assert.equal(calls, 1);
});

test('window quota blocks Deepgram before PCM leaves the gateway', async t => {
  let attempts = 0;
  const s = await service(t, {
    env: { ...deepgramEnv, ASR_MAX_MINUTES: '0.001', ASR_QUOTA_WINDOW_MS: '60000' },
    deepgramSocket: class { constructor() { attempts++; throw new Error('unexpected upstream'); } }
  });
  await s.request('/journal');
  const ws = await open(s);
  ws.send(start, loud, loud, loud, { type: 'abort' });
  assert.equal((await ws.next()).state, 'stop');
  assert.equal(attempts, 1);
  await s.request('/journal');
  ws.send(start, loud, stop);
  assert.equal((await ws.next()).code, 'asr_quota_exceeded');
  assert.equal(attempts, 1);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 80 / 60000);
});

test('a turn during a pending usage write waits for quota before sending the complete WAV', async t => {
  let calls = 0;
  const s = await service(t, {
    env: { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'fixture', ASR_MAX_MINUTES: '1' },
    deepgramSocket: class extends require('node:events').EventEmitter {
      constructor() { super(); this.readyState = WebSocket.CONNECTING; }
      terminate() {}
    },
    fetchImpl: async (url, init) => {
      calls++;
      assert.equal(new URL(url).origin, 'https://api.deepgram.com');
      assert.deepEqual(init.body.subarray(44), Buffer.concat([loud, loud]));
      return Response.json({ results: { channels: [{ alternatives: [{ transcript: 'xin chào' }] }] } });
    }
  });
  await s.request('/journal');
  const ws = await open(s);
  ws.send(start, loud, { type: 'abort' }, start, loud, loud, stop);
  assert.equal((await ws.next()).state, 'stop');
  assert.equal((await ws.next()).text, 'xin chào');
  assert.equal(calls, 1);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 60 / 60000);
});

test('window quota includes every recent archive row and expires independently of lifetime usage', async t => {
  let now = 100000;
  const s = await service(t, {
    env: { ASR_MAX_MINUTES: '16', ASR_QUOTA_WINDOW_MS: '1000', JOURNAL_MAX: '1' },
    now: () => now
  });
  const archive = s.file + '.asr.jsonl.archive';
  await fs.mkdir(archive);
  const row = { deviceId: 'board', timestamp: now, durationMs: 20, executed: false, shadow: { executed: false } };
  const lines = Array.from({ length: 50001 }, (_, id) => JSON.stringify({ ...row, id: String(id) }));
  await fs.writeFile(path.join(archive, '000000000001.jsonl'), lines.join('\n') + '\n');
  await s.restart();
  const list = async () => (await s.request('/journal')).json();
  assert.equal((await list()).asrQuotaExceeded, true);
  now += 1001;
  const after = await list();
  assert.equal(after.asrMinutes, 50001 * 20 / 60000);
  assert.equal(after.asrQuotaExceeded, false);
});

test('Streaming quota rejection records the received frame once before disconnect', async t => {
  let attempts = 0;
  const s = await service(t, {
    env: { ...deepgramEnv, TRANSLATE_RATE_LIMIT_MAX: 1 },
    deepgramSocket: class { constructor() { attempts++; throw new Error('unexpected'); } }
  });
  const ws = await open(s);
  assert.equal((await s.request('/translate', { text: 'xin chào', source: 'vi', target: 'ko' })).status, 200);
  ws.send({ ...start, turn_id: 'limited' }, loud);
  assert.equal((await ws.next()).status, 429);
  assert.equal(attempts, 0);
  await s.restart();
  const row = JSON.parse(await fs.readFile(s.file + '.asr.jsonl', 'utf8'));
  assert.equal(row.turnId, 'limited');
  assert.equal(row.durationMs, 20);
});

test('Groq HTTP 429 on local server is terminal and counted once', async t => {
  let calls = 0;
  const api = http.createServer((req, res) => {
    calls++;
    req.resume();
    res.writeHead(429).end();
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => api.close());
  const s = await service(t, {
    env: { ASR_PROVIDER: 'groq', GROQ_API_KEY: 'test' },
    fetchImpl: (_, init) => fetch('http://127.0.0.1:' + api.address().port, init)
  });
  const ws = await open(s);
  ws.send(start, loud, stop);
  assert.equal((await ws.next()).code, 'asr_failed');
  assert.equal(calls, 1);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 20 / 60000);
});

for (const stage of ['groq', 'translation', 'tts', 'turn']) {
  test(stage + ' timeout aborts upstream and ignores a late result', async t => {
    let signal, release;
    const delayed = args => {
      signal = args.signal;
      return new Promise(resolve => { release = resolve; });
    };
    const env = {
      groq: { ASR_PROVIDER: 'groq', GROQ_API_KEY: 'test', ASR_TIMEOUT_MS: 60 },
      translation: { TRANSLATE_PROVIDER: 'libre', TRANSLATE_API_URL: 'https://fixture.invalid', WS_TRANSLATE_MS: 60 },
      tts: { WS_TTS_MS: 60 },
      turn: { WS_TURN_DEADLINE_MS: 150 }
    }[stage];
    const s = await service(t, {
      env, asr: stage === 'groq' ? undefined : stage === 'turn' ? delayed : () => 'xin chào',
      tts: delayed, fetchImpl: (_, init) => delayed(init)
    });
    const ws = await open(s);
    ws.send({ ...start, turn_id: 'old' }, loud, stop);
    if (stage === 'translation' || stage === 'tts') assert.equal((await ws.next()).type, 'stt');
    if (stage === 'tts') assert.equal((await ws.next()).type, 'translation');
    const last = await ws.next();
    assert.equal(last.code || last.reason, stage + '_timeout');
    assert.equal(signal.aborted, true);
    ws.send({ ...start, turn_id: 'next' }, { type: 'ping' });
    assert.equal((await ws.next()).turn_id, 'next');
    release(stage === 'turn' ? 'late' : stage === 'tts' ? loud : Response.json({ text: 'late' }));
    await new Promise(resolve => setImmediate(resolve));
    ws.send({ type: 'abort', turn_id: 'old' }, { type: 'ping' });
    assert.equal((await ws.next()).code, 'stale_turn');
    assert.equal((await ws.next()).type, 'pong');
  });
}

test('Edge retries (Anti 3 attempts) and leaves translated text available on failure', async t => {
  let attempts = 0;
  const s = await service(t, {
    env: { TTS_PROVIDER: 'edge' }, asr: () => 'xin chào',
    edgeRender: async () => { attempts++; throw new Error('offline'); }
  });
  const ws = await open(s);
  ws.send(start, loud, stop);
  assert.equal((await ws.next()).type, 'stt');
  assert.equal((await ws.next()).translatedText, '안녕하세요');
  const last = await ws.next();
  assert.equal(last.state, 'skipped');
  assert.equal(last.reason, 'tts_failed');
  assert.equal(attempts, 3);
});

test('Shutdown drains recording, disconnected firmware and active ASR exactly once', async t => {
  let signal, ready;
  const entered = new Promise(resolve => { ready = resolve; });
  const s = await service(t, { asr: args => {
    signal = args.signal;
    ready();
    return new Promise(() => {});
  } });
  const ws = await open(s);
  const active = await open(s);
  const dropped = await open(s);
  dropped.send(start, loud);
  dropped.raw(frame(Buffer.from([3, 232]), 8));
  assert.equal((await dropped.next()).op, 8);
  ws.send(start, loud, loud, { type: 'ping' });
  assert.equal((await ws.next()).type, 'pong');
  active.send(start, loud, stop);
  await entered;
  await s.restart();
  assert.equal(signal.aborted, true);
  const rows = (await fs.readFile(s.file + '.asr.jsonl', 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row.durationMs).sort(), [20, 20, 40]);
  assert.equal(new Set(rows.map(row => row.turnId)).size, 3);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 80 / 60000);
});

test('ASR storage failure is visible in health and the active turn', async t => {
  const s = await service(t, { asr: () => 'xin chào' });
  await fs.mkdir(s.file + '.asr.jsonl');
  const ws = await open(s);
  ws.send(start, loud, stop);
  assert.equal((await ws.next()).code, 'journal_unavailable');
  const health = await (await s.request('/healthz')).json();
  assert.equal(health.journalStorageError, true);
  assert.equal(health.asrJournalFailures, 1);
});

test('Firmware v6 requires IDs and rejects stale controls without ending the active recording', async t => {
  const s = await service(t, { asr: () => '' });
  const ws = await open(s, { ...hello, version: 6 });
  ws.send(start, { ...start, turn_id: 'a' }, loud, stop, { type: 'abort' },
    { type: 'abort', turn_id: 'previous' }, { ...stop, turn_id: 'a', frame_count: 1 });
  for (const code of ['invalid_turn_id', 'stale_turn', 'stale_turn', 'stale_turn']) {
    assert.equal((await ws.next()).code, code);
  }
  assert.equal((await ws.next()).type, 'stt');
  assert.equal((await ws.next()).state, 'skipped');
  ws.send({ ...start, turn_id: 'b' }, loud, { ...stop, turn_id: 'a' }, { ...stop, turn_id: 'b' });
  assert.equal((await ws.next()).code, 'stale_turn');
  assert.equal((await ws.next()).code, 'frame_count_mismatch');
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 40 / 60000);
});

test('PTT accepts exactly max_frames and detects missing device audio', async t => {
  const s = await service(t, { env: { WS_MAX_AUDIO_SECONDS: 1 }, asr: () => '' });
  const ws = await s.connect();
  ws.send(hello);
  const ack = await ws.next();
  assert.equal(ack.max_frames, 50);
  assert.equal(ack.turn_timeout_ms, 25000); // Anti 25s margin under firmware 30s
  ws.send(start, ...Array(50).fill(loud), { ...stop, frame_count: 50 });
  assert.equal((await ws.next()).type, 'stt');
  assert.equal((await ws.next()).state, 'skipped');
  ws.send(start, loud, { ...stop, frame_count: 2 });
  assert.equal((await ws.next()).code, 'frame_count_mismatch');
});

test('Deepgram backoff replays PCM, KeepAlive, breaker and bufferedAmount cutoff', { timeout: 3000 }, async () => {
  const { createDeepgram } = require('../server/deepgram');
  const { EventEmitter } = require('node:events');
  const clients = [];
  const events = new EventEmitter();
  class Socket extends EventEmitter {
    constructor() {
      super();
      clients.push(this);
      this.readyState = WebSocket.OPEN;
      this.bufferedAmount = 0;
      setImmediate(() => this.emit('open'));
    }
    send(data) { events.emit('sent', data); }
    terminate() { this.closed = true; }
  }
  const dg = createDeepgram(Socket, 25);
  const stream = dg.open('test', 'vi', 1000);
  await once(clients[0], 'open');
  stream.send(loud);
  assert.deepEqual(await once(events, 'sent'), ['{"type":"KeepAlive"}']);
  for (let i = 0; i < 2; i++) {
    const before = Date.now();
    clients[i].emit('close');
    assert.deepEqual(await once(events, 'sent'), [loud]);
    assert.ok(Date.now() - before >= 90 * (i + 1));
  }
  clients[2].bufferedAmount = 131072;
  stream.send(loud);
  assert.ok(clients[2].closed);
  assert.equal(await stream.finish(new AbortController().signal), null);
  assert.throws(() => dg.open('test', 'ko', 1000), /unavailable/);
});

test('GET and POST journal require credentials, enforce device scope and validate JSON', async t => {
  const admin = token();
  const s = await service(t, { env: { JOURNAL_ACCESS_TOKEN: admin } });
  for (const body of [undefined, { text: setup }]) {
    assert.equal((await s.request('/journal', body, { Authorization: '' })).status, 401);
  }
  assert.equal((await s.request('/journal?limit=-1')).status, 400);
  assert.equal((await s.request('/journal', { text: setup }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await s.request('/journal', { text: ' ' })).status, 400);
  assert.equal((await s.request('/journal', { text: setup, deviceId: 'other' })).status, 400);
  const root = { Authorization: 'Bearer ' + admin };
  assert.equal((await s.request('/journal', { text: setup, deviceId: 'other' }, root)).status, 200);
  assert.equal((await (await s.request('/journal')).json()).count, 0);
  assert.equal((await (await s.request('/journal', undefined, root)).json()).count, 1);
  assert.equal((await s.connect(root)).status, 401);
});

test('Concurrent journal writes rotate JSONL without loss and recover the hot window after restart', async t => {
  const s = await service(t, { env: { JOURNAL_MAX: 2 } });
  const ids = await Promise.all(Array.from({ length: 7 }, async (_, i) => {
    const res = await s.request('/journal', { text: setup + ' #' + i });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.executed, false);
    return json.entry.id;
  }));
  const dir = s.file + '.archive';
  const files = (await fs.readdir(dir)).sort().map(name => path.join(dir, name));
  assert.equal(files.length, 3);
  const rows = [];
  for (const file of [...files, s.file]) {
    for (const line of (await fs.readFile(file, 'utf8')).trim().split('\n')) rows.push(JSON.parse(line).id);
  }
  assert.equal(rows.length, ids.length);
  assert.deepEqual(new Set(rows), new Set(ids));
  await s.restart();
  const newest = await (await s.request('/journal')).json();
  assert.deepEqual(newest.entries.map(e => e.id), rows.slice(-2).reverse());
  assert.equal((await (await s.request('/journal?limit=1')).json()).count, 1);
});

test('Archive failure is visible, keeps the previous record and permits safe retry', async t => {
  const s = await service(t, { env: { JOURNAL_MAX: 1 } });
  const entry = (await (await s.request('/journal', { text: setup })).json()).entry;
  const dir = s.file + '.archive';
  const before = await fs.readFile(s.file);
  await fs.writeFile(dir, 'blocked');
  assert.equal((await s.request('/journal', { text: setup })).status, 503);
  assert.equal((await (await s.request('/healthz')).json()).journalStorageError, true);
  assert.deepEqual(await fs.readFile(s.file), before);
  await fs.unlink(dir);
  assert.equal((await (await s.request('/journal')).json()).entries[0].id, entry.id);
  assert.equal((await s.request('/journal', { text: setup })).status, 200);
  assert.equal((await fs.readdir(dir)).length, 1);
});

test('A slow auto journal does not block the reverse PTT turn after skipped TTS', async t => {
  let release;
  const decision = new Promise(resolve => { release = resolve; });
  const s = await service(t, { asr: ({ lang }) => lang === 'vi' ? setup : '안녕하세요',
    nnShadow: () => decision });
  const ws = await open(s);
  ws.send(start, pcm, stop);
  for (const kind of ['stt', 'translation', 'tts']) assert.equal((await ws.next()).type, kind);
  ws.send({ ...start, source: 'ko', target: 'vi' }, pcm, stop);
  assert.equal((await ws.next()).locale, 'ko-KR');
  const translated = await ws.next();
  assert.equal(translated.target, 'vi');
  assert.equal(translated.matched, true);
  assert.equal((await ws.next()).state, 'skipped');
  release({ score: 0.4, verdict: 'caution' });
  assert.equal((await ws.next()).type, 'journal');
  assert.equal((await ws.next()).executed, false);
});

test('WS audio and HTTP translation share the same v5 IP rate limit', async t => {
  const s = await service(t, { env: { TRANSLATE_RATE_LIMIT_MAX: 1 }, asr: () => 'xin chào' });
  const ws = await open(s);
  assert.equal((await s.request('/translate', { text: 'xin chào', source: 'vi', target: 'ko' })).status, 200);
  ws.send(start, pcm, stop);
  assert.equal((await ws.next()).status, 429);
});

test('Corrupt existing JSONL fails closed and is never overwritten', async t => {
  const s = await service(t);
  await fs.writeFile(s.file, '{"incomplete":');
  assert.equal((await s.request('/journal', { text: setup })).status, 503);
  assert.equal((await s.request('/journal')).status, 503);
  assert.equal(await fs.readFile(s.file, 'utf8'), '{"incomplete":');
});

test('Heartbeat ping and per-session turn limit (ghep noi bo + Grok)', async t => {
  const { connect } = await service(t, { env: { WS_HEARTBEAT_MS: '60', WS_MAX_TURNS_PER_SESSION: '1' } });
  const ws = await connect();
  ws.send(hello);
  assert.equal((await ws.next()).type, 'hello');
  const ping = await ws.next();
  assert.equal(ping.op, 9);
  ws.send(start, pcm, stop);
  let msg = await ws.next();
  while (msg.op === 9) msg = await ws.next();
  assert.equal(msg.code, 'asr_not_configured');
  ws.send(start, pcm, stop);
  msg = await ws.next();
  while (msg.op === 9) msg = await ws.next();
  assert.equal(msg.code, 'session_turn_limit');
});

test('production requires TLS from a configured proxy and distinct ID-bound credentials', async t => {
  const secure = { 'X-Forwarded-Proto': 'https' };
  const prod = await service(t, { env: { NODE_ENV: 'production' } });
  assert.equal((await prod.connect(secure)).status, 403);
  const onlyHops = await service(t, { env: { NODE_ENV: 'production', TRUST_PROXY_HOPS: '1' } });
  assert.equal((await onlyHops.connect(secure)).status, 403);
  const proxy = await service(t, { env: {
    NODE_ENV: 'production', TRUST_PROXY_HOPS: '1', WS_TRUST_TLS_PROXY: '1'
  } });
  assert.equal((await proxy.connect({ 'X-Forwarded-Proto': 'http, https' })).status, 403);
  assert.equal((await proxy.connect()).status, 403);
  assert.equal((await proxy.connect({ ...secure, 'X-Device-Id': 'different' })).status, 401);
  const ws = await proxy.connect(secure);
  assert.equal(ws.status, 101);
  ws.raw(frame(Buffer.alloc(0), 8));
  await ws.next();
  const shared = token();
  for (const env of [{ DEVICE_TOKENS: '*:' + shared },
    { DEVICE_TOKENS: 'board:' + shared, TRANSLATE_ACCESS_TOKEN: shared },
    { DEVICE_TOKENS: 'board:' + shared, PROVISION_ACCESS_TOKEN: shared },
    { DEVICE_TOKENS: 'board:' + shared, JOURNAL_ACCESS_TOKEN: shared },
    { DEVICE_TOKENS: 'board:' + shared + ',board:' + token() },
    { DEVICE_TOKENS: 'board:' + shared + ',other:' + shared }]) {
    const bad = await service(t, { env });
    assert.equal((await bad.connect({ Authorization: 'Bearer ' + shared })).status, 503);
  }
});

test('WS rejects oversized 64-bit declaration without waiting for payload', async t => {
  const s = await service(t, { env: { WS_MAX_FRAME_BYTES: '1000000000' } });
  const ws = await s.connect();
  ws.raw(Buffer.from([0x82, 0xff, 0, 0, 0, 0, 0, 1, 0, 1]));
  const close = await ws.next();
  assert.equal(close.op, 8);
  assert.equal(close.payload.readUInt16BE(), 1009);
});

test('direct WS is opt-in on loopback and shared device credentials cannot authorize API calls', async t => {
  const local = await service(t, { env: { WS_ALLOW_LOOPBACK: undefined } });
  assert.equal((await local.connect()).status, 403);
  const shared = token();
  const s = await service(t, { env: {
    DEVICE_TOKENS: 'board:' + shared,
    TRANSLATE_ACCESS_TOKEN: shared, PROVISION_ACCESS_TOKEN: shared, JOURNAL_ACCESS_TOKEN: shared
  } });
  const headers = { Authorization: 'Bearer ' + shared };
  assert.equal((await s.request('/translate', { text: 'hello', source: 'en', target: 'vi' }, headers)).status, 401);
  assert.equal((await s.request('/api/provision/claim', {}, headers)).status, 401);
  assert.equal((await s.connect(headers)).status, 503);
  assert.equal((await s.request('/journal', null, headers)).status, 503);
  const separate = token();
  const mixed = await service(t, { env: {
    DEVICE_TOKENS: 'board:' + shared, PROVISION_ACCESS_TOKEN: separate, TRANSLATE_ACCESS_TOKEN: shared
  } });
  assert.equal((await mixed.request('/api/device/detect', {}, headers)).status, 401);
  assert.equal((await mixed.request('/api/device/detect', {}, { Authorization: 'Bearer ' + separate })).status, 200);
});

test('fragmented text cannot exceed 16 KiB even when the WS session allows 64 KiB', async t => {
  const s = await service(t, { env: { WS_MAX_FRAME_BYTES: '65536' } });
  const ws = await s.connect();
  const exact = Buffer.from(JSON.stringify(hello).padEnd(16384));
  ws.raw(frame(exact, 1));
  assert.equal((await ws.next()).type, 'hello');
  ws.raw(Buffer.concat([frame(exact, 1, false), frame(Buffer.from('p'), 9), Buffer.from([128, 129])]));
  assert.equal((await ws.next()).op, 10);
  assert.equal((await ws.next()).payload.readUInt16BE(), 1009);
});

test('no-PCM timeout releases the turn; silent PCM keeps a healthy stream alive', async t => {
  const s = await service(t, { env: { WS_PCM_IDLE_MS: '90' }, asr: () => '' });
  const ws = await open(s, { ...hello, version: 6 });
  ws.send({ ...start, turn_id: 'idle' }, pcm);
  const timeout = await ws.next();
  assert.equal(timeout.code, 'pcm_idle_timeout');
  assert.equal(timeout.turn_id, 'idle');
  ws.send({ ...start, turn_id: 'healthy' });
  for (let i = 0; i < 6; i++) {
    ws.send(pcm); // valid PCM of zeros, not transport inactivity
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  ws.send({ ...stop, turn_id: 'healthy', frame_count: 6 });
  assert.equal((await ws.next()).type, 'stt');
  assert.equal((await ws.next()).state, 'skipped');
});

test('retransmitted control messages cannot process or bill an explicit turn twice', async t => {
  let calls = 0;
  const s = await service(t, { asr: () => { calls++; return 'xin chào'; } });
  const ws = await open(s, { ...hello, version: 6 });
  const begin = { ...start, turn_id: 'once' };
  const end = { ...stop, turn_id: 'once', frame_count: 1 };
  ws.send(begin, loud, end);
  assert.equal((await ws.next()).type, 'stt');
  assert.equal((await ws.next()).type, 'translation');
  assert.equal((await ws.next()).state, 'skipped');
  ws.send(begin, end);
  assert.equal((await ws.next()).code, 'duplicate_turn');
  assert.equal((await ws.next()).code, 'stale_turn');
  assert.equal(calls, 1);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 20 / 60000);
});

test('v6 opt-in sends only canonical cumulative PCM receipts after 100 complete frames', async t => {
  const s = await service(t, { asr: () => '' });
  const ws = await open(s, { ...hello, version: 6, boot_id: 'a'.repeat(32), pcm_ack: 1 });
  const block = Array.from({ length: 100 }, () => Buffer.alloc(640, 1));
  ws.send({ ...start, turn_id: '1' }, ...block);
  assert.deepEqual(await ws.next(), { type: 'pcm_ack', turn_id: '1', seq: 100, crc32: 317463044 });
  ws.send(...block, { ...stop, turn_id: '1', frame_count: 200 });
  assert.deepEqual(await ws.next(), { type: 'pcm_ack', turn_id: '1', seq: 200, crc32: 162868093 });
  assert.equal((await ws.next()).type, 'stt');
  assert.equal((await ws.next()).state, 'skipped');
});

test('v6 duplicate PCM is never submitted twice, including collisions and concurrent retries', async t => {
  let calls = 0;
  const s = await service(t, { asr: () => { ++calls; return ''; } });
  const options = { ...hello, version: 6, boot_id: 'a'.repeat(32) };
  const one = await open(s, options);
  const two = await open(s, options);
  const begin = { ...start, turn_id: '1' };
  const end = { ...stop, turn_id: '1', frame_count: 1 };
  one.send(begin, loud, { type: 'ping' });
  assert.equal((await one.next()).type, 'pong');
  two.send(begin, loud, end);
  assert.equal((await two.next()).code, 'turn_in_progress');
  one.send(end);
  assert.equal((await one.next()).type, 'stt');
  assert.equal((await one.next()).state, 'skipped');
  const receipt = await one.next();
  assert.equal(receipt.op, 9);
  assert.equal(receipt.payload.length, 16);
  one.raw(frame(receipt.payload, 10));
  one.send({ type: 'ping' });
  assert.equal((await one.next()).type, 'pong');
  const three = await open(s, options);
  three.send(begin, loud, end);
  assert.equal((await three.next()).code, 'duplicate_turn');
  two.send(begin, pcm, end);
  assert.equal((await two.next()).code, 'turn_conflict');
  two.send(begin, pcm, { ...end, frame_count: 2 });
  assert.equal((await two.next()).code, 'frame_count_mismatch');
  assert.equal(calls, 1);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 20 / 60000);
  const reboot = await open(s, { ...options, boot_id: 'b'.repeat(32) });
  reboot.send(begin, loud, end);
  assert.equal((await reboot.next()).type, 'stt');
  assert.equal((await reboot.next()).state, 'skipped');
  assert.equal(calls, 2);
});

test('duplicate v6 start and stop in one TCP write have only one terminal response', async t => {
  let calls = 0;
  const s = await service(t, { asr: () => { calls++; return ''; } });
  const ws = await open(s, { ...hello, version: 6 });
  const begin = { ...start, turn_id: 0, source: 'vi', target: 'ko',
    audio_params: { format: 'pcm16', channels: 1, sample_rate: 16000, frame_duration: 20 } };
  const end = { ...stop, turn_id: '0', frame_count: 1 };
  ws.send(begin, begin, loud, end, end);
  assert.equal((await ws.next()).type, 'stt');
  assert.equal((await ws.next()).state, 'skipped');
  ws.send({ type: 'ping' });
  assert.equal((await ws.next()).type, 'pong');
  assert.equal(calls, 1);
});

test('silent Deepgram yields a complete WAV within the shorter ASR stage, one downstream turn', async t => {
  const { Socket } = await deepgramServer(t);
  let calls = 0;
  const s = await service(t, {
    env: { ...deepgramEnv, ASR_TIMEOUT_MS: 650, DEEPGRAM_TIMEOUT_MS: 2000 },
    deepgramSocket: Socket,
    fetchImpl: async (_, { body }) => {
      calls++;
      const wav = Buffer.from(await body.get('file').arrayBuffer());
      assert.deepEqual(wav, pcm16ToWav(Buffer.concat([loud, pcm])));
      return Response.json({ text: 'xin chào' });
    }
  });
  const ws = await open(s);
  ws.send(start, loud, pcm, stop);
  assert.equal((await ws.next()).text, 'xin chào');
  assert.equal((await ws.next()).type, 'translation');
  assert.equal((await ws.next()).state, 'skipped');
  assert.equal(calls, 1);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 40 / 60000);
});

test('unconfirmed reply is sent once on a replacement socket; no second ASR, TTS or usage row', async t => {
  let recognition = 0, synthesis = 0;
  const s = await service(t, {
    asr: () => { recognition++; return 'xin chào'; },
    tts: () => { synthesis++; return Buffer.concat([loud, pcm]); }
  });
  const options = { ...hello, version: 6, boot_id: 'b'.repeat(32) };
  const begin = { ...start, turn_id: 'once' };
  const end = { ...stop, turn_id: 'once', frame_count: 1 };
  const receive = async ws => {
    const stt = await ws.next();
    assert.equal(stt.type, 'stt');
    for (const type of ['translation', 'tts']) {
      const msg = await ws.next();
      assert.equal(msg.type, type);
      assert.equal(msg.session_id, stt.session_id);
    }
    assert.deepEqual(await ws.next(), loud);
    assert.deepEqual(await ws.next(), pcm);
    assert.equal((await ws.next()).state, 'stop');
    return stt.session_id;
  };
  const one = await open(s, options);
  one.send(begin, loud, end);
  const firstId = await receive(one);
  const ping = await one.next();
  assert.equal(ping.op, 9);
  one.raw(frame(Buffer.alloc(0), 10)); // heartbeat pong cannot acknowledge delivery
  const two = await open(s, options);
  two.send(begin, loud, end);
  assert.equal((await two.next()).code, 'turn_in_progress');
  one.disconnect();
  const three = await open(s, options);
  three.send(begin, loud, end);
  assert.notEqual(await receive(three), firstId);
  const four = await open(s, options);
  four.send(begin, loud, end);
  assert.equal((await four.next()).code, 'duplicate_turn');
  assert.deepEqual([recognition, synthesis], [1, 1]);
  assert.equal((await (await s.request('/journal')).json()).asrMinutes, 20 / 60000);
});

test('legacy v6 sequence can restart after reconnect, while an aborted ID cannot restart on its socket', async t => {
  const s = await service(t, { asr: () => '' });
  const opts = { ...hello, version: 6 };
  const begin = { ...start, turn_id: '1' };
  const one = await open(s, opts);
  one.send(begin, { type: 'abort', turn_id: '1' }, begin);
  assert.equal((await one.next()).state, 'stop');
  assert.equal((await one.next()).code, 'duplicate_turn');
  one.disconnect();
  const two = await open(s, opts);
  two.send(begin, pcm, { ...stop, turn_id: '1', frame_count: 1 });
  assert.equal((await two.next()).type, 'stt');
  assert.equal((await two.next()).state, 'skipped');
});

test('real 15s PCM idle deadline ignores control pings; zero PCM and local mock ASR survive', { timeout: 24000 }, async t => {
  const { server, Socket } = await deepgramServer(t);
  const writes = [];
  server.on('connection', client => {
    const stats = { frames: 0, keepAlive: 0 };
    writes.push(stats);
    client.on('message', (data, binary) => {
      if (binary) { stats.frames++; return; }
      if (JSON.parse(data).type === 'KeepAlive') { stats.keepAlive++; return; }
      client.send(JSON.stringify({ type: 'Metadata', duration: stats.frames * 0.02 }));
    });
  });
  const svc = await service(t, {
    env: { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'local-fixture' }, deepgramSocket: Socket
  });
  const idle = await open(svc, { ...hello, version: 6 });
  const silent = await open(svc, { ...hello, version: 6 });
  const since = performance.now();
  idle.send({ ...start, turn_id: 'idle' }, pcm);
  silent.send({ ...start, turn_id: 'zeros' }, pcm);
  for (let i = 0; i < 6; i++) {
    await new Promise(resolve => setTimeout(resolve, 2100));
    idle.send({ type: 'ping' });
    silent.send(...Array(100).fill(pcm), { type: 'ping' });
    assert.equal((await idle.next()).turn_id, 'idle');
    assert.equal((await silent.next()).turn_id, 'zeros');
  }
  const error = await idle.next();
  const elapsed = performance.now() - since;
  assert.equal(error.code, 'pcm_idle_timeout');
  assert.ok(elapsed >= 14950 && elapsed < 17500, String(elapsed));
  idle.send({ type: 'ping' });
  assert.equal((await idle.next()).type, 'pong');
  silent.send({ ...stop, turn_id: 'zeros', frame_count: 601 });
  assert.equal((await silent.next()).text, '');
  assert.equal((await silent.next()).reason, 'empty_transcript');
  assert.equal(writes.length, 2);
  assert.ok(writes.find(x => x.frames === 1).keepAlive >= 3);
  assert.ok(writes.some(x => x.frames === 601));
  t.diagnostic('PCM idle elapsed: ' + Math.round(elapsed) + ' ms');
});

test('v6 boot identity is validated and cannot be downgraded after hello', async t => {
  const s = await service(t, { asr: () => '' });
  const ws = await s.connect();
  const valid = { ...hello, version: 6, boot_id: 'e'.repeat(32), pcm_ack: 1 };
  ws.send({ ...valid, boot_id: 'bad' }, { ...valid, version: 5 }, valid);
  assert.equal((await ws.next()).code, 'invalid_boot_id');
  assert.equal((await ws.next()).code, 'invalid_boot_id');
  assert.equal((await ws.next()).pcm_ack, 1);
  ws.send({ ...hello, version: 6 }, { ...valid, boot_id: 'f'.repeat(32) });
  assert.equal((await ws.next()).code, 'session_mismatch');
  assert.equal((await ws.next()).code, 'session_mismatch');
  ws.send({ ...start, turn_id: Number.MAX_SAFE_INTEGER + 1 });
  assert.equal((await ws.next()).code, 'invalid_turn_id');
});

for (const [scenario, segments, duration, expected, reason] of [
  ['contained revisions', [['xin', 0, 0.4], ['chào', 0.4, 0.6], ['xin chào', 0, 1]], 1, 'xin chào'],
  ['late subset and genuine repetition', [
    ['chào', 0.7, 0.3], ['xin chào', 0, 0.7], ['chào', 0.3, 0.4]
  ], 1, 'xin chào chào'],
  ['partial overlap', [['xin', 0, 0.6], ['chào', 0.4, 0.6]], 1, 'backup', 'ambiguous_final'],
  ['conflicting same range', [['xin', 0, 1], ['chào', 0, 1]], 1, 'backup', 'ambiguous_final'],
  ['980 ms speech and 20 ms silence', [['xin chào', 0, 0.98]], 1, 'xin chào'],
  ['timed silence after speech', [['xin chào', 0, 0.8], ['', 0.8, 0.2]], 1, 'xin chào'],
  ['adjacent decimal ranges', [['xin', 0.1, 0.2], ['chào', 0.3, 0.7]], 1, 'xin chào'],
  ['mixed timing', [['xin', 0, 0.4], ['chào']], 1, 'xin chào'],
  ['short metadata even with untimed text', [['xin', 0, 0.4], ['chào']], 0.98, 'backup', 'duration_short']
]) {
  for (const groq of reason ? [true] : [false, true]) {
    test('ASR finals: ' + scenario + (groq ? ' with Groq' : ' without Groq'), async t => {
      const { server, Socket } = await deepgramServer(t);
      const blocks = [...Array(49).fill(loud), pcm];
      const audio = Buffer.concat(blocks);
      let calls = 0;
      server.on('connection', socket => {
        socket.on('message', (data, binary) => {
          if (binary || JSON.parse(data).type !== 'CloseStream') return;
          for (const [transcript, start, duration] of segments) {
            socket.send(JSON.stringify({ type: 'Results', is_final: true, start, duration,
              channel: { alternatives: [{ transcript }] } }));
          }
          socket.send(JSON.stringify({ type: 'Metadata', duration }));
        });
      });
      const speech = createSpeech({
        env: { ...deepgramEnv, GROQ_API_KEY: groq ? 'backup' : undefined },
        deepgramSocket: Socket,
        fetchImpl: async (_, { body }) => {
          calls++;
          assert.deepEqual(Buffer.from(await body.get('file').arrayBuffer()), pcm16ToWav(audio));
          return Response.json({ text: 'backup' });
        }
      });
      const stream = speech.startStream('vi');
      blocks.forEach(stream.send);
      const text = await speech.recognize(audio, 'vi', new AbortController().signal, stream);
      assert.equal(text, expected);
      assert.equal(stream.reason(), reason ?? null);
      assert.equal(calls, reason ? 1 : 0);
    });
  }
}

test('v6 turn 101 renews once on the same socket, without repeating work or forgetting old IDs', async t => {
  let now = Date.now(), calls = 0;
  const s = await service(t, {
    env: { TRANSLATE_RATE_LIMIT_MAX: '150' },
    now: () => now, asr: () => { calls++; return ''; }
  });
  const options = { ...hello, version: 6, boot_id: 'c'.repeat(32), pcm_ack: 1 };
  const ws = await open(s, options);
  const sessions = [];
  for (let i = 1; i <= 102; ++i) {
    now += 10000; // Realistic pacing for rate limits. Turn 1 expires from the replay cache.
    const turn_id = String(i);
    const begin = { ...start, turn_id };
    const end = { ...stop, turn_id, frame_count: 1 };
    if (i === 101) ws.send(begin, begin, loud, end, end);
    else ws.send(begin, loud, end);
    const stt = await ws.next();
    assert.equal(stt.type, 'stt', 'turn ' + i + ': ' + stt.code);
    assert.equal(stt.turn_id, turn_id);
    const terminal = await ws.next();
    assert.equal(terminal.state, 'skipped');
    assert.equal(terminal.session_id, stt.session_id);
    sessions.push(stt.session_id);
    const ping = await ws.next();
    assert.equal(ping.op, 9);
    ws.raw(frame(ping.payload, 10));
  }
  assert.equal(new Set(sessions.slice(0, 100)).size, 1);
  assert.notEqual(sessions[99], sessions[100]);
  assert.equal(sessions[100], sessions[101]);
  for (const turn_id of ['1', '100', '101']) {
    ws.send({ ...start, turn_id });
    assert.equal((await ws.next()).code, 'duplicate_turn');
  }
  const other = await open(s, options);
  other.send({ ...start, turn_id: '101' }, loud, { ...stop, turn_id: '101', frame_count: 1 });
  assert.equal((await other.next()).code, 'duplicate_turn');
  assert.equal(calls, 102);
  const usage = (await (await s.request('/journal')).json()).asrMinutes;
  assert.ok(Math.abs(usage - 102 * 20 / 60000) < 1e-10);
});

test('v6 renews before streaming PCM and keeps the IP quota across sessions', async t => {
  const { server, Socket } = await deepgramServer(t);
  let streams = 0, frames = 0;
  server.on('connection', socket => {
    streams++;
    socket.on('message', (data, binary) => {
      if (binary) { frames++; return; }
      if (JSON.parse(data).type !== 'CloseStream') return;
      socket.send(JSON.stringify({ type: 'Results', is_final: true, start: 0, duration: 0.02,
        channel: { alternatives: [{ transcript: 'xin chào' }] } }));
      socket.send(JSON.stringify({ type: 'Metadata', duration: 0.02 }));
    });
  });
  const s = await service(t, {
    env: { ...deepgramEnv, WS_MAX_TURNS_PER_SESSION: '1', TRANSLATE_RATE_LIMIT_MAX: '2' },
    deepgramSocket: Socket
  });
  const ws = await open(s, { ...hello, version: 6, boot_id: 'd'.repeat(32) });
  let lastSession;
  for (const turn_id of ['1', '2']) {
    ws.send({ ...start, turn_id }, loud, { ...stop, turn_id, frame_count: 1 });
    const stt = await ws.next();
    assert.equal(stt.type, 'stt');
    assert.notEqual(stt.session_id, lastSession);
    lastSession = stt.session_id;
    assert.equal((await ws.next()).type, 'translation');
    assert.equal((await ws.next()).state, 'skipped');
    const ping = await ws.next();
    assert.equal(ping.op, 9);
    ws.raw(frame(ping.payload, 10));
  }
  ws.send({ ...start, turn_id: '3' }, loud);
  assert.equal((await ws.next()).code, 'rate_limited');
  assert.deepEqual([streams, frames], [2, 2]);
});

test('v6 advertises at most 3000 frames independently of the processing deadline', async t => {
  for (const [seconds, deadline] of [[60, 25000], [61, 50]]) {
    const s = await service(t, { env: { WS_MAX_AUDIO_SECONDS: seconds, WS_TURN_TIMEOUT_MS: deadline } });
    const ws = await s.connect();
    ws.send({ ...hello, version: 6 });
    const ack = await ws.next();
    assert.equal(ack.type, 'hello');
    assert.equal(ack.max_frames, 3000);
    assert.equal(ack.turn_timeout_ms, deadline);
    ws.disconnect();
  }
});

test('v6 renews a full start-ID set after aborts and retains both numeric and opaque tombstones', async t => {
  let calls = 0;
  const s = await service(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '1' }, asr: () => { calls++; return ''; }
  });
  const ws = await open(s, { ...hello, version: 6 });
  for (const turn_id of ['opaque', '1']) {
    ws.send({ ...start, turn_id }, { type: 'abort', turn_id });
    assert.equal((await ws.next()).state, 'stop');
  }
  for (const turn_id of ['2', '3', '4']) {
    ws.send({ ...start, turn_id }, loud, { ...stop, turn_id, frame_count: 1 });
    assert.equal((await ws.next()).type, 'stt');
    assert.equal((await ws.next()).state, 'skipped');
  }
  for (const turn_id of ['opaque', '1', '2', '3', '4']) {
    ws.send({ ...start, turn_id });
    assert.equal((await ws.next()).code, 'duplicate_turn');
  }
  assert.equal(calls, 3);
});

test('v6 session renews transparently at turns 101 and 201, preserving duplicate blocks, context, and limits', async t => {
  const s = await service(t, {
    env: {
      WS_MAX_TURNS_PER_SESSION: '100',
      TRANSLATE_RATE_LIMIT_MAX: '500',
      TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '2000',
      WS_RATE_LIMIT_PER_MINUTE: '2000'
    },
    asr: () => 'xin chào'
  });
  const ws = await open(s, { ...hello, version: 6 });
  const sessions = new Set();
  for (let i = 1; i <= 205; i++) {
    const id = String(i);
    ws.send({ ...start, turn_id: id }, loud, { ...stop, turn_id: id, frame_count: 1 });
    const stt = await ws.next();
    assert.equal(stt.type, 'stt', `turn ${i} should succeed`);
    assert.equal(stt.turn_id, id);
    assert.equal(stt.source, 'vi');
    if (i <= 100) sessions.add(stt.session_id);
    if (i === 100) assert.equal(sessions.size, 1);
    if (i === 101) {
      assert.equal(sessions.has(stt.session_id), false, 'turn 101 must rotate session_id');
      sessions.add(stt.session_id);
    }
    if (i === 200) assert.equal(sessions.size, 2);
    if (i === 201) {
      assert.equal(sessions.has(stt.session_id), false, 'turn 201 must rotate session_id again');
      sessions.add(stt.session_id);
    }
    assert.equal((await ws.next()).type, 'translation');
    assert.equal((await ws.next()).type, 'tts');
  }
  assert.equal(sessions.size, 3);
  // Prior numeric IDs across renewed boundaries remain blocked.
  for (const oldId of ['1', '99', '100', '101', '200']) {
    ws.send({ ...start, turn_id: oldId });
    assert.equal((await ws.next()).code, 'duplicate_turn');
  }
});

test('v6 session renewal preserves rate limits, handles renewal failure safely, and bounds non-numeric turn IDs', async t => {
  // 1. Renewal failure returns 503 session_renew_failed without dropping session or allowing duplicate IDs.
  let seq = 0;
  let failRenew = false;
  const s = await service(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '2', TRANSLATE_RATE_LIMIT_MAX: '10', WS_RATE_LIMIT_PER_MINUTE: '100' },
    asr: () => 'xin chào',
    newSessionId: () => {
      if (failRenew) throw new Error('uuid_boom');
      return `sess-${++seq}`;
    }
  });
  const ws = await open(s, { ...hello, version: 6 });
  for (const id of ['1', '2']) {
    ws.send({ ...start, turn_id: id }, loud, { ...stop, turn_id: id, frame_count: 1 });
    assert.equal((await ws.next()).session_id, 'sess-1');
    assert.equal((await ws.next()).type, 'translation');
    assert.equal((await ws.next()).type, 'tts');
  }
  failRenew = true;
  ws.send({ ...start, turn_id: '3' });
  const failMsg = await ws.next();
  assert.equal(failMsg.code, 'session_renew_failed');
  assert.equal(failMsg.status, 503);
  assert.equal(failMsg.session_id, 'sess-1');
  // Duplicate check stays intact even after failed renewal.
  ws.send({ ...start, turn_id: '2' });
  assert.equal((await ws.next()).code, 'duplicate_turn');
  // Retry turn 3 once renewal recovers.
  failRenew = false;
  ws.send({ ...start, turn_id: '3' }, loud, { ...stop, turn_id: '3', frame_count: 1 });
  assert.equal((await ws.next()).session_id, 'sess-2');
  assert.equal((await ws.next()).type, 'translation');
  assert.equal((await ws.next()).type, 'tts');

  // 2. Non-numeric IDs are retained across renewals and bounded at maxTurns * 2.
  const ws2 = await open(s, { ...hello, version: 6 });
  for (const id of ['a1', 'a2', 'a3', 'a4']) {
    ws2.send({ ...start, turn_id: id }, loud, { ...stop, turn_id: id, frame_count: 1 });
    assert.equal((await ws2.next()).type, 'stt');
    assert.equal((await ws2.next()).type, 'translation');
    assert.equal((await ws2.next()).type, 'tts');
  }
  ws2.send({ ...start, turn_id: 'a5' });
  assert.equal((await ws2.next()).code, 'session_turn_limit');
});

test('v6 renewal does not reset IP translation rate limit', async t => {
  const s = await service(t, {
    env: { WS_MAX_TURNS_PER_SESSION: '1', TRANSLATE_RATE_LIMIT_MAX: '1', WS_RATE_LIMIT_PER_MINUTE: '50' },
    asr: () => 'xin chào'
  });
  const ws = await open(s, { ...hello, version: 6 });
  ws.send({ ...start, turn_id: '1' }, loud, { ...stop, turn_id: '1', frame_count: 1 });
  assert.equal((await ws.next()).type, 'stt');
  assert.equal((await ws.next()).type, 'translation');
  assert.equal((await ws.next()).type, 'tts');
  ws.send({ ...start, turn_id: '2' }, loud, { ...stop, turn_id: '2', frame_count: 1 });
  const rateErr = await ws.next();
  assert.equal(rateErr.code, 'rate_limited');
  assert.equal(rateErr.status, 429);
});

test('gateway and firmware limits align to server/limits.js defaults and 60s/3000-frame ceiling', async t => {
  const limits = require('../server/limits');
  const envExample = await fs.readFile(path.join(__dirname, '..', '.env.example'), 'utf8');
  assert.match(envExample, new RegExp(`^WS_MAX_AUDIO_SECONDS=${limits.DEFAULT_MAX_AUDIO_SECONDS}$`, 'm'));
  assert.match(envExample, new RegExp(`^WS_TURN_TIMEOUT_MS=${limits.DEFAULT_TURN_TIMEOUT_MS}$`, 'm'));
  assert.match(envExample, new RegExp(`^WS_TURN_DEADLINE_MS=${limits.DEFAULT_TURN_TIMEOUT_MS}$`, 'm'));
  assert.match(envExample, new RegExp(`^WS_MAX_TURNS_PER_SESSION=${limits.DEFAULT_MAX_TURNS_PER_SESSION}$`, 'm'));

  const defSvc = await service(t, { env: {} });
  const defWs = await defSvc.connect();
  defWs.send({ ...hello, version: 6 });
  const defAck = await defWs.next();
  assert.equal(defAck.max_frames, limits.DEFAULT_MAX_AUDIO_SECONDS * limits.FRAMES_PER_SECOND);
  assert.equal(defAck.turn_timeout_ms, limits.DEFAULT_TURN_TIMEOUT_MS);

  const capSvc = await service(t, { env: { WS_MAX_AUDIO_SECONDS: '120', WS_TURN_TIMEOUT_MS: '30000' } });
  const capWs = await capSvc.connect();
  capWs.send({ ...hello, version: 6 });
  const capAck = await capWs.next();
  assert.equal(capAck.max_frames, limits.MAX_AUDIO_FRAMES);
  assert.equal(capAck.max_frames, 3000);
  assert.equal(capAck.turn_timeout_ms, limits.MAX_TURN_TIMEOUT_MS);
  assert.equal(capAck.turn_timeout_ms, 29500);
});
