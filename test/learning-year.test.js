'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Y = require('../web/learning-year');
const math = require('../web/learning-year-math3');
const vi = require('../web/learning-year-vi3');
const data = require('../web/learning-data-math3');
const solver = require('../web/learning-solver-math3');
const build = require('../tools/build-learning-offline');
const fuzz = require('../tools/fuzz-learning-year');
const courses = [math, vi];
const at = (c, number, slot, mode = 'basic', seed = 42) => Y.question(c, { number, slot, seed, mode });

function complete(s, c, scope, n, mode = 'basic', seed = 42) {
  s.start(scope, n, mode, seed);
  let last;
  for (const row of Y.blueprint(c, scope, n, mode, seed)) {
    const q = Y.question(c, row), view = s.current();
    assert.equal(view.prompt, q.prompt);
    last = q.rubric ? s.submit(view.id, 'observer', [true, false, true]) : s.submit(view.id, 'typed', q.answer);
    assert.equal(last.awarded, 1);
    assert.equal(s.submit(view.id, 'typed', 'replay').ok, false);
  }
  assert.equal(s.current(), null);
  assert.equal(last.result.passed, true);
}
test('year: exact partition, 35 weeks, prerequisites, grade bridges and immutable isolation', () => {
  for (const c of courses) {
    assert.equal(c.lessons.length, c === math ? 81 : 64);
    assert.equal(c.topics.length, 16);
    assert.equal(c.terms.length, 2);
    assert.ok(c.entry.includes('lớp 2') && c.exit.includes('lớp 4'));
    assert.deepEqual([...new Set(c.lessons.map(l => l.week))], Array.from({ length: 35 }, (_, i) => i + 1));
    const nodes = [c, ...c.terms, ...c.terms.flatMap(t => t.stages), ...c.topics, ...c.lessons, ...c.diagnostic];
    for (const x of nodes) {
      assert.equal(x.rights_status, 'unverified');
      assert.equal(x.publishable, false);
      assert.equal(x.pilot, false);
      assert.ok(Object.isFrozen(x));
    }
    for (const l of c.lessons) {
      assert.equal(l.term, l.week <= 18 ? 1 : 2);
      assert.ok(l.requires.every(n => n > 0 && n < l.number));
      assert.deepEqual(l.modes, ['basic', 'advanced', 'gifted']);
      assert.ok(l.activity && l.objective && l.prep && l.trap && l.challenge);
      if (c === math) {
        assert.equal(l.title, data.getLesson(l.number).title);
        assert.equal(l.term, l.number <= 44 ? 1 : 2);
        assert.equal(l.topic, data.getLesson(l.number).topicId);
      }
    }
  }
});

test('year: reject mutations to partition, prerequisite DAG, source, week or rights', () => {
  for (const base of courses) for (const change of [
    c => { c.pilot = true; }, c => { c.lessons[0].rights_status = 'verified'; },
    c => { c.topics[3].publishable = true; }, c => { c.topics[1].requires = [2]; },
    c => { c.topics[1].requires = [1, 1]; }, c => { c.topics[2].from--; },
    c => { c.topics[7].start++; }, c => { c.lessons.splice(1, 1); },
    c => { c.lessons[8].term = 2; }, c => { c.lessons[0].source = 'unknown'; },
    c => { c.lessons[2].activity = ''; }, c => { c.lessons[2].number = 2; }
  ]) {
    const spec = { ...base, topics: structuredClone(base.topics), lessons: structuredClone(base.lessons) };
    change(spec);
    assert.throws(() => Y.define(spec));
  }
});

test('year: all six exam matrices and rotation of eight Vietnamese closed types per term', () => {
  for (const c of courses) {
    const plan = (name, n, seed = 0) => Y.blueprint(c, name, n, 'basic', seed);
    assert.equal(plan('diagnostic', 1).length, 5);
    for (const t of c.topics) {
      assert.equal(plan('topic', t.start).length, 2 * (t.end - t.start + 1));
      assert.ok(plan('mid', t.start).every(r => r.number <= Math.floor((t.start + t.end) / 2)));
      assert.ok(plan('topic', t.start).every(r => c.lessons[r.number - 1].topic === t.id));
    }
    for (const term of [1, 2]) for (let seed = 0; seed < 16; seed++) {
      const rows = plan('term', c.lessons.find(l => l.term === term).number, seed);
      assert.equal(rows.length, 2 * c.topics.filter(t => t.term === term).length);
      assert.ok(rows.every(r => c.lessons[r.number - 1].term === term));
      if (c === vi) assert.equal(new Set(rows.filter(r => r.slot < 2).map(r => Y.question(c, r).skill)).size, 8);
    }
    const rows = plan('year', 1);
    assert.equal(rows.length, 32);
    assert.equal(rows.filter(r => Y.question(c, r).rubric).length, 16);
    assert.equal(new Set(rows.map(r => c.lessons[r.number - 1].topic)).size, 16);
  }
});

test('year: full path through both grades of difficulty, all lesson/topic/term gates, then year', () => {
  for (const c of courses) {
    const s = Y.session(c, () => 0);
    assert.throws(() => s.start('lesson', 1, 'gifted'), /locked/);
    complete(s, c, 'diagnostic', 1);
    complete(s, c, 'lesson', 1);
    assert.throws(() => s.start('lesson', 1, 'gifted'), /locked/);
    complete(s, c, 'lesson', 1, 'advanced');
    assert.equal(s.lessonStatus(1).gifted, true);
    complete(s, c, 'lesson', 1, 'gifted');
    complete(s, c, 'topic', c.topics[1].start);
    assert.equal(s.report().topics[1].mastered, false);
    for (const t of c.topics) {
      for (let n = t.start; n <= t.end; n++) complete(s, c, 'lesson', n);
      complete(s, c, 'mid', t.start);
      complete(s, c, 'topic', t.start);
      assert.ok(s.report().topics[t.id - 1].mastered);
      if (c.topics[t.id]?.term !== t.term) {
        assert.equal(s.report().terms[t.term - 1], false);
        complete(s, c, 'term', t.start);
        assert.ok(s.report().terms[t.term - 1]);
      }
    }
    assert.equal(s.report().year, false);
    complete(s, c, 'year', 1);
    assert.equal(s.report().year, true);
  }
});

test('year: accented NFC is equivalent, case, accents and final punctuation remain meaningful', () => {
  assert.equal(Y.normalize('  nă\u0301ng  '), 'nắng');
  assert.notEqual(Y.normalize('bàn'), Y.normalize('ban'));
  assert.notEqual(Y.normalize('Mai'), Y.normalize('mai'));
  assert.throws(() => Y.closed('x', 'p', ['á', 'a\u0301', 'c'], 'á', 'e', 'h'), /duplicate/);
  assert.throws(() => Y.closed('x', 'p', ['á', 'á\u200b', 'c'], 'á', 'e', 'h'), /duplicate/);
  assert.throws(() => Y.closed('x', 'p', ['a', 'b', 'c'], 'd', 'e', 'h'), /oracle/);
  assert.throws(() => Y.closed('x', 'p', ['a', 'b', 'c'], 'a', 'e', 'h', () => true), /oracle/);
  assert.throws(() => Y.closed('x', 'p', ['trời', 'b', 'c'], 'trời', 'e', 'Nhìn TRỜI'), /hint/);
  assert.throws(() => Y.open('x', 'p', ['a', 'b', 'a'], 'h'), /rubric/);
  for (const t of vi.topics) {
    const q = at(vi, t.start + 1, 1);
    assert.equal(new Set(q.choices.map(c => Y.normalize(c).slice(0, -1))).size, 1);
    assert.equal(new Set(q.choices.map(Y.normalize)).size, 3);
    assert.equal(q.choices.filter(q.accept).length, 1);
    assert.ok(!q.accept(q.answer.slice(0, -1)));
    assert.ok(!q.accept(q.answer.toLowerCase()));
  }
});

test('vi3: independently keyed details, end marks, spelling, language and oral formats in all 16 texts', () => {
  const details = ['quyển truyện', 'chiếc bát', 'chim sẻ', 'đầu ngõ', 'nhãn tự vẽ', 'cô giữ thư viện',
    'lá bàng vàng', 'nơi ghép hai tờ giấy', 'bảy', 'hai tiếng ngắn', 'đèn giấy', 'bến xe', 'nan tre', 'túi nhựa', 'cánh buồm', 'một dấu chân'];
  const words = ['kéo', 'im', 'tròn', 'đầu ngõ', 'giỏ', 'lộc cộc', 'nhiều hôm sau', 'kết lại', 'vươn', 'dài và ngắn',
    'thấp thoáng', 'hôm sau', 'mỏng', 'trên cầu', 'phù', 'từng và nay'];
  assert.equal(new Set(vi.lessons.map(l => l.passage)).size, 16);
  for (const [i, t] of vi.topics.entries()) {
    assert.ok(at(vi, t.start, 0).accept(details[i]));
    assert.ok(at(vi, t.start + 1, 0).accept(words[i]));
    assert.equal(at(vi, t.start + 1, 1).answer.at(-1), '?!.?!.?!.?!?.?!?'[i]);
    const spell = at(vi, t.start + 2, 0), text = vi.lessons[t.start - 1].passage.toLowerCase();
    assert.deepEqual(spell.choices.filter(w => (' ' + text.replace(/[.,!?]/g, ' ') + ' ').includes(' ' + w + ' ')), [spell.answer]);
    for (let n = t.start; n <= t.end; n++) {
      assert.ok(at(vi, n, 4, 'gifted').prompt.includes(t.challenge));
      assert.notEqual(at(vi, n, 4).prompt, at(vi, n, 4, 'advanced').prompt);
    }
  }
  assert.equal(new Set(vi.topics.map(t => at(vi, t.end, 4).skill)).size, 3);
});

test('vi3: no passage on spelling, listening or dictation, no automated score for open answers', () => {
  for (const n of [3, 4]) {
    const s = Y.session(vi);
    const q = s.start('lesson', n);
    if (n === 3) assert.equal(q.passage, '');
    for (const slot of [0, 1]) s.submit(s.current().id, 'typed', at(vi, n, slot).answer);
    const open = s.current();
    assert.ok(open.listen && !open.passage);
    for (const input of ['văn bản riêng', [true], [1, 1, 1], Array(3), [true, true, 'ok']]) {
      assert.equal(s.submit(open.id, 'observer', input).ok, false);
    }
    assert.equal(s.submit(open.id, 'typed', 'văn bản riêng').ok, false);
    assert.equal(s.submit(open.id, 'observer', [false, true, true]).awarded, 0);
    assert.equal(s.submit(s.current().id, 'observer', [true, true, false]).awarded, 1);
  }
});

test('year: empty, replay, double click, stale IDs, hint, retry and abort never generate independent credit', () => {
  const s = Y.session(vi, () => 0);
  const first = s.start('lesson', 1), answer = at(vi, 1, 0).answer;
  for (const invalid of ['', '   ', '\u200b', null, {}, 'x'.repeat(161)]) {
    assert.deepEqual(s.submit(first.id, 'typed', invalid), { ok: false });
  }
  const miss = s.submit(first.id, 'choice', first.choices.find(v => v !== answer));
  assert.ok(!miss.terminal && !miss.retry.clickable);
  for (const field of ['answer', 'explanation', 'expected', 'feedback']) assert.ok(!(field in miss) && !(field in miss.retry));
  assert.equal(s.submit(first.id, 'typed', answer).ok, false);
  assert.equal(s.submit(miss.retry.id, 'choice', answer).ok, false);
  const fixed = s.submit(miss.retry.id, 'typed', answer);
  assert.equal(fixed.awarded, 0);
  assert.equal(s.submit(miss.retry.id, 'typed', answer).ok, false);
  const second = s.current();
  assert.ok(s.hint(second.id));
  assert.equal(s.submit(second.id, 'typed', at(vi, 1, 1).answer).awarded, 0);
  s.hint(s.current().id);
  s.cancel();
  assert.equal(s.report().errors, 3);
  assert.equal(s.report().teacher.scores['lesson/basic/1'], undefined);
  s.reset();
  const other = s.start('lesson', 1);
  assert.notEqual(first.id, other.id);
  assert.equal(s.hint(first.id), null);
  assert.equal(s.report().errors, 0);
});

test('year: exact missed item, early replay, clock rollback, error first and 1/3/7/14/30-day spacing', () => {
  let time = 0;
  const s = Y.session(math, () => time);
  const first = s.start('lesson', 5, 'basic', 42);
  s.submit(first.id, 'typed', 'wrong');
  s.cancel();
  assert.equal(s.start('review'), null);
  const early = s.start('errors');
  assert.equal(early.prompt, first.prompt);
  const q = at(math, 5, 0);
  s.submit(early.id, 'typed', q.answer);
  assert.equal(s.report().errors, 1);
  time = 599999;
  assert.equal(s.start('review'), null);
  time = 600000;
  assert.equal(s.start('review').prompt, first.prompt);
  time = 10;
  assert.equal(s.report().due, 1);
  time = 600000;
  for (const days of [1, 3, 7, 14, 30, 30]) {
    s.submit(s.current().id, 'typed', q.answer);
    assert.equal(s.report().errors, 0);
    time += days * 86400000 - 1;
    assert.equal(s.start('review'), null);
    time++;
    assert.equal(s.start('review').prompt, first.prompt);
  }
  s.start('lesson', 6, 'basic', 7);
  s.submit(s.current().id, 'typed', 'wrong');
  time += 600000;
  assert.equal(s.start('review').number, 6);
});

test('year: bad inputs, clock failure or malformed adapter leave the active question intact', () => {
  let time = 42;
  const s = Y.session(math, () => time);
  const first = s.start('lesson');
  for (const args of [['other'], ['lesson', 82], ['lesson', 0], ['term', '2'], ['topic', 1, 'hack'], ['year', 1, 'basic', NaN]]) {
    assert.throws(() => s.start(...args));
    assert.deepEqual(s.current(), first);
  }
  time = NaN;
  assert.throws(() => s.submit(first.id, 'typed', '1'), /clock/);
  assert.deepEqual(s.current(), first);
  const broken = Y.session(Y.define({ ...math, generate: () => ({}) }));
  assert.throws(() => broken.start('lesson'));
  assert.equal(broken.current(), null);
});

test('year: subject isolation, free text never in state/report, reset and no browser persistence or network APIs', () => {
  const a = Y.session(math), b = Y.session(vi);
  const token = 'private-text-789';
  const view = a.start('lesson', 2);
  assert.equal(b.submit(view.id, 'typed', token).ok, false);
  a.submit(view.id, 'typed', token);
  a.submit(a.current().id, 'typed', token);
  assert.ok(!JSON.stringify(a.report()).includes(token));
  assert.equal(a.report().errors, 1);
  assert.equal(b.report().errors, 0);
  assert.ok(a.report().sessionOnly);
  a.reset();
  assert.deepEqual(a.report(), Y.session(math).report());
  const offline = build();
  assert.doesNotMatch(offline, /\b(?:fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|sendBeacon|getUserMedia|innerHTML)\b|document\.cookie|<script src=/);
  assert.match(offline, /connect-src 'none'/);
  assert.equal(offline, build());
  const ui = fs.readFileSync(path.join(__dirname, '../web/learning-year-ui.js'), 'utf8');
  assert.match(ui, /localService/);
  assert.match(ui, /pagehide/);
});

test('math3: bounded sort collision, early skills, grade range, invalid units, dot grouping and empty policy', () => {
  assert.equal(solver.generateQuiz(46, 1, 10378, { questionIndex: 1 })[0].type, 'order_10000');
  for (const q of solver.generateQuiz(7, 20, 1)) assert.doesNotMatch(q.prompt, /mm|góc/);
  assert.equal(new Set(solver.generateQuiz(18, 5, 1).map(q => q.prompt)).size, 5);
  for (const raw of ['12 kg', '1.2', '1 2', '12 ngày', '12 cm²', '12 phút', '12 đồng']) {
    assert.equal(solver.gradeAnswer({ answer: 12 }, raw).correct, false);
  }
  assert.ok(solver.gradeAnswer({ answer: 1200, unit: 'g' }, '1.200 g').correct);
  assert.ok(!solver.gradeAnswer({ answer: 12, unit: 'cm' }, '12 cm kg').correct);
  assert.ok(!('expected' in solver.gradeWithPolicy(solver.generateQuiz(1)[0], '')));
  assert.ok(at(math, 20, 4).prompt.includes('ê ke'));
});

test('year: deterministic cross-catalog generator, oracle and rubric fuzz', () => {
  const totals = fuzz([0, 1, 42, 10378, 20261230, 0xffffffff]);
  assert.equal(totals.papers, 145 * 3 * 6);
  assert.equal(totals.closed + totals.observed, totals.papers * 5);
  assert.equal(totals.viTypes, 8);
  assert.equal(totals.mathTypes, new Set(data.LESSONS.flatMap(l => l.practiceTypes)).size);
});

test('year: 4/5 by guessing or missing mandatory performance cannot unlock progression', () => {
  for (const c of courses) {
    const s = Y.session(c, () => 0);
    s.start('lesson', 1, 'basic', 42);
    for (let slot = 0; slot < 4; slot++) {
      const q = at(c, 1, slot);
      if (q.rubric) s.submit(s.current().id, 'observer', [true, true, true]);
      else s.submit(s.current().id, 'typed', q.answer);
    }
    const last = s.submit(s.current().id, 'observer', [false, true, true]);
    assert.equal(last.result.clean, 4);
    assert.equal(last.result.passed, false);
    assert.equal(s.lessonStatus(1).mastered, false);
    assert.equal(s.report().teacher.gaps[0], 1);
  }
});

test('math3: number entry after a miss, both subtraction roles, stock and bracket problems', () => {
  const s = Y.session(math);
  const first = s.start('lesson', 5);
  const miss = s.submit(first.id, 'typed', '0');
  assert.deepEqual(miss.retry.choices, []);
  assert.equal(s.submit(first.id, 'typed', '0').ok, false);
  assert.equal(s.submit(miss.retry.id, 'typed', '0').terminal, true);
  assert.deepEqual(s.current().choices, []);
  assert.ok(solver.generateQuiz(65, 3, 42).some(q => q.type === 'stock_change'));
  const algebra = solver.generateQuiz(3, 3, 42);
  assert.match(algebra[1].prompt, /x −/);
  assert.match(algebra[2].prompt, /− x/);
  assert.ok(solver.generateQuiz(38, 3, 42).some(q => q.prompt.includes('(')));
});

test('legacy voice orientation preserves its five steps and covers the whole new map', () => {
  const { replies, roadmaps } = require('../web/voice-intent');
  assert.match(replies.roadmap, /35 tuần/);
  assert.equal(roadmaps.math3.length, 5);
  let next = 1;
  for (const stage of roadmaps.math3) {
    const [, lo, hi] = stage.title.match(/Bài (\d+)–(\d+)/);
    assert.equal(Number(lo), next);
    next = Number(hi) + 1;
  }
  assert.equal(next, 82);
});

test('year UI mounts both courses, hides vi3 dictation/spelling passage, and preserves isolation/export/session assets', () => {
  const vm = require('node:vm');
  class El {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.hidden = false;
      this.open = false;
      this.value = '';
      this.textContent = '';
      this.disabled = false;
      this.checked = false;
      this.className = '';
      this.selectedIndex = 0;
      this.options = [];
    }
    setAttribute(k, v) { this[k] = v; }
    append(...items) {
      for (const it of items) this.children.push(typeof it === 'string' ? { textContent: it } : it);
      if (this.tagName === 'SELECT') this.options = this.children;
    }
    replaceChildren(...items) {
      this.children = [];
      if (this.tagName === 'SELECT') {
        this.options = items;
        this.children = items;
        this.selectedIndex = 0;
        this.value = items[0]?.value ?? '';
      } else this.append(...items);
    }
    addEventListener(type, fn) { this['on' + type] = fn; }
    querySelector(sel) {
      for (const ch of this.children) {
        if (ch.tagName?.toLowerCase() === sel) return ch;
        if (ch.querySelector) { const found = ch.querySelector(sel); if (found) return found; }
      }
      return null;
    }
    focus() {}
    scrollIntoView() {}
  }
  class Option {
    constructor(text, value) { this.textContent = text; this.value = String(value); this.disabled = false; }
  }
  const read = name => fs.readFileSync(path.join(__dirname, '../web', name), 'utf8');
  const html = read('learning.html');
  assert.match(html, /id="year" aria-labelledby="year-title" data-rights-status="unverified" data-publishable="false" data-pilot="false"/);
  assert.match(html, /id="math3-catalog" aria-labelledby="math3-title" data-rights-status="unverified" data-publishable="false" data-pilot="false"/);
  assert.match(html, /id="math3-export-progress"/);
  assert.match(html, /\/session-warning\.js/);
  assert.match(html, /\/session-warning\.css/);

  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id);
  const selectIds = new Set(['year-course', 'year-term', 'year-topic', 'year-lesson', 'year-scope', 'year-mode']);
  const els = Object.fromEntries(ids.map(id => [id, new El(selectIds.has(id) ? 'select' : 'div')]));
  els['year-term'].replaceChildren(new Option('HK1', '1'), new Option('HK2', '2'));
  els['year-scope'].replaceChildren(
    new Option('Luyện bài', 'lesson'), new Option('Khảo sát', 'diagnostic'),
    new Option('Giữa CĐ', 'mid'), new Option('Cuối CĐ', 'topic'),
    new Option('Cuối kỳ', 'term'), new Option('Cả năm', 'year'),
    new Option('Ôn đến hạn', 'review'), new Option('Ôn lỗi', 'errors')
  );
  els['year-mode'].replaceChildren(new Option('Cơ bản', 'basic'), new Option('Nâng cao', 'advanced'), new Option('HSG', 'gifted'));

  const doc = Object.assign(new El('document'), { getElementById: id => els[id], createElement: tag => new El(tag), hidden: false });
  const win = new El('window');
  const ctx = vm.createContext({ document: doc, window: win, Option, Date, Math, setTimeout, clearTimeout });
  for (const file of ['learning-data-math3.js', 'learning-solver-math3.js', 'learning-year.js', 'learning-year-math3.js', 'learning-texts-vi3.js', 'learning-year-vi3.js', 'learning-year-ui.js']) {
    vm.runInContext(read(file), ctx, { filename: file });
  }
  assert.deepEqual(els['year-course'].options.map(o => o.value), ['math3', 'vi3']);
  assert.equal(els['year-topic'].options.length, 7);
  els['year-start'].onclick();
  assert.equal(els['year-work'].hidden, false);
  assert.ok(els['year-prompt'].textContent.length > 0);

  els['year-course'].selectedIndex = 1;
  els['year-course'].onchange();
  assert.equal(els['year-topic'].options.length, 8);
  els['year-lesson'].value = '3';
  els['year-lesson'].onchange();
  els['year-start'].onclick();
  assert.equal(els['year-text'].textContent, '');
  assert.match(els['year-prompt'].textContent, /chính tả/i);
});
