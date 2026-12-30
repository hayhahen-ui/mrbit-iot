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

  // Complete question (wrong on 2nd try) so an attempt is recorded in progressState.
  const wrongAgain = els['math3-quiz-choices'].children.find(button => !solver.gradeAnswer(expected, button.value).correct);
  els['math3-quiz-input'].value = String(wrongAgain.value);
  els['math3-quiz-form'].onsubmit({ preventDefault() {} });
  assert.match(els['math3-progress-summary'].textContent, /1\/81 bài/);

  // buildReport outputs report schema (not directly importable into importState).
  els['math3-build-report'].click();
  const reportJsonPart = els['math3-report-output'].value.split('\n\n')[1];
  assert.equal(progress.importState(reportJsonPart).error, 'unsupported_progress_version');

  // Dedicated export button writes exact math3-progress-v1 JSON without child PII/audio/free-text.
  els['math3-export-progress'].click();
  const exportedRaw = els['math3-progress-import'].value;
  const exportedParsed = JSON.parse(exportedRaw);
  assert.equal(exportedParsed.version, progress.VERSION);
  assert.equal(Object.keys(exportedParsed.attempts).length, 1);
  const savedAttempt = Object.values(exportedParsed.attempts)[0];
  assert.equal(savedAttempt.lessonNumber, 9);
  assert.equal(savedAttempt.correct, false);
  for (const forbidden of ['childName', 'name', 'audio', 'freeText', 'rawAnswer']) {
    assert.equal(Object.hasOwn(savedAttempt, forbidden), false);
    assert.equal(Object.hasOwn(exportedParsed, forbidden), false);
  }
  // Round-trip re-import via the UI import button succeeds.
  els['math3-import-progress'].click();
  assert.match(els['math3-progress-summary'].textContent, /Đã nạp tiến độ phiên\./);
  assert.doesNotMatch(els['math3-progress-summary'].textContent, /không hợp lệ|sai phiên bản/);
  // Confirm pilot isolation attributes remain locked.
  assert.match(read('learning.html'), /data-rights-status="unverified" data-publishable="false" data-pilot="false"/);
});

test('recordAttempt and importState reject out-of-range lessonNumber/topicId without mutating state', () => {
  const base = progress.emptyState();
  const valid1 = { ...solver.generateQuiz(1, 1, 11, { mode: 'basic' })[0], topicId: 1 };
  const seeded = progress.recordAttempt(base, valid1, { correct: true, firstTryCorrect: true, attempt: 1, hintsUsed: 0 }, 5000);
  const valid81 = { ...solver.generateQuiz(81, 1, 12, { mode: 'gifted' })[0], topicId: 16 };
  const bothValid = progress.recordAttempt(seeded, valid81, { correct: false, attempt: 2, hintsUsed: 1 }, 6000);
  assert.equal(Object.keys(bothValid.attempts).length, 2);
  assert.equal(bothValid.updatedAt, 6000);

  for (const badLesson of [0, 82, 99, -1, 1.5, NaN, '5', undefined, null]) {
    const res = progress.recordAttempt(seeded, { lessonNumber: badLesson, topicId: 1, id: 'bad', mode: 'basic' }, { correct: true }, 9999);
    assert.equal(Object.keys(res.attempts).length, 1, `lessonNumber=${String(badLesson)} must not enter RAM`);
    assert.equal(res.updatedAt, 5000, `lessonNumber=${String(badLesson)} must not mutate updatedAt`);
  }
  for (const badTopic of [-1, 17, 99, 1.5, NaN, '2', null]) {
    const res = progress.recordAttempt(seeded, { lessonNumber: 5, topicId: badTopic, id: 'badt', mode: 'basic' }, { correct: true }, 9999);
    assert.equal(Object.keys(res.attempts).length, 1, `topicId=${String(badTopic)} must not enter RAM`);
    assert.equal(res.updatedAt, 5000, `topicId=${String(badTopic)} must not mutate updatedAt`);
  }
  // Omitted topicId defaults to 0 and is allowed.
  const noTopic = progress.recordAttempt(base, { lessonNumber: 1, id: 'notopic', mode: 'basic' }, { correct: true }, 7000);
  assert.equal(Object.values(noTopic.attempts)[0].topicId, 0);

  // Long question id is sliced identically in key and stored field.
  const longId = 'q'.repeat(120);
  const longRes = progress.recordAttempt(base, { lessonNumber: 1, topicId: 1, id: longId, mode: 'basic' }, { correct: true }, 8000);
  const [[savedKey, savedVal]] = Object.entries(longRes.attempts);
  assert.equal(savedVal.questionId.length, 80);
  assert.equal(savedKey, `basic:1:${savedVal.questionId}`);

  // importState rejects attempts with out-of-range topicId or lessonNumber.
  const badImport = progress.importState(JSON.stringify({
    version: progress.VERSION,
    updatedAt: 100,
    attempts: {
      'basic:5:t17': { lessonNumber: 5, topicId: 17, mode: 'basic', questionId: 't17', attempts: 1, correct: true },
      'basic:0:l0': { lessonNumber: 0, topicId: 1, mode: 'basic', questionId: 'l0', attempts: 1, correct: true },
      'basic:82:l82': { lessonNumber: 82, topicId: 1, mode: 'basic', questionId: 'l82', attempts: 1, correct: true },
      'basic:1:ok': { lessonNumber: 1, topicId: 1, mode: 'basic', questionId: 'ok', attempts: 1, correct: true }
    }
  }));
  assert.equal(badImport.ok, true);
  assert.deepEqual(Object.keys(badImport.state.attempts), ['basic:1:ok']);
});

test('assessment distribution covers all 16 topics individually, spans B1+B2 cumulatively, and prioritizes due reviews', () => {
  for (const topic of data.TOPICS) {
    const res = progress.buildAssessment({ data, solver, scope: 'topic', topicId: topic.id, mode: 'basic', count: 10, seed: 1 });
    const avail = data.getLessonsByTopic(topic.id).length;
    assert.equal(res.questions.length, 10, `topic ${topic.id} count`);
    assert.equal(new Set(res.questions.map(q => q.id)).size, 10, `topic ${topic.id} unique IDs`);
    assert.equal(new Set(res.questions.map(q => q.lessonNumber)).size, Math.min(avail, 10), `topic ${topic.id} lesson spread`);
  }
  const all = progress.buildAssessment({ data, solver, scope: 'all', mode: 'gifted', count: 15, seed: 20261228 });
  assert.ok(all.questions.some(q => q.lessonNumber <= 44) && all.questions.some(q => q.lessonNumber >= 45));
  assert.ok(new Set(all.questions.map(q => q.topicId)).size >= 13);

  const emptyReview = progress.buildAssessment({ data, solver, scope: 'review', mode: 'basic', count: 10, seed: 3, state: progress.emptyState(), now: 1000 });
  assert.equal(emptyReview.questions.length, 10);
  let dueState = progress.emptyState();
  dueState = progress.recordAttempt(dueState, { ...solver.generateQuiz(47, 1, 1)[0], topicId: 8 }, { correct: false, attempt: 1 }, 0);
  const dueReview = progress.buildAssessment({ data, solver, scope: 'review', mode: 'basic', count: 10, seed: 3, state: dueState, now: 10 * 60 * 1000 });
  assert.equal(dueReview.questions.length, 10);
  assert.ok(dueReview.questions.every(q => q.lessonNumber === 47));
});
