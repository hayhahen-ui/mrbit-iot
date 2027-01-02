'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dataset = require('../server/dataset');
const { createServer } = require('../server/gateway');

const REAL_DATASET_PATH = path.join(__dirname, '../server/dataset-v3.json');
const HAS_REAL_DATASET = fs.existsSync(REAL_DATASET_PATH);

function makeTempFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-dataset-v3-'));
  const file = path.join(dir, 'dataset-v3.json');
  const rows = [
    {
      id: 'g3-toan-0001',
      grade: 3,
      subject: 'Toán',
      topic: 'bai_toan_loi_van',
      level: 'chuan_sgk',
      difficulty: 'de',
      context: '',
      question: 'Phúc có 356 bông hoa, cho Ngọc 133 bông. Còn lại bao nhiêu bông?',
      answer_explanation: '356 - 133 = 223 bông.',
      final_answer: '223 bông'
    },
    {
      id: 'g3-toan-0002',
      grade: 3,
      subject: 'Toán',
      topic: 'so_va_phep_tinh',
      level: 'nang_cao',
      difficulty: 'trung_binh',
      context: '',
      question: 'Tính 70.000 + 3.879.',
      answer_explanation: '70.000 + 3.879 = 73.879.',
      final_answer: '73.879'
    },
    {
      id: 'g3-tv-0001',
      grade: 3,
      subject: 'Tiếng Việt',
      topic: 'doc_hieu',
      level: 'hoc_sinh_gioi',
      difficulty: 'kho',
      context: 'Buổi sáng kéo dài mười lăm phút.',
      question: 'Buổi sáng kéo dài bao lâu?',
      answer_explanation: 'Theo đoạn văn là mười lăm phút.',
      final_answer: 'Mười lăm phút.'
    },
    {
      id: 'g4-toan-0001',
      grade: 4,
      subject: 'Toán',
      topic: 'so_thap_phan',
      level: 'chuan_sgk',
      difficulty: 'de',
      context: '',
      question: 'Viết 3/2 dưới dạng số thập phân.',
      answer_explanation: '3 : 2 = 1.5.',
      final_answer: '1.5'
    },
    {
      id: 'g4-toan-0002',
      grade: 4,
      subject: 'Toán',
      topic: 'do_luong',
      level: 'nang_cao',
      difficulty: 'trung_binh',
      context: '',
      question: 'Một túi gạo nặng 1.5 kg. Viết khối lượng đó.',
      answer_explanation: '1.5 kg.',
      final_answer: '1.5 kg'
    },
    {
      id: 'g4-tv-0001',
      grade: 4,
      subject: 'Tiếng Việt',
      topic: 'cam_thu',
      level: 'hoc_sinh_gioi',
      difficulty: 'kho',
      context: 'Ánh nắng tràn qua khung cửa sổ.',
      question: 'Biện pháp nghệ thuật chính là gì?',
      answer_explanation: 'Nhân hóa.',
      final_answer: 'Nhân hóa'
    }
  ];
  fs.writeFileSync(file, JSON.stringify(rows), 'utf8');
  dataset.load(file);
  t.after(() => {
    dataset.load();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return rows;
}

test('real server/dataset-v3.json (3,742 rows) matches exact grade/subject/level counts', { skip: !HAS_REAL_DATASET }, () => {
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

  makeTempFixture(t);

  // stats()
  const s = dataset.stats();
  assert.equal(s.version, 'v3');
  assert.equal(s.total, 6);
  assert.deepEqual(s.grades, [3, 4]);
  assert.equal(s.byGrade[3], 3);
  assert.equal(s.byGrade[4], 3);
  assert.equal(s.bySubject['Toán'], 4);
  assert.equal(s.bySubject['Tiếng Việt'], 2);
  assert.equal(s.byLevel.chuan_sgk, 2);
  assert.equal(s.byLevel.nang_cao, 2);
  assert.equal(s.byLevel.hoc_sinh_gioi, 2);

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

  assert.equal(dataset.check('g3-toan-0002', '73.879').correct, true);
  assert.equal(dataset.check('g3-toan-0002', '73879').correct, true);
  assert.equal(dataset.check('g3-toan-0002', '73').correct, false);

  assert.equal(dataset.check('g3-tv-0001', 'Mười lăm phút').correct, true);
  assert.equal(dataset.check('g3-tv-0001', 'Mười').correct, false);

  assert.equal(dataset.check('g4-toan-0001', '1.5').correct, true);
  assert.equal(dataset.check('g4-toan-0001', '15').correct, false);

  assert.equal(dataset.check('g4-toan-0002', '1.5 kg').correct, true);
  assert.equal(dataset.check('g4-toan-0002', '1.5').correct, true);
  assert.equal(dataset.check('g4-toan-0002', '15').correct, false);
});

test('dataset v3 HTTP routes and web assets pass end-to-end', async (t) => {
  makeTempFixture(t);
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
  assert.equal(stats.byGrade['3'], 3);
  assert.equal(stats.byGrade['4'], 3);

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
  assert.match(js, /grade=/);
  assert.match(js, /byGrade/);
  assert.match(js, /!res\.ok/);
});
