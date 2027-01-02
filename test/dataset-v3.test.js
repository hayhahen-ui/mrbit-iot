'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dataset = require('../server/dataset');
const { createServer } = require('../server/gateway');

const REAL_DATASET_PATH = path.join(__dirname, '../server/dataset-v3.json');
const rows = require(REAL_DATASET_PATH);

function loadFixture(t, mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-dataset-v3-'));
  const file = path.join(dir, 'dataset-v3.json');
  t.after(() => {
    dataset.load();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const data = structuredClone(rows);
  mutate(data);
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
  return dataset.load(file);
}

function makeDecimalFixture(t) {
  assert.equal(loadFixture(t, data => {
    data.find(row => row.id === 'g4-toan-0001').final_answer = '1.5';
    data.find(row => row.id === 'g4-toan-0002').final_answer = '1.5 kg';
  }), 3742);
}

test('real server/dataset-v3.json (3,742 rows) matches exact grade/subject/level counts', () => {
  dataset.load(REAL_DATASET_PATH);
  const s = dataset.stats();
  assert.equal(s.version, 'v3');
  assert.equal(s.total, 3742);
  assert.deepEqual(s.grades, [3, 4]);
  assert.equal(s.byGrade[3] ?? s.byGrade['3'], 1250);
  assert.equal(s.byGrade[4] ?? s.byGrade['4'], 2492);
  assert.equal(s.bySubject['Toán'], 2000);
  assert.equal(s.bySubject['Tiếng Việt'], 1742);

  const rawRows = JSON.parse(fs.readFileSync(REAL_DATASET_PATH, 'utf8'));
  const g4Toan = rawRows.filter((r) => Number(r.grade) === 4 && r.subject === 'Toán');
  const g4Tv = rawRows.filter((r) => Number(r.grade) === 4 && r.subject === 'Tiếng Việt');
  assert.equal(g4Toan.length, 1000);
  assert.equal(g4Tv.length, 1492);
  assert.equal(g4Tv.filter((r) => (r.level || 'chuan_sgk') === 'chuan_sgk').length, 992);
  assert.equal(g4Tv.filter((r) => r.level === 'nang_cao').length, 250);
  assert.equal(g4Tv.filter((r) => r.level === 'hoc_sinh_gioi').length, 250);
});

test('dataset v3 stats, grade filtering, decimal preservation, prefix rejection, and load error logging', (t) => {
  // Missing/invalid file logs error and resets count to 0
  const errors = [];
  const origErr = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  t.after(() => { console.error = origErr; });
  assert.equal(dataset.load(path.join(os.tmpdir(), 'does-not-exist-dataset-v3.json')), 0);
  assert.ok(errors.some((msg) => /failed to load/i.test(msg)));

  makeDecimalFixture(t);

  // stats()
  const s = dataset.stats();
  assert.equal(s.version, 'v3');
  assert.equal(s.total, 3742);
  assert.deepEqual(s.grades, [3, 4]);
  assert.deepEqual(s.byGrade, { 3: 1250, 4: 2492 });
  assert.deepEqual(s.bySubject, { 'Toán': 2000, 'Tiếng Việt': 1742 });
  assert.deepEqual(s.byLevel, { chuan_sgk: 2242, nang_cao: 750, hoc_sinh_gioi: 750 });

  // quiz() grade=4 + level=hoc_sinh_gioi returns only matching item and never leaks final_answer
  for (let i = 0; i < 5; i++) {
    const q = dataset.quiz('', '', 'hoc_sinh_gioi', '4');
    assert.ok(q);
    assert.equal(Number(q.grade), 4);
    assert.equal(q.level, 'hoc_sinh_gioi');
    assert.equal(Object.hasOwn(q, 'final_answer'), false);
  }

  // Invalid grade returns null (never unfiltered fallback)
  assert.equal(dataset.quiz('', '', '', '99'), null);
  assert.equal(dataset.quiz('', '', '', 'abc'), null);
  assert.equal(dataset.quiz('', '', '', '3.5'), null);

  // Grade-3 non-regression
  for (const level of ['chuan_sgk', 'nang_cao', 'hoc_sinh_gioi']) {
    const q = dataset.quiz('', '', level, 3);
    assert.ok(q);
    assert.equal(Number(q.grade), 3);
    assert.equal(q.level, level);
  }

  // check(): reject overly short prefixes, preserve decimals, allow thousands & unit omission
  assert.equal(dataset.check('g3-toan-0001', '223 bông').correct, true);
  assert.equal(dataset.check('g3-toan-0001', '223').correct, true);
  assert.equal(dataset.check('g3-toan-0001', '2').correct, false);
  assert.equal(dataset.check('g3-toan-0001', '22').correct, false);

  assert.equal(dataset.check('g3-toan-0003', '73.879').correct, true);
  assert.equal(dataset.check('g3-toan-0003', '73879').correct, true);
  assert.equal(dataset.check('g3-toan-0003', '73').correct, false);

  assert.equal(dataset.check('g3-tiengviet-0005', 'Mười lăm phút').correct, true);
  assert.equal(dataset.check('g3-tiengviet-0005', 'Mười').correct, false);

  assert.equal(dataset.check('g4-toan-0001', '1.5').correct, true);
  assert.equal(dataset.check('g4-toan-0001', '15').correct, false);

  assert.equal(dataset.check('g4-toan-0002', '1.5 kg').correct, true);
  assert.equal(dataset.check('g4-toan-0002', '1.5').correct, true);
  assert.equal(dataset.check('g4-toan-0002', '15').correct, false);
});

test('dataset v3 HTTP routes and web assets pass end-to-end', async (t) => {
  makeDecimalFixture(t);
  const server = createServer({ env: {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  // /api/dataset/stats
  const statsRes = await fetch(origin + '/api/dataset/stats');
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();
  assert.equal(stats.version, 'v3');
  assert.deepEqual(stats.grades, [3, 4]);
  assert.equal(stats.byGrade['3'], 1250);
  assert.equal(stats.byGrade['4'], 2492);

  // /api/dataset/quiz grade=4&level=hoc_sinh_gioi
  const quizRes = await fetch(origin + '/api/dataset/quiz?grade=4&level=hoc_sinh_gioi');
  assert.equal(quizRes.status, 200);
  const q = await quizRes.json();
  assert.equal(Number(q.grade), 4);
  assert.equal(q.level, 'hoc_sinh_gioi');
  assert.equal(Object.hasOwn(q, 'final_answer'), false);

  // Invalid grade -> 404
  const badGradeRes = await fetch(origin + '/api/dataset/quiz?grade=99');
  assert.equal(badGradeRes.status, 404);

  // /api/dataset/check
  const okCheck = await fetch(origin + '/api/dataset/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'g4-toan-0001', answer: '1.5' })
  });
  assert.equal(okCheck.status, 200);
  assert.equal((await okCheck.json()).correct, true);

  const badCheck = await fetch(origin + '/api/dataset/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'g4-toan-0001', answer: '15' })
  });
  assert.equal(badCheck.status, 200);
  assert.equal((await badCheck.json()).correct, false);

  // Web assets /dataset and /dataset.js
  const htmlRes = await fetch(origin + '/dataset');
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /id="grade"/);
  assert.match(html, /lớp 3–4/);

  const jsRes = await fetch(origin + '/dataset.js');
  assert.equal(jsRes.status, 200);
  const js = await jsRes.text();
  assert.match(js, /grade: grade.value/);
  assert.match(js, /byGrade/);
  assert.match(js, /!res\.ok/);
});

for (const [reason, mutate] of [
  ['missing row', data => data.pop()],
  ['duplicate ID', data => { data[1].id = data[0].id; }],
  ['wrong grade', data => { data[0].grade = 4; }],
  ['wrong subject', data => { data[0].subject = 'Tiếng Việt'; }],
  ['invalid topic', data => { data[0].topic = ''; }],
  ['invalid level', data => { data[0].level = 'unknown'; }],
  ['swapped level counts', data => {
    data[0].level = 'nang_cao';
    data.find(row => row.grade === 4 && row.level === 'nang_cao').level = 'chuan_sgk';
  }]
]) {
  test('dataset rejects ' + reason + ' before publishing any rows', t => {
    const log = t.mock.method(console, 'error', () => {});
    assert.equal(loadFixture(t, mutate), 0);
    assert.equal(log.mock.callCount(), 1);
    assert.equal(dataset.count(), 0);
    assert.equal(dataset.check(rows[0].id, rows[0].final_answer), null);
    assert.equal(dataset.quiz(), null);
  });
}

test('every reference answer passes, including the 47 single-letter choices', () => {
  assert.equal(rows.length, 3742);
  for (const row of rows) {
    assert.deepEqual(dataset.check(row.id, row.final_answer), {
      correct: true, finalAnswer: row.final_answer, explanation: row.answer_explanation
    }, row.id);
  }
});

test('no partial answers across all 3,742 questions, including every truncated text prefix', () => {
  for (const row of rows) {
    const text = row.final_answer.trim().replace(/\.$/, '').trim();
    for (let end = 1; end < text.length; end++) {
      const prefix = text.slice(0, end);
      if (!dataset.check(row.id, prefix).correct) continue;
      // The only allowed shorter response is the full value of a single quantity.
      assert.equal(row.subject, 'Toán', row.id);
      assert.match(prefix.trim(), /^-?\d+(?:[.,]\d+)*$/, row.id);
      assert.match(text.slice(end).trim(), /^[\p{L}²³/-]+(?: [\p{L}²³/-]+)*$/u, row.id);
    }
  }
});

test('a quotient by itself never earns credit for quotient and remainder', () => {
  const remainders = rows.filter(row => row.final_answer.includes(' bao, dư '));
  assert.equal(remainders.length, 250);
  for (const row of remainders) {
    for (const prefix of [row.final_answer.split(' ')[0], row.final_answer.split(',')[0]]) {
      assert.equal(dataset.check(row.id, prefix).correct, false, row.id);
    }
  }
});

test('empty, generic and non-scalar answers cannot pass by coercion', () => {
  for (const row of rows) {
    for (const answer of ['', '   ', '.', '...', 'ok', 'đáp án', 'em không biết', null, [row.final_answer], {}]) {
      assert.equal(dataset.check(row.id, answer).correct, false, row.id);
    }
  }
});

test('decimal comma and decimal dot are equivalent, malformed grouping is rejected', () => {
  assert.equal(dataset.check('g4-toan-0016', '19.1 KG').correct, true);
  assert.equal(dataset.check('g4-toan-0016', '19,1kg').correct, true);
  assert.equal(dataset.check('g4-toan-0016', 19.1).correct, true);
  assert.equal(dataset.check('g4-toan-0091', '112200000 đồng').correct, true);
  for (const input of ['112,200,000', '1122.00.000', '112.200', '112.200.00', '112 200']) {
    assert.equal(dataset.check('g4-toan-0091', input).correct, false, input);
  }
});

test('reject wrong, truncated and invented units and partial multi-part quantities', () => {
  for (const input of ['19', '19,1 g', '19,1 k', '191 kg', '19,1 kg gạo']) {
    assert.equal(dataset.check('g4-toan-0016', input).correct, false, input);
  }
  assert.equal(dataset.check('g4-toan-0199', '18,75 m').correct, false);
  assert.equal(dataset.check('g4-toan-0199', '18.75m²').correct, true);
  assert.equal(dataset.check('g4-toan-0249', '78 m').correct, true);
  const multiple = rows.find(row => row.final_answer.includes('hay 21/2 kg'));
  assert.equal(dataset.check(multiple.id, '10,5').correct, false);
});

test('topic stats split identical names by grade and subject', () => {
  const { byGradeSubject, byTopic } = dataset.stats();
  assert.deepEqual(byGradeSubject, {
    '3|Toán': 1000, '3|Tiếng Việt': 250, '4|Toán': 1000, '4|Tiếng Việt': 1492
  });
  assert.equal(byTopic['3|Tiếng Việt|doc_hieu'], 80);
  assert.equal(byTopic['4|Tiếng Việt|doc_hieu'], 49);
  assert.equal(byTopic['3|Toán|bai_toan_loi_van'], 137);
  assert.equal(byTopic['4|Toán|bai_toan_loi_van'], 252);
  assert.equal(Object.values(byTopic).reduce((a, b) => a + b, 0), 3742);
});

test('quiz rejects invalid filters and mismatched combinations without fallback', () => {
  for (const grade of ['03', '3e0', '4.0', ' 4 ', ' ', false, [3]]) {
    assert.equal(dataset.quiz('', '', '', grade), null);
  }
  for (const filters of [
    ['Toan'], ['Toán', 'missing'], ['Toán', 'doc_hieu'], ['', '', 'hsg'],
    ['Tiếng Việt', '', 'nang_cao', 3], ['Toán', 'nhan_chia', '', 4],
    ['Toán', 'nhan_chia', 'hoc_sinh_gioi', 3], [false], ['', 0], ['', '', false]
  ]) assert.equal(dataset.quiz(...filters), null);
});

test('HTTP filters apply together and never fall back on invalid or duplicated parameters', async t => {
  const server = createServer({ env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const api = 'http://127.0.0.1:' + server.address().port + '/api/dataset/';
  for (const query of [
    'subject=other', 'topic=wrong', 'level=wrong', 'grade=4.0', 'grade=3&grade=4',
    'topic=&topic=wrong', 'level=chuan_sgk&level=wrong', 'grade=4&topic=nhan_chia',
    'grade=3&subject=Tiếng+Việt&level=hoc_sinh_gioi'
  ]) assert.equal((await fetch(api + 'quiz?' + query)).status, 404, query);
  const filters = { grade: '3', subject: 'Toán', level: 'chuan_sgk', topic: 'nhan_chia' };
  const response = await fetch(api + 'quiz?' + new URLSearchParams(filters));
  assert.equal(response.status, 200);
  const quiz = await response.json();
  for (const [key, value] of Object.entries(filters)) assert.equal(String(quiz[key]), value);
  assert.equal('answer_explanation' in quiz, false);
  for (const [answer, correct] of [['65', false], ['65 bao', false], ['65 bao, dư 2 bao', true]]) {
    const result = await fetch(api + 'check', {
      method: 'POST', body: JSON.stringify({ id: 'g4-toan-0501', answer })
    });
    assert.equal((await result.json()).correct, correct);
  }
  assert.equal((await fetch(api + 'check', { method: 'POST', body: '{' })).status, 400);
});
