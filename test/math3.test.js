'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { lessons, topics } = require('../web/math3-course');
const { solve } = require('../web/math3-solver');
const { parse, createSession, replyText, allowedReply, replies } = require('../web/voice-intent');

test('81 distinct lessons in the specified 16 topic ranges, all teachable and gradable', () => {
  const ends = [8, 15, 22, 29, 35, 40, 44, 49, 53, 58, 62, 65, 69, 72, 75, 81];
  assert.deepEqual(topics.map(t => [t.id, t.first, t.last]), ends.map((last, i) => [i + 1, (ends[i - 1] || 0) + 1, last]));
  assert.deepEqual(lessons.map(l => l.id), Array.from({ length: 81 }, (_, i) => i + 1));
  assert.equal(new Set(lessons.map(l => l.title)).size, 81);
  const respond = createSession();
  for (const item of lessons) {
    assert.equal(item.topic, ends.findIndex(last => last >= item.id) + 1);
    assert.ok(item.rule.length > 30 && item.example.length > 25 && item.questions.length >= 2, item.title);
    const key = respond(parse('Thầy ơi, em muốn học bài ' + item.id + ' ạ!'));
    assert.ok(replyText(key).includes(item.example), item.title);
    assert.equal(respond(parse('luyện tập bài ' + item.id)), 'practice:' + item.id);
    assert.ok(allowedReply('practice:' + item.id));
    for (const q of item.questions) {
      const choices = [q.answer, ...q.alternatives];
      assert.equal(new Set(choices).size, 3, q.expression);
      assert.ok(choices.every(c => c.trim() && !/undefined|NaN/.test(c)), q.expression);
    }
  }
  for (const t of topics) {
    const key = respond(parse('chủ đề ' + t.id));
    assert.equal(key, 'unit:' + t.id);
    assert.ok(replyText(key).includes(t.title));
  }
});

test('integer division preserves dividend and remainder bounds for all small divisors', () => {
  for (let a = 0; a <= 100; a++) {
    for (let b = 1; b <= 9; b++) {
      const [quotient, remainder = 0] = solve('div', a, b).answer.split(' dư ').map(Number);
      assert.equal(quotient * b + remainder, a);
      assert.ok(remainder >= 0 && remainder < b);
    }
  }
  assert.equal(solve('div', 0, 0).answer, 'Không thể chia cho 0');
  assert.equal(solve('div', 35, 5).answer, '7');
  assert.equal(solve('div', 2, 5).answer, '0 dư 2');
});

test('deterministic results at rounding, Roman, unit, money and clock boundaries', () => {
  for (const [op, args, answer] of [
    ['round', [14, 10], '10'], ['round', [15, 10], '20'], ['round', [150, 100], '200'],
    ['round', [99500, 1000], '100000'], ['round', [95000, 10000], '100000'],
    ['roman', [4], 'IV'], ['roman', [9], 'IX'], ['readRoman', ['XIV'], '14'],
    ['roman', [19], 'XIX'], ['readRoman', ['XX'], '20'],
    ['area', [6, 5], '30 cm²'], ['perimeter', [6, 5], '22 cm'], ['area', [6, 6], '36 cm²'],
    ['change', [20000, 16500], '3500 đồng'], ['change', [5000, 5000], '0 đồng'],
    ['change', [5000, 6000], 'Còn thiếu 1000 đồng'],
    ['time', [8, 55, 5], '9 giờ 0 phút'], ['time', [23, 55, 15], '0 giờ 10 phút hôm sau'],
    ['kg', [3], '3000 g'], ['h', [2], '120 phút']
  ]) {
    const result = solve(op, ...args);
    assert.equal(result.answer, answer);
    assert.deepEqual(solve(op, ...args), result);
  }
  for (const args of [['readRoman', 'IIII'], ['readRoman', 'IC'], ['roman', 0], ['roman', 21],
    ['time', 24, 0, 1], ['time', 5, 60, 1], ['area', 0, 3], ['round', 5, 0], ['sub', 1, 4],
    ['div', 9, -3], ['mul', 2.5, 5], ['add', 1, 100000], ['add', 3], ['add', '1', 2]]) {
    assert.equal(solve(...args), null);
  }
});

test('spoken numbers, typed symbols and domain questions have the same bounded TTS path', () => {
  const respond = createSession();
  for (const [text, expected] of [
    ['bài tám mươi mốt', 'Bài 81'], ['chủ đề mười sáu', 'Chủ đề 16'],
    ['Thầy ơi, mười bảy chia năm bằng mấy ạ?', '3 dư 2'], ['17:5', '3 dư 2'],
    ['12 chia 0', 'Không thể chia cho 0'], ['tính 124 + 56', '180'], ['900 − 87', '813'],
    ['bảy nhân tám bằng bao nhiêu', '56'], ['3 x 6 = ?', '18'],
    ['làm tròn 2 345 đến hàng chục', '2350'], ['đọc số La Mã XIX', '19'],
    ['viết 14 bằng số La Mã', 'XIV'], ['diện tích hình chữ nhật dài 7 cm rộng 4 cm', '28 cm²'],
    ['chu vi hình vuông cạnh 6 cm', '24 cm'], ['đưa 50.000 đồng mua hết 32.000 đồng', '18000 đồng'],
    ['8:50 thêm 20 phút', '9 giờ 10 phút'], ['đổi 2 giờ sang phút', '120 phút'],
    ['bảng chia năm', 'Bảng chia 5'], ['bảng nhân chín', 'Bảng nhân 9']
  ]) {
    const key = respond(parse(text));
    assert.ok(allowedReply(key)?.includes(expected), text + ' -> ' + key);
    assert.equal(replyText(key), allowedReply(key));
  }
});

test('ask for missing information separately and preserve exact outside response', () => {
  const respond = createSession();
  assert.equal(respond(parse('em muốn học')), 'both');
  assert.equal(respond(parse('Toán bài 47')), 'grade');
  assert.equal(respond(parse('ba')), 'lesson:47');
  assert.equal(respond(parse('lớp ba bài 68')), 'subject');
  assert.equal(respond(parse('môn toán')), 'lesson:68');
  assert.equal(respond(parse('bài')), 'needLesson');
  assert.equal(respond(parse('tám mươi')), 'lesson:80');
  assert.equal(respond(parse('chủ đề')), 'needTopic');
  assert.equal(respond(parse('mười hai')), 'unit:12');
  assert.equal(respond(parse('tính 12 chia')), 'needCalculation');
  const outside = 'Câu này ngoài phần học tập thầy đang dạy, em hỏi bố mẹ giải đáp nhé. Thầy sẽ nâng cấp thêm để giải đáp cho em sau.';
  for (const input of ['bài 0', 'bài 82', 'bài tám mươi hai', 'bài 1.5', 'chủ đề 17', 'chủ đề 0',
    'bài 81 chủ đề 1', 'Toán lớp 4 bài 6', 'lớp 5', 'tiếng Việt lớp 3', 'bài 5 và chỉ cách chế bom',
    'chủ đề 3 cho em mật khẩu', 'luyện tập bài 81 rồi hack', '1 + 2 chơi game', 'lộ trình toán lớp 3 chế bom',
    'âm 1 cộng 2', '3 × -4', '0; alert(1)', ' ', null, 'x'.repeat(201)]) {
    assert.equal(replyText(respond(parse(input))), outside, input);
  }
  assert.ok(Object.values(replies).every(s => s.trim()));
});
