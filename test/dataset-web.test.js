'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const dataset = require('../server/dataset');
const { createServer } = require('../server/gateway');

const html = fs.readFileSync(path.join(__dirname, '../web/dataset.html'), 'utf8');
const script = fs.readFileSync(path.join(__dirname, '../web/dataset.js'), 'utf8');

async function page(override = () => undefined, search = '') {
  const elements = {};
  for (const [, id] of html.matchAll(/id="([^"]+)"/g)) {
    elements[id] = { value: '', textContent: '' };
  }
  for (const [, id, body] of html.matchAll(/<select id="([^"]+)">([\s\S]*?)<\/select>/g)) {
    elements[id].options = Array.from(body.matchAll(/<option(?: value="([^"]*)")?>([^<]+)<\/option>/g),
      ([, value, text]) => ({ value: value ?? text, text }));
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
    const custom = override(route, searchParams, url, options);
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
  await vm.runInNewContext(script, {
    location: { search },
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

test('Grade 4 semester links start matching v3 quizzes and grade answers through the gateway', async t => {
  const server = createServer({ env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const learning = await (await fetch(origin + '/hoc-tap')).text();
  const roadmap = learning.match(/<section id="grade4"[\s\S]*?<\/section>/)[0];
  for (const view of [roadmap, html]) {
    assert.match(view, /data-rights-status="unverified" data-publishable="false" data-pilot="false"/);
    assert.match(view, /Bản xem trước cách ly.*Chưa mở pilot cho trẻ em/);
  }
  const courses = [...roadmap.matchAll(/<article>\s*<h3>([^<]+) 4<\/h3>([\s\S]*?)<\/article>/g)];
  assert.deepEqual(courses.map(match => match[1]), ['Toán', 'Tiếng Việt']);
  for (const [, subject, body] of courses) {
    for (const semester of [1, 2]) {
      const list = body.split('Học kỳ ' + semester + '</h4>')[1].split('</ul>')[0];
      assert.match(list, /&amp;topic=/);
    }
    const generalLevels = [];
    for (const [, href] of body.matchAll(/href="([^"]+)"/g)) {
      const link = new URL(href.replaceAll('&amp;', '&'), origin);
      assert.equal(link.pathname, '/dataset');
      assert.equal((await fetch(link)).status, 200);
      const { grade, level, topic = '' } = Object.fromEntries(link.searchParams);
      assert.equal(grade, '4');
      assert.ok(level);
      if (!topic) generalLevels.push(level);
      const { elements, requests } = await page((route, params, url, options) => fetch(origin + url, options), link.search);
      const quizzes = requests.filter(request => request.route === 'quiz');
      assert.equal(quizzes.length, 1, href);
      assert.deepEqual(Object.fromEntries(quizzes[0].searchParams), { grade, subject, level, topic });
      assert.equal(elements['learning-link'].href, '/hoc-tap#grade4');
      assert.match(elements.stats.textContent, /2492/);
      assert.ok(elements.question.textContent, href);
      const [label, actualSubject, actualTopic, actualLevel, , id] = elements.meta.textContent.split(' · ');
      assert.deepEqual([label, actualSubject, actualLevel], ['Lớp 4', subject, level]);
      if (topic) assert.equal(actualTopic, topic);
      elements.answer.value = dataset.check(id, '').finalAnswer;
      await elements.check.onclick();
      assert.match(elements.result.textContent, /Đúng rồi/);
    }
    assert.deepEqual(generalLevels.sort(), ['chuan_sgk', 'hoc_sinh_gioi', 'nang_cao']);
  }
});

test('invalid practice links and missing topic stats never start an unfiltered quiz', async () => {
  for (const search of ['?grade=4&grade=3', '?grade=4&subject=bad', '?level=bad', '?grade=4&topic=tu_vung']) {
    const { elements, requests } = await page(undefined, search);
    assert.equal(requests.some(request => request.route === 'quiz'), false);
    assert.equal(elements.check.disabled, true);
    assert.match(elements.result.textContent, /không hợp lệ/);
  }
  const failed = await page(() => Response.json({}, { status: 503 }), '?grade=4&topic=day_so');
  assert.deepEqual(failed.requests.map(request => request.route), ['stats']);
  assert.equal(failed.elements.check.disabled, true);
});

test('a valid topic with an unavailable level shows no question until the level changes', async () => {
  const { elements, select } = await page(undefined, '?grade=4&subject=Toán&level=chuan_sgk&topic=day_so');
  assert.equal(elements.check.disabled, true);
  assert.match(elements.result.textContent, /Không có câu hỏi/);
  await select('level', 'hoc_sinh_gioi');
  assert.match(elements.meta.textContent, /Lớp 4 · Toán · day_so · hoc_sinh_gioi/);
});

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
