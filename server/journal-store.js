'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Single writer per volume. The active JSONL segment and every closed segment
// are durable records. Only the in-memory read window can evict entries,
// while cumulative duration counters span every archived and active segment.
function journalStore(file, capacity) {
  const active = path.resolve(file);
  const archive = active + '.archive';
  const parent = path.dirname(active);
  let recent = [], segment = [], generation = 0;
  let totalDurationMs = 0;
  let durationByDevice = new Map();
  let durationLog = [];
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
    const ts = typeof row.timestamp === 'number' && Number.isFinite(row.timestamp) ? row.timestamp : 0;
    durationLog.push({ deviceId: row.deviceId, ts, ms: row.durationMs });
    if (durationLog.length > 50000) {
      durationLog = durationLog.slice(-40000);
    }
  }

  async function load() {
    if (initialized) return;
    const files = (await optional(() => fs.readdir(archive), []))
      .filter(name => /^\d{12}\.jsonl$/.test(name)).sort();
    generation = Number(files.at(-1)?.slice(0, 12) || 0);

    totalDurationMs = 0;
    durationByDevice = new Map();
    durationLog = [];

    const archivedSegments = [];
    for (let i = 0; i < files.length; i++) {
      const rows = await read(path.join(archive, files[i]));
      for (const row of rows) indexDurationRow(row);
      archivedSegments.push(rows);
    }

    segment = await optional(() => read(active), []);
    for (const row of segment) indexDurationRow(row);

    recent = segment.slice(-capacity);
    for (let i = archivedSegments.length - 1; i >= 0 && recent.length < capacity; i--) {
      recent = archivedSegments[i].concat(recent).slice(-capacity);
    }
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

  return {
    append: row => serialize(() => commit(row)),
    list: (limit, deviceId) => serialize(() => {
      const scoped = recent.filter(row => !deviceId || row.deviceId === deviceId);
      const entries = scoped.slice(-limit).reverse();
      return { total: scoped.length, count: entries.length, entries };
    }),
    sumDuration: (deviceId, sinceMs) => serialize(() => ({
      totalDurationMs: computeDuration(undefined, sinceMs),
      deviceDurationMs: deviceId ? computeDuration(deviceId, sinceMs) : computeDuration(undefined, sinceMs)
    })),
    flush: () => tail,
    status: () => ({ journalStorage: 'jsonl', journalStorageError: failed, journalMax: capacity })
  };
}

module.exports = { journalStore };
