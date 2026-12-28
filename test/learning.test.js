'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../server/gateway');

test('home navigation links to the isolated math preview and its assets', async t => {
  const server = createServer({ env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function get(route, type) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type').startsWith(type));
    return response.text();
  }

  const home = await get('/', 'text/html');
  const nav = home.match(/<nav class="top-nav"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.match(nav, /href="\/" aria-current="page">Dịch giọng nói<\/a>/);
  assert.match(nav, /href="\/hoc-tap">Học tập<\/a>/);
  const page = await get('/hoc-tap', 'text/html');
  assert.match(page, /Bản xem trước cách ly/);
  assert.match(page, /Chưa mở pilot cho trẻ em/);
  assert.match(page, /connect-src 'self'; media-src blob: data:/);
  assert.match(page, /id="mrbit-ptt"/);
  assert.match(page, /Không lưu ghi âm/);
  assert.match(page, /Lớp 3 <small>Bài 5/);
  for (let grade = 4; grade <= 12; grade++) {
    assert.ok(page.includes(`Lớp ${grade} <small>Sắp có</small>`));
  }
  assert.match(page, /src="\/learning.js" defer/);
  assert.match(page, /href="\/learning.css"/);
  await get('/learning.js', 'text/javascript');
  await get('/learning.css', 'text/css');
});

// Run the actual page handlers with only the DOM operations used by the preview.
class Element {
  children = [];
  append(...items) { this.children.push(...items); }
  replaceChildren() { this.children = []; }
  addEventListener(type, handler) { this['on' + type] = handler; }
  focus() {}
  click() {
    if (!this.disabled && !this.hidden) this.onclick();
  }
  insertRow() {
    const row = new Element();
    this.append(row);
    return row;
  }
  insertCell() { return this.insertRow(); }
}

function openLesson() {
  const read = name => fs.readFileSync(path.join(__dirname, '../web', name), 'utf8');
  const ids = [...read('learning.html').matchAll(/\bid="([^"]+)"/g)];
  const elements = Object.fromEntries(ids.map(([, id]) => [id, new Element()]));
  const document = { getElementById: id => elements[id], createElement: () => new Element() };
  vm.runInNewContext(read('learning.js'), { document }, { filename: 'learning.js' });
  return elements;
}

test('all ten products and their inverse divisions render in order', () => {
  const { facts } = openLesson();
  assert.equal(facts.children.length, 10);
  facts.children.forEach((row, index) => {
    const factor = index + 1;
    const cells = row.children.map(cell => cell.children.map(item => item.textContent ?? item).join(''));
    assert.deepEqual(cells, [`3 × ${factor} = ${3 * factor}`, `${3 * factor} : 3 = ${factor}`]);
  });
});

test('practice grades each fact once, shows corrections and resets after completion', () => {
  const { position, progress, score, question, answers, feedback, next, restart } = openLesson();
  const remaining = new Map();
  for (let n = 1; n <= 10; n++) {
    remaining.set(`3 × ${n} = ?`, 3 * n);
    remaining.set(`${3 * n} : 3 = ?`, n);
  }
  for (let i = 0; i < 20; i++) {
    assert.equal(position.textContent, `Câu ${i + 1}/20`);
    assert.equal(next.hidden, true);
    const result = remaining.get(question.textContent);
    assert.ok(remaining.delete(question.textContent));
    const buttons = answers.children;
    assert.equal(new Set(buttons.map(b => b.textContent)).size, 3);
    const right = buttons.find(b => Number(b.textContent) === result);
    const wrong = buttons.find(b => b !== right);
    (i === 0 ? wrong : right).click();
    assert.ok(buttons.every(button => button.disabled));
    right.click();
    assert.match(feedback.textContent, i === 0 ? /^Chưa đúng/ : /^Đúng rồi/);
    assert.ok(feedback.textContent.includes(question.textContent.replace('?', result)));
    assert.equal(score.textContent, `Điểm ${i}/20`);
    assert.equal(progress.value, i + 1);
    if (i < 19) next.click();
  }
  assert.equal(position.textContent, 'Hoàn thành');
  assert.equal(next.hidden, true);
  restart.click();
  assert.equal(position.textContent, 'Câu 1/20');
  assert.equal(score.textContent, 'Điểm 0/20');
  assert.equal(progress.value, 0);
  assert.equal(feedback.textContent, '');
  assert.ok(answers.children.every(button => !button.disabled));
});
