'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dataset = require('../server/dataset');
const { createServer } = require('../server/gateway');

const v3File = path.join(__dirname, '../server/dataset-v3.json');
const grade3 = require('../server/dataset-g3-v1.json');

test('Lớp 3 giữ đủ 1.250 câu, lọc theo môn, chủ đề, cấp độ và chấm theo ID cũ', () => {
  assert.equal(dataset.stats().byGrade[3], 1250);
  const quiz = dataset.quiz('Toán', 'nhan_chia', 'chuan_sgk', 3);
  assert.equal(quiz.grade, 3);
  assert.equal(quiz.topic, 'nhan_chia');
  assert.equal(quiz.subject, 'Toán');
  assert.equal(quiz.level, 'chuan_sgk');
  for (const row of grade3) {
    assert.equal(dataset.check(row.id, row.final_answer)?.correct, true, row.id);
  }
  assert.equal(dataset.check('g3-toan-0001', '223').correct, true);
  assert.equal(dataset.check('g3-toan-0001', '999').correct, false);
  assert.ok(dataset.quiz('Toán', '', 'hoc_sinh_gioi'));
  if (!fs.existsSync(v3File)) {
    assert.equal(dataset.stats().version, 'g3-v2');
    assert.deepEqual(dataset.stats().grades, [3]);
    assert.equal(dataset.stats().grade, 3);
    assert.equal(dataset.quiz('', '', '', '4'), null);
  }
});

test('Gateway v3 với dữ liệu mẫu: thống kê, lọc lớp 4 HSG và kiểm tra đáp án', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-dataset-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const vietnamese = {
    id: 'g4-tv-hsg', grade: 4, subject: 'Tiếng Việt', topic: 'tu_vung',
    level: 'hoc_sinh_gioi', difficulty: 'kho', question: 'Từ trái nghĩa với “ồn ào” là gì?',
    final_answer: 'Yên tĩnh', answer_explanation: 'Yên tĩnh nghĩa là không có tiếng ồn.'
  };
  const rows = [
    ...grade3,
    vietnamese,
    { ...vietnamese, id: 'g4-tv-nc', level: 'nang_cao' },
    { ...grade3[0], id: 'g4-toan', grade: 4, level: 'hoc_sinh_gioi' }
  ];
  fs.writeFileSync(path.join(directory, 'dataset-v3.json'), JSON.stringify(rows));
  const server = createServer({ env: {}, dataset: dataset.loadDataset(directory) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const api = `http://127.0.0.1:${server.address().port}/api/dataset`;
  async function getJson(route) {
    const response = await fetch(api + route);
    assert.equal(response.status, 200);
    return response.json();
  }
  const stats = await getJson('/stats');
  assert.equal(stats.version, 'v3');
  assert.equal(stats.total, rows.length);
  assert.deepEqual(stats.grades, [3, 4]);
  assert.deepEqual(stats.byGrade, { 3: 1250, 4: 3 });
  assert.deepEqual(stats.bySubject, { 'Toán': 1001, 'Tiếng Việt': 252 });
  assert.deepEqual(stats.byLevel, { chuan_sgk: 750, nang_cao: 251, hoc_sinh_gioi: 252 });
  assert.equal(stats.byTopic['Tiếng Việt|tu_vung'], 52);

  const hsg = await getJson('/quiz?grade=4&level=hoc_sinh_gioi');
  assert.equal(hsg.grade, 4);
  assert.equal(hsg.level, 'hoc_sinh_gioi');
  const filters = new URLSearchParams({ grade: '4', subject: 'Tiếng Việt', level: 'hoc_sinh_gioi' });
  const quiz = await getJson('/quiz?' + filters);
  assert.equal(quiz.id, vietnamese.id);
  assert.equal(quiz.question, vietnamese.question);
  for (const key of ['final_answer', 'answer_explanation', 'finalAnswer', 'explanation']) {
    assert.equal(key in quiz, false);
  }
  filters.set('level', 'nang_cao');
  assert.equal((await getJson('/quiz?' + filters)).id, 'g4-tv-nc');
  filters.set('grade', '3');
  assert.equal((await fetch(api + '/quiz?' + filters)).status, 404);
  assert.equal((await fetch(api + '/quiz?grade=5')).status, 404);

  function check(id, answer) {
    return fetch(api + '/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, answer })
    });
  }
  const correct = await check(quiz.id, '  yên   TĨNH. ');
  assert.deepEqual(await correct.json(), {
    correct: true, finalAnswer: vietnamese.final_answer, explanation: vietnamese.answer_explanation
  });
  for (const answer of ['náo nhiệt', 'yên', '']) {
    const wrong = await check(quiz.id, answer);
    assert.equal((await wrong.json()).correct, false);
  }
  const withNoUnit = await check('g4-toan', '223');
  assert.equal((await withNoUnit.json()).correct, true);
  const partial = await check('g4-toan', '22');
  assert.equal((await partial.json()).correct, false);
  assert.equal((await check('unknown', '')).status, 404);
});

test('Dataset v3 thực có 3.742 ID riêng và đúng cơ cấu lớp 4 theo môn, cấp độ', {
  skip: !fs.existsSync(v3File) && 'Chờ Muse ghép server/dataset-v3.json'
}, () => {
  const rows = JSON.parse(fs.readFileSync(v3File, 'utf8'));
  const stats = dataset.stats();
  assert.equal(stats.version, 'v3');
  assert.equal(stats.total, 3742);
  assert.deepEqual(stats.grades, [3, 4]);
  assert.deepEqual(stats.byGrade, { 3: 1250, 4: 2492 });
  assert.equal(new Set(rows.map(row => row.id)).size, 3742);
  for (const [subject, expected] of [['Toán', [500, 250, 250]], ['Tiếng Việt', [992, 250, 250]]]) {
    const questions = rows.filter(row => Number(row.grade) === 4 && row.subject === subject);
    const counts = ['chuan_sgk', 'nang_cao', 'hoc_sinh_gioi'].map(level =>
      questions.filter(row => (row.level || 'chuan_sgk') === level).length
    );
    assert.deepEqual(counts, expected, subject);
    const quiz = dataset.quiz(subject, '', 'hoc_sinh_gioi', '4');
    assert.equal(quiz.grade, 4);
    assert.equal(quiz.level, 'hoc_sinh_gioi');
    const row = questions.find(item => item.id === quiz.id);
    assert.equal(dataset.check(quiz.id, row.final_answer).correct, true);
  }
});
