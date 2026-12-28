'use strict';

const learningPage = (() => {
  const { topics, lessons } = math3Course;
  const get = id => document.getElementById(id);
  const topicSelect = get('topic-select');
  const search = get('lesson-search');
  const list = get('lesson-list');
  const answers = get('answers');
  const feedback = get('feedback');
  const next = get('next');
  const restart = get('restart');
  const progress = get('progress');
  const position = get('position');
  const score = get('score');
  const promptText = get('question');
  let current;
  let index;
  let points;

  function grade(choice) {
    if (progress.value > index) return;
    const { expression, answer, explanation } = current.questions[index];
    const correct = choice === answer;
    if (correct) points++;
    progress.value = index + 1;
    score.textContent = `Điểm ${points}/${current.questions.length}`;
    for (const button of answers.children) {
      button.disabled = true;
      if (button.value === answer) button.className = 'correct';
      else if (button.value === choice) button.className = 'incorrect';
    }
    feedback.className = correct ? 'correct' : 'incorrect';
    const correction = current.bases ? `${expression} = ${answer}` : `Đáp án đúng là ${answer}`;
    feedback.textContent = `${correct ? 'Đúng rồi!' : 'Chưa đúng.'} ${correction}. ${explanation || current.rule}`;
    if (index + 1 === current.questions.length) {
      position.textContent = 'Hoàn thành';
      feedback.textContent += ` Hoàn thành ${index + 1} câu, đúng ${points} câu.`;
      restart.focus();
    } else {
      next.hidden = false;
      next.focus();
    }
  }

  function showQuestion() {
    const { expression, answer, alternatives } = current.questions[index];
    position.textContent = `Câu ${index + 1}/${current.questions.length}`;
    promptText.textContent = current.bases ? expression + ' = ?' : expression;
    feedback.textContent = '';
    next.hidden = true;
    answers.replaceChildren();
    const choices = [...alternatives];
    // Repeatable placement for the same exercise across voice and text sessions.
    choices.splice((current.id + index + Math.floor(index / 4)) % 3, 0, answer);
    for (const choice of choices) {
      const button = document.createElement('button');
      button.type = 'button';
      button.value = choice;
      button.textContent = choice;
      button.addEventListener('click', () => grade(choice));
      answers.append(button);
    }
  }

  function start() {
    index = 0;
    points = 0;
    progress.max = current.questions.length;
    progress.value = 0;
    score.textContent = `Điểm 0/${current.questions.length}`;
    showQuestion();
  }

  function renderTables() {
    const facts = get('facts');
    facts.replaceChildren();
    get('tables').hidden = !current.bases;
    get('groups').hidden = current.id !== 5;
    if (!current.bases) return;
    const name = current.bases.join(' và ');
    get('mul-label').textContent = 'Bảng nhân ' + name;
    get('div-label').textContent = 'Bảng chia ' + name;
    for (let i = 0; i < current.questions.length; i += 2) {
      const row = facts.insertRow();
      for (const question of current.questions.slice(i, i + 2)) {
        const result = document.createElement('b');
        result.textContent = question.answer;
        row.insertCell().append(question.expression + ' = ', result);
      }
    }
  }

  function renderList() {
    const term = voiceIntent.foldVietnamese(search.value || '').trim().replace(/²/g, '2');
    const number = term.match(/^(?:bai\s*)?(\d+)$/);
    list.replaceChildren();
    for (const item of lessons) {
      if (topicSelect.value && Number(topicSelect.value) !== item.topic) continue;
      const label = `Bài ${item.id} · ${item.title}`;
      const tables = (item.bases || []).map(n => `bang nhan ${n} bang chia ${n}`).join(' ');
      const keywords = voiceIntent.foldVietnamese([label, topics[item.topic - 1].title, tables].join(' ')).replace(/²/g, '2');
      if (number ? item.id !== Number(number[1]) : !keywords.includes(term)) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-current', String(item === current));
      button.addEventListener('click', () => open(item.id));
      list.append(button);
    }
    get('result-count').textContent = list.children.length
      ? `${list.children.length} bài` : 'Chưa tìm thấy bài. Em thử đổi chủ đề hoặc từ khóa nhé.';
  }

  function filterTopic(id) {
    topicSelect.value = id ? String(id) : '';
    search.value = '';
    renderList();
    list.scrollTop = 0;
  }

  function open(id, scroll = true) {
    const item = lessons[id - 1];
    if (!item) return;
    if (current !== item) {
      current = item;
      get('lesson-number').textContent = `Chủ đề ${item.topic} · Bài ${id}`;
      get('lesson-title').textContent = item.title;
      get('lesson-rule').textContent = item.rule;
      get('lesson-example').textContent = item.example;
      get('previous-lesson').disabled = id === 1;
      get('next-lesson').disabled = id === lessons.length;
      get('tables').dataset.topic = '';
      renderTables();
      start();
      if (topicSelect.value && Number(topicSelect.value) !== item.topic) filterTopic(item.topic);
      else renderList();
    }
    if (scroll) {
      get('lesson-title').focus({ preventScroll: true });
      get('current-lesson').scrollIntoView({ block: 'start' });
    }
  }

  function navigate(key) {
    const [action, id] = key.split(':');
    if (action === 'unit') {
      filterTopic(Number(id));
      open(topics[Number(id) - 1].first, false);
      get('catalog').scrollIntoView({ block: 'start' });
    } else if (action === 'lesson') {
      open(Number(id) || 5);
    } else if (action === 'multiply' || action === 'divide') {
      const item = lessons.find(l => l.bases?.includes(Number(id) || 3));
      open(item.id, false);
      get('tables').dataset.topic = action;
      get('tables').scrollIntoView({ block: 'nearest' });
    } else if (action === 'practice') {
      if (id) open(Number(id), false);
      get('luyen-tap').scrollIntoView({ block: 'nearest' });
    }
  }

  for (const { id, title, first, last } of topics) {
    const option = document.createElement('option');
    option.value = String(id);
    option.textContent = `${id}. ${title} · Bài ${first}–${last}`;
    topicSelect.append(option);
  }
  topicSelect.addEventListener('change', () => filterTopic(Number(topicSelect.value)));
  search.addEventListener('input', renderList);
  get('previous-lesson').addEventListener('click', () => open(current.id - 1));
  get('next-lesson').addEventListener('click', () => open(current.id + 1));
  next.addEventListener('click', () => {
    if (next.hidden) return;
    index++;
    showQuestion();
    promptText.focus();
  });
  restart.addEventListener('click', () => {
    start();
    promptText.focus();
  });
  open(5, window.location?.hash === '#bai-5');
  return { navigate };
})();
