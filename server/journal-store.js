'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const UUID_TMP_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;

// Single writer per volume. The active JSONL segment and every closed segment
// are durable records. Only the in-memory read window can evict entries,
// while cumulative duration counters span every archived and active segment.
function journalStore(file, capacity, windowSince) {
  const active = path.resolve(file);
  const archive = active + '.archive';
  const parent = path.dirname(active);
  const prefix = path.basename(active) + '.';
  let recent = [], segment = [], generation = 0;
  let totalDurationMs = 0;
  let durationByDevice = new Map();
  let durationLog = [];
  let durationLogTruncated = false;
  let nextPrune = 10000;
  let initialized = false, failed = false, tail = Promise.resolve();

  async function optional(readFn, otherwise) {
    try { return await readFn(); }
    catch (err) {
      if (err.code === 'ENOENT') return otherwise;
      throw err;
    }
  }

  async function read(targetFile) {
    const data = await fs.readFile(targetFile, 'utf8');
    return data.split('\n').filter(Boolean).map(line => {
      const row = JSON.parse(line);
      if (!row.id || !row.deviceId || row.executed !== false || row.shadow?.executed !== false) {
        throw new Error('Invalid journal record');
      }
      return row;
    });
  }

  function indexDurationRow(row) {
    if (typeof row.durationMs !== 'number' || !Number.isFinite(row.durationMs) || row.durationMs < 0) {
      return;
    }
    totalDurationMs += row.durationMs;
    durationByDevice.set(row.deviceId, (durationByDevice.get(row.deviceId) || 0) + row.durationMs);
    const since = windowSince?.();
    if (since === 0) {
      durationLogTruncated = true;
      return;
    }
    const ts = typeof row.timestamp === 'number' && Number.isFinite(row.timestamp) ? row.timestamp : 0;
    if (since && ts < since) {
      durationLogTruncated = true;
      return;
    }
    durationLog.push({ deviceId: row.deviceId, ts, ms: row.durationMs });
    if (since && durationLog.length >= nextPrune) {
      const before = durationLog.length;
      durationLog = durationLog.filter(item => item.ts >= since);
      if (durationLog.length < before) durationLogTruncated = true;
      nextPrune = durationLog.length + 10000;
    }
  }

  async function cleanupStaleTempFiles(allTmp = false) {
    const leftovers = await optional(() => fs.readdir(parent), []);
    await Promise.all(leftovers
      .filter(name => name.startsWith(prefix) && (allTmp ? name.endsWith('.tmp') : UUID_TMP_RE.test(name.slice(prefix.length))))
      .map(name => fs.rm(path.join(parent, name), { force: true })));
  }

  async function load() {
    if (initialized) return;
    // Remove crash-left UUID temp files created by commit() under the single-writer contract.
    await cleanupStaleTempFiles(false);
    const files = (await optional(() => fs.readdir(archive), []))
      .filter(name => /^\d{12}\.jsonl$/.test(name)).sort();
    generation = Number(files.at(-1)?.slice(0, 12) || 0);

    totalDurationMs = 0;
    durationByDevice = new Map();
    durationLog = [];
    durationLogTruncated = false;

    nextPrune = 10000;
    recent = [];
    for (const name of files) {
      const rows = await read(path.join(archive, name));
      for (const row of rows) indexDurationRow(row);
      recent = recent.concat(rows).slice(-capacity);
    }

    segment = await optional(() => read(active), []);
    for (const row of segment) indexDurationRow(row);

    recent = recent.concat(segment).slice(-capacity);
    initialized = true;
  }

  async function syncDir(dir) {
    if (process.platform === 'win32') return;
    const handle = await fs.open(dir, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
  }

  async function commit(row) {
    const rotate = segment.length >= capacity;
    const next = rotate ? [row] : segment.concat(row);
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    const temp = active + '.' + randomUUID() + '.tmp';
    const handle = await fs.open(temp, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(next.map(item => JSON.stringify(item) + '\n').join(''));
        await handle.sync();
      } finally { await handle.close(); }
      if (rotate) {
        await fs.mkdir(archive, { recursive: true, mode: 0o700 });
        const destination = path.join(archive, String(generation + 1).padStart(12, '0') + '.jsonl');
        // If the process dies here, load() still finds the old records in the archive.
        await fs.rename(active, destination);
        await syncDir(archive);
        await syncDir(parent);
        generation++;
      }
      await fs.rename(temp, active);
      await syncDir(parent);
    } finally {
      await fs.rm(temp, { force: true });
    }
    segment = next;
    recent = recent.concat(row).slice(-capacity);
    indexDurationRow(row);
  }

  function serialize(action) {
    const job = tail.then(async () => {
      try {
        await load();
        const result = await action();
        failed = false;
        return result;
      } catch (err) {
        initialized = false;
        failed = true;
        throw err;
      }
    });
    tail = job.catch(() => {});
    return job;
  }

  function computeDuration(deviceId, sinceMs) {
    if (typeof sinceMs === 'number' && Number.isFinite(sinceMs) && sinceMs > 0) {
      let sum = 0;
      for (const item of durationLog) {
        if (item.ts >= sinceMs && (!deviceId || item.deviceId === deviceId)) {
          sum += item.ms;
        }
      }
      return sum;
    }
    if (deviceId) return durationByDevice.get(deviceId) || 0;
    return totalDurationMs;
  }

  async function scanDurationFiles(deviceId, sinceMs) {
    let total = 0;
    let scoped = 0;
    const files = (await optional(() => fs.readdir(archive), []))
      .filter(name => /^\d{12}\.jsonl$/.test(name)).sort();
    const targets = files.map(name => path.join(archive, name));
    targets.push(active);
    for (const target of targets) {
      const rows = await optional(() => read(target), []);
      for (const row of rows) {
        if (typeof row.durationMs !== 'number' || !Number.isFinite(row.durationMs) || row.durationMs < 0) continue;
        const ts = typeof row.timestamp === 'number' && Number.isFinite(row.timestamp) ? row.timestamp : 0;
        if (sinceMs && ts < sinceMs) continue;
        total += row.durationMs;
        if (!deviceId || row.deviceId === deviceId) scoped += row.durationMs;
      }
    }
    return { totalDurationMs: total, deviceDurationMs: scoped };
  }

  function durations(deviceId, sinceMs) {
    const total = computeDuration(undefined, sinceMs);
    return {
      totalDurationMs: total,
      deviceDurationMs: deviceId ? computeDuration(deviceId, sinceMs) : total
    };
  }

  return {
    append: row => serialize(() => commit(row)),
    list: (limit, deviceId) => serialize(() => {
      const scoped = recent.filter(row => !deviceId || row.deviceId === deviceId);
      const entries = scoped.slice(-limit).reverse();
      return { total: scoped.length, count: entries.length, entries };
    }),
    sumDuration: (deviceId, sinceMs) => serialize(async () => {
      const windowed = typeof sinceMs === 'number' && Number.isFinite(sinceMs) && sinceMs > 0;
      const floor = windowSince?.();
      if (windowed && durationLogTruncated && (floor === 0 || (floor && sinceMs < floor))) {
        return scanDurationFiles(deviceId, sinceMs);
      }
      return durations(deviceId, sinceMs);
    }),
    cachedDuration: (deviceId, sinceMs) => initialized ? durations(deviceId, sinceMs) : null,
    clear: () => serialize(async () => {
      // Explicit operator deletion removes the active segment, every archived
      // segment, and any crash-left temporary files. Serialized with appends
      // so a completed DELETE cannot be followed by a late write from the queue.
      await fs.rm(active, { force: true });
      await fs.rm(archive, { recursive: true, force: true });
      await cleanupStaleTempFiles(true);
      recent = [];
      segment = [];
      generation = 0;
      totalDurationMs = 0;
      durationByDevice = new Map();
      durationLog = [];
      durationLogTruncated = false;
      nextPrune = 10000;
      initialized = true;
      failed = false;
      return { deleted: true };
    }),
    flush: () => tail,
    status: () => ({ journalStorage: 'jsonl', journalStorageError: failed, journalMax: capacity })
  };
}

module.exports = { journalStore };
