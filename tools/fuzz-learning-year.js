'use strict';

const assert = require('node:assert/strict');
const Y = require('../web/learning-year');
const math = require('../web/learning-year-math3');
const vi = require('../web/learning-year-vi3');
const solver = require('../web/learning-solver-math3');

// Independent arithmetic properties, including cases where self-grading alone
// would accept a wrong answer or an impossible shape.
function verifyMath(q, n) {
  const numbers = q.prompt.replace(/(?<=\d) (?=\d{3}\b)/g, '').match(/\d+/g)?.map(Number) || [];
  const [a, b, c] = numbers;
  const ans = Number(q.answer.replace(/ /g, ''));
  if (/^mul_/.test(q.skill)) assert.equal(ans, a * b);
  if (/^div_(?:table|\dd)/.test(q.skill)) assert.equal(ans * b, a);
  if (q.skill.startsWith('add_')) assert.equal(ans, a + b);
  if (q.skill.startsWith('sub_')) assert.equal(ans, a - b);
  if (q.skill.startsWith('round_')) {
    const place = Number(q.skill.slice(6));
    assert.equal(ans, Math.round(a / place) * place);
  }
  if (q.skill.startsWith('order_')) {
    assert.equal(new Set(numbers).size, 3);
    assert.equal(q.answer, numbers.sort((x, y) => x - y).join(' < '));
  }
  if (q.skill === 'polygon_perimeter') {
    assert.ok(a + b > c && a + c > b && b + c > a);
    assert.equal(q.answer, (a + b + c) + ' cm');
  }
  if (q.skill === 'div_rem') {
    const [d, r] = q.answer.split(' dư ').map(Number);
    assert.ok(r > 0 && r < b && d * b + r === a);
    if (n === 57 || n === 71) assert.equal(String(a).length, n === 57 ? 4 : 5);
  }
  if (q.skill === 'mul_2d_1d') assert.ok(ans <= 100);
  if (q.skill === 'mul_3d_1d') assert.ok(ans <= 1000);
  if (n >= 23 && n <= 29 && q.skill.startsWith('div_')) assert.ok(a < 100);
  if (q.skill === 'grid_area' || q.skill === 'rect_area') assert.equal(q.answer, a * b + ' cm²');
  if (q.skill === 'square_area') assert.equal(q.answer, a * a + ' cm²');
  if (q.skill === 'stock_change') assert.equal(q.answer.replace(/ /g, ''), a - b + c + 'kg');
  if (q.skill === 'expr_order') assert.equal(ans, q.prompt.includes('(') ? (a + b) * c : a + b * c);
  if (q.skill === 'money_change') assert.equal(q.answer.replace(/ /g, ''), (b - a) + 'đồng');
}
function fuzz(seeds) {
  const counts = { seeds: seeds.length, papers: 0, closed: 0, observed: 0, mathTypes: new Set(), viTypes: new Set() };
  for (const seed of seeds) for (const c of [math, vi]) for (const l of c.lessons) for (const mode of Y.modes) {
    let slot;
    try {
      const seen = new Set();
      for (const r of Y.blueprint(c, 'lesson', l.number, mode, seed)) {
        slot = r.slot;
        const q = Y.question(c, r);
        const again = Y.question(c, r);
        assert.equal(JSON.stringify(q), JSON.stringify(again));
        assert.ok(!seen.has(q.prompt), 'repeated prompt ' + q.prompt);
        seen.add(q.prompt);
        if (q.rubric) {
          assert.equal(new Set(q.rubric).size, 3);
          counts.observed++;
          continue;
        }
        assert.equal(new Set(q.choices.map(Y.normalize)).size, 3);
        assert.equal(q.choices.filter(x => q.accept(x)).length, 1);
        assert.ok(q.accept(q.answer.normalize('NFD')));
        assert.ok(!q.accept(''));
        if (c === math) {
          counts.mathTypes.add(q.skill);
          verifyMath(q, l.number);
        } else counts.viTypes.add(q.skill);
        counts.closed++;
      }
      counts.papers++;
    } catch (e) {
      throw new Error([seed, c.id, l.number, mode, slot, e.message].join(' / '), { cause: e });
    }
  }
  counts.mathTypes = counts.mathTypes.size;
  counts.viTypes = counts.viTypes.size;
  return counts;
}
if (require.main === module) {
  const size = Number(process.argv[2] || 128);
  assert.ok(Number.isInteger(size) && size >= 6 && size <= 10000);
  const random = solver.createRng(20261230);
  const seeds = [0, 1, 42, 10378, 20261230, 0xffffffff];
  while (seeds.length < size) seeds.push(Math.floor(random() * 4294967296));
  assert.equal(new Set(seeds).size, size);
  console.log(fuzz(seeds));
}
module.exports = fuzz;
