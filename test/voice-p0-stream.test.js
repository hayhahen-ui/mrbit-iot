'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { openDeepgram } = require('../server/deepgram');

function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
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


test('timed ASR overlap merges cumulative and shifted finals, but retains adjacent repetition', async t => {
  const { sockets: [ws], stream } = fixture(t);
  ws.open();
  for (let i = 0; i < 50; i++) stream.send(frame(1));
  const result = stream.finish(new AbortController().signal);
  ws.message(final('xin', 0, 0.2));
  ws.message(final('chào', 0.2, 0.2));
  ws.message(final('xin chào', 0, 0.4));
  ws.message(final('chào bạn', 0.3, 0.3));
  ws.message(final('bạn', 0.6, 0.4));
  ws.message({ type: 'Metadata', duration: 1 });
  assert.equal(await result, 'xin chào bạn bạn');
});

for (const [label, metadata, finalEnd, accepted] of [
  ['final coverage exactly one frame below the 90% gate', 1, 0.88, true],
  ['final coverage one sample beyond the allowance', 1, 0.88 - 1 / 16000, false],
  ['metadata exactly one frame short', 0.98, 1, true],
  ['metadata exactly one frame long', 1.02, 1, true],
  ['metadata one sample above upper tolerance', 1.02 + 1 / 16000, 1, false],
  ['metadata one sample below lower tolerance', 0.98 - 1 / 16000, 1, false],
  ['metadata materially truncated', 0.75, 1, false],
]) {
  test(`ASR duration: ${label}`, async t => {
    const { sockets: [ws], stream } = fixture(t);
    ws.open();
    for (let i = 0; i < 50; i++) stream.send(frame(1));
    const result = stream.finish(new AbortController().signal);
    ws.message(final('complete', 0, finalEnd));
    ws.message({ type: 'Metadata', duration: metadata });
    assert.equal(await result, accepted ? 'complete' : null);
    assert.equal(stream.reason(), accepted ? null : 'duration_short');
  });
}
