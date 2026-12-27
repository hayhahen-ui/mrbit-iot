'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { openDeepgram } = require('../server/deepgram');

function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const sockets = [];
  class Socket extends EventEmitter {
    readyState = 0;
    bufferedAmount = 0;
    writes = [];
    constructor() { super(); sockets.push(this); }
    send(data) {
      this.writes.push({ at: Date.now(), data: Buffer.isBuffer(data) ? data : JSON.parse(data).type });
    }
    terminate() { this.readyState = 3; this.emit('close', 1006); }
    open() { this.readyState = 1; this.emit('open'); }
    message(value) { this.emit('message', Buffer.from(JSON.stringify(value))); }
  }
  const stream = openDeepgram('fixture-key', 'vi', 20000, Socket, options);
  const tick = ms => t.mock.timers.tick(ms);
  t.after(() => stream.cancel());
  return { sockets, stream, tick };
}
const frame = n => Buffer.alloc(640, n);
const final = (text, start, duration) => ({ type: 'Results', is_final: true, start, duration,
  channel: { alternatives: [{ transcript: text }] } });

test('silent upstream through 12–15 seconds receives KeepAlive before idle close; healthy turn can finish', async t => {
  const { sockets, stream, tick } = fixture(t, { keepAliveMs: 8000 });
  const [ws] = sockets;
  ws.open();
  const started = Date.now();
  tick(5100);
  stream.send(frame(0));
  tick(6900); // 12s: the old tick at 8s skipped because PCM was recent
  assert.deepEqual(ws.writes.map(m => m.data), [frame(0)]);
  tick(1100); // 13.1s: idle KeepAlive must be sent, not delayed until 16s
  assert.equal(ws.writes.at(-1).data, 'KeepAlive');
  assert.equal(ws.writes.at(-1).at - started, 13100);
  tick(1900);
  assert.equal(stream.reason(), null);
  stream.send(frame(7));
  const result = stream.finish(new AbortController().signal, 100);
  ws.message(final('complete', 0, 0.04));
  ws.message({ type: 'Metadata', duration: 0.04 });
  assert.equal(await result, 'complete');
  assert.equal(sockets.length, 1);
});

test('never-ending upstream silence settles at finish deadline, without waiting for the stream lifetime', async t => {
  const { sockets, stream, tick } = fixture(t);
  sockets[0].open();
  stream.send(frame(0));
  for (let i = 0; i < 3; i++) tick(4000);
  tick(3000);
  const result = stream.finish(new AbortController().signal, 100);
  tick(100);
  assert.equal(await result, null);
  assert.equal(stream.reason(), 'finish_timeout');
});

test('disconnect and stop in backoff replay the full long turn exactly once; old and duplicate finals are ignored', async t => {
  const { sockets, stream, tick } = fixture(t, { reconnectBaseMs: 25, maxBufferedBytes: 128 * 1024 });
  const [old] = sockets;
  old.open();
  const sent = Array.from({ length: 750 }, (_, i) => frame(i % 251));
  for (const block of sent) stream.send(block);
  old.message(final('discard this generation', 0, 5));
  old.terminate();
  const remaining = frame(253);
  stream.send(remaining);
  const result = stream.finish(new AbortController().signal, 1000);
  assert.equal(sockets.length, 1);
  tick(25);
  const [, fresh] = sockets;
  fresh.open();
  old.message({ type: 'Metadata', duration: 15 });
  old.message(final('obsolete', 0, 15));
  for (let i = 0; i < 15; i++) tick(5);
  const audio = fresh.writes.filter(m => Buffer.isBuffer(m.data)).map(m => m.data);
  assert.deepEqual(audio, [...sent, remaining]);
  assert.equal(fresh.writes.filter(m => m.data === 'CloseStream').length, 1);
  fresh.message(final('repeat', 7, 8.02));
  fresh.message(final('repeat', 0, 7));
  fresh.message(final('repeat', 0, 7));
  fresh.message({ type: 'Metadata', duration: 15.02 });
  assert.equal(await result, 'repeat repeat');
});

test('send detecting a closing transport does not append one PCM frame twice', async t => {
  const { sockets, stream } = fixture(t);
  const [old] = sockets;
  old.open();
  stream.send(frame(1));
  old.readyState = 2; // close event has not yet fired
  stream.send(frame(2));
  const [, fresh] = sockets;
  fresh.open();
  assert.deepEqual(fresh.writes.map(m => m.data), [frame(1), frame(2)]);
  const result = stream.finish(new AbortController().signal);
  fresh.message(final('ok', 0, 0.04));
  fresh.message({ type: 'Metadata', duration: 0.04 });
  assert.equal(await result, 'ok');
});

test('untimed finals keep arrival order and repeated speech; only timestamped duplicates are dropped', async t => {
  const { sockets, stream } = fixture(t);
  const [ws] = sockets;
  ws.open();
  stream.send(frame(1));
  const result = stream.finish(new AbortController().signal);
  ws.message(final('very'));
  ws.message(final('very'));
  ws.message(final('good', 0, 0.02));
  ws.message(final('good', 0, 0.02));
  ws.message({ type: 'Metadata', duration: 0.02 });
  assert.equal(await result, 'very very good');
});

test('async write failure retires the sender even without close; repeat finish shares one completion', async t => {
  const { sockets, stream } = fixture(t);
  const first = sockets[0];
  first.open();
  let failed;
  first.send = (_, cb) => { failed = cb; };
  stream.send(frame(8));
  failed(new Error('write failed'));
  const next = sockets[1];
  stream.send(frame(9));
  const p = stream.finish(new AbortController().signal);
  const q = stream.finish(new AbortController().signal);
  next.open();
  failed(new Error('stale'));
  assert.deepEqual(next.writes.map(x => x.data), [frame(8), frame(9), 'CloseStream']);
  next.message(final('yes', 0, 0.04));
  next.message({ type: 'Metadata', duration: 0.04 });
  assert.deepEqual(await Promise.all([p, q]), ['yes', 'yes']);
});

test('a one-frame truncation cannot be accepted as a complete long turn', async t => {
  const { sockets, stream } = fixture(t);
  const [ws] = sockets;
  ws.open();
  for (let i = 0; i < 750; i++) stream.send(frame(i));
  const result = stream.finish(new AbortController().signal);
  ws.message(final('truncated', 0, 14.98));
  ws.message({ type: 'Metadata', duration: 14.98 });
  assert.equal(await result, null);
  assert.equal(stream.reason(), 'duration_short');
});

test('extended final replaces a shorter prefix at the same timestamp, preserving a repeated word later', async t => {
  const { sockets, stream } = fixture(t);
  const [ws] = sockets;
  ws.open();
  for (let i = 0; i < 3; i++) stream.send(frame(i));
  const result = stream.finish(new AbortController().signal);
  ws.message(final('một', 0, 0.02));
  ws.message(final('một hai', 0, 0.04));
  ws.message(final('một', 0, 0.02));
  ws.message(final('hai', 0.04, 0.02));
  ws.message({ type: 'Metadata', duration: 0.06 });
  assert.equal(await result, 'một hai hai');
});

test('disconnect after CloseStream retries in the original finish budget and discards a late final', async t => {
  const { sockets, stream, tick } = fixture(t, { reconnectBaseMs: 35 });
  const [old] = sockets;
  old.open();
  stream.send(frame(5));
  const result = stream.finish(new AbortController().signal, 100);
  old.terminate();
  tick(35);
  sockets[1].open();
  assert.deepEqual(sockets[1].writes.map(x => x.data), [frame(5), 'CloseStream']);
  old.message({ type: 'Metadata', duration: 0.02 });
  tick(65);
  assert.equal(await result, null);
  assert.equal(stream.reason(), 'finish_timeout');
});

test('cut during the deferred replay flush restarts at zero on the next socket', async t => {
  const { sockets, stream, tick } = fixture(t, { reconnectBaseMs: 10, maxReconnects: 2 });
  const sent = Array.from({ length: 130 }, (_, i) => frame(i));
  sockets[0].open();
  sent.forEach(stream.send);
  sockets[0].terminate();
  const result = stream.finish(new AbortController().signal, 300);
  tick(10);
  sockets[1].open();
  assert.equal(sockets[1].writes.length, 64);
  sockets[1].terminate();
  tick(20);
  sockets[2].open();
  tick(5);
  tick(5);
  assert.deepEqual(sockets[2].writes.map(w => w.data), [...sent, 'CloseStream']);
  assert.equal(sockets[1].writes.length, 64);
  sockets[2].message(final('done', 0, 2.6));
  sockets[2].message({ type: 'Metadata', duration: 2.6 });
  assert.equal(await result, 'done');
});

test('overlapping timed ASR finals merge/dedupe cumulative, subset, and shifted overlaps without dropping adjacent repeats', async t => {
  const { sockets, stream } = fixture(t);
  const [ws] = sockets;
  ws.open();
  for (let i = 0; i < 200; i++) stream.send(frame(1)); // 4.00s
  const result = stream.finish(new AbortController().signal);
  // Cumulative revision supersedes multiple contained segments.
  ws.message(final('xin', 0, 0.5));
  ws.message(final('chào', 0.5, 0.5));
  ws.message(final('xin chào', 0, 1.0));
  // Late subset contained inside retained span is dropped.
  ws.message(final('chào', 0.5, 0.5));
  // Shifted partial overlap merges on unambiguous word suffix/prefix (in-order and out-of-order).
  ws.message(final('tôi đi', 1.0, 0.8));
  ws.message(final('đi làm', 1.5, 0.8));
  ws.message(final('bạn khỏe', 2.8, 0.6));
  ws.message(final('rất vui', 2.3, 0.5)); // adjacent at 2.8 (no overlap)
  // Float rounding boundary: 0.1 + 0.2 vs 0.3 stays disjoint and keeps repeated speech.
  ws.message(final('rất', 3.4, 0.3));
  ws.message(final('rất', 3.7, 0.3));
  ws.message({ type: 'Metadata', duration: 4.0 });
  assert.equal(await result, 'xin chào tôi đi làm rất vui bạn khỏe rất rất');
});

test('out-of-order partial timing overlap merges cleanly on shared suffix/prefix', async t => {
  const { sockets, stream } = fixture(t);
  const [ws] = sockets;
  ws.open();
  for (let i = 0; i < 125; i++) stream.send(frame(2)); // 2.50s
  const result = stream.finish(new AbortController().signal);
  ws.message(final('chào bạn', 1.0, 1.5));
  ws.message(final('xin chào', 0.0, 1.5));
  ws.message({ type: 'Metadata', duration: 2.5 });
  assert.equal(await result, 'xin chào bạn');
});

test('conflicting same-span or unmergeable partial overlap fails with ambiguous_final', async t => {
  for (const segs of [
    [final('xin', 0, 1.0), final('cảm', 0, 1.0)],
    [final('một hai', 0, 1.0), final('ba bốn', 0.5, 1.0)]
  ]) {
    const sockets = [];
    class Socket extends EventEmitter {
      readyState = 0;
      bufferedAmount = 0;
      constructor() { super(); sockets.push(this); }
      send() {}
      terminate() { this.readyState = 3; this.emit('close', 1006); }
      open() { this.readyState = 1; this.emit('open'); }
      message(value) { this.emit('message', Buffer.from(JSON.stringify(value))); }
    }
    const stream = openDeepgram('fixture-key', 'vi', 20000, Socket, { maxReconnects: 0 });
    sockets[0].open();
    for (let i = 0; i < 75; i++) stream.send(frame(1));
    const res = stream.finish(new AbortController().signal);
    for (const seg of segs) sockets[0].message(seg);
    assert.equal(await res, null);
    assert.equal(stream.reason(), 'ambiguous_final');
  }
});

test('Metadata duration tolerance enforces strict 5ms boundary across short and long clips', async () => {
  const cases = [
    { frames: 1, meta: 0.025, ok: true },
    { frames: 1, meta: 0.015, ok: true },
    { frames: 1, meta: 0.026, ok: false, reason: 'duration_short' },
    { frames: 1, meta: 0.014, ok: false, reason: 'duration_short' },
    { frames: 30, meta: 0.605, ok: true }, // IEEE-754 boundary check
    { frames: 500, meta: 9.995, ok: true },
    { frames: 500, meta: 10.005, ok: true },
    { frames: 500, meta: 9.994, ok: false, reason: 'duration_short' },
    { frames: 500, meta: 10.006, ok: false, reason: 'duration_short' },
    { frames: 500, meta: 5.1, ok: false, reason: 'duration_short' } // previously passed 50% rule
  ];
  for (const c of cases) {
    const sockets = [];
    class Socket extends EventEmitter {
      readyState = 0;
      bufferedAmount = 0;
      constructor() { super(); sockets.push(this); }
      send() {}
      terminate() { this.readyState = 3; this.emit('close', 1006); }
      open() { this.readyState = 1; this.emit('open'); }
      message(value) { this.emit('message', Buffer.from(JSON.stringify(value))); }
    }
    const stream = openDeepgram('fixture-key', 'vi', 20000, Socket, { maxReconnects: 0 });
    sockets[0].open();
    for (let i = 0; i < c.frames; i++) stream.send(frame(3));
    const res = stream.finish(new AbortController().signal);
    sockets[0].message(final('ok', 0, c.frames * 0.02));
    sockets[0].message({ type: 'Metadata', duration: c.meta });
    if (c.ok) {
      assert.equal(await res, 'ok', `expected pass for frames=${c.frames} meta=${c.meta}`);
    } else {
      assert.equal(await res, null, `expected fail for frames=${c.frames} meta=${c.meta}`);
      assert.equal(stream.reason(), c.reason);
    }
  }
});

test('final-tail coverage tolerance uses 5ms + min(20ms, 10% clip length) and skips mixed timed/untimed', async () => {
  const cases = [
    { frames: 500, end: 9.975, ok: true }, // 10.0s - 0.025s
    { frames: 500, end: 9.974, ok: false, reason: 'incomplete_final' },
    { frames: 5, end: 0.085, ok: true },   // 0.10s - (0.005 + 0.010)
    { frames: 5, end: 0.084, ok: false, reason: 'incomplete_final' },
    { frames: 500, end: 1.0, extraSilentEnd: 10.0, ok: true }, // empty timed final acknowledges silence
    { frames: 500, end: 1.0, untimed: true, ok: true } // mixed timing skips tail check
  ];
  for (const c of cases) {
    const sockets = [];
    class Socket extends EventEmitter {
      readyState = 0;
      bufferedAmount = 0;
      constructor() { super(); sockets.push(this); }
      send() {}
      terminate() { this.readyState = 3; this.emit('close', 1006); }
      open() { this.readyState = 1; this.emit('open'); }
      message(value) { this.emit('message', Buffer.from(JSON.stringify(value))); }
    }
    const stream = openDeepgram('fixture-key', 'vi', 20000, Socket, { maxReconnects: 0 });
    sockets[0].open();
    for (let i = 0; i < c.frames; i++) stream.send(frame(4));
    const res = stream.finish(new AbortController().signal);
    sockets[0].message(final('hello', 0, c.end));
    if (c.extraSilentEnd) sockets[0].message(final('', c.end, c.extraSilentEnd - c.end));
    if (c.untimed) sockets[0].message(final('tail'));
    sockets[0].message({ type: 'Metadata', duration: c.frames * 0.02 });
    if (c.ok) {
      assert.equal(await res, c.untimed ? 'hello tail' : 'hello');
    } else {
      assert.equal(await res, null);
      assert.equal(stream.reason(), c.reason);
    }
  }
});
