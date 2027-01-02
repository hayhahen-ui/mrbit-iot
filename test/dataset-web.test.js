'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const dataset = require('../server/dataset');

const html = fs.readFileSync(path.join(__dirname, '../web/dataset.html'), 'utf8');
const script = fs.readFileSync(path.join(__dirname, '../web/dataset.js'), 'utf8');

async function page(override = () => undefined) {
  const elements = {};
  for (const [, id] of html.matchAll(/id="([^"]+)"/g)) {
    elements[id] = { value: '', textContent: '' };
  }
  const topic = elements.topic;
  topic.replaceChildren = first => {
    topic.options = [first];
    topic.value = first.value;
  };
  topic.add = option => topic.options.push(option);
  const requests = [];
  async function fetch(url, options) {
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    const route = pathname.split('/').at(-1);
    requests.push({ route, searchParams });
    const custom = override(route, searchParams);
    if (custom) return custom;
    if (route === 'stats') return Response.json(dataset.stats());
    if (route === 'check') {
      const { id, answer } = JSON.parse(options.body);
      return Response.json(dataset.check(id, answer));
    }
    const quiz = dataset.quiz(searchParams.get('subject'), searchParams.get('topic'),
      searchParams.get('level'), searchParams.get('grade'));
    return quiz ? Response.json(quiz) : Response.json({ error: 'Không có câu hỏi phù hợp' }, { status: 404 });
  }
  vm.runInNewContext(script, {
    document: { getElementById: id => elements[id] },
    Option: class {
      constructor(text, value) {
        this.text = text;
        this.value = value;
      }
    },
    fetch, URLSearchParams
  });
  await new Promise(resolve => setImmediate(resolve));
  async function select(id, value) {
    elements[id].value = value;
    await elements[id].onchange();
  }
  return { elements, select, requests };
}

test('web changes grade counts and rebuilds topics for the selected grade and subject', async () => {
  const { elements, select, requests } = await page();
  const option = name => elements.topic.options.find(item => item.value === name);
  assert.match(elements.stats.textContent, /3742/);
  await select('grade', '3');
  assert.match(elements.stats.textContent, /1250.*Toán 1000.*Tiếng Việt 250/);
  assert.match(option('doc_hieu').text, /\(80\)/);
  await select('subject', 'Tiếng Việt');
  assert.equal(option('nhan_chia'), undefined);
  await select('topic', 'tu_vung');
  assert.equal(requests.at(-1).searchParams.get('topic'), 'tu_vung');
  await select('grade', '4');
  assert.match(elements.stats.textContent, /2492.*Toán 1000.*Tiếng Việt 1492/);
  assert.equal(option('tu_vung'), undefined);
  assert.equal(elements.topic.value, '');
  assert.match(option('doc_hieu').text, /\(49\)/);
  assert.equal(requests.at(-1).searchParams.get('topic'), '');
});

test('web sends all four filters and checks the selected question', async () => {
  const { elements, select, requests } = await page();
  assert.match(html, /value="hoc_sinh_gioi"/);
  await select('grade', '4');
  await select('subject', 'Toán');
  await select('topic', 'bai_toan_loi_van');
  await select('level', 'nang_cao');
  assert.deepEqual(Object.fromEntries(requests.at(-1).searchParams), {
    grade: '4', subject: 'Toán', level: 'nang_cao', topic: 'bai_toan_loi_van'
  });
  assert.match(elements.meta.textContent, /Lớp 4 · Toán · bai_toan_loi_van · nang_cao/);
  const id = elements.meta.textContent.split(' · ').at(-1);
  elements.answer.value = dataset.check(id, '').finalAnswer;
  await elements.check.onclick();
  assert.match(elements.result.textContent, /Đúng rồi/);
});

test('web clears stale quiz and prevents checking after a 404 filter combination', async () => {
  const { elements, select, requests } = await page();
  await select('grade', '3');
  await select('subject', 'Tiếng Việt');
  assert.ok(elements.question.textContent);
  await select('level', 'hoc_sinh_gioi');
  assert.equal(elements.check.disabled, true);
  assert.equal(elements.question.textContent, '');
  assert.equal(elements.meta.textContent, '');
  assert.match(elements.result.textContent, /Không có câu hỏi/);
  await elements.check.onclick();
  assert.equal(requests.at(-1).route, 'quiz');
  await select('level', 'chuan_sgk');
  assert.equal(elements.check.disabled, false);
  assert.equal(elements.result.textContent, '');
});

test('web checks HTTP status for stats and grading before displaying data', async () => {
  const { elements } = await page(route => {
    if (route === 'stats') return Response.json(dataset.stats(), { status: 500 });
    if (route === 'check') return Response.json({ correct: true, error: 'Lỗi chấm điểm' }, { status: 503 });
  });
  assert.match(elements.stats.textContent, /Không tải được/);
  await elements.check.onclick();
  assert.equal(elements.result.textContent, 'Lỗi chấm điểm');
  assert.equal(elements.explain.textContent, '');
  assert.equal(elements.check.disabled, false);
});

test('web ignores stale quiz and check responses after changing grade', async () => {
  const delayedQuiz = Promise.withResolvers();
  const delayedCheck = Promise.withResolvers();
  const { elements, select } = await page((route, params) => {
    if (route === 'quiz' && params.get('grade') === '3') return delayedQuiz.promise;
    if (route === 'check') return delayedCheck.promise;
  });
  const checking = elements.check.onclick();
  const oldQuiz = select('grade', '3');
  await select('grade', '4');
  delayedQuiz.resolve(Response.json(dataset.quiz('', '', '', 3)));
  delayedCheck.resolve(Response.json({ correct: true, explanation: 'Câu cũ' }));
  await Promise.all([oldQuiz, checking]);
  assert.match(elements.meta.textContent, /Lớp 4/);
  assert.equal(elements.result.textContent, '');
  assert.equal(elements.explain.textContent, '');
});
