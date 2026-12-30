'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const data = require('../web/learning-data-math3');
const solver = require('../web/learning-solver-math3');
const progress = require('../web/learning-progress-math3');
const { createServer } = require('../server/gateway');

test('Math 3 curriculum gate covers all 81 isolated lessons and declared skill areas', () => {
  assert.deepEqual(data.validateCatalog(), []);
  assert.deepEqual(data.auditCurriculum(), []);
  assert.equal(data.CURRICULUM_AREAS.length, 7);
  assert.equal(new Set(data.LESSONS.map(lesson => lesson.number)).size, 81);
  for (const lesson of data.LESSONS) {
    assert.ok(['basic', 'advanced', 'gifted'].includes(lesson.difficultyBand));
    assert.equal(lesson.source, 'original');
    assert.equal(lesson.rights_status, 'unverified');
    assert.equal(lesson.publishable, false);
    assert.equal(lesson.pilot, false);
    assert.ok(lesson.objective.length >= 20);
    assert.ok(lesson.example.steps.length >= 5);
  }
});

test('Math 3 generator fuzz keeps answers reachable, choices unique, hints answer-free, and deterministic', () => {
  assert.deepEqual(solver.auditGenerators({
    seeds: [0, 1, 7, 42, 999, 20261228, 0xffffffff],
    perLesson: 5
  }), []);
  for (const mode of solver.MODE_NAMES) {
    for (let lesson = 1; lesson <= 81; lesson++) {
      const a = solver.generateQuiz(lesson, 7, 12345 + lesson, { mode });
      const b = solver.generateQuiz(lesson, 7, 12345 + lesson, { mode });
      assert.deepEqual(a, b, `${mode} lesson ${lesson} is not deterministic`);
      for (const question of a) {
        assert.equal(new Set(question.choices.map(String)).size, question.choices.length);
        assert.ok(question.choices.some(choice => solver.gradeAnswer(question, choice).correct));
        assert.equal(question.hints.length, 3);
        assert.equal(question.attemptLimit, 2);
      }
    }
  }
});

test('every declared practice type reaches its own generator branch', () => {
  const seen = new Set();
  for (const lesson of data.LESSONS) {
    lesson.practiceTypes.forEach((type, index) => {
      if (seen.has(type)) return;
      const question = solver.generateQuiz(lesson.number, index + 1, 987654, { mode: 'basic' })[index];
      assert.ok(question, `${type} did not generate a question`);
      assert.equal(question.type, type, `${type} fell through to a different type`);
      if (!/^mul_table_/.test(type) && !/^div_table_/.test(type)) {
        assert.doesNotMatch(question.prompt, /^3 × \d+ = \?$/, `${type} used the safe fallback prompt`);
      }
      seen.add(type);
    });
  }
  assert.ok(seen.size >= 50);
});

test('anti-guess policy gives progressive hints, suppresses answer until final attempt, and awards first-try only', () => {
  const question = solver.generateQuiz(48, 1, 20261228, { mode: 'advanced' })[0];
  const wrong = question.choices.find(choice => !solver.gradeAnswer(question, choice).correct);
  const first = solver.gradeWithPolicy(question, wrong, 1, 0);
  assert.equal(first.terminal, false);
  assert.equal(first.revealed, false);
  assert.equal(Object.hasOwn(first, 'expected'), false);
  assert.doesNotMatch(first.feedback, /Đáp án đúng/);
  const hint = solver.getHint(question, 1);
  assert.ok(hint && !hint.toLowerCase().includes(String(question.answerDisplay).toLowerCase()));
  const second = solver.gradeWithPolicy(question, wrong, 2, 1);
  assert.equal(second.terminal, true);
  assert.equal(second.revealed, true);
  assert.equal(second.awarded, 0);
  const rightFirst = solver.gradeWithPolicy(question, question.answerDisplay, 1, 0);
  assert.equal(rightFirst.correct, true);
  assert.equal(rightFirst.awarded, 1);
  const hintedFirst = solver.gradeWithPolicy(question, question.answerDisplay, 1, 1);
  assert.equal(hintedFirst.correct, true);
  assert.equal(hintedFirst.firstTryCorrect, false);
  assert.equal(hintedFirst.awarded, 0);
});

test('session progress schedules errors sooner, correct first tries farther, and exports privacy-safe report', () => {
  const question = { ...solver.generateQuiz(1, 1, 5, { mode: 'basic' })[0], topicId: 1 };
  let state = progress.emptyState();
  state = progress.recordAttempt(state, question, { correct: false, attempt: 1, hintsUsed: 0 }, 1000);
  assert.equal(progress.getDueReviews(state, 1000 + 10 * 60 * 1000).length, 1);
  state = progress.recordAttempt(state, question, { correct: true, firstTryCorrect: false, attempt: 2, hintsUsed: 1 }, 1001);
  assert.equal(progress.getDueReviews(state, 1001).length, 0);
  const firstTryQuestion = { ...solver.generateQuiz(2, 1, 6, { mode: 'basic' })[0], topicId: 1 };
  state = progress.recordAttempt(state, firstTryQuestion, { correct: true, firstTryCorrect: true, attempt: 1, hintsUsed: 0 }, 2000);
  const hintedState = progress.recordAttempt(state, { ...solver.generateQuiz(3, 1, 7, { mode: 'basic' })[0], topicId: 1 }, { correct: true, firstTryCorrect: false, attempt: 1, hintsUsed: 1 }, 3000);
  assert.equal(Object.values(hintedState.attempts).find(item => item.lessonNumber === 3).firstTryCorrect, false);
  const report = progress.buildReport(state, data, 2000);
  assert.equal(report.privacy.sessionOnly, true);
  assert.equal(report.privacy.containsChildIdentity, false);
  assert.equal(report.privacy.containsAudio, false);
  assert.equal(report.privacy.containsFreeTextAnswers, false);
  assert.equal(report.totals.lessonsTouched, 2);
  assert.equal(progress.importState(progress.exportState(state)).ok, true);
  assert.equal(progress.importState('{"version":"wrong"}').ok, false);
  assert.equal(progress.recommendedLesson(progress.emptyState(), data), 1);
});

test('topic, cumulative, and review assessments are bounded and include topic/lesson contracts', () => {
  let state = progress.emptyState();
  const q = { ...solver.generateQuiz(9, 1, 9)[0], topicId: 2 };
  state = progress.recordAttempt(state, q, { correct: false, attempt: 1 }, 0);
  const topic = progress.buildAssessment({ data, solver, scope: 'topic', topicId: 2, mode: 'advanced', count: 10, seed: 1, state, now: 10 * 60 * 1000 });
  const all = progress.buildAssessment({ data, solver, scope: 'all', mode: 'gifted', count: 15, seed: 2, state });
  const review = progress.buildAssessment({ data, solver, scope: 'review', mode: 'basic', count: 10, seed: 3, state, now: 10 * 60 * 1000 });
  assert.equal(topic.questions.length, 10);
  assert.equal(all.questions.length, 15);
  assert.equal(review.questions.length, 10);
  assert.ok(topic.questions.every(question => question.topicId === 2 && question.lessonId));
  assert.ok(all.questions.every(question => question.mode === 'gifted'));
  assert.ok(new Set(all.questions.map(question => question.topicId)).size >= 3, 'cumulative assessment must span topics');
  assert.equal(new Set(all.questions.map(question => question.id)).size, all.questions.length, 'assessment question IDs must be unique');
  assert.ok(new Set(all.questions.map(question => question.subtype)).size >= 3, 'gifted assessment must vary reasoning families');
  assert.equal(new Set(review.questions.map(question => question.id)).size, review.questions.length, 'review question IDs must be unique');
});

test('learning page serves progress module, keeps isolation label, and contains no browser persistence API', async t => {
  const server = createServer({ env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const moduleResponse = await fetch(origin + '/learning-progress-math3.js');
  assert.equal(moduleResponse.status, 200);
  assert.match(moduleResponse.headers.get('content-type'), /javascript/);
  assert.equal(moduleResponse.headers.get('cache-control'), 'no-store');
  assert.equal(moduleResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.match(moduleResponse.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await (await fetch(origin + '/hoc-tap')).text();
  assert.match(html, /learning-progress-math3\.js/);
  assert.match(html, /data-rights-status="unverified" data-publishable="false" data-pilot="false"/);
  // Every local script/stylesheet referenced by /hoc-tap must resolve to 200 (no 404 assets).
  const assetPaths = [...new Set([...html.matchAll(/(?:src|href)="(\/[^"#]+\.(?:js|css))"/g)].map(m => m[1]))];
  assert.ok(assetPaths.includes('/learning-progress-math3.js'));
  assert.ok(assetPaths.includes('/session-warning.js'));
  assert.ok(assetPaths.includes('/session-warning.css'));
  for (const assetPath of assetPaths) {
    const assetRes = await fetch(origin + assetPath);
    assert.equal(assetRes.status, 200, `expected 200 for ${assetPath}`);
    assert.equal(assetRes.headers.get('cache-control'), 'no-store', `expected no-store for ${assetPath}`);
    assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff', `expected nosniff for ${assetPath}`);
  }
  assert.doesNotMatch(html + fs.readFileSync(path.join(__dirname, '../web/learning.js'), 'utf8'), /localStorage|sessionStorage/);
});

test('browser integration mounts assessment controls, records one wrong then one correct, and does not reveal on first miss', () => {
  class El {
    children = [];
    dataset = {};
    hidden = false;
    value = '';
    textContent = '';
    disabled = false;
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
  els['math3-mode'].value = 'advanced';
  const doc = Object.assign(new El(), { getElementById: id => els[id], createElement: () => new El() });
  const win = new El();
  const ctx = vm.createContext({ document: doc, window: win, AbortController, AbortSignal, setTimeout, clearTimeout, fetch: async () => new Response(new Uint8Array([1])) });
  for (const file of ['learning-data-math3.js', 'learning-solver-math3.js', 'learning-progress-math3.js', 'voice-intent.js', 'voice-intent-math3.js', 'learning.js', 'learning-voice.js']) {
    vm.runInContext(read(file), ctx, { filename: file });
  }
  assert.equal(typeof win.mrbitMath3UI.startAssessment, 'function');
  assert.equal(win.mrbitMath3UI.startAssessment('topic', { topicId: 2, seed: 1 }), true);
  assert.equal(els['math3-quiz'].hidden, false);
  const expected = solver.generateQuiz(9, 1, 1, { mode: 'advanced' })[0];
  const firstButton = els['math3-quiz-choices'].children.find(button => !solver.gradeAnswer(expected, button.value).correct);
  assert.ok(firstButton);
  firstButton.click();
  assert.match(els['math3-quiz-feedback'].textContent, /Chưa đúng/);
  assert.doesNotMatch(els['math3-quiz-feedback'].textContent, /Đáp án đúng là/);
  assert.ok(els['math3-quiz-choices'].children.every(button => button.disabled));
  els['math3-quiz-hint'].click();
  assert.match(els['math3-quiz-hint-text'].textContent, /Gợi ý 1\/3/);
});
