'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { WebSocket, WebSocketServer } = require('ws');

const { createServer } = require('../server/gateway');
const { createSpeech, pcm16ToWav, validateApiKey } = require('../server/speech');
const { openDeepgram } = require('../server/deepgram');
const { decodeMp3, closeMp3Worker } = require('../server/edge');

const execFileAsync = promisify(execFile);

const token = () => crypto.randomBytes(24).toString('hex');
const setup = 'BUY XAUUSD M15 entry 2300 SL 2290 TP 2320 lot 0.1';
const hello = {
  type: 'hello',
  source: 'vi',
  target: 'ko',
  audio_params: { format: 'pcm16', sample_rate: 16000, channels: 1, frame_duration: 20 }
};
const pcm = Buffer.alloc(640); for (let i = 0; i < 320; i++) pcm.writeInt16LE(Math.round(2000 * Math.sin(i / 8)), i * 2); // AC speech, not DC silence

// Build valid silent MPEG-2 Layer III mono MP3 frames in pure JS:
// - 24 kHz 48 kbps mono: header 0xFF 0xF3 0x64 0xC4, frame length = 144 bytes (576 samples)
// - 16 kHz 48 kbps mono: header 0xFF 0xF3 0x68 0xC4, frame length = 216 bytes (576 samples)
function makeSilentMp3(frameCount = 10, sampleRate = 24000) {
  const is16k = sampleRate === 16000;
  const frameLen = is16k ? 216 : 144;
  const single = Buffer.alloc(frameLen, 0);
  single[0] = 0xff;
  single[1] = 0xf3;
  single[2] = is16k ? 0x68 : 0x64;
  single[3] = 0xc4;
  return Buffer.concat(Array.from({ length: frameCount }, () => single));
}

function encodeClientWsFrame(message, opcode = Buffer.isBuffer(message) ? 2 : 1, fin = true) {
  const data = Buffer.isBuffer(message) ? message : Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(data.length < 126 ? 2 : 4);
  header[0] = (fin ? 128 : 0) | opcode;
  header[1] = 128 | (data.length < 126 ? data.length : 126);
  if (data.length >= 126) header.writeUInt16BE(data.length, 2);
  const mask = crypto.randomBytes(4);
  return Buffer.concat([header, mask, data.map((v, i) => v ^ mask[i % 4])]);
}

async function startHarness(t, { env = {}, ...options } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iot-resilience-'));
  const key = token();
  const file = path.join(dir, 'journal.jsonl');
  const logs = [];
  const config = {
    env: { WS_ALLOW_LOOPBACK: '1', JOURNAL_FILE: file, DEVICE_TOKENS: 'board:' + key, ...env },
    fetchImpl: async () => {
      throw new Error('unexpected network');
    },
    logger: (line) => logs.push(line),
    ...options
  };
  let server = null;
  let port = 0;

  async function restart() {
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    server = createServer(config);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  }

  await restart();
  t.after(async () => {
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    await closeMp3Worker();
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

  function connect(extra = {}, url = '/ws/audio') {
    return new Promise((resolve, reject) => {
      const nonce = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: url,
        agent: false,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          ...headers,
          'Sec-WebSocket-Key': nonce,
          'Sec-WebSocket-Version': '13',
          ...extra
        }
      });
      req.on('error', reject);
      req.on('response', (res) => {
        res.resume();
        resolve({ status: res.statusCode, headers: res.headers });
      });
      req.on('upgrade', (res, socket, head) => {
        socket.setTimeout(5000, () => socket.destroy(new Error('missing WS response')));
        socket.on('error', reject);
        const digest = crypto
          .createHash('sha1')
          .update(nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
          .digest('base64');
        if (res.headers['sec-websocket-accept'] !== digest) {
          return reject(new Error('bad websocket accept'));
        }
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
          assert.equal(first & 0xf0, 128);
          assert.ok(length < 128);
          const payload = await read(length === 126 ? (await read(2)).readUInt16BE() : length);
          if (first === 129) return JSON.parse(payload.toString('utf8'));
          if (first === 130) return payload;
          return { op: first & 15, payload };
        }
        resolve({
          status: res.statusCode,
          socket,
          next,
          closeSocket: () => socket.destroy(),
          send: (...items) => socket.write(Buffer.concat(items.map((item) => encodeClientWsFrame(item))))
        });
      });
      req.end();
    });
  }

  return {
    get server() {
      return server;
    },
    get port() {
      return port;
    },
    request,
    connect,
    restart,
    file,
    dir,
    key,
    logs
  };
}

async function openSession(h, helloMsg = hello) {
  const ws = await h.connect();
  assert.equal(ws.status, 101);
  ws.send(helloMsg);
  const ack = await ws.next();
  assert.equal(ack.type, 'hello');
  return { ws, ack };
}

async function localDeepgram(t) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(wss, 'listening');
  t.after(() => {
    for (const client of wss.clients) client.terminate();
    return new Promise((resolve) => wss.close(resolve));
  });
  return {
    wss,
    Socket: class extends WebSocket {
      constructor(url, options) {
        const upstream = new URL(url);
        assert.equal(upstream.origin, 'wss://api.deepgram.com');
        super('ws://127.0.0.1:' + wss.address().port + upstream.pathname + upstream.search, options);
      }
    }
  };
}

// ---------------------------------------------------------------------------
// 1. Key validation & try/catch (CR/LF, control chars, Unicode, sync throws)
// ---------------------------------------------------------------------------
test('API key validation rejects CR/LF, control chars, spaces, Unicode, and catches sync Socket errors', async (t) => {
  const badKeys = [
    'dg_secret\r\nX-Injected: 1',
    'dg_secret\n',
    '\rdg_secret',
    'dg\0secret',
    'dg\tsecret',
    'dg secret',
    'dg_ký_tự_lạ',
    'dg_\u200Bzero',
    'dg_🔥',
    'dg_"quote"',
    'CHANGE_ME',
    ''
  ];
  for (const bad of badKeys) {
    assert.equal(validateApiKey(bad), null, `expected key rejected: ${JSON.stringify(bad)}`);
  }
  assert.equal(validateApiKey('  sk-proj_Valid.Key:123/abc=  '), 'sk-proj_Valid.Key:123/abc=');

  // Direct openDeepgram with CR/LF key or throwing Socket constructor never throws synchronously
  const badStream = openDeepgram('bad\r\nkey', 'vi', 500);
  assert.equal(await badStream.finish(new AbortController().signal), null);

  class ThrowingSocket {
    constructor() {
      throw new TypeError('ERR_INVALID_CHAR');
    }
  }
  const throwStream = openDeepgram('valid_key_12345', 'vi', 500, ThrowingSocket);
  assert.equal(await throwStream.finish(new AbortController().signal), null);

  // Gateway with malformed DEEPGRAM_API_KEY (CR/LF) + valid GROQ_API_KEY bypasses Deepgram safely and uses Groq
  let groqCalls = 0;
  const h = await startHarness(t, {
    env: {
      ASR_PROVIDER: 'deepgram',
      DEEPGRAM_API_KEY: 'corrupt_dg_key\r\nEvil: 1',
      GROQ_API_KEY: 'valid_groq_key_123'
    },
    fetchImpl: async (url, { headers }) => {
      assert.equal(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
      assert.equal(headers.Authorization, 'Bearer valid_groq_key_123');
      groqCalls++;
      return Response.json({ text: 'xin chào' });
    }
  });
  const health = await (await h.request('/healthz')).json();
  assert.equal(health.asrConfigured, true);
  assert.ok(!JSON.stringify(health).includes('corrupt_dg_key'));
  assert.ok(h.logs.some((line) => line.includes('key=DEEPGRAM_API_KEY status=invalid_format')));
  assert.ok(!h.logs.some((line) => line.includes('corrupt_dg_key')));

  const { ws } = await openSession(h);
  ws.send({ type: 'listen', state: 'start' }, pcm, { type: 'listen', state: 'stop' });
  const stt = await ws.next();
  assert.equal(stt.type, 'stt');
  assert.equal(stt.text, 'xin chào');
  assert.equal(groqCalls, 1);

  // Gateway with ALL ASR keys malformed + malformed DEVICE_TOKENS fails closed without crashing
  const hBadAll = await startHarness(t, {
    env: {
      DEVICE_TOKENS: 'board:bad\r\ntoken',
      JOURNAL_ACCESS_TOKEN: 'bad_admin_🔥',
      ASR_PROVIDER: 'deepgram',
      DEEPGRAM_API_KEY: 'bad_dg_🔥',
      GROQ_API_KEY: 'bad_groq_\n'
    }
  });
  const badHealth = await (await hBadAll.request('/healthz')).json();
  assert.equal(badHealth.deviceAuthConfigured, false);
  assert.equal(badHealth.journalAuthConfigured, false);
  assert.equal(badHealth.asrConfigured, false);
  assert.equal((await hBadAll.connect()).status, 503);
});

// ---------------------------------------------------------------------------
// 2. Empty Results / missing alternatives, 1000 close without Metadata, duration short -> Groq
// ---------------------------------------------------------------------------
test('Deepgram handles empty Results/missing alternatives, and falls back to Groq on 1000 without Metadata or short duration', async (t) => {
  const { wss, Socket } = await localDeepgram(t);
  let mode = 'malformed_results';
  let groqCalls = 0;

  wss.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'CloseStream') return;

      if (mode === 'malformed_results') {
        // Empty Results, missing channel, empty alternatives[], missing transcript — must not cancel stream!
        socket.send(JSON.stringify({ type: 'Results', is_final: true }));
        socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: {} }));
        socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [] } }));
        socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{}] } }));
        socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: '  ' }] } }));
        socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'xin' }] } }));
        socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'chào' }] } }));
        socket.send(JSON.stringify({ type: 'Metadata', duration: 0.4 }));
      } else if (mode === 'close_1000_no_metadata') {
        // Partial transcript emitted, then clean 1000 close WITHOUT Metadata -> truncated, must fallback to Groq!
        socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'xin' }] } }));
        socket.close(1000);
      } else if (mode === 'duration_short') {
        // 30 frames = 0.60s sent, but Metadata reports duration = 0.10s (duration hụt) -> must fallback to Groq!
        socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'xin' }] } }));
        socket.send(JSON.stringify({ type: 'Metadata', duration: 0.1 }));
      }
    });
  });

  const h = await startHarness(t, {
    env: {
      ASR_PROVIDER: 'deepgram',
      DEEPGRAM_API_KEY: 'dg-valid-key',
      GROQ_API_KEY: 'groq-valid-key'
    },
    deepgramSocket: Socket,
    fetchImpl: async (url, { body }) => {
      assert.equal(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
      const wav = Buffer.from(await body.get('file').arrayBuffer());
      assert.equal(wav.readUInt32LE(24), 16000);
      groqCalls++;
      return Response.json({ text: 'cảm ơn' });
    }
  });

  const { ws } = await openSession(h);

  // Case A: Empty Results / missing alternatives -> Deepgram succeeds directly without Groq
  ws.send({ type: 'listen', state: 'start' }, ...Array(20).fill(pcm), { type: 'listen', state: 'stop' });
  const sttA = await ws.next();
  assert.equal(sttA.type, 'stt');
  assert.equal(sttA.text, 'xin chào');
  assert.equal(groqCalls, 0);
  assert.equal((await ws.next()).type, 'translation');
  assert.equal((await ws.next()).type, 'tts');

  // Case B: Close 1000 missing Metadata -> falls back to Groq WAV
  mode = 'close_1000_no_metadata';
  ws.send({ type: 'listen', state: 'start' }, ...Array(10).fill(pcm), { type: 'listen', state: 'stop' });
  const sttB = await ws.next();
  assert.equal(sttB.text, 'cảm ơn');
  assert.equal(groqCalls, 1);
  assert.equal((await ws.next()).type, 'translation');
  assert.equal((await ws.next()).type, 'tts');

  // Case C: Metadata duration short (0.1s vs 0.6s sent) -> falls back to Groq WAV
  mode = 'duration_short';
  ws.send({ type: 'listen', state: 'start' }, ...Array(30).fill(pcm), { type: 'listen', state: 'stop' });
  const sttC = await ws.next();
  assert.equal(sttC.text, 'cảm ơn');
  assert.equal(groqCalls, 2);
  assert.equal((await ws.next()).type, 'translation');
  assert.equal((await ws.next()).type, 'tts');
  assert.ok(h.logs.some((line) => line.includes('reason=missing_metadata')));
  assert.ok(h.logs.some((line) => line.includes('reason=duration_short')));
});

// ---------------------------------------------------------------------------
// 3. Deepgram hang, HTTP 401/429 + circuit-breaker, KeepAlive, mid-turn reconnect, backpressure
// ---------------------------------------------------------------------------
test('Deepgram handles hang timeout, HTTP 401/429 circuit-breaker, KeepAlive, mid-turn reconnect, and backpressure', async (t) => {
  let fakeNow = 1000000;
  let httpRejectCode = 0;
  let hangMode = false;
  let dropFirstMidTurn = false;
  let dgConnections = 0;
  let keepAlives = 0;
  let groqCalls = 0;

  const httpServer = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ noServer: true });
  httpServer.on('upgrade', (req, socket, head) => {
    dgConnections++;
    if (httpRejectCode) {
      const status = httpRejectCode;
      socket.end(
        `HTTP/1.1 ${status} Error\r\nRetry-After: 15\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`
      );
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      let binaryFrames = 0;
      ws.on('message', (data, isBinary) => {
        if (hangMode) return;
        if (isBinary) {
          binaryFrames++;
          if (dropFirstMidTurn) {
            dropFirstMidTurn = false;
            ws.close(1011);
            return;
          }
          return;
        }
        const msg = JSON.parse(data.toString());
        if (msg.type === 'KeepAlive') {
          keepAlives++;
          return;
        }
        if (msg.type === 'CloseStream') {
          ws.send(
            JSON.stringify({
              type: 'Results',
              is_final: true,
              channel: { alternatives: [{ transcript: `frames_${binaryFrames}` }] }
            })
          );
          ws.send(JSON.stringify({ type: 'Metadata', duration: (binaryFrames * 20) / 1000 }));
        }
      });
    });
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const c of wss.clients) c.terminate();
    return new Promise((resolve) => httpServer.close(resolve));
  });

  class RedirectSocket extends WebSocket {
    constructor(url, options) {
      const upstream = new URL(url);
      super('ws://127.0.0.1:' + httpServer.address().port + upstream.pathname + upstream.search, options);
    }
  }

  const h = await startHarness(t, {
    now: () => fakeNow,
    env: {
      ASR_PROVIDER: 'deepgram',
      DEEPGRAM_API_KEY: 'dg-key-123',
      GROQ_API_KEY: 'groq-key-123',
      SPEECH_TIMEOUT_MS: '180',
      DEEPGRAM_COOLDOWN_MS: '15000'
    },
    deepgramSocket: RedirectSocket,
    deepgramOptions: { keepAliveMs: 40 },
    fetchImpl: async () => {
      groqCalls++;
      return Response.json({ text: 'groq_fallback_ok' });
    }
  });

  const { ws } = await openSession(h);

  // A) KeepAlive + Mid-turn reconnect with PCM replay before listen.stop
  dropFirstMidTurn = true;
  ws.send({ type: 'listen', state: 'start' }, pcm);
  await new Promise((resolve) => setTimeout(resolve, 110)); // triggers reconnect + at least one KeepAlive
  ws.send(pcm, { type: 'listen', state: 'stop' });
  const sttReconnect = await ws.next();
  assert.equal(sttReconnect.text, 'frames_2'); // first PCM frame was replayed onto socket #2!
  assert.equal(dgConnections, 2);
  assert.ok(keepAlives >= 1, `expected KeepAlive >= 1, got ${keepAlives}`);
  assert.equal(groqCalls, 0);
  await ws.next(); // translation
  await ws.next(); // tts

  // B) Deepgram hang -> times out at ~180ms and falls back to Groq
  hangMode = true;
  dgConnections = 0;
  ws.send({ type: 'listen', state: 'start' }, pcm, { type: 'listen', state: 'stop' });
  const sttHang = await ws.next();
  assert.equal(sttHang.text, 'groq_fallback_ok');
  assert.equal(groqCalls, 1);
  await ws.next();
  await ws.next();
  hangMode = false;

  // C) Deepgram HTTP 429 -> trips circuit breaker; next turn skips Deepgram completely (0 sockets),
  //    then recovers after Retry-After (15s) expires!
  httpRejectCode = 429;
  dgConnections = 0;
  ws.send({ type: 'listen', state: 'start' }, pcm, { type: 'listen', state: 'stop' });
  assert.equal((await ws.next()).text, 'groq_fallback_ok');
  assert.equal(dgConnections, 1);
  assert.equal(groqCalls, 2);
  await ws.next();
  await ws.next();

  // During 15s circuit cooldown: 0 Deepgram connections attempted!
  dgConnections = 0;
  ws.send({ type: 'listen', state: 'start' }, pcm, { type: 'listen', state: 'stop' });
  assert.equal((await ws.next()).text, 'groq_fallback_ok');
  assert.equal(dgConnections, 0);
  assert.equal(groqCalls, 3);
  await ws.next();
  await ws.next();

  // Advance clock past 15s cooldown -> half-open -> Deepgram healthy -> circuit closes!
  fakeNow += 16000;
  httpRejectCode = 0;
  ws.send({ type: 'listen', state: 'start' }, pcm, { type: 'listen', state: 'stop' });
  assert.equal((await ws.next()).text, 'frames_1');
  assert.equal(dgConnections, 1);
  await ws.next();
  await ws.next();

  // D) Deepgram HTTP 401 -> no mid-turn reconnect, immediate Groq fallback + 60s auth cooldown
  httpRejectCode = 401;
  dgConnections = 0;
  ws.send({ type: 'listen', state: 'start' }, pcm, { type: 'listen', state: 'stop' });
  assert.equal((await ws.next()).text, 'groq_fallback_ok');
  assert.equal(dgConnections, 1);
  await ws.next();
  await ws.next();

  // E) Backpressure overflow while CONNECTING -> aborts Deepgram stream cleanly without OOM
  class NeverOpenSocket {
    constructor() {
      this.readyState = WebSocket.CONNECTING;
      this.bufferedAmount = 0;
    }
    on() {}
    terminate() {
      this.readyState = WebSocket.CLOSED;
    }
  }
  const bpStream = openDeepgram('valid_key_12345', 'vi', 500, NeverOpenSocket, {
    maxBufferedBytes: 1280
  });
  bpStream.send(pcm);
  bpStream.send(pcm);
  bpStream.send(pcm); // 1920 > 1280 -> triggers backpressure fail
  assert.equal(bpStream.reason(), 'backpressure');
  assert.equal(await bpStream.finish(new AbortController().signal), null);
});

// ---------------------------------------------------------------------------
// 4. Stray PCM frames after abort (frame PCM rơi rớt sau khi hủy lượt)
// ---------------------------------------------------------------------------
test('Stray trailing PCM frames after abort are dropped without rate-limit 1008 or not_listening spam', async (t) => {
  const h = await startHarness(t, {
    env: { WS_RATE_LIMIT_PER_MINUTE: '10' },
    asr: () => 'xin chào'
  });
  const { ws } = await openSession(h);

  // Start turn, stream 2 PCM frames, send abort, followed by 45 trailing in-flight PCM frames (> limit 10!)
  ws.send(
    { type: 'listen', state: 'start', turn_id: 'turn_aborted' },
    pcm,
    pcm,
    { type: 'abort', turn_id: 'turn_aborted' },
    ...Array(45).fill(pcm)
  );

  const stopAck = await ws.next();
  assert.equal(stopAck.type, 'tts');
  assert.equal(stopAck.state, 'stop');
  assert.equal(stopAck.turn_id, 'turn_aborted');

  // Immediately start a fresh turn — must succeed with zero queued not_listening errors!
  ws.send({ type: 'listen', state: 'start', turn_id: 'turn_next' }, pcm, {
    type: 'listen',
    state: 'stop',
    turn_id: 'turn_next'
  });
  const stt = await ws.next();
  assert.equal(stt.type, 'stt');
  assert.equal(stt.turn_id, 'turn_next');
  assert.equal(stt.text, 'xin chào');
  assert.equal((await ws.next()).type, 'translation');
  assert.equal((await ws.next()).state, 'skipped');
});

// ---------------------------------------------------------------------------
// 5. Edge TTS 403 / timeout / retry / fallback + real WASM MP3 worker decoder
// ---------------------------------------------------------------------------
test('Edge TTS retries transient 403, falls back to OpenAI TTS on persistent 403/timeout, and WASM worker decodes real MP3', async (t) => {
  // A) Real WASM MP3 worker decoding (24kHz & 16kHz valid MP3, plus corrupt MP3 recovery)
  const pcm24 = await decodeMp3(makeSilentMp3(8, 24000));
  assert.ok(Buffer.isBuffer(pcm24));
  assert.equal(pcm24.length, 8 * 576 * 2);

  const res16 = await decodeMp3(makeSilentMp3(5, 16000));
  assert.equal(res16.sampleRate, 16000);
  assert.equal(res16.pcm.length, 5 * 576 * 2);

  await assert.rejects(
    () => decodeMp3(Buffer.from('not-an-mp3-payload-at-all')),
    (err) => err.message === 'invalid_mp3'
  );

  // Worker stays healthy immediately after corrupt MP3 error!
  const pcmAfterErr = await decodeMp3(makeSilentMp3(4, 24000));
  assert.equal(pcmAfterErr.length, 4 * 576 * 2);

  // B) Transient 403 -> retry succeeds + logs sanitized retry reason
  const retryLogs = [];
  let attempts = 0;
  const speechRetry = createSpeech({
    env: { TTS_PROVIDER: 'edge' },
    logger: (line) => retryLogs.push(line),
    edgeOptions: { retryBaseMs: 10, maxAttempts: 3 },
    edgeRender: async () => {
      attempts++;
      if (attempts === 1) {
        const err = new Error('Edge TTS WebSocket error: Unexpected server response: 403');
        err.statusCode = 403;
        throw err;
      }
      return decodeMp3(makeSilentMp3(6, 24000));
    }
  });
  const outRetry = await speechRetry.synthesize('안녕하세요', 'ko', new AbortController().signal);
  assert.equal(attempts, 2);
  assert.ok(outRetry.length > 0 && outRetry.length % 2 === 0);
  assert.ok(retryLogs.some((l) => l.includes('provider=edge') && l.includes('status=retry') && l.includes('reason=http_403')));
  assert.ok(!retryLogs.some((l) => l.includes('안녕하세요')));

  // C) Persistent Edge 403 / timeout -> falls back to OpenAI TTS over /ws/audio
  let edgeTries = 0;
  let openAiTtsCalls = 0;
  const openAiKey = token();
  const h = await startHarness(t, {
    env: {
      TTS_PROVIDER: 'edge',
      OPENAI_API_KEY: openAiKey
    },
    asr: () => 'xin chào',
    edgeOptions: { retryBaseMs: 10, maxAttempts: 2 },
    edgeRender: async (_text, _voice, signal, stepTimeout) => {
      edgeTries++;
      if (edgeTries === 1) {
        throw Object.assign(new Error('Unexpected server response: 403'), { statusCode: 403 });
      }
      // Simulate Edge timeout on attempt 2
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Edge TTS synthesis timed out after ${stepTimeout} milliseconds`)), 15);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        }, { once: true });
      });
    },
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api.openai.com/v1/audio/speech');
      assert.equal(init.headers.Authorization, 'Bearer ' + openAiKey);
      openAiTtsCalls++;
      return new Response(Buffer.alloc(960, 9)); // 24kHz -> resampled to 640B @ 16kHz
    }
  });

  const { ws } = await openSession(h);
  ws.send({ type: 'listen', state: 'start' }, pcm, { type: 'listen', state: 'stop' });
  assert.equal((await ws.next()).type, 'stt');
  assert.equal((await ws.next()).matched, true);
  assert.equal((await ws.next()).state, 'start');
  assert.deepEqual(await ws.next(), Buffer.alloc(640, 9));
  assert.equal((await ws.next()).state, 'stop');
  assert.equal(edgeTries, 2);
  assert.equal(openAiTtsCalls, 1);
  assert.ok(h.logs.some((l) => l.includes('[tts] provider=edge fallback=openai')));
  assert.ok(!h.logs.some((l) => l.includes(openAiKey)));
});

// ---------------------------------------------------------------------------
// 6. Total turn deadline < 30s & late results filtered by turnId
// ---------------------------------------------------------------------------
test('Total turn deadline (<30s) aborts slow multi-stage turns and turn_id suppresses stale results & stale aborts', async (t) => {
  // Verify ceiling < 30s even if WS_TURN_TIMEOUT_MS is set to 60000
  const hCap = await startHarness(t, { env: { WS_TURN_TIMEOUT_MS: '60000' } });
  const { ws: capWs, ack: capAck } = await openSession(hCap);
  assert.ok(capAck.turn_timeout_ms < 30000, `expected < 30000ms, got ${capAck.turn_timeout_ms}`);
  capWs.closeSocket();

  // Fast deadline test (140ms) + late callback from turn t1 resolving while turn t2 runs
  const signals = new Map();
  const resolvers = new Map();
  const h = await startHarness(t, {
    env: { WS_TURN_TIMEOUT_MS: '140' },
    asr: ({ signal }) =>
      new Promise((resolve) => {
        const idx = signals.size + 1;
        signals.set(idx, signal);
        resolvers.set(idx, resolve);
      }),
    tts: () => pcm
  });

  const { ws, ack } = await openSession(h);
  assert.equal(ack.turn_timeout_ms, 140);

  // Turn t1 hangs in ASR past 140ms total deadline
  ws.send(
    { type: 'listen', state: 'start', turn_id: 't1' },
    pcm,
    { type: 'listen', state: 'stop', turn_id: 't1' }
  );
  const timeoutErr = await ws.next();
  assert.equal(timeoutErr.type, 'error');
  assert.equal(timeoutErr.code, 'turn_timeout');
  assert.equal(timeoutErr.turn_id, 't1');
  assert.equal(signals.get(1).aborted, true);

  // Start Turn t2 immediately; while t2 is awaiting ASR:
  // 1) Stale abort for t1 arrives -> MUST NOT abort t2!
  // 2) Stale listen.stop for t0 arrives -> rejected as stale_turn without breaking t2!
  // 3) Old t1 promise resolves late -> MUST NOT emit stale stt/translation/tts!
  ws.send(
    { type: 'listen', state: 'start', turn_id: 't2' },
    pcm,
    { type: 'listen', state: 'stop', turn_id: 't2' }
  );
  await new Promise((resolve) => setTimeout(resolve, 15));
  ws.send({ type: 'abort', turn_id: 't1' });
  ws.send({ type: 'listen', state: 'stop', turn_id: 't0' });
  const staleStopErr = await ws.next();
  assert.equal(staleStopErr.type, 'error');
  assert.equal(staleStopErr.code, 'stale_turn');
  assert.equal(staleStopErr.turn_id, 't0');

  resolvers.get(1)('cảm ơn'); // late resolution of timed-out t1
  resolvers.get(2)('xin chào'); // valid resolution of active t2

  const stt2 = await ws.next();
  assert.equal(stt2.type, 'stt');
  assert.equal(stt2.turn_id, 't2');
  assert.equal(stt2.text, 'xin chào');

  const tr2 = await ws.next();
  assert.equal(tr2.type, 'translation');
  assert.equal(tr2.turn_id, 't2');
  assert.equal(tr2.translatedText, '안녕하세요');

  const ttsStart2 = await ws.next();
  assert.equal(ttsStart2.type, 'tts');
  assert.equal(ttsStart2.state, 'start');
  assert.equal(ttsStart2.turn_id, 't2');

  const audio2 = await ws.next();
  assert.deepEqual(audio2, pcm);

  const ttsStop2 = await ws.next();
  assert.equal(ttsStop2.type, 'tts');
  assert.equal(ttsStop2.state, 'stop');
  assert.equal(ttsStop2.turn_id, 't2');
});

// ---------------------------------------------------------------------------
// 7. ASR minute counting across archive rotation & quota threshold enforcement
// ---------------------------------------------------------------------------
test('ASR minute counter survives JSONL archive rotation and enforces ASR_MAX_MINUTES quota', async (t) => {
  let asrCalls = 0;
  // 3 frames = 60 ms = 0.001 minutes quota; JOURNAL_MAX = 1 forces rotation on every turn!
  const h = await startHarness(t, {
    env: {
      JOURNAL_MAX: '1',
      ASR_MAX_MINUTES: String(60 / 60000)
    },
    asr: () => {
      asrCalls++;
      return 'xin chào';
    }
  });

  let { ws } = await openSession(h);

  // Turn 1: 2 frames = 40 ms (< 60 ms) -> allowed
  ws.send({ type: 'listen', state: 'start', turn_id: 'q1' }, pcm, pcm, {
    type: 'listen',
    state: 'stop',
    turn_id: 'q1'
  });
  assert.equal((await ws.next()).type, 'stt');
  await ws.next();
  await ws.next();
  assert.equal(asrCalls, 1);

  // Turn 2: 2 frames = 40 ms (cumulative 80 ms >= 60 ms quota, rotates Turn 1 into archive!) -> allowed, crosses threshold
  ws.send({ type: 'listen', state: 'start', turn_id: 'q2' }, pcm, pcm, {
    type: 'listen',
    state: 'stop',
    turn_id: 'q2'
  });
  assert.equal((await ws.next()).type, 'stt');
  await ws.next();
  await ws.next();
  assert.equal(asrCalls, 2);

  // Restart gateway to verify archived + active ASR segments reload cumulative 80 ms
  ws.closeSocket();
  await h.restart();

  const journalRes = await (await h.request('/journal')).json();
  assert.equal(journalRes.asrMinutes, 80 / 60000);
  assert.equal(journalRes.asrQuotaExceeded, true);

  ({ ws } = await openSession(h));
  // Turn 3: blocked BEFORE calling ASR!
  ws.send({ type: 'listen', state: 'start', turn_id: 'q3' }, pcm, {
    type: 'listen',
    state: 'stop',
    turn_id: 'q3'
  });
  const quotaErr = await ws.next();
  assert.equal(quotaErr.type, 'error');
  assert.equal(quotaErr.code, 'asr_quota_exceeded');
  assert.equal(quotaErr.status, 429);
  assert.equal(asrCalls, 2);
});

// ---------------------------------------------------------------------------
// 8. Graceful drain on shutdown (active turn completes + flushes journal, idle closes 1001, new gets 503)
// ---------------------------------------------------------------------------
test('Graceful server.drain() closes idle sockets 1001, rejects new upgrades 503, finishes active turn and flushes disk', async (t) => {
  let finishAsr;
  const h = await startHarness(t, {
    asr: () =>
      new Promise((resolve) => {
        finishAsr = resolve;
      }),
    tts: () => pcm
  });

  const { ws: activeWs } = await openSession(h);
  const { ws: idleWs } = await openSession(h);

  // Active client starts turn with a trade setup (triggers STT + translation + TTS + auto-journal write)
  activeWs.send({ type: 'listen', state: 'start', turn_id: 'drain_1' }, pcm, {
    type: 'listen',
    state: 'stop',
    turn_id: 'drain_1'
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(typeof finishAsr, 'function');

  // Begin graceful drain!
  const draining = h.server.drain({ timeoutMs: 3000 });

  // 1) Idle client immediately receives Close 1001 (Going Away)
  const idleClose = await idleWs.next();
  assert.equal(idleClose.op, 8);
  assert.equal(idleClose.payload.readUInt16BE(), 1001);

  // 2) New WebSocket upgrade and POST /journal during drain receive HTTP 503 server_draining
  const rejectedUpgrade = await h.connect();
  assert.equal(rejectedUpgrade.status, 503);
  const rejectedPost = await h.request('/journal', { text: setup });
  assert.equal(rejectedPost.status, 503);

  // 3) Complete active turn -> receives full STT, translation, TTS, then Close 1001, and journal is flushed to disk!
  finishAsr(setup);
  assert.equal((await activeWs.next()).type, 'stt');
  assert.equal((await activeWs.next()).type, 'translation');
  assert.equal((await activeWs.next()).type, 'tts'); // skipped (unmatched dictionary phrase)

  let nextFrame = await activeWs.next();
  while (nextFrame && nextFrame.op !== 8) {
    nextFrame = await activeWs.next();
  }
  assert.equal(nextFrame.op, 8);
  assert.equal(nextFrame.payload.readUInt16BE(), 1001);

  await draining;

  // Verify both trade journal and ASR usage files were flushed durably before drain() resolved
  const savedJournal = (await fs.readFile(h.file, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(savedJournal.length, 1);
  assert.equal(savedJournal[0].symbol, 'XAUUSD');
  assert.equal(savedJournal[0].executed, false);

  const savedAsr = (await fs.readFile(h.file + '.asr.jsonl', 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(savedAsr.length, 1);
  assert.equal(savedAsr[0].durationMs, 20);
});

// ---------------------------------------------------------------------------
// 9. True E2E C/C++ Firmware <-> Live Node.js /ws/audio Gateway test
// ---------------------------------------------------------------------------
test('Compiled C++ firmware protocol+drain and C host-protocol talk live E2E over TCP WebSocket to Node /ws/audio', async (t) => {
  const { wss: dgWss, Socket: DgSocket } = await localDeepgram(t);
  dgWss.on('connection', (socket, req) => {
    const lang = new URL(req.url, 'http://localhost').searchParams.get('language');
    let bytes = 0;
    socket.on('message', (data, isBinary) => {
      if (isBinary) { bytes += Buffer.byteLength(data); return; }
      if (JSON.parse(data.toString()).type === 'CloseStream') {
        const phrase = lang === 'vi' ? 'xin chào' : '감사합니다';
        socket.send(
          JSON.stringify({
            type: 'Results',
            is_final: true,
            channel: { alternatives: [{ transcript: phrase }] }
          })
        );
        assert.equal(bytes, lang === 'vi' ? 3 * 640 : 640);
        socket.send(JSON.stringify({ type: 'Metadata', duration: bytes / 32000 }));
      }
    });
  });

  const h = await startHarness(t, {
    env: {
      ASR_PROVIDER: 'deepgram',
      DEEPGRAM_API_KEY: 'e2e-dg-key',
      TTS_PROVIDER: 'edge'
    },
    deepgramSocket: DgSocket,
    // Feed real MP3 frames into the WASM worker decoder during E2E TTS!
    edgeRender: async () => decodeMp3(makeSilentMp3(4, 24000))
  });

  const repoRoot = path.resolve(__dirname, '..');
  const driverCpp = path.join(h.dir, 'e2e_fw_client.cpp');
  const driverBin = path.join(h.dir, 'e2e_fw_client');

  // Small native POSIX TCP driver linking BOTH firmware/src/{protocol.cpp,pcm_proc.cpp,ws_frame.cpp}
  // AND firmware/host-protocol/src/{app_protocol.c,ws_proto.c,json_lite.c}.
  const cppSource = `
#include <arpa/inet.h>
#include <sys/socket.h>
#include <unistd.h>
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "pcm_proc.h"
#include "protocol.h"
#include "ws_frame.h"

extern "C" {
#include "app_protocol.h"
#include "ws_proto.h"
}

static bool writeAll(int fd, const void* buf, size_t len) {
  const uint8_t* p = static_cast<const uint8_t*>(buf);
  size_t off = 0;
  while (off < len) {
    ssize_t n = ::send(fd, p + off, len - off, 0);
    if (n <= 0) return false;
    off += static_cast<size_t>(n);
  }
  return true;
}

struct WireCtx {
  int fd = -1;
  uint32_t maskSeed = 0x12345678u;
  app_t app{};
  size_t ttsBytes = 0;
  int ttsStarts = 0;
  int ttsStops = 0;
  std::vector<proto::ServerMsg> cppParsed;
};

static void cbSendText(void* raw, const char* json) {
  WireCtx* c = static_cast<WireCtx*>(raw);
  std::string frame = wsframe::encodeClientFrame(
      wsframe::kText, reinterpret_cast<const uint8_t*>(json), std::strlen(json), ++c->maskSeed);
  assert(writeAll(c->fd, frame.data(), frame.size()));
}
static void cbPlayStart(void* raw) { static_cast<WireCtx*>(raw)->ttsStarts++; }
static void cbPlayPcm(void* raw, const uint8_t*, size_t n) { static_cast<WireCtx*>(raw)->ttsBytes += n; }
static void cbPlayEnd(void* raw, int aborted) {
  if (!aborted) static_cast<WireCtx*>(raw)->ttsStops++;
}

static void wsOnText(void* raw, const char* data, size_t len) {
  WireCtx* c = static_cast<WireCtx*>(raw);
  std::string s(data, len);
  proto::ServerMsg m;
  assert(proto::parseServerMessage(s, &m));
  c->cppParsed.push_back(m);
  app_on_text(&c->app, s.c_str(), 100);
}
static void wsOnBinary(void* raw, const uint8_t* data, size_t len) {
  WireCtx* c = static_cast<WireCtx*>(raw);
  app_on_binary(&c->app, data, len, 100);
}
static void wsOnPing(void* raw, const uint8_t* data, size_t len) {
  WireCtx* c = static_cast<WireCtx*>(raw);
  std::string pong = wsframe::encodeClientFrame(wsframe::kPong, data, len, ++c->maskSeed);
  assert(writeAll(c->fd, pong.data(), pong.size()));
}

int main(int argc, char** argv) {
  assert(argc == 3);
  int port = std::atoi(argv[1]);
  const char* tok = argv[2];

  int fd = ::socket(AF_INET, SOCK_STREAM, 0);
  assert(fd >= 0);
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<uint16_t>(port));
  assert(::inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr) == 1);
  assert(::connect(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);

  const char* secKey = "dGhlIHNhbXBsZSBub25jZQ==";
  char req[1024];
  size_t reqLen = ws_build_handshake(req, sizeof(req), "127.0.0.1", "/ws/audio", tok, "board", secKey);
  assert(reqLen > 0 && writeAll(fd, req, reqLen));

  std::string hdr;
  uint8_t ch = 0;
  while (hdr.find("\\r\\n\\r\\n") == std::string::npos) {
    assert(::recv(fd, &ch, 1, 0) == 1);
    hdr.push_back(static_cast<char>(ch));
  }
  assert(ws_check_handshake_response(hdr.c_str(), secKey) == 1);

  WireCtx ctx;
  ctx.fd = fd;
  app_callbacks_t appCb = {&ctx, cbSendText, nullptr, cbPlayStart, cbPlayPcm, cbPlayEnd, nullptr, nullptr, nullptr};
  app_init(&ctx.app, &appCb, "vi", "ko");

  uint8_t workBuf[16384];
  ws_parser_t parser;
  ws_callbacks_t wsCb = {&ctx, wsOnText, wsOnBinary, wsOnPing, nullptr, nullptr};
  ws_parser_init(&parser, workBuf, sizeof(workBuf), &wsCb);

  auto pumpUntil = [&](auto pred) {
    uint8_t buf[1024];
    while (!pred()) {
      ssize_t n = ::recv(fd, buf, sizeof(buf), 0);
      assert(n > 0);
      assert(ws_parser_feed(&parser, buf, static_cast<size_t>(n)) >= 0);
    }
  };

  // 1) Turn 1 via host-protocol app_t (vi -> ko) + C++ drainAndFlushTurn padding 700 samples -> 3 frames (1920B)
  app_on_ws_open(&ctx.app, 0);
  pumpUntil([&]() { return ctx.app.connected == 1; });

  app_ptt(&ctx.app, 1, 1000);
  assert(app_can_stream_audio(&ctx.app) == 1);

  int16_t ringStorage[1024];
  pcm::Ring ring(ringStorage, 1024);
  pcm::Framer framer;
  std::vector<int16_t> samples(700, 321);
  assert(ring.write(samples.data(), samples.size()) == 700);
  size_t framesSent = 0;
  bool micOn = true;
  bool drained = pcm::drainAndFlushTurn(
      framer, 1500, framesSent,
      []() -> size_t { return 0; },
      [&](int16_t* dst, size_t maxS) { return ring.read(dst, maxS); },
      [&]() { return ring.available(); },
      [&](const int16_t* frame) {
        std::string bin = wsframe::encodeClientFrame(
            wsframe::kBinary, reinterpret_cast<const uint8_t*>(frame), pcm::kFrameBytes, ++ctx.maskSeed);
        return writeAll(fd, bin.data(), bin.size());
      },
      [&]() { micOn = false; });
  assert(drained && !micOn && framesSent == 3);

  app_ptt(&ctx.app, 0, 1180);
  pumpUntil([&]() { return ctx.ttsStops == 1 && ctx.app.state == APP_STATE_IDLE; });
  assert(std::string(ctx.app.last_source_text) == "xin chào");
  assert(std::string(ctx.app.last_translation) == "안녕하세요");
  assert(ctx.ttsBytes > 0 && (ctx.ttsBytes % 640) == 0);

  // 2) Turn 2 via C++ proto::buildListenStart / buildListenStop directly (reverse direction ko -> vi)
  const std::string start2 = proto::buildListenStart("ko", "vi", "cpp_t2");
  cbSendText(&ctx, start2.c_str());
  int16_t oneFrame[320] = {0};
  std::string bin2 = wsframe::encodeClientFrame(
      wsframe::kBinary, reinterpret_cast<const uint8_t*>(oneFrame), pcm::kFrameBytes, ++ctx.maskSeed);
  assert(writeAll(fd, bin2.data(), bin2.size()));
  const std::string stop2 = proto::buildListenStop("cpp_t2");
  cbSendText(&ctx, stop2.c_str());

  bool gotCppStop = false;
  std::string tr2;
  pumpUntil([&]() {
    for (const auto& m : ctx.cppParsed) {
      if (m.turnId == "cpp_t2" && m.kind == proto::MsgKind::Translation) tr2 = m.translated;
      if (m.turnId == "cpp_t2" && m.kind == proto::MsgKind::Tts && m.ttsState == "stop") gotCppStop = true;
    }
    return gotCppStop;
  });
  assert(tr2 == "cảm ơn");

  ::close(fd);
  std::puts("E2E_FIRMWARE_GATEWAY_OK");
  return 0;
}
`;

  await fs.writeFile(driverCpp, cppSource, 'utf8');

  // Compile C objects with cc -std=c11 and link with C++17 firmware sources
  const cObjs = [];
  for (const cName of ['json_lite', 'ws_proto', 'app_protocol']) {
    const obj = path.join(h.dir, `${cName}.o`);
    await execFileAsync('cc', [
      '-std=c11',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-I',
      path.join(repoRoot, 'firmware/host-protocol/include'),
      '-c',
      path.join(repoRoot, `firmware/host-protocol/src/${cName}.c`),
      '-o',
      obj
    ]);
    cObjs.push(obj);
  }

  await execFileAsync('g++', [
    '-std=c++17',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-I',
    path.join(repoRoot, 'firmware/include'),
    '-I',
    path.join(repoRoot, 'firmware/host-protocol/include'),
    driverCpp,
    path.join(repoRoot, 'firmware/src/protocol.cpp'),
    path.join(repoRoot, 'firmware/src/pcm_proc.cpp'),
    path.join(repoRoot, 'firmware/src/ws_frame.cpp'),
    ...cObjs,
    '-o',
    driverBin
  ]);

  const { stdout } = await execFileAsync(driverBin, [String(h.port), h.key], { timeout: 10000 });
  assert.match(stdout, /E2E_FIRMWARE_GATEWAY_OK/);

  // Verify gateway recorded all 4 frames (3 from Turn 1 + 1 from Turn 2 = 80 ms)
  const journal = await (await h.request('/journal')).json();
  assert.equal(journal.asrMinutes, 80 / 60000);
});
