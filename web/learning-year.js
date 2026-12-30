'use strict';

// Shared course contract. Adapters own content and oracles. Sessions own scoring.
const learningYear = (() => {
  const isolation = Object.freeze({ rights_status: 'unverified', publishable: false, pilot: false });
  const modes = Object.freeze(['basic', 'advanced', 'gifted']);
  const scopes = Object.freeze(['diagnostic', 'lesson', 'mid', 'topic', 'term', 'year', 'review', 'errors']);
  const intervals = Object.freeze([1, 3, 7, 14, 30]);
  const DAY = 86400000;
  const RETRY = 600000;
  const text = s => typeof s === 'string' && s.trim().length > 0;
  // Do not fold accents, case or punctuation. All three can distinguish answers.
  const normalize = s => typeof s === 'string'
    ? s.normalize('NFC').replace(/[\u200b-\u200f\u2060\ufeff]/gu, '').trim().replace(/\s+/gu, ' ') : '';
  const check = (ok, what) => { if (!ok) throw new RangeError(what); };
  function lock(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.values(value).forEach(lock);
      Object.freeze(value);
    }
    return value;
  }
  function isolated(row) {
    for (const [key, value] of Object.entries(isolation)) {
      check(!Object.hasOwn(row, key) || row[key] === value, 'isolation');
    }
    return { ...row, ...isolation };
  }
  function validateQuestion(q) {
    check([q.prompt, q.hint, q.skill].every(text), 'question');
    if (q.rubric) {
      check(q.rubric.length === 3 && q.rubric.every(text) && new Set(q.rubric).size === 3 &&
        !q.choices && !q.answer && !q.accept, 'rubric');
    } else {
      const choices = q.choices.map(normalize);
      check(choices.length >= 3 && choices.every(text) && new Set(choices).size === choices.length, 'duplicate/empty choices');
      check(text(q.answer) && text(q.explanation) && typeof q.accept === 'function' &&
        q.accept(q.answer) && q.choices.filter(c => q.accept(c)).length === 1, 'oracle');
      const answer = normalize(q.answer).toLowerCase();
      const hint = normalize(q.hint).toLowerCase();
      check(answer.length === 1 ? !hint.split(/\s/).includes(answer) : !hint.includes(answer), 'answer in hint');
    }
    return lock(isolated(q));
  }
  function closed(skill, prompt, choices, answer, explanation, hint, accept, hideForTyping = false) {
    return validateQuestion({ skill, prompt, choices, answer, explanation, hint, hideForTyping,
      accept: accept || (s => normalize(s) === normalize(answer)) });
  }
  function open(skill, prompt, rubric, hint) {
    return validateQuestion({ skill, prompt, rubric, hint });
  }
  function define(spec) {
    const { id, title, grade, entry, exit, topics, lessons, diagnostic, generate } = spec;
    check([id, title, entry, exit].every(text) && Number.isInteger(grade) && grade > 0 &&
      typeof generate === 'function' && diagnostic.length === 5, 'year');
    diagnostic.forEach(validateQuestion);
    let next = 1, week = 1, previousTerm = 1;
    const stages = [];
    const units = topics.map((raw, i) => {
      const t = isolated(raw);
      check(t.id === i + 1 && t.start === next && Number.isInteger(t.end) && t.end >= next, 'topic range');
      check([1, 2].includes(t.term) && t.term >= previousTerm && t.from === week &&
        Number.isInteger(t.to) && t.to >= week && t.term === (week <= 18 ? 1 : 2) &&
        t.to <= (t.term === 1 ? 18 : 35), 'week/term');
      check(Array.isArray(t.requires) && (!i || t.requires.length) &&
        new Set(t.requires).size === t.requires.length &&
        t.requires.every(n => Number.isInteger(n) && n > 0 && n < t.id), 'prerequisite');
      check([t.title, t.stage, t.goal, t.prep, t.trap, t.challenge].every(text), 'topic data');
      const prior = stages.at(-1);
      if (!prior || prior.term !== t.term || prior.title !== t.stage) {
        stages.push(isolated({ title: t.stage, term: t.term, from: t.from, to: t.to, topics: [t.id] }));
      } else {
        prior.to = t.to;
        prior.topics.push(t.id);
      }
      next = t.end + 1;
      week = t.to + 1;
      previousTerm = t.term;
      return t;
    });
    check(next === lessons.length + 1 && week === 36, 'incomplete year');
    const rows = lessons.map((raw, i) => {
      const l = isolated(raw), t = units[l.topic - 1];
      check(l.number === i + 1 && t && t.id === l.topic && l.number >= t.start && l.number <= t.end &&
        l.term === t.term && l.source === 'original', 'lesson range/source');
      check([l.title, l.objective, l.core, l.activity, l.prep, l.skill].every(text), 'lesson content');
      const w = t.from + Math.floor((l.number - t.start) * (t.to - t.from + 1) / (t.end - t.start + 1));
      return { ...l, id: id + '-' + l.number, week: w, modes, mastery: 4, outOf: 5, intervals,
        requires: l.number === t.start ? t.requires.map(n => units[n - 1].end) : [l.number - 1],
        challenge: t.challenge, trap: t.trap };
    });
    const terms = [1, 2].map(term => isolated({ term, stages: stages.filter(s => s.term === term) }));
    return lock(isolated({ ...spec, terms, topics: units, lessons: rows, version: 1, modes, scopes, intervals }));
  }

  // Slots 0–1 are closed, slot 4 is always a performance task. The adapter may
  // use additional open slots. Term/year sampling pairs one of each per topic.
  function blueprint(course, scope, number, mode, seed) {
    const l = course.lessons[number - 1];
    check(Number.isInteger(number) && l && scopes.includes(scope) && modes.includes(mode) &&
      Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff, 'selection');
    const topic = course.topics[l.topic - 1];
    const row = (n, slot, level = 'basic') => ({ number: n, slot, mode: level, seed });
    switch (scope) {
      case 'diagnostic': return course.diagnostic.map((_, slot) => row(0, slot));
      case 'lesson': return Array.from({ length: 5 }, (_, k) => row(number, k, mode));
      case 'mid':
      case 'topic': {
        const end = scope === 'mid' ? Math.floor((topic.start + topic.end) / 2) : topic.end;
        return course.lessons.slice(topic.start - 1, end).flatMap(x =>
          [row(x.number, (seed + x.number) % 2), row(x.number, 4)]);
      }
      case 'term':
      case 'year': return course.topics.filter(t => scope === 'year' || t.term === l.term).flatMap(t => {
        const size = t.end - t.start + 1;
        const offset = (seed + t.id) % size;
        return [row(t.start + offset, (Math.floor((t.id - 1) / 4) + Math.floor(seed / size)) % 2), row(t.start + (offset + 1) % size, 4)];
      });
      default: return [];
    }
  }
  function question(course, row) {
    const { number, slot, mode, seed } = row;
    check(Number.isInteger(slot) && slot >= 0 && slot < 5 && Number.isInteger(number) &&
      Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff && modes.includes(mode), 'item');
    if (number === 0) return course.diagnostic[slot];
    const lesson = course.lessons[number - 1];
    check(lesson, 'lesson');
    const q = validateQuestion(course.generate(lesson, slot, mode, seed));
    check(slot < 2 ? !q.rubric : slot !== 4 || q.rubric, 'matrix');
    return q;
  }

  function session(course, clock = Date.now) {
    // Keys come only from the catalog. One review per skill slot, no answer history.
    const queue = new Map(), scores = new Map();
    const stats = course.lessons.map(() => ({ count: 0, clean: 0, assisted: 0, observed: 0 }));
    let serial = 0, paper, lastTime = 0;
    function now() {
      const at = clock();
      check(Number.isSafeInteger(at) && at >= 0 && at < Number.MAX_SAFE_INTEGER - DAY * 31, 'clock');
      lastTime = Math.max(at, lastTime);
      return lastTime;
    }
    const key = r => [r.mode, r.number, r.slot].join('/');
    function pending(scope) {
      const time = now();
      return [...queue.values()].filter(r => scope === 'errors' ? r.error : r.due <= time)
        .sort((a, b) => Number(b.error) - Number(a.error) || a.due - b.due);
    }
    const passed = name => Boolean(scores.get(name)?.passed);
    function lessonStatus(n) {
      const lesson = course.lessons[n - 1];
      check(lesson && Number.isInteger(n), 'lesson');
      const errors = [...queue.values()].filter(r => r.number === n && r.error).length;
      const mastered = passed('lesson/basic/' + n) && !errors;
      const gifted = mastered && passed('lesson/advanced/' + n);
      return { number: n, mastered, gifted, errors, ...stats[n - 1] };
    }
    function report() {
      const lessons = course.lessons.map(l => lessonStatus(l.number));
      const topics = [];
      for (const t of course.topics) {
        const rows = lessons.slice(t.start - 1, t.end);
        const ready = t.requires.every(n => topics[n - 1].mastered);
        const complete = rows.filter(r => r.mastered).length;
        topics.push({ id: t.id, ready, complete, total: rows.length,
          mastered: ready && complete === rows.length && passed('topic/' + t.id) });
      }
      const terms = [1, 2].map(n => passed('term/' + n) &&
        course.topics.filter(t => t.term === n).every(t => topics[t.id - 1].mastered));
      const errors = pending('errors'), due = pending('review');
      const first = lessons.find(r => !r.mastered);
      const nextTopic = topics.find(t => !t.mastered);
      const topicTest = nextTopic && nextTopic.complete === nextTopic.total;
      const transition = topics.filter(t => course.topics[t.id - 1].term === 1).every(t => t.mastered) && !terms[0];
      const target = errors[0]?.number || due[0]?.number || first?.number || 0;
      const next = course.lessons[target - 1];
      const back = next?.requires.find(n => !lessons[n - 1].mastered);
      const action = errors.length ? 'Ôn lỗi' : due.length ? 'Ôn đến hạn' :
        !passed('diagnostic') ? 'Kiểm tra hoặc ôn nền lớp ' + (course.grade - 1) :
        transition ? 'Kiểm tra học kỳ 1' :
        topicTest ? 'Kiểm tra chủ đề ' + nextTopic.id :
        first ? (back ? 'Ôn bài nền' : 'Học tiếp') :
        nextTopic ? 'Kiểm tra chủ đề ' + nextTopic.id :
        !terms[0] ? 'Kiểm tra học kỳ 1' : !terms[1] ? 'Kiểm tra học kỳ 2' :
        !passed('year') ? 'Kiểm tra cả năm' : course.exit;
      return lock({ subject: course.id, ...isolation, sessionOnly: true, terms, topics, lessons,
        year: terms.every(Boolean) && passed('year'), due: due.length, errors: errors.length,
        parent: { action, lesson: errors.length || due.length ? target :
            !passed('diagnostic') || topicTest || transition ? 0 : back || target,
          nextReviewMinutes: queue.size ? Math.max(0, Math.ceil((Math.min(...[...queue.values()].map(r => r.due)) - now()) / 60000)) : null,
          complete: lessons.filter(r => r.mastered).length, total: lessons.length },
        teacher: { scores: Object.fromEntries(scores), gaps: [...new Set(errors.map(r => r.number))],
          gifted: lessons.filter(r => r.gifted).map(r => r.number) } });
    }
    function current() {
      if (!paper || paper.index >= paper.items.length) return null;
      const { index, items, tries, hinted, scope } = paper;
      const { row, q } = items[index];
      const lesson = course.lessons[row.number - 1];
      const clickable = !tries && !q.rubric && row.mode === 'basic' && row.slot % 2 === 0;
      return lock({ id: course.id + '-' + serial + '-' + index + '-' + tries, position: index + 1, total: items.length, scope,
        number: row.number, mode: row.mode, skill: q.skill, prompt: q.prompt, passage: ['Nghe viết', 'Nghe hiểu', 'Chính tả'].includes(q.skill) ? '' : lesson?.passage || '',
        listen: q.skill === 'Nghe viết' ? lesson.passage.split(/[.!?]/)[0] + '.' :
          q.skill === 'Nghe hiểu' ? lesson.passage : '',
        choices: q.hideForTyping && !clickable ? [] : q.choices || [], rubric: q.rubric || null, clickable, tries, hinted, ...isolation });
    }
    function start(scope, number = 1, mode = 'basic', seed = now() >>> 0) {
      let rows = blueprint(course, scope, number, mode, seed);
      if (scope === 'lesson' && mode === 'gifted') check(lessonStatus(number).gifted, 'gifted locked');
      if (scope === 'review' || scope === 'errors') rows = pending(scope).slice(0, 16);
      const items = rows.map(row => ({ row, q: question(course, row) }));
      serial++;
      paper = { scope, number, mode, items, index: 0, tries: 0, hinted: false, clean: 0, typed: 0, practical: 0 };
      return current();
    }
    function hint(id) {
      if (!current() || current().id !== id) return null;
      const { row, q } = paper.items[paper.index];
      if (row.number && !paper.hinted) schedule(row, false, now());
      paper.hinted = true;
      return q.hint;
    }
    function schedule(row, clean, time) {
      const old = queue.get(key(row));
      // Ordinary replays cannot erase a mistake or advance an interval early.
      if (old && clean && (old.due > time || (old.error && !['review', 'errors'].includes(paper.scope)))) return;
      if (old?.error && !clean && !['review', 'errors'].includes(paper.scope)) return;
      const streak = clean ? Math.min(intervals.length, (old?.streak || 0) + 1) : 0;
      const due = time + (clean ? DAY * intervals[streak - 1] : RETRY);
      queue.set(key(row), { ...row, due, streak, error: !clean });
    }
    function finish() {
      const { scope, mode, number, clean, typed, practical, items } = paper;
      const l = course.lessons[number - 1];
      const name = ({ lesson: 'lesson/' + mode + '/' + number, mid: 'mid/' + l.topic,
        topic: 'topic/' + l.topic, term: 'term/' + l.term })[scope] || scope;
      const total = items.length;
      const threshold = scope === 'lesson' && mode !== 'basic' ? total : Math.ceil(total * 0.8);
      const pass = clean >= threshold && (scope !== 'lesson' || (typed > 0 && practical > 0));
      const result = lock({ name, clean, total, typed, practical, passed: pass });
      scores.set(name, result);
      return result;
    }
    function submit(id, kind, input) {
      const view = current();
      if (!view || view.id !== id) return { ok: false };
      const { row, q } = paper.items[paper.index];
      let correct;
      if (q.rubric) {
        if (kind !== 'observer' || !Array.isArray(input) || input.length !== 3 ||
          ![0, 1, 2].every(i => typeof input[i] === 'boolean')) return { ok: false };
        correct = input[0] && (input[1] || input[2]);
      } else {
        if (typeof input !== 'string' || !normalize(input) || input.length > 160 ||
          !(kind === 'typed' || (kind === 'choice' && view.clickable && q.choices.includes(input)))) return { ok: false };
        correct = q.accept(input);
      }
      const time = now();
      if (!correct && !q.rubric && !paper.tries) {
        if (row.number) schedule(row, false, time);
        paper.tries = 1;
        return { ok: true, terminal: false, correct: false, awarded: 0, retry: current() };
      }
      const clean = correct && !paper.tries && !paper.hinted;
      if (row.number) {
        const s = stats[row.number - 1];
        s.count++;
        s.clean += Number(clean);
        s.assisted += Number(paper.hinted || paper.tries > 0);
        s.observed += Number(!!q.rubric);
        schedule(row, clean, time);
      }
      paper.clean += Number(clean);
      paper.typed += Number(clean && kind === 'typed');
      paper.practical += Number(clean && row.slot === 4);
      paper.index++;
      paper.tries = 0;
      paper.hinted = false;
      return { ok: true, terminal: true, correct, awarded: Number(clean),
        feedback: q.rubric ? 'Đối chiếu từng tiêu chí với người lớn.' : q.answer + '. ' + q.explanation,
        result: paper.index === paper.items.length ? finish() : null };
    }
    function reset() {
      paper = null;
      serial++;
      queue.clear();
      scores.clear();
      stats.forEach(s => { for (const k of Object.keys(s)) s[k] = 0; });
    }
    return { start, current, hint, submit, report, lessonStatus, reset, cancel() { paper = null; } };
  }
  return { isolation, modes, scopes, intervals, normalize, closed, open, define, blueprint, question, session };
})();
if (typeof module !== 'undefined') module.exports = learningYear;
