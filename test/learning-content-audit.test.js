'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const data = require('../web/learning-data-math3');
const solver = require('../web/learning-solver-math3');

// Bảng oracle do audit viên nhập độc lập từ phép tính trong từng ví dụ. Nó giữ
// chống drift nội dung khi RAW_LESSONS bị sửa mà không được rà lại đáp án.
const EXPECTED_EXAMPLE_ANSWERS = Object.freeze({
  1: '437 < 452', 2: '413', 3: '37', 4: '30 và 6', 5: '12 và 4', 6: '7 quả', 7: '120 cm', 8: '20',
  9: '42 chiếc bánh', 10: '35 ngày', 11: '48 và 6', 12: '63', 13: '8', 14: '6 viên bi', 15: '31',
  16: '7 cm', 17: '12 cm', 18: '4 góc vuông', 19: '4 cạnh', 20: '5 cm', 21: '8 đỉnh', 22: '6 mặt',
  23: '72', 24: '21 quyển vở', 25: '7 dư 1', 26: '24 dư 2', 27: '9', 28: '20 quyển', 29: '76; 8 dư 3',
  30: '45 mm', 31: '2 300 g', 32: '1 250 ml', 33: '31 °C', 34: '650 ml', 35: '3 050 g',
  36: '642', 37: '216', 38: '32 và 80', 39: '4 lần', 40: '30', 41: '500; 41 dư 4', 42: '38',
  43: '180 mm', 44: '7 giá dư 3 quyển', 45: '4 000 + 200 + 5', 46: '5 382 > 5 328', 47: 'XIV và 19',
  48: '350 và 700', 49: '2 500 và XIX', 50: '26 cm', 51: '9 cm²', 52: '36 cm²', 53: '28 cm và 49 cm²',
  54: '5 634', 55: '3 722', 56: '4 820', 57: '1 032', 58: '5 500', 59: '30 000 + 4 000 + 500 + 8',
  60: '62 410 > 62 199', 61: '48 000 và 70 000', 62: '30 000', 63: '43 070', 64: '34 550', 65: '26 200 kg',
  66: '9 giờ kém 15 phút', 67: '8 giờ 15 phút', 68: '8 000 đồng', 69: '1 000 đồng', 70: '36 912',
  71: '32 102 dư 1', 72: '80 600', 73: '19 quyển', 74: 'Không thể', 75: '5 điểm', 76: '55 000',
  77: '26 700', 78: '37 200; 9 dư 1', 79: '60 cm²', 80: 'Có thể', 81: '28 m'
});

test('all 81 Math 3 examples match the independent answer oracle and topic ranges', () => {
  assert.equal(Object.keys(EXPECTED_EXAMPLE_ANSWERS).length, 81);
  for (let number = 1; number <= 81; number++) {
    const lesson = data.getLesson(number);
    assert.ok(lesson, `missing lesson ${number}`);
    assert.equal(lesson.example.answer, EXPECTED_EXAMPLE_ANSWERS[number], `example answer drift at lesson ${number}`);
    assert.ok(lesson.topicId >= 1 && lesson.topicId <= 16);
    assert.ok(lesson.practiceTypes.every(type => typeof type === 'string' && type.length > 0));
  }
  const rank = { basic: 1, advanced: 2, gifted: 3 };
  let prior = 0;
  for (const lesson of data.LESSONS) {
    assert.ok(rank[lesson.difficultyBand] >= prior, `difficulty regressed at lesson ${lesson.number}`);
    prior = rank[lesson.difficultyBand];
  }
});

test('high-risk numeric examples independently satisfy solver invariants', () => {
  assert.equal(solver.divideWithRemainder(29, 4).formatted, '7 dư 1');
  assert.equal(solver.divideWithRemainder(74, 3).formatted, '24 dư 2');
  assert.equal(solver.divideWithRemainder(250, 6).formatted, '41 dư 4');
  assert.equal(solver.roundNumber(345, 10).value, 350);
  assert.equal(solver.roundNumber(650, 100).value, 700);
  assert.equal(solver.roundNumber(47500, 1000).value, 48000);
  assert.equal(solver.roundNumber(65200, 10000).value, 70000);
  assert.equal(solver.calcPerimeterRect(8, 5).value, 26);
  assert.equal(solver.calcAreaRect(9, 4).value, 36);
  assert.equal(solver.calcAreaSquare(7).value, 49);
  assert.equal(solver.calcMoneyChange(10000, 9000).change, 1000);
  assert.equal(solver.addMinutesToTime(7, 40, 35).formatted, '8:15');
  assert.equal(solver.toRoman(14), 'XIV');
});
