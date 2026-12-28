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

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function grade(choice) {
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
