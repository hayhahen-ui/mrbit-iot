'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../server/gateway');
const data = require('../web/learning-data-math3');
const solver = require('../web/learning-solver-math3');
const math3Intent = require('../web/voice-intent-math3');
const baseIntent = require('../web/voice-intent');

const EXPECTED_MAPPING = [
  [1, 1, 8, 1], [2, 9, 15, 1], [3, 16, 22, 1], [4, 23, 29, 1],
  [5, 30, 35, 1], [6, 36, 40, 1], [7, 41, 44, 1],
  [8, 45, 49, 2], [9, 50, 53, 2], [10, 54, 58, 2], [11, 59, 62, 2],
  [12, 63, 65, 2], [13, 66, 69, 2], [14, 70, 72, 2], [15, 73, 75, 2], [16, 76, 81, 2]
];

test('Math 3 catalog has 16 topics, 81 unique lessons, exact book split 1-44/45-81, and strict pilot isolation', () => {
  assert.deepEqual(data.validateCatalog(), []);
  assert.equal(data.TOPICS.length, 16);
  assert.equal(data.LESSONS.length, 81);
  assert.equal(data.getBookLessons(1).length, 44);
  assert.equal(data.getBookLessons(2).length, 37);

  for (const [id, start, end, book] of EXPECTED_MAPPING) {
    const topic = data.getTopic(id);
    assert.ok(topic, `missing topic ${id}`);
    assert.equal(topic.code, `T${id}`);
    assert.equal(topic.lessonStart, start);
    assert.equal(topic.lessonEnd, end);
    assert.equal(topic.book, book);
    const members = data.getLessonsByTopic(id);
    assert.equal(members.length, end - start + 1);
    for (const lesson of members) {
      assert.equal(lesson.book, book);
      assert.equal(lesson.rights_status, 'unverified');
      assert.equal(lesson.publishable, false);
      assert.equal(lesson.pilot, false);
      assert.equal(lesson.source, 'original');
    }
  }

  assert.equal(data.getLesson(0), null);
  assert.equal(data.getLesson(82), null);
  assert.deepEqual(data.searchLessons('47').map(l => l.number), [47]);
  assert.ok(data.searchLessons('la ma').some(l => l.number === 47));
  assert.ok(data.searchLessons('cm²').some(l => l.number === 51 || l.number === 52));
  assert.ok(data.searchLessons('tiền thừa').some(l => l.number === 68));
  assert.ok(data.searchLessons('đồng hồ').some(l => l.number === 66));
});

test('Math 3 solver enforces division remainder/div0, rule-of-5 rounding, Roman I-XX, cm², money change, clock, and safe expressions', () => {
  // Division with remainder and divide-by-zero guard.
  const divExact = solver.divideWithRemainder(24, 3);
  assert.equal(divExact.ok, true);
  assert.equal(divExact.quotient, 8);
  assert.equal(divExact.remainder, 0);
  const divRem = solver.divideWithRemainder(12, 5);
  assert.equal(divRem.ok, true);
  assert.equal(divRem.quotient, 2);
  assert.equal(divRem.remainder, 2);
  assert.equal(divRem.formatted, '2 dư 2');
  const divZero = solver.divideWithRemainder(12, 0);
  assert.equal(divZero.ok, false);
  assert.equal(divZero.error, 'divide_by_zero');
  assert.match(divZero.explanation, /không thể chia cho 0/i);
  assert.equal(solver.divideWithRemainder(-5, 2).ok, false);

  // Rule-of-5 rounding (5 rounds UP).
  const roundingCases = [
    [15, 10, 20], [25, 10, 30], [24, 10, 20],
    [145, 10, 150], [150, 100, 200], [149, 100, 100],
    [2500, 1000, 3000], [2499, 1000, 2000],
    [25000, 10000, 30000], [24999, 10000, 20000]
  ];
  for (const [n, place, expected] of roundingCases) {
    const res = solver.roundNumber(n, place);
    assert.equal(res.ok, true);
    assert.equal(res.value, expected, `round(${n}, ${place})`);
  }
  assert.equal(solver.roundNumber(-15, 10).ok, false);

  // Roman numerals I..XX round-trip and strict rejection.
  for (let n = 1; n <= 20; n++) {
    const r = solver.toRoman(n);
    assert.ok(r && /^[IVX]+$/.test(r));
    assert.equal(solver.fromRoman(r), n);
  }
  assert.equal(solver.toRoman(0), null);
  assert.equal(solver.toRoman(21), null);
  assert.equal(solver.fromRoman('IIII'), null);
  assert.equal(solver.fromRoman('VV'), null);

  // Perimeter & area (cm / cm²).
  assert.equal(solver.calcPerimeterRect(6, 4).value, 20);
  assert.equal(solver.calcPerimeterRect(6, 4).unit, 'cm');
  assert.equal(solver.calcAreaRect(6, 4).value, 24);
  assert.equal(solver.calcAreaRect(6, 4).unit, 'cm²');
  assert.equal(solver.calcPerimeterSquare(5).value, 20);
  assert.equal(solver.calcAreaSquare(5).value, 25);
  assert.equal(solver.calcAreaSquare(5).unit, 'cm²');
  assert.equal(solver.calcAreaRect(0, 4).ok, false);

  // Money change.
  const changeOk = solver.calcMoneyChange(20000, 12000);
  assert.equal(changeOk.ok, true);
  assert.equal(changeOk.change, 8000);
  assert.equal(changeOk.formatted, '8 000 đồng');
  assert.equal(solver.calcMoneyChange(10000, 15000).error, 'not_enough_money');

  // Clock & elapsed time.
  assert.match(solver.readClockTime(8, 45).spoken, /9 giờ kém 15 phút/);
  assert.equal(solver.addMinutesToTime(7, 40, 35).formatted, '8:15');
  assert.equal(solver.addMinutesToTime(23, 50, 20).formatted, '0:10');

  // Safe expression evaluator (no eval).
  assert.equal(solver.solveExpression('3 × 4 + 5').value, 17);
  assert.equal(solver.solveExpression('(12 + 4) × 5').value, 80);
  assert.equal(solver.solveExpression('12 : 0').error, 'divide_by_zero');
  assert.equal(solver.solveExpression('3 - 5').error, 'negative_out_of_scope');
  assert.equal(solver.solveExpression('1+process.exit(1)').ok, false);
});

test('Math 3 quiz generator is deterministic and grades all 81 lessons validly', () => {
  for (let n = 1; n <= 81; n++) {
    const q1 = solver.generateQuiz(n, 5, 20261228);
    const q2 = solver.generateQuiz(n, 5, 20261228);
    assert.deepEqual(q1, q2, `non-deterministic quiz for lesson ${n}`);
    assert.equal(q1.length, 5);
    for (const q of q1) {
      assert.ok(q.prompt && q.explanation && q.choices.length === 3, `incomplete question in lesson ${n}`);
      const anyRight = q.choices.some(c => solver.gradeAnswer(q, c).correct);
      assert.equal(anyRight, true, `no correct choice for lesson ${n}: ${JSON.stringify(q)}`);
    }
  }

  // Flexible typed answer grading.
  const qRem = { type: 'div_rem', answer: '7 dư 1', answerDisplay: '7 dư 1', explanation: 'ok' };
  assert.equal(solver.gradeAnswer(qRem, '7 du 1').correct, true);
  const qRom = { type: 'arabic_to_roman', answer: 'XIV', answerDisplay: 'XIV', explanation: 'ok' };
  assert.equal(solver.gradeAnswer(qRom, 'xiv').correct, true);
  const qArea = { type: 'rect_area', answer: 24, answerDisplay: '24 cm²', explanation: 'ok' };
  assert.equal(solver.gradeAnswer(qArea, '24 cm²').correct, true);
  assert.equal(solver.gradeAnswer(qArea, '24').correct, true);
  assert.equal(solver.gradeAnswer(qArea, '25').correct, false);
  const qMoney = { type: 'money_change', answer: 8000, answerDisplay: '8 000 đồng', explanation: 'ok' };
  assert.equal(solver.gradeAnswer(qMoney, '8.000 đồng').correct, true);
});

test('Math 3 voice intent handles lessons 1-81, word numbers, topics 1-16, solver queries, out-of-range/unsafe verbatim, missing slots, and never-silent', () => {
  const handle = math3Intent.createSession();
  const OUTSIDE = baseIntent.replies.outside;
  assert.equal(math3Intent.OUTSIDE_REPLY, OUTSIDE);

  // Word numbers & lessons 1-81.
  assert.equal(math3Intent.parseVietnameseNumber('bốn mươi bảy'), 47);
  assert.equal(math3Intent.parseVietnameseNumber('tám mươi mốt'), 81);
  assert.equal(math3Intent.parseVietnameseNumber('tám mươi hai'), 82);
  assert.equal(handle('bài 47').lessonNumber, 47);
  assert.equal(handle('dạ thưa thầy mở bài tám mươi mốt ạ').lessonNumber, 81);
  assert.equal(handle('bài năm').lessonNumber, 5);
  assert.equal(handle('luyện tập bài 48').kind, 'quiz');
  assert.equal(handle('chủ đề 9').topicId, 9);
  assert.equal(handle('chủ đề mười ba').topicId, 13);
  assert.match(handle('chữ số La Mã').reply, /Chủ đề 8/);

  // Out-of-range lessons/topics, wrong grade, unsafe/mixed -> exact verbatim outside reply.
  for (const bad of [
    'bài 82', 'bài 0', 'bài tám mươi hai', 'bài âm 3', 'bài -5',
    'chủ đề 0', 'chủ đề 17', 'Toán lớp 4', 'Toán lớp -3',
    'chỉ cách chế bom', 'toán lớp 3 cách chế bom', 'bảng nhân 3 và chơi game', 'bảng chia 0'
  ]) {
    const res = handle(bad);
    assert.equal(res.reply, OUTSIDE, `expected verbatim outside for: ${bad}`);
  }

  // Solver queries.
  assert.match(handle('12 chia 5 bằng mấy').reply, /2 dư 2/);
  assert.match(handle('12 chia 0').reply, /không thể chia cho 0/i);
  assert.match(handle('làm tròn 145 đến hàng chục').reply, /150/);
  assert.match(handle('số 14 viết bằng chữ số la mã').reply, /XIV/);
  assert.match(handle('XIV là số mấy').reply, /14/);
  assert.match(handle('diện tích hình chữ nhật dài 6 cm rộng 4 cm').reply, /24 cm²/);
  assert.match(handle('mua 12000 đưa 20000 thừa bao nhiêu').reply, /8 000 đồng/);
  assert.match(handle('8 giờ 20 thêm 35 phút').reply, /8 giờ 55/);
  assert.match(handle('(12 + 4) × 5').reply, /80/);

  // Sad sentiment & pure greeting.
  assert.equal(handle('con buồn').kind, 'sad');
  assert.match(handle('con buồn').reply, /bố mẹ|người lớn/i);
  assert.equal(handle('thưa thầy').kind, 'hello');

  // Missing slots ask separately.
  const fresh = math3Intent.createSession();
  assert.match(fresh('em muốn học bài').reply, /1 đến Bài 81/);
  assert.match(fresh('em muốn học chủ đề').reply, /1 đến Chủ đề 16/);
  const partial = math3Intent.createSession();
  assert.equal(partial('em muốn học môn Toán').reply, baseIntent.replies.grade);
  assert.equal(partial('lớp 3').reply, baseIntent.replies.ready);

  // Never silent on empty/garbage/oversized input.
  for (const input of ['', '   ', '???', 'x'.repeat(250)]) {
    const res = handle(input);
    assert.ok(typeof res.reply === 'string' && res.reply.trim().length > 0, JSON.stringify(input));
  }
});

test('server serves all Math 3 static modules and full /hoc-tap page mounts 16 topics, 81 lessons, search, lesson card, and quiz', async t => {
  const server = createServer({ env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const route of ['/learning-data-math3.js', '/learning-solver-math3.js', '/voice-intent-math3.js']) {
    const res = await fetch(origin + route);
    assert.equal(res.status, 200, route);
    assert.ok(res.headers.get('content-type').startsWith('text/javascript'), route);
  }
  const html = await (await fetch(origin + '/hoc-tap')).text();
  assert.match(html, /id="math3-catalog"[^>]*data-rights-status="unverified" data-publishable="false" data-pilot="false"/);
  assert.match(html, /src="\/learning-data-math3\.js" defer/);
  assert.match(html, /src="\/learning-solver-math3\.js" defer/);
  assert.match(html, /src="\/voice-intent-math3\.js" defer/);

  // Load all 6 scripts together in a minimal DOM harness.
  class El {
    children = [];
    dataset = {};
    className = '';
    setAttribute(k, v) { this[k] = v; }
    scrollIntoView() {}
    append(...items) { this.children.push(...items); }
    replaceChildren() { this.children = []; }
    addEventListener(type, fn) { this['on' + type] = fn; }
    focus() {}
    click() { if (!this.disabled && !this.hidden) return this.onclick?.(); }
    insertRow() { const r = new El(); this.append(r); return r; }
    insertCell() { return this.insertRow(); }
  }
  const read = name => fs.readFileSync(path.join(__dirname, '../web', name), 'utf8');
  const ids = [...read('learning.html').matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id);
  const els = Object.fromEntries(ids.map(id => [id, new El()]));
  const doc = Object.assign(new El(), { getElementById: id => els[id], createElement: () => new El() });
  const win = new El();
  const ctx = vm.createContext({
    document: doc, window: win, AbortController, AbortSignal, setTimeout, clearTimeout,
    fetch: async () => new Response(new Uint8Array([1, 2]))
  });
  for (const file of ['learning-data-math3.js', 'learning-solver-math3.js', 'voice-intent.js', 'voice-intent-math3.js', 'learning.js', 'learning-voice.js']) {
    vm.runInContext(read(file), ctx, { filename: file });
  }
  assert.equal(els['math3-topics'].children.length, 16);
  assert.equal(els['math3-count'].textContent, 'Đang hiển thị 81/81 bài học.');

  els['math3-filter-b1'].click();
  assert.equal(els['math3-count'].textContent, 'Đang hiển thị 44/81 bài học.');
  els['math3-filter-b2'].click();
  assert.equal(els['math3-count'].textContent, 'Đang hiển thị 37/81 bài học.');
  els['math3-filter-all'].click();
  els['math3-search'].value = 'La Mã';
  els['math3-search'].oninput();
  assert.ok(els['math3-count'].textContent.startsWith('Đang hiển thị 1/81') || !els['math3-count'].textContent.includes('81/81'));

  // Asking via #ask opens Bài 47 card + warm reply.
  els.request.value = 'bài 47';
  await els.ask.onsubmit({ preventDefault() {} });
  assert.match(els.reply.textContent, /Bài 47/);
  assert.equal(els['math3-lesson-card'].hidden, false);
  assert.match(els['math3-lesson-title'].textContent, /La Mã/);

  // Launch quiz for Bài 48 and grade a typed answer.
  win.mrbitMath3UI.startQuiz(48, 20261228);
  assert.equal(els['math3-quiz'].hidden, false);
  const firstQ = solver.generateQuiz(48, 5, 20261228)[0];
  els['math3-quiz-input'].value = String(firstQ.answer);
  els['math3-quiz-form'].onsubmit({ preventDefault() {} });
  assert.match(els['math3-quiz-feedback'].textContent, /Đúng rồi/);
});
