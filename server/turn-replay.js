'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

// One table per gateway, shared by authenticated sockets. A completed entry is
// a tombstone even if its reply was evicted. Never evict a live reservation.
function createTurnReplay({
  now,
  ttl = 300000,
  capacity = 2048,
  byteLimit = 8 * 1024 * 1024,
  maxTombstones = Math.max(1, capacity * 4),
  maxTombstonesPerDevice = Math.max(1, Math.floor(maxTombstones / 2))
}) {
  const entries = new Map();
  const tombstones = new Map();
  const tombstoneCounts = new Map();
  const latest = new Map();
  let bytes = 0;

  function deleteTombstone(key, entry) {
    if (tombstones.get(key) !== entry) return;
    clearTimeout(entry.timer);
    tombstones.delete(key);
    const next = (tombstoneCounts.get(entry.device) || 1) - 1;
    if (next <= 0) tombstoneCounts.delete(entry.device);
    else tombstoneCounts.set(entry.device, next);
  }

  function sweepExpiredTombstones(at, stopWhenBelow) {
    for (const [k, t] of tombstones) {
      if (t.until <= at) deleteTombstone(k, t);
      if (stopWhenBelow && tombstones.size < stopWhenBelow) break;
    }
  }

  function sweepExpiredEntries(at) {
    for (const [otherKey, entry] of entries) {
      if (entry.until <= at) expire(otherKey, entry);
      if (entries.size < capacity) break;
    }
  }

  function discard(entry) {
    entry.delivery?.abort();
    entry.challenge = null;
    bytes -= entry.size;
    entry.size = 0;
    entry.reply = null;
  }

  function expire(key, entry) {
    if (entries.get(key) !== entry) return;
    if (entry.delivering) return; // keep the reservation until playback settles
    if (latest.get(entry.device) === entry) latest.delete(entry.device);
    clearTimeout(entry.timer);
    discard(entry);
    entries.delete(key);
  }

  function invalidate(device) {
    const old = latest.get(device);
    if (old) {
      // A new turn supersedes the previous one immediately. Keep its dedup
      // key as a cheap tombstone (preserving fingerprint for conflict checks)
      // while removing the audio reservation from the bounded replay table.
      clearTimeout(old.timer);
      old.delivery?.abort();
      discard(old);
      entries.delete(old.key);
      const at = now();
      if (old.until > at) {
        const tombstone = {
          key: old.key,
          device: old.device,
          session: old.session,
          fingerprint: old.fingerprint,
          until: Math.min(old.until, at + ttl),
          done: true,
          confirmed: false,
          retried: true,
          reply: null,
          size: 0
        };
        tombstones.set(old.key, tombstone);
        tombstoneCounts.set(old.device, (tombstoneCounts.get(old.device) || 0) + 1);
        tombstone.timer = setTimeout(() => deleteTombstone(tombstone.key, tombstone), Math.max(0, tombstone.until - at));
        tombstone.timer.unref?.();
      }
    }
    latest.delete(device);
  }

  function reserve(device, boot, id, session) {
    const key = JSON.stringify([device, boot, id]);
    const at = now();
    const tombstone = tombstones.get(key);
    if (tombstone) {
      if (tombstone.until <= at) deleteTombstone(key, tombstone);
      else return { owner: false, entry: tombstone };
    }
    const old = entries.get(key);
    if (old && old.until <= at) expire(key, old);
    if (entries.has(key)) return { owner: false, entry: entries.get(key) };
    if (entries.size >= capacity) {
      // The event loop may not have run the expiry timers yet.
      sweepExpiredEntries(at);
      if (entries.size >= capacity) return null;
    }
    const previous = latest.get(device);
    if (previous && previous.until > at && !tombstones.has(previous.key)) {
      if (tombstones.size >= maxTombstones || (tombstoneCounts.get(device) || 0) >= maxTombstonesPerDevice) {
        sweepExpiredTombstones(at, 0);
      }
      // Fail closed when either the global or per-device tombstone budget is
      // full so a single abusive device cannot exhaust dedup capacity for others
      // and no live tombstone is evicted early.
      if (tombstones.size >= maxTombstones || (tombstoneCounts.get(device) || 0) >= maxTombstonesPerDevice) {
        return null;
      }
    }
    invalidate(device);
    const entry = { key, device, session, until: Infinity, size: 0, reply: [], done: false, confirmed: false };
    latest.set(device, entry);
    entries.set(key, entry);
    return { owner: true, entry };
  }

  function finish(claim, success = false) {
    if (!claim?.owner || claim.entry.done) return;
    const e = claim.entry;
    e.done = true;
    if (!success) discard(e);
    e.until = now() + ttl;
    e.timer = setTimeout(() => expire(e.key, e), ttl);
    e.timer.unref();
  }

  function retain(e, part) {
    if (!e.reply || e.done) return;
    const n = Buffer.isBuffer(part) ? part.length : Buffer.byteLength(JSON.stringify(part));
    if (bytes + n > byteLimit || e.size + n > 1024 * 1024) return discard(e);
    e.reply.push(part);
    e.size += n;
    bytes += n;
  }

  // RFC 6455 ordered delivery: a matching challenge pong after the terminal
  // message proves transport receipt, never that audio was physically played.
  function probe(ws, e) {
    if (!e.reply || e.confirmed || e.retried) return;
    e.challenge = randomBytes(16);
    ws.probe(e.challenge);
  }

  function confirm(entry, pong) {
    if (!entry?.challenge?.equals(pong)) return false;
    entry.confirmed = true;
    entry.challenge = null;
    discard(entry);
    return true;
  }

  function record(ws, claim, fingerprint, onProbe) {
    if (!claim?.owner) return ws;
    const e = claim.entry;
    e.fingerprint = fingerprint;
    let started = false;
    return {
      json(message) {
        const ok = ws.json(message);
        if (e.done || !['stt', 'translation', 'tts'].includes(message.type)) return ok;
        const { session_id, ...body } = message;
        retain(e, body);
        if (body.type === 'tts' && body.state === 'start') started = true;
        if (body.type === 'tts' && ['skipped', 'stop'].includes(body.state)) {
          // A failure after the first audio packet is never a replayable answer.
          finish(claim, !body.aborted && (started ? body.state === 'stop' : body.state === 'skipped'));
          if (e.reply) {
            onProbe(e);
            probe(ws, e);
          }
        }
        return ok;
      },
      binary(frame, signal) {
        retain(e, frame);
        return ws.binary(frame, signal);
      }
    };
  }

  async function deliver(ws, entry, fingerprint, sessionId, signal) {
    if (entry.until <= now()) return 'replay_expired';
    if (!entry.done || entry.delivering) return 'turn_in_progress';
    if (entry.fingerprint && entry.fingerprint !== fingerprint) return 'turn_conflict';
    if (entry.confirmed || !entry.reply || entry.retried || entry.session === sessionId) return 'duplicate_turn';
    // A lost pong while the original client is still connected is not a
    // reason to play the same audio on a second socket.
    if (entry.session && !entry.disconnected) return 'turn_in_progress';
    signal.throwIfAborted();
    entry.retried = true;
    entry.challenge = null;
    entry.delivery = new AbortController();
    signal = AbortSignal.any([signal, entry.delivery.signal]);
    entry.delivering = true;
    try {
      let first = true;
      for (const part of entry.reply) {
        signal.throwIfAborted();
        if (Buffer.isBuffer(part)) {
          if (!first) await wait(20, undefined, { signal });
          first = false;
          await ws.binary(part, signal);
        } else {
          ws.json({ session_id: sessionId, ...part });
        }
      }
      signal.throwIfAborted();
      return null;
    } finally {
      entry.delivery = null;
      entry.delivering = false;
      discard(entry);
      if (entry.until <= now()) expire(entry.key, entry);
    }
  }

  function fingerprint(source, target, pcm) {
    return createHash('sha256').update(JSON.stringify([source, target])).update(pcm).digest('hex');
  }

  function disconnect(entry) {
    if (entry) entry.disconnected = true;
  }

  return { reserve, finish, record, confirm, deliver, fingerprint, disconnect, invalidate };
}

module.exports = { createTurnReplay };
