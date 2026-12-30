'use strict';

// Tiến độ Toán 3 chỉ nằm trong bộ nhớ phiên. Không ghi localStorage, cookie, mic,
// tên trẻ hoặc câu trả lời tự do. Người lớn chủ động xuất JSON nếu cần báo cáo.
const learningProgressMath3 = (() => {
  const VERSION = 'math3-progress-v1';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const RETRY_MS = 10 * 60 * 1000;
  const MAX_ATTEMPTS = 5000;

  function emptyState() {
    return { version: VERSION, attempts: Object.create(null), updatedAt: 0 };
  }

  function safeInt(value, fallback = 0) {
    return Number.isInteger(value) && value >= 0 ? value : fallback;
  }

  function normalizeAttempt(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lessonNumber = safeInt(raw.lessonNumber);
    if (lessonNumber < 1 || lessonNumber > 81) return null;
    const topicId = safeInt(raw.topicId);
    if (topicId > 16) return null;
    const mode = ['basic', 'advanced', 'gifted'].includes(raw.mode) ? raw.mode : 'basic';
    const questionId = typeof raw.questionId === 'string' && raw.questionId.length <= 80 ? raw.questionId : 'unknown';
    return {
      lessonNumber,
      topicId,
      mode,
      questionId,
      attempts: Math.min(20, safeInt(raw.attempts, 1)),
      correct: Boolean(raw.correct),
      firstTryCorrect: Boolean(raw.firstTryCorrect),
      hintsUsed: Math.min(3, safeInt(raw.hintsUsed)),
      streak: Math.min(10, safeInt(raw.streak)),
      intervalDays: Math.min(30, safeInt(raw.intervalDays)),
      dueAt: Number.isFinite(raw.dueAt) ? Math.max(0, raw.dueAt) : 0,
      lastSeenAt: Number.isFinite(raw.lastSeenAt) ? Math.max(0, raw.lastSeenAt) : 0
    };
  }

  function createState(raw) {
    const state = emptyState();
    if (!raw || typeof raw !== 'object') return state;
    const source = raw.attempts && typeof raw.attempts === 'object' ? raw.attempts : {};
    let count = 0;
    for (const [key, value] of Object.entries(source)) {
      if (count >= MAX_ATTEMPTS) break;
      if (typeof key !== 'string' || key.length > 160) continue;
      const normalized = normalizeAttempt(value);
      if (!normalized) continue;
      state.attempts[key] = normalized;
      count++;
    }
    state.updatedAt = Number.isFinite(raw.updatedAt) ? Math.max(0, raw.updatedAt) : 0;
    return state;
  }

  function attemptKey(question) {
    const mode = ['basic', 'advanced', 'gifted'].includes(question?.mode) ? question.mode : 'basic';
    const lessonNumber = safeInt(question?.lessonNumber);
    const questionId = typeof question?.id === 'string' ? question.id : 'unknown';
    return `${mode}:${lessonNumber}:${questionId}`;
  }

  function intervalFor(correct, firstTryCorrect, hintsUsed, streak) {
    if (!correct) return 0;
    const schedule = firstTryCorrect && hintsUsed === 0 ? [1, 3, 7, 14, 30] : [1, 2, 4, 8, 16];
    return schedule[Math.min(schedule.length - 1, Math.max(0, streak - 1))];
  }

  function recordAttempt(state, question, outcome, now = Date.now()) {
    const next = createState(state);
    const lessonNumber = Number.isInteger(question?.lessonNumber) ? question.lessonNumber : 0;
    if (lessonNumber < 1 || lessonNumber > 81) return next;
    const rawTopicId = question?.topicId;
    if (rawTopicId !== undefined && (!Number.isInteger(rawTopicId) || rawTopicId < 0 || rawTopicId > 16)) {
      return next;
    }
    const topicId = rawTopicId === undefined ? 0 : rawTopicId;
    const mode = ['basic', 'advanced', 'gifted'].includes(question?.mode) ? question.mode : 'basic';
    const questionId = typeof question?.id === 'string' && question.id.length > 0 ? question.id.slice(0, 80) : 'unknown';
    const key = attemptKey({ mode, lessonNumber, id: questionId });
    const prior = next.attempts[key];
    if (!prior && Object.keys(next.attempts).length >= MAX_ATTEMPTS) return next;
    const ts = Number.isFinite(now) ? Math.max(0, now) : Date.now();
    const correct = Boolean(outcome?.correct);
    const hintsUsed = Math.min(3, safeInt(outcome?.hintsUsed));
    const firstTryCorrect = typeof outcome?.firstTryCorrect === 'boolean'
      ? outcome.firstTryCorrect
      : correct && Number(outcome?.attempt) === 1 && hintsUsed === 0;
    const streak = correct ? (prior?.streak || 0) + 1 : 0;
    const intervalDays = intervalFor(correct, firstTryCorrect, hintsUsed, streak);
    next.attempts[key] = {
      lessonNumber,
      topicId,
      mode,
      questionId,
      attempts: Math.min(20, (prior?.attempts || 0) + 1),
      correct,
      firstTryCorrect,
      hintsUsed,
      streak,
      intervalDays,
      dueAt: ts + (correct ? intervalDays * DAY_MS : RETRY_MS),
      lastSeenAt: ts
    };
    next.updatedAt = ts;
    return next;
  }

  function getDueReviews(state, now = Date.now(), limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, safeInt(limit, 20)));
    return Object.values(createState(state).attempts)
      .filter(item => item.dueAt <= now)
      .sort((a, b) => (a.correct ? 1 : 0) - (b.correct ? 1 : 0) || a.dueAt - b.dueAt || a.lessonNumber - b.lessonNumber)
      .slice(0, safeLimit);
  }

  function lessonsForScope(data, scope, topicId, lessonNumber) {
    if (!data) return [];
    if (scope === 'lesson') {
      const lesson = data.getLesson(Number(lessonNumber));
      return lesson ? [lesson] : [];
    }
    if (scope === 'topic') return data.getLessonsByTopic(Number(topicId));
    return data.LESSONS.slice();
  }

  function buildAssessment({ data, solver, scope = 'lesson', topicId = 1, lessonNumber = 1, mode = 'basic', count, seed = 20261228, state, now = Date.now() } = {}) {
    if (!data || !solver) return { scope, mode, questions: [], lessonNumbers: [] };
    const normalizedMode = ['basic', 'advanced', 'gifted'].includes(mode) ? mode : 'basic';
    let lessons;
    if (scope === 'review') {
      const due = getDueReviews(state, now, 100);
      lessons = Array.from(new Map(due.map(item => data.getLesson(item.lessonNumber)).filter(Boolean).map(lesson => [lesson.number, lesson])).values());
      if (!lessons.length) lessons = data.LESSONS.slice(0, 5);
    } else {
      lessons = lessonsForScope(data, scope, topicId, lessonNumber);
    }
    if (!lessons.length) return { scope, mode: normalizedMode, questions: [], lessonNumbers: [] };
    const wanted = Math.max(1, Math.min(30, safeInt(count, scope === 'lesson' ? 5 : scope === 'topic' ? 10 : 15)));
    const questions = [];
    for (let i = 0; i < wanted; i++) {
      const lessonIndex = scope === 'lesson' ? i % lessons.length : Math.min(lessons.length - 1, Math.floor(i * lessons.length / wanted));
      const lesson = lessons[lessonIndex];
      const generated = solver.generateQuiz(lesson.number, 1, Number(seed) + i * 7919, { mode: normalizedMode, questionIndex: i });
      if (generated[0]) questions.push({ ...generated[0], topicId: lesson.topicId, lessonId: lesson.id });
    }
    return { scope, topicId: scope === 'topic' ? Number(topicId) : null, lessonNumber: scope === 'lesson' ? Number(lessonNumber) : null, mode: normalizedMode, questions, lessonNumbers: lessons.map(lesson => lesson.number) };
  }

  function buildReport(state, data, now = Date.now()) {
    const normalized = createState(state);
    const entries = Object.values(normalized.attempts);
    const byTopic = new Map();
    for (const item of entries) {
      if (!byTopic.has(item.topicId)) byTopic.set(item.topicId, []);
      byTopic.get(item.topicId).push(item);
    }
    const topics = (data?.TOPICS || []).map(topic => {
      const rows = byTopic.get(topic.id) || [];
      const correct = rows.filter(row => row.correct).length;
      const firstTry = rows.filter(row => row.firstTryCorrect).length;
      const mastered = rows.filter(row => row.streak >= 2).length;
      return {
        topicId: topic.id,
        topic: topic.title,
        uniqueQuestions: rows.length,
        correct,
        firstTryCorrect: firstTry,
        firstTryRate: rows.length ? Number((firstTry / rows.length).toFixed(3)) : 0,
        masteredQuestions: mastered,
        dueReviews: rows.filter(row => row.dueAt <= now).length
      };
    });
    return {
      schema: VERSION,
      isolation: data?.ISOLATION || { rights_status: 'unverified', publishable: false, pilot: false },
      privacy: { sessionOnly: true, containsChildIdentity: false, containsAudio: false, containsFreeTextAnswers: false },
      updatedAt: normalized.updatedAt,
      totals: {
        questionRecords: entries.length,
        lessonsTouched: new Set(entries.map(row => row.lessonNumber)).size,
        correct: entries.filter(row => row.correct).length,
        firstTryCorrect: entries.filter(row => row.firstTryCorrect).length,
        dueReviews: entries.filter(row => row.dueAt <= now).length
      },
      topics
    };
  }

  function recommendedLesson(state, data, now = Date.now()) {
    const normalized = createState(state);
    const due = getDueReviews(normalized, now, 1)[0];
    if (due) return due.lessonNumber;
    const touched = new Set(Object.values(normalized.attempts).map(item => item.lessonNumber));
    const next = (data?.LESSONS || []).find(lesson => !touched.has(lesson.number));
    return next ? next.number : 81;
  }

  function exportState(state) {
    return JSON.stringify(createState(state));
  }

  function importState(raw) {
    if (typeof raw !== 'string' || raw.length > 1024 * 1024) return { ok: false, error: 'invalid_progress' };
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== VERSION) return { ok: false, error: 'unsupported_progress_version' };
      return { ok: true, state: createState(parsed) };
    } catch {
      return { ok: false, error: 'invalid_progress' };
    }
  }

  function formatReport(report) {
    const lines = [
      'BÁO CÁO TIẾN ĐỘ TOÁN 3 · phiên cục bộ',
      `Đã làm ${report.totals.lessonsTouched}/81 bài · ${report.totals.correct}/${report.totals.questionRecords} câu đúng · ${report.totals.firstTryCorrect} câu đúng ngay lần đầu.`,
      `Cần ôn lại ${report.totals.dueReviews} câu.`,
      ...report.topics.filter(topic => topic.uniqueQuestions).map(topic => `Chủ đề ${topic.topicId} · ${topic.topic}: ${topic.correct}/${topic.uniqueQuestions} đúng · ôn lại ${topic.dueReviews}.`),
      'Dữ liệu không chứa tên, âm thanh hoặc câu trả lời tự do. Phiên chưa mở pilot.'
    ];
    return lines.join('\n');
  }

  return {
    VERSION,
    emptyState,
    createState,
    recordAttempt,
    getDueReviews,
    buildAssessment,
    buildReport,
    formatReport,
    recommendedLesson,
    exportState,
    importState
  };
})();

if (typeof module !== 'undefined') module.exports = learningProgressMath3;
