'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTurnReplay } = require('../server/turn-replay');

test('superseded turns do not consume replay capacity until TTL', () => {
  let now = 0;
  const replay = createTurnReplay({ now: () => now, capacity: 2048, ttl: 300000 });

  for (let i = 0; i < 2050; i += 1) {
    const claim = replay.reserve('device-a', 'boot-a', String(i), 'session-a');
    assert.ok(claim, `turn ${i} should reserve`);
    replay.finish(claim, false);
  }
});

test('invalidating a device allows a fresh turn key immediately', () => {
  let now = 0;
  const replay = createTurnReplay({ now: () => now, capacity: 4, ttl: 300000 });
  const first = replay.reserve('device-a', 'boot-a', '1', 'session-a');
  assert.ok(first);
  const recorder = replay.record({
    json() { return true; },
    binary() { return Promise.resolve(); },
    probe() {}
  }, first, 'fingerprint', () => {});
  recorder.json({ type: 'stt', text: 'one' });
  recorder.json({ type: 'translation', text: 'uno' });
  recorder.json({ type: 'tts', state: 'skipped', reason: 'unmatched' });
  replay.disconnect(first.entry);

  const second = replay.reserve('device-a', 'boot-a', '2', 'session-b');
  assert.ok(second);
  assert.equal(second.owner, true);
  assert.equal(replay.reserve('device-a', 'boot-a', '2', 'session-b').owner, false);
});

test('per-device tombstone cap blocks abusive device without starving other devices', () => {
  let now = 0;
  const replay = createTurnReplay({
    now: () => now,
    capacity: 8,
    ttl: 300000,
    maxTombstones: 10,
    maxTombstonesPerDevice: 4
  });

  // Abusive device fills its own 4 tombstone slots plus 1 active entry.
  for (let i = 0; i < 5; i += 1) {
    const claim = replay.reserve('device-a', 'boot-a', String(i), 'session-a');
    assert.ok(claim, `device-a turn ${i} should reserve`);
    replay.finish(claim, false);
  }
  assert.equal(replay.reserve('device-a', 'boot-a', '5', 'session-a'), null);

  // Victim device still reserves cleanly using remaining global capacity.
  const victim = replay.reserve('device-b', 'boot-b', '1', 'session-b');
  assert.equal(victim?.owner, true);
  replay.finish(victim, false);

  // After TTL expires (before timers run), lazy sweep frees device-a's tombstones.
  now = 300001;
  const recovered = replay.reserve('device-a', 'boot-a', '6', 'session-a');
  assert.equal(recovered?.owner, true);
});

test('superseded tombstone preserves fingerprint for turn_conflict detection', async () => {
  let now = 0;
  const replay = createTurnReplay({ now: () => now, capacity: 4, ttl: 300000 });
  const first = replay.reserve('device-a', 'boot-a', '1', 'session-a');
  assert.ok(first);
  const fp1 = replay.fingerprint('vi', 'ko', Buffer.alloc(640, 1));
  const fp2 = replay.fingerprint('vi', 'ko', Buffer.alloc(640, 2));
  const recorder = replay.record({
    json() { return true; },
    binary() { return Promise.resolve(); },
    probe() {}
  }, first, fp1, () => {});
  recorder.json({ type: 'tts', state: 'skipped', reason: 'unmatched' });
  replay.disconnect(first.entry);

  // Supersede turn 1 with turn 2 so turn 1 moves into tombstones.
  const second = replay.reserve('device-a', 'boot-a', '2', 'session-b');
  assert.equal(second?.owner, true);

  const retry = replay.reserve('device-a', 'boot-a', '1', 'session-c');
  assert.equal(retry?.owner, false);
  const codeConflict = await replay.deliver({}, retry.entry, fp2, 'session-c', new AbortController().signal);
  assert.equal(codeConflict, 'turn_conflict');
  const codeDup = await replay.deliver({}, retry.entry, fp1, 'session-c', new AbortController().signal);
  assert.equal(codeDup, 'duplicate_turn');
});
