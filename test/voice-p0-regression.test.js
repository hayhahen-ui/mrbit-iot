'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const crypto = require('node:crypto');
const net = require('node:net');

const { openDeepgram } = require('../server/deepgram');
const { createServer } = require('../server/gateway');

function wsClientFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const mask = crypto.randomBytes(4);
  const hdr = data.length < 126
    ? Buffer.from([0x80 | opcode, 0x80 | data.length])
    : Buffer.from([0x80 | opcode, 0x80 | 126, (data.length >> 8) & 0xff, data.length & 0xff]);
  const masked = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([hdr, mask, masked]);
}

function connectWs(port, headers) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(port, '127.0.0.1', () => {
      const req = [
        'GET /ws/audio HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        '', ''
      ].join('\r\n');
      sock.write(req);
    });
    let buf = Buffer.alloc(0);
    const messages = [];
    const waiters = [];
    function parseFrames() {
      while (buf.length >= 2) {
        let len = buf[1] & 127;
        let idx = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          idx = 4;
        }
        if (buf.length < idx + len) return;
        const op = buf[0] & 0x0f;
        const payload = buf.subarray(idx, idx + len);
        buf = buf.subarray(idx + len);
        if (op === 1) {
          const parsed = JSON.parse(payload.toString('utf8'));
          if (waiters.length) waiters.shift()(parsed);
          else messages.push(parsed);
        }
      }
    }
    let upgraded = false;
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        upgraded = true;
        buf = buf.subarray(idx + 4);
        resolve({
          sock,
          sendJson(obj) { sock.write(wsClientFrame(1, JSON.stringify(obj))); },
          sendBin(b) { sock.write(wsClientFrame(2, b)); },
          nextJson() {
            if (messages.length) return Promise.resolve(messages.shift());
            return new Promise(r => waiters.push(r));
          }
        });
      }
      parseFrames();
    });
    sock.on('error', reject);
  });
}

test('Voice P0 #2: ASR turn survives mid-turn disconnect and replays unflushed PCM once on reconnect', async () => {
  const sockets = [];
  class FakeSocket extends EventEmitter {
    constructor() {
      super();
      this.readyState = 1; // OPEN
      this.bufferedAmount = 0;
      this.sent = [];
      sockets.push(this);
      queueMicrotask(() => this.emit('open'));
    }
    send(data) {
      this.sent.push(data);
      if (typeof data === 'string' && data.includes('CloseStream')) {
        queueMicrotask(() => this.emit('close', 1000));
      }
    }
    close() { this.readyState = 3; }
    terminate() { this.readyState = 3; }
  }
  const dg = openDeepgram('dg-test-key-1234', 'vi-VN', 2000, FakeSocket, { maxReconnects: 1, reconnectBaseMs: 0 });
  const pcm1 = Buffer.alloc(640, 1);
  const pcm2 = Buffer.alloc(640, 2);
  dg.send(pcm1);
  await new Promise(r => setTimeout(r, 10));
  // Drop connection mid-turn
  sockets[0].emit('close', 1006);
  dg.send(pcm2);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(sockets.length, 2);
  // Second socket receives replayed pcm1 + pcm2
  const binSent = sockets[1].sent.filter(x => Buffer.isBuffer(x));
  assert.equal(binSent.length, 2);
  sockets[1].emit('message', JSON.stringify({ type: 'Metadata', duration: 1.0 }));
  sockets[1].emit('message', JSON.stringify({ type: 'Results', is_final: true, speech_final: true, channel: { alternatives: [{ transcript: 'xin chào' }] } }));
  const text = await dg.finish(new AbortController().signal);
  assert.equal(text, 'xin chào');
});

test('Voice P0 #3 & #4: Duplicate turn_id rejected in same session, cleared on new session/reconnect', async (t) => {
  const server = createServer({
    env: { DEVICE_TOKENS: 'dev1:tok123' },
    asr: async () => 'xin chào',
    tts: async () => Buffer.alloc(640, 5)
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;

  // Session 1
  const c1 = await connectWs(port, { 'Device-Id': 'dev1', Authorization: 'Bearer tok123' });
  c1.sendJson({ type: 'hello', version: 6, source: 'vi', target: 'ko' });
  assert.equal((await c1.nextJson()).type, 'hello');

  c1.sendJson({ type: 'listen', state: 'start', turn_id: 'turn-1' });
  c1.sendBin(Buffer.alloc(640, 1));
  c1.sendJson({ type: 'listen', state: 'stop', turn_id: 'turn-1', frame_count: 1 });
  assert.equal((await c1.nextJson()).type, 'stt');
  assert.equal((await c1.nextJson()).type, 'translate');
  assert.equal((await c1.nextJson()).type, 'tts');
  assert.equal((await c1.nextJson()).type, 'tts');

  // Replay same turn_id in same session -> duplicate_turn
  c1.sendJson({ type: 'listen', state: 'start', turn_id: 'turn-1' });
  const dup = await c1.nextJson();
  assert.equal(dup.type, 'error');
  assert.equal(dup.code, 'duplicate_turn');
  c1.sock.destroy();

  // Session 2 (reconnect / new session): old turn-1 history is cleared
  const c2 = await connectWs(port, { 'Device-Id': 'dev1', Authorization: 'Bearer tok123' });
  c2.sendJson({ type: 'hello', version: 6, source: 'vi', target: 'ko' });
  assert.equal((await c2.nextJson()).type, 'hello');
  c2.sendJson({ type: 'listen', state: 'start', turn_id: 'turn-1' });
  c2.sendBin(Buffer.alloc(640, 1));
  c2.sendJson({ type: 'listen', state: 'stop', turn_id: 'turn-1', frame_count: 1 });
  assert.equal((await c2.nextJson()).type, 'stt');
  c2.sock.destroy();
});
