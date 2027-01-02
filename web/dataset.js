'use strict';

const byId = id => document.getElementById(id);
const grade = byId('grade');
const subject = byId('subject');
const level = byId('level');
const answer = byId('answer');
const checkButton = byId('check');
let current = null;
let requestId = 0;

async function loadStats() {
  try {
    const response = await fetch('/api/dataset/stats');
    if (!response.ok) throw new Error();
    const stats = await response.json();
    const counts = stats.grades.map(value => `Lớp ${value}: ${stats.byGrade[value]}`);
    byId('stats').textContent = `Phiên bản ${stats.version}: ${stats.total} dòng — ${counts.join(', ')}. ` +
      `Toán: ${stats.bySubject['Toán'] || 0}, Tiếng Việt: ${stats.bySubject['Tiếng Việt'] || 0}.`;
    for (const option of grade.options) {
      option.disabled = option.value !== '' && !stats.grades.includes(Number(option.value));
    }
  } catch {
    byId('stats').textContent = 'Không tải được thống kê.';
  }
}

async function next() {
  const request = ++requestId;
  current = null;
  checkButton.disabled = true;
  answer.value = '';
  for (const id of ['meta', 'context', 'result', 'explain']) byId(id).textContent = '';
  byId('question').textContent = 'Đang tải câu hỏi…';
  const params = new URLSearchParams({ grade: grade.value, subject: subject.value, level: level.value });
  try {
    const response = await fetch('/api/dataset/quiz?' + params);
    const data = await response.json();
    if (request !== requestId) return;
    if (!response.ok) {
      byId('question').textContent = data.error || 'Không tải được câu hỏi.';
      return;
    }
    current = data;
    byId('meta').textContent = `Lớp ${data.grade} · ${data.subject} · ${data.topic} · ${data.level} · ${data.difficulty} · ${data.id}`;
    byId('context').textContent = data.context || '';
    byId('question').textContent = data.question;
    checkButton.disabled = false;
  } catch {
    if (request === requestId) byId('question').textContent = 'Không tải được câu hỏi.';
  }
}

async function check() {
  if (!current) return;
  const question = current;
  checkButton.disabled = true;
  try {
    const response = await fetch('/api/dataset/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: question.id, answer: answer.value })
    });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (question !== current) return;
    byId('result').textContent = result.correct ? 'Đúng rồi, giỏi lắm!' : 'Chưa đúng. Đáp án: ' + result.finalAnswer;
    byId('explain').textContent = result.explanation;
  } catch {
    if (question === current) byId('result').textContent = 'Không kiểm tra được đáp án.';
  } finally {
    if (question === current) checkButton.disabled = false;
  }
}

for (const filter of [grade, subject, level]) filter.onchange = next;
byId('next').onclick = next;
checkButton.onclick = check;
loadStats();
next();
