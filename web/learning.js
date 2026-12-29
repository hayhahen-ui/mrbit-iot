'use strict';

const facts = document.getElementById('facts');
const questions = [];
for (let factor = 1; factor <= 10; factor++) {
  const product = 3 * factor;
  const row = facts.insertRow();
  const pair = [
    { expression: `3 × ${factor}`, answer: product, step: 3 },
    { expression: `${product} : 3`, answer: factor, step: 1 }
  ];
  for (const question of pair) {
    const result = document.createElement('b');
    result.textContent = question.answer;
    row.insertCell().append(question.expression + ' = ', result);
    questions.push(question);
  }
}

const position = document.getElementById('position');
const score = document.getElementById('score');
const progress = document.getElementById('progress');
const promptText = document.getElementById('question');
const answers = document.getElementById('answers');
const feedback = document.getElementById('feedback');
const next = document.getElementById('next');
const restart = document.getElementById('restart');
progress.max = questions.length;
let index = 0;
let points = 0;
let answered = false;

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function grade(choice) {
  if (answered) return;
  answered = true;
  const { expression, answer } = questions[index];
  const correct = choice === answer;
  if (correct) points++;
  progress.value = index + 1;
  score.textContent = `Điểm ${points}/${questions.length}`;
  for (const button of answers.children) {
    button.disabled = true;
    if (Number(button.value) === answer) button.className = 'correct';
    else if (Number(button.value) === choice) button.className = 'incorrect';
  }
  feedback.className = correct ? 'correct' : 'incorrect';
  feedback.textContent = `${correct ? 'Đúng rồi!' : 'Chưa đúng.'} ${expression} = ${answer}.`;
  if (index + 1 === questions.length) {
    position.textContent = 'Hoàn thành';
    feedback.textContent += ` Hoàn thành ${questions.length} câu, đúng ${points} câu.`;
    restart.focus();
  } else {
    next.hidden = false;
    next.focus();
  }
}

function showQuestion() {
  answered = false;
  const { expression, answer, step } = questions[index];
  position.textContent = `Câu ${index + 1}/${questions.length}`;
  promptText.textContent = expression + ' = ?';
  feedback.textContent = '';
  next.hidden = true;
  answers.replaceChildren();
  const alternatives = Array.from({ length: 10 }, (_, i) => (i + 1) * step)
    .filter(value => value !== answer);
  const choices = [answer, ...shuffle(alternatives).slice(0, 2)];
  for (const choice of shuffle(choices)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.value = choice;
    button.textContent = choice;
    button.addEventListener('click', () => grade(choice));
    answers.append(button);
  }
}

function start() {
  shuffle(questions);
  index = 0;
  points = 0;
  answered = false;
  progress.value = 0;
  score.textContent = `Điểm 0/${questions.length}`;
  showQuestion();
}

next.addEventListener('click', () => {
  index++;
  showQuestion();
  promptText.focus();
});
restart.addEventListener('click', () => {
  start();
  promptText.focus();
});
start();

// Mount full Math 3 (16 chủ đề / 81 bài) explorer & interactive quiz when loaded.
(() => {
  const topicsContainer = document.getElementById('math3-topics');
  if (typeof learningDataMath3 === 'undefined' || !topicsContainer) return;

  const searchInput = document.getElementById('math3-search');
  const filterAll = document.getElementById('math3-filter-all');
  const filterB1 = document.getElementById('math3-filter-b1');
  const filterB2 = document.getElementById('math3-filter-b2');
  const countEl = document.getElementById('math3-count');
  const card = document.getElementById('math3-lesson-card');
  const badgeEl = document.getElementById('math3-lesson-badge');
  const titleEl = document.getElementById('math3-lesson-title');
  const objectiveEl = document.getElementById('math3-lesson-objective');
  const explanationEl = document.getElementById('math3-lesson-explanation');
  const exPromptEl = document.getElementById('math3-lesson-example-prompt');
  const exStepsEl = document.getElementById('math3-lesson-example-steps');
  const exAnswerEl = document.getElementById('math3-lesson-example-answer');
  const keywordsEl = document.getElementById('math3-lesson-keywords');
  const startQuizBtn = document.getElementById('math3-start-quiz');

  const quizBox = document.getElementById('math3-quiz');
  const quizTitle = document.getElementById('math3-quiz-title');
  const quizPos = document.getElementById('math3-quiz-pos');
  const quizScore = document.getElementById('math3-quiz-score');
  const quizProgress = document.getElementById('math3-quiz-progress');
  const quizPrompt = document.getElementById('math3-quiz-prompt');
  const quizChoices = document.getElementById('math3-quiz-choices');
  const quizForm = document.getElementById('math3-quiz-form');
  const quizInput = document.getElementById('math3-quiz-input');
  const quizFeedback = document.getElementById('math3-quiz-feedback');
  const quizNext = document.getElementById('math3-quiz-next');
  const quizRestart = document.getElementById('math3-quiz-restart');

  let activeBook = 0; // 0 = all, 1 = Tập 1, 2 = Tập 2
  let activeLessonNumber = null;
  let quizItems = [];
  let quizIdx = 0;
  let quizPoints = 0;
  let quizAnswered = false;

  function renderFilterButtons() {
    const defs = [[filterAll, 0], [filterB1, 1], [filterB2, 2]];
    for (const [btn, book] of defs) {
      if (!btn) continue;
      const on = activeBook === book;
      btn.className = on ? 'is-active' : '';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function getFilteredLessons() {
    const q = searchInput && typeof searchInput.value === 'string' ? searchInput.value.trim() : '';
    const base = learningDataMath3.searchLessons(q);
    return activeBook ? base.filter(l => l.book === activeBook) : base;
  }

  function renderTopics(openTopicId = null) {
    const filtered = getFilteredLessons();
    const q = searchInput && typeof searchInput.value === 'string' ? searchInput.value.trim() : '';
    if (countEl) {
      countEl.textContent = `Đang hiển thị ${filtered.length}/${learningDataMath3.LESSONS.length} bài học.`;
    }
    topicsContainer.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('p');
      empty.textContent = 'Chưa tìm thấy bài phù hợp. Em thử gõ số bài (1–81) hoặc từ khóa khác như “La Mã”, “làm tròn”, “cm²”, “tiền thừa”.';
      topicsContainer.append(empty);
      return;
    }

    const byTopic = new Map();
    for (const lesson of filtered) {
      if (!byTopic.has(lesson.topicId)) byTopic.set(lesson.topicId, []);
      byTopic.get(lesson.topicId).push(lesson);
    }

    for (const topic of learningDataMath3.TOPICS) {
      const members = byTopic.get(topic.id);
      if (!members || !members.length) continue;
      const details = document.createElement('details');
      details.className = 'math3-topic';
      if (details.dataset) details.dataset.topicId = String(topic.id);
      if (q || openTopicId === topic.id || topic.id === 1 && activeLessonNumber === null && !activeBook) {
        details.open = true;
      }

      const summary = document.createElement('summary');
      const titleSpan = document.createElement('span');
      titleSpan.textContent = `Chủ đề ${topic.id}: ${topic.title}`;
      const metaSpan = document.createElement('small');
      metaSpan.textContent = `Tập ${topic.book} · Bài ${topic.lessonStart}–${topic.lessonEnd}`;
      summary.append(titleSpan, metaSpan);

      const desc = document.createElement('p');
      desc.className = 'math3-topic-summary';
      desc.textContent = topic.summary;

      const grid = document.createElement('div');
      grid.className = 'math3-lesson-grid';
      for (const lesson of members) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = lesson.number === activeLessonNumber ? 'math3-lesson-btn is-active' : 'math3-lesson-btn';
        const num = document.createElement('strong');
        num.textContent = `Bài ${lesson.number}`;
        const name = document.createElement('span');
        name.textContent = lesson.title;
        btn.append(num, name);
        btn.addEventListener('click', () => openLesson(lesson.number, { scroll: true }));
        grid.append(btn);
      }

      details.append(summary, desc, grid);
      topicsContainer.append(details);
    }
  }

  function showQuizQuestion() {
    if (!quizItems.length || !quizBox) return;
    quizAnswered = false;
    const item = quizItems[quizIdx];
    quizPos.textContent = `Câu ${quizIdx + 1}/${quizItems.length}`;
    quizScore.textContent = `Điểm ${quizPoints}/${quizItems.length}`;
    quizProgress.max = quizItems.length;
    quizProgress.value = quizIdx;
    quizPrompt.textContent = item.prompt;
    quizFeedback.textContent = '';
    quizFeedback.className = '';
    quizNext.hidden = true;
    if (quizInput) quizInput.value = '';
    quizChoices.replaceChildren();

    for (const choice of item.choices || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.value = choice;
      btn.textContent = choice;
      btn.addEventListener('click', () => submitQuizAnswer(choice));
      quizChoices.append(btn);
    }
  }

  function submitQuizAnswer(value) {
    if (quizAnswered || !quizItems.length || typeof learningSolverMath3 === 'undefined') return;
    const item = quizItems[quizIdx];
    const result = learningSolverMath3.gradeAnswer(item, value);
    if (!result.ok) {
      quizFeedback.className = 'incorrect';
      quizFeedback.textContent = result.feedback;
      return;
    }
    quizAnswered = true;
    if (result.correct) quizPoints++;
    quizProgress.value = quizIdx + 1;
    quizScore.textContent = `Điểm ${quizPoints}/${quizItems.length}`;
    for (const btn of quizChoices.children) {
      btn.disabled = true;
      const g = learningSolverMath3.gradeAnswer(item, btn.value);
      if (g.correct) btn.className = 'correct';
      else if (btn.value === String(value)) btn.className = 'incorrect';
    }
    quizFeedback.className = result.correct ? 'correct' : 'incorrect';
    quizFeedback.textContent = `${result.feedback} ${result.explanation}`;
    if (quizIdx + 1 === quizItems.length) {
      quizPos.textContent = 'Hoàn thành';
      quizFeedback.textContent += ` Hoàn thành ${quizItems.length} câu, đúng ${quizPoints} câu.`;
      quizRestart.focus?.();
    } else {
      quizNext.hidden = false;
      quizNext.focus?.();
    }
  }

  function startQuiz(lessonNumber = activeLessonNumber || 5, seed) {
    if (typeof learningSolverMath3 === 'undefined' || !quizBox) return false;
    const lesson = learningDataMath3.getLesson(lessonNumber);
    if (!lesson) return false;
    if (activeLessonNumber !== lessonNumber) openLesson(lessonNumber, { scroll: false });
    quizItems = learningSolverMath3.generateQuiz(lessonNumber, 5, seed ?? learningSolverMath3.DEFAULT_SEED);
    quizIdx = 0;
    quizPoints = 0;
    quizTitle.textContent = `Luyện tập Bài ${lesson.number}: ${lesson.title}`;
    quizBox.hidden = false;
    showQuizQuestion();
    quizBox.scrollIntoView?.({ block: 'nearest' });
    return true;
  }

  function openLesson(number, options = {}) {
    const lesson = learningDataMath3.getLesson(Number(number));
    if (!lesson || !card) return false;
    activeLessonNumber = lesson.number;
    badgeEl.textContent = `Tập ${lesson.book} · Chủ đề ${lesson.topicId} (${lesson.topicCode}) · Bài ${lesson.number}`;
    titleEl.textContent = lesson.title;
    objectiveEl.textContent = lesson.objective;
    explanationEl.textContent = lesson.explanation;
    exPromptEl.textContent = lesson.example.prompt;
    exStepsEl.textContent = lesson.example.steps;
    exAnswerEl.textContent = lesson.example.answer;
    keywordsEl.replaceChildren();
    for (const kw of lesson.keywords) {
      const tag = document.createElement('span');
      tag.textContent = kw;
      keywordsEl.append(tag);
    }
    if (quizBox) quizBox.hidden = true;
    card.hidden = false;
    renderTopics(lesson.topicId);
    if (options.scroll !== false) card.scrollIntoView?.({ block: 'nearest' });
    return true;
  }

  function openTopic(topicId) {
    const topic = learningDataMath3.getTopic(Number(topicId));
    if (!topic) return false;
    if (activeBook && activeBook !== topic.book) {
      activeBook = 0;
      renderFilterButtons();
    }
    renderTopics(topic.id);
    const el = Array.from(topicsContainer.children).find(node => node.dataset && node.dataset.topicId === String(topic.id));
    if (el) {
      el.open = true;
      el.scrollIntoView?.({ block: 'nearest' });
    }
    return true;
  }

  function setBookFilter(book) {
    activeBook = book === 1 || book === 2 ? book : 0;
    renderFilterButtons();
    renderTopics();
  }

  searchInput?.addEventListener('input', () => renderTopics());
  filterAll?.addEventListener('click', () => setBookFilter(0));
  filterB1?.addEventListener('click', () => setBookFilter(1));
  filterB2?.addEventListener('click', () => setBookFilter(2));
  startQuizBtn?.addEventListener('click', () => startQuiz(activeLessonNumber || 5));
  quizNext?.addEventListener('click', () => {
    if (quizIdx + 1 < quizItems.length) {
      quizIdx++;
      showQuizQuestion();
      quizPrompt.focus?.();
    }
  });
  quizRestart?.addEventListener('click', () => startQuiz(activeLessonNumber || 5, Date.now()));
  quizForm?.addEventListener('submit', event => {
    event.preventDefault();
    submitQuizAnswer(quizInput ? quizInput.value : '');
  });

  renderFilterButtons();
  renderTopics(1);

  if (typeof window !== 'undefined') {
    window.mrbitMath3UI = Object.freeze({ openLesson, openTopic, startQuiz, setBookFilter });
  }
})();

