'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { journalStore } = require('../server/journal-store');

test('ASR quota window stays exact after the in-memory duration index is bounded', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mrbit-duration-window-'));
  const file = path.join(dir, 'usage.jsonl');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const base = Date.now() - 60001;
  const rows = [];
  for (let i = 0; i < 50001; i += 1) {
    rows.push(JSON.stringify({
      id: `r-${i}`,
      deviceId: i % 2 ? 'device-a' : 'device-b',
      timestamp: base + i,
      durationMs: 1,
      executed: false,
      shadow: { executed: false }
    }));
  }
  await fs.writeFile(file, rows.join('\n') + '\n');

  const store = journalStore(file, 500);
  const all = await store.sumDuration('device-a', 0);
  const window = await store.sumDuration('device-a', base);
  assert.deepEqual(all, { totalDurationMs: 50001, deviceDurationMs: 25000 });
  assert.deepEqual(window, { totalDurationMs: 50001, deviceDurationMs: 25000 });
});

test('journal clear removes crash-left temporary files containing records', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mrbit-journal-clear-'));
  const file = path.join(dir, 'journal.jsonl');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  await fs.mkdir(dir, { recursive: true });
  const tmp = `${file}.crash-left.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ text: 'private child speech' }));
  const store = journalStore(file, 10);
  await store.clear();
  await assert.rejects(fs.access(tmp), { code: 'ENOENT' });
});

test('journal load removes crash-left UUID temp files and leaves unrelated files intact', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mrbit-journal-load-tmp-'));
  const file = path.join(dir, 'journal.jsonl');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const uuidTmp = `${file}.12345678-1234-4234-8234-123456789abc.tmp`;
  const otherFile = `${file}.notes.txt`;
  await fs.writeFile(uuidTmp, '{"partial":true');
  await fs.writeFile(otherFile, 'keep');

  const store = journalStore(file, 10);
  const res = await store.list(10);
  assert.equal(res.count, 0);
  await assert.rejects(fs.access(uuidTmp), { code: 'ENOENT' });
  assert.equal(await fs.readFile(otherFile, 'utf8'), 'keep');
});

test('failed recordAsr never inflates quota cache and listJournal does not overwrite window cache', async t => {
  const { createTradeService } = require('../server/trade');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mrbit-quota-rollback-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const blockingFile = path.join(dir, 'not-a-dir');
  await fs.writeFile(blockingFile, 'x');
  const badTrade = createTradeService({
    env: { JOURNAL_FILE: path.join(blockingFile, 'journal.jsonl'), JOURNAL_MAX: '5', ASR_MAX_MINUTES: '1' },
    now: () => 1700000000000
  });
  await assert.rejects(badTrade.recordAsr('dev-1', 120000, '1'));
  assert.equal(badTrade.getStatus().asrJournalFailures, 1);
  assert.equal(badTrade.getStatus().journalStorageError, true);
  assert.equal(badTrade.getStatus().asrQuotaExceeded, false);

  let now = 100000;
  const goodFile = path.join(dir, 'good.jsonl');
  const goodTrade = createTradeService({
    env: { JOURNAL_FILE: goodFile, JOURNAL_MAX: '5', ASR_MAX_MINUTES: '1', ASR_QUOTA_WINDOW_MS: '1000' },
    now: () => now
  });
  await goodTrade.recordAsr('dev-1', 90000, 'old');
  now += 2000;
  await goodTrade.recordAsr('dev-1', 1000, 'fresh');
  const listed = await goodTrade.listJournal(10, 'dev-1');
  assert.equal(listed.asrMinutes, 91000 / 60000);
  assert.equal(listed.asrQuotaExceeded, false);
  assert.equal(goodTrade.getStatus().asrQuotaExceeded, false);
});

test('clearJournal discards an in-flight recordJournal waiting on LLM/shadow', async t => {
  const { createTradeService } = require('../server/trade');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mrbit-clear-race-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let releaseLlm;
  let startedResolve;
  const entered = new Promise(resolve => { startedResolve = resolve; });
  const trade = createTradeService({
    env: { JOURNAL_FILE: path.join(dir, 'journal.jsonl'), JOURNAL_MAX: '10' },
    llm: async () => {
      startedResolve();
      await new Promise(resolve => { releaseLlm = resolve; });
      return 'late summary';
    }
  });
  const pending = trade.recordJournal({ text: 'BUY XAUUSD entry 2300 SL 2290 TP 2320', deviceId: 'dev-1' });
  await entered;
  await trade.clearJournal();
  releaseLlm();
  const result = await pending;
  assert.equal(result.discarded, true);
  assert.equal((await trade.listJournal(10)).count, 0);
});
