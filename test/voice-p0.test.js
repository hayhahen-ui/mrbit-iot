'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { openDeepgram } = require('../server/deepgram');
const { createTurnReplay } = require('../server/turn-replay');

function setup(options = {}) {
  const sockets = [];
  class Mock extends EventEmitter {
    constructor() {
      super();
      sockets.push(this);
      this.readyState = 1;
      this.order = [];
      setImmediate(() => this.emit('open'));
    }
    send(item) {
      if (Buffer.isBuffer(item)) return this.order.push(item[0]);
      if (JSON.parse(item).type !== 'CloseStream') return;
      const duration = this.order.length * 0.02;
      this.order.push('stop');
      this.emit('message', JSON.stringify({ type: 'Results', is_final: true, duration, start: 0,
        channel: { alternatives: [{ transcript: 'new' }] } }));
      this.emit('message', JSON.stringify({ type: 'Metadata', duration }));
    }
    terminate() { this.emit('close', 1011); }
  }
  const stream = openDeepgram('fixture', 'vi', 1000, Mock, { reconnectBaseMs: 30, ...options });
  const send = id => stream.send(Buffer.alloc(640, id));
  function cut() {
    sockets[0].emit('message', JSON.stringify({ type: 'Results', is_final: true,
      channel: { alternatives: [{ transcript: 'old' }] } }));
    sockets[0].readyState = 3;
    sockets[0].emit('close', 1011);
    sockets[0].emit('error', new Error('late error'));
  }
  return { sockets, stream, send, cut };
}

for (const n of [7, 8, 20, 64, 65, 100]) {
  test('ASR stop in reconnect delay, ordered frame count ' + n, async () => {
    const { sockets, stream, send, cut } = setup();
    const ids = Array.from({ length: n }, (_, i) => i + 1);
    ids.slice(0, 7).forEach(send);
    cut();
    ids.slice(7).forEach(send);
    const final = stream.finish(new AbortController().signal, 500);
    const guard = setTimeout(() => {}, 600);
    try { assert.equal(await final, 'new'); } finally { clearTimeout(guard); }
    assert.equal(sockets.length, 2);
    assert.deepEqual(sockets[1].order, [...ids, 'stop']);
  });
}

test('abort cancels a scheduled reconnect even after stop', async () => {
  const { sockets, stream, send, cut } = setup();
  send(1);
  cut();
  const ctl = new AbortController();
  const final = stream.finish(ctl.signal, 500);
  ctl.abort();
  await assert.rejects(final, { name: 'AbortError' });
  await wait(45);
  assert.equal(sockets.length, 1);
});

test('batch fallback owns the full recording if input arrives before reconnect', async () => {
  const { sockets, stream, send, cut } = setup({ batchOnGap: true });
  send(1);
  cut();
  send(2);
  assert.equal(await stream.finish(new AbortController().signal), null);
  assert.equal(stream.reason(), 'reconnect_gap');
  await wait(45);
  assert.equal(sockets.length, 1);
});

test('capacity reclaims an expired different key even before its timer runs', () => {
  let now = 0;
  const cache = createTurnReplay({ now: () => now, ttl: 5000, capacity: 2 });
  const old = cache.reserve('a', 'boot', '1');
  const active = cache.reserve('b', 'boot', '1');
  cache.finish(old);
  assert.equal(cache.reserve('c', 'boot', '1'), null);
  now = 5001;
  assert.equal(cache.reserve('c', 'boot', '1')?.owner, true);
  assert.equal(cache.reserve('b', 'boot', '1').entry, active.entry);
  cache.finish(active);
});

test('replay reservations isolate devices, protect pending entries, and expire', () => {
  let t = 0;
  const cache = createTurnReplay({ now: () => t, ttl: 5000, capacity: 2 });
  const a = cache.reserve('a', '', '1');
  assert.equal(cache.reserve('a', '', '1').owner, false);
  assert.equal(cache.reserve('b', '', '1').owner, true);
  assert.equal(cache.reserve('a', '', '2'), null);
  cache.finish(a);
  t += 5001;
  assert.equal(cache.reserve('a', '', '1').owner, true);
  assert.equal(cache.reserve('b', '', '1').owner, false);
});

test('lost transport receipt permits just one retry, even when the second pong is lost', async () => {
  const cache = createTurnReplay({ now: Date.now });
  const claim = cache.reserve('board', 'boot', 'a', 's1');
  const received = [];
  let probe;
  const ws = {
    json(x) { received.push(x); },
    binary(x) { received.push(x); },
    probe(x) { probe = x; }
  };
  const capture = cache.record(ws, claim, 'hash', () => {});
  const pcm = Buffer.alloc(640, 3);
  capture.json({ session_id: 's1', type: 'stt', text: 'hello' });
  capture.json({ session_id: 's1', type: 'tts', state: 'start' });
  capture.binary(pcm);
  capture.json({ session_id: 's1', type: 'tts', state: 'stop' });
  const old = probe;
  assert.equal(cache.confirm(claim.entry, Buffer.alloc(0)), false);
  const retry = () => cache.deliver(ws, claim.entry, 'hash', 's2', new AbortController().signal);
  assert.equal(await retry(), 'turn_in_progress');
  cache.disconnect(claim.entry);
  assert.equal(await retry(), null);
  assert.equal(received.length, 8);
  assert.equal(received[4].session_id, 's2');
  assert.deepEqual(received[6], pcm);
  assert.equal(cache.confirm(claim.entry, old), false);
  assert.equal(cache.confirm(claim.entry, probe), false);
  assert.equal(await retry(), 'duplicate_turn');
  assert.equal(received.length, 8);
  assert.equal(claim.entry.reply, null);
});

test('all 100 disconnect positions replay the same 100-frame PTT and one stop, including pre-open cuts', async () => {
  const ids = Array.from({ length: 100 }, (_, i) => i + 1);
  for (let cutAt = 1; cutAt <= ids.length; cutAt++) {
    const { sockets, send, stream, cut } = setup({ reconnectBaseMs: 2 });
    ids.slice(0, cutAt).forEach(send);
    cut();
    ids.slice(cutAt).forEach(send);
    const result = stream.finish(new AbortController().signal, 500);
    const guard = setTimeout(() => {}, 600);
    try { assert.equal(await result, 'new'); } finally { clearTimeout(guard); }
    assert.equal(sockets.length, 2);
    assert.deepEqual(sockets[1].order, [...ids, 'stop']);
  }
});

test('a newer turn evicts cached audio but preserves its dedup key; byte overflow also retains the key', async () => {
  for (const byteLimit of [32, 2048]) {
    const cache = createTurnReplay({ now: Date.now, byteLimit });
    const old = cache.reserve('dev', 'boot', '1', 'old');
    const ws = { json() {}, probe() {} };
    const record = cache.record(ws, old, 'pcm', () => {});
    record.json({ session_id: 'old', type: 'stt', text: 'speech' });
    record.json({ session_id: 'old', type: 'tts', state: 'skipped' });
    cache.disconnect(old.entry);
    if (byteLimit === 32) assert.equal(old.entry.reply, null);
    else assert.ok(old.entry.reply);
    const current = cache.reserve('dev', 'boot', '2', 'new');
    assert.equal(old.entry.reply, null);
    assert.equal(cache.reserve('dev', 'boot', '1', 'new').owner, false);
    assert.equal(await cache.deliver(ws, old.entry, 'pcm', 'new', new AbortController().signal), 'duplicate_turn');
    cache.finish(current);
  }
});

test('partial TTS followed by failure keeps only the dedup key', async () => {
  for (const terminal of [{ state: 'stop', aborted: true }, { state: 'skipped', reason: 'tts_failed' }]) {
    const cache = createTurnReplay({ now: Date.now });
    const claim = cache.reserve('board', 'boot', '1', 'original');
    const ws = { json() {}, binary() {} };
    const record = cache.record(ws, claim, 'hash', () => assert.fail('no delivery probe'));
    record.json({ type: 'tts', state: 'start' });
    record.binary(Buffer.alloc(640));
    record.json({ type: 'tts', ...terminal });
    cache.disconnect(claim.entry);
    assert.equal(claim.entry.reply, null);
    assert.equal(cache.reserve('board', 'boot', '1', 'next').owner, false);
    assert.equal(await cache.deliver(ws, claim.entry, 'hash', 'next', new AbortController().signal), 'duplicate_turn');
  }
});

test('a newer turn interrupts an outstanding replay before its next frame', async () => {
  const cache = createTurnReplay({ now: Date.now });
  const claim = cache.reserve('d', 'b', '1', 's1');
  const ws = { json() {}, binary() {}, probe() {} };
  const record = cache.record(ws, claim, 'hash', () => {});
  record.json({ type: 'tts', state: 'start' });
  record.binary(Buffer.alloc(640));
  record.binary(Buffer.alloc(640));
  record.json({ type: 'tts', state: 'stop' });
  cache.disconnect(claim.entry);
  let count = 0;
  ws.binary = () => { count++; };
  const retry = cache.deliver(ws, claim.entry, 'hash', 's2', new AbortController().signal);
  assert.equal(cache.reserve('d', 'b', '2', 's3').owner, true);
  await assert.rejects(retry, { name: 'AbortError' });
  assert.equal(count, 1);
  assert.equal(claim.entry.reply, null);
});
