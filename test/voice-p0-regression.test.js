'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const WebSocket = require('ws');

const { openDeepgram } = require('../server/deepgram');
const { createServer } = require('../server/gateway');

test('Voice P0 #2: ASR turn survives mid-turn disconnect and replays unflushed PCM once on reconnect', { timeout: 5000 }, async () => {
  const sockets = [];
  class FakeSocket extends EventEmitter {
    constructor() {
      super();
      this.readyState = 1;
      this.bufferedAmount = 0;
      this.sent = [];
      sockets.push(this);
      queueMicrotask(() => this.emit('open'));
    }
    send(data) {
      this.sent.push(data);
      if (typeof data === 'string' && data.includes('CloseStream')) {
        queueMicrotask(() => {
          this.emit('message', Buffer.from(JSON.stringify({
            type: 'Results',
            is_final: true,
            speech_final: true,
            start: 0,
            duration: 0.04,
            channel: { alternatives: [{ transcript: 'xin chào' }] }
          })));
          this.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata', duration: 0.04 })));
          this.emit('close', 1000);
        });
      }
    }
    close() { this.readyState = 3; }
    terminate() { this.readyState = 3; }
  }
  const dg = openDeepgram('dg-test-key-1234', 'vi-VN', 2000, FakeSocket, { maxReconnects: 1, reconnectBaseMs: 0 });
  dg.send(Buffer.alloc(640, 1));
  await new Promise(r => setTimeout(r, 10));
  sockets[0].emit('close', 1006);
  dg.send(Buffer.alloc(640, 2));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(sockets.length, 2);
  assert.equal(sockets[1].sent.filter(x => Buffer.isBuffer(x)).length, 2);
  const text = await dg.finish(new AbortController().signal);
  assert.equal(text, 'xin chào');
});

test('Voice P0 #3 & #4: Duplicate turn_id rejected in same session, cleared on new session/reconnect', { timeout: 5000 }, async (t) => {
  const server = createServer({
    env: { DEVICE_TOKENS: 'dev1:tok-test-1234567890', TRUST_PROXY_HOPS: '1', WS_TRUST_TLS_PROXY: '1' },
    asr: async () => 'xin chào',
    tts: async () => Buffer.alloc(640, 5)
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${server.address().port}/ws/audio`;
  const headers = { 'Device-Id': 'dev1', Authorization: 'Bearer tok-test-1234567890', 'X-Forwarded-Proto': 'https' };

  function openClient() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers });
      const q = [];
      const waiters = [];
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        const msg = JSON.parse(data.toString('utf8'));
        if (waiters.length) waiters.shift()(msg);
        else q.push(msg);
      });
      ws.on('open', () => resolve({
        ws,
        sendJson(obj) { ws.send(JSON.stringify(obj)); },
        sendBin(b) { ws.send(b); },
        nextJson() {
          if (q.length) return Promise.resolve(q.shift());
          return new Promise(r => waiters.push(r));
        }
      }));
      ws.on('error', reject);
    });
  }

  // Session 1
  const c1 = await openClient();
  t.after(() => c1.ws.terminate());
  c1.sendJson({ type: 'hello', version: 6, source: 'vi', target: 'ko' });
  assert.equal((await c1.nextJson()).type, 'hello');

  c1.sendJson({ type: 'listen', state: 'start', turn_id: 'turn-1' });
  c1.sendBin(Buffer.alloc(640, 1));
  c1.sendJson({ type: 'listen', state: 'stop', turn_id: 'turn-1', frame_count: 1 });
  for (;;) {
    const m = await c1.nextJson();
    if (m.type === 'tts' && m.state === 'stop') break;
  }

  // Replay same turn_id in same session -> duplicate_turn
  c1.sendJson({ type: 'listen', state: 'start', turn_id: 'turn-1' });
  const dup = await c1.nextJson();
  assert.equal(dup.type, 'error');
  assert.equal(dup.code, 'duplicate_turn');
  c1.ws.terminate();

  // Session 2 (reconnect / new session): old turn-1 history is cleared
  const c2 = await openClient();
  t.after(() => c2.ws.terminate());
  c2.sendJson({ type: 'hello', version: 6, source: 'vi', target: 'ko' });
  assert.equal((await c2.nextJson()).type, 'hello');
  c2.sendJson({ type: 'listen', state: 'start', turn_id: 'turn-1' });
  c2.sendBin(Buffer.alloc(640, 1));
  c2.sendJson({ type: 'listen', state: 'stop', turn_id: 'turn-1', frame_count: 1 });
  assert.equal((await c2.nextJson()).type, 'stt');
  c2.ws.terminate();
});
