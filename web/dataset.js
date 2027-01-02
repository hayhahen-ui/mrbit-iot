'use strict';

const byId = id => document.getElementById(id);
const grade = byId('grade');
const subject = byId('subject');
const topic = byId('topic');
const level = byId('level');
const checkButton = byId('check');
let stats;
let current;
let requestId = 0;

function updateFilters() {
  byId('learning-link').href = grade.value === '4' ? '/hoc-tap#grade4' : '/hoc-tap';
  if (!stats) return;
  const selectedGrade = grade.value;
  const total = selectedGrade ? stats.byGrade[selectedGrade] : stats.total;
  const count = name => selectedGrade ? stats.byGradeSubject[selectedGrade + '|' + name] : stats.bySubject[name];
  const scope = selectedGrade ? 'Lớp ' + selectedGrade : 'Lớp 3–4';
  byId('stats').textContent = `Phiên bản ${stats.version} · ${scope}: ${total} dòng — Toán ${count('Toán')}, Tiếng Việt ${count('Tiếng Việt')}.`;

  const counts = new Map();
  for (const [key, amount] of Object.entries(stats.byTopic)) {
    const [rowGrade, rowSubject, name] = key.split('|');
    if (selectedGrade && selectedGrade !== rowGrade) continue;
    if (subject.value && subject.value !== rowSubject) continue;
    counts.set(name, (counts.get(name) || 0) + amount);
  }
  topic.replaceChildren(new Option('Tất cả', ''));
  for (const name of [...counts.keys()].sort((a, b) => a.localeCompare(b, 'vi'))) {
    topic.add(new Option(`${name.replaceAll('_', ' ')} (${counts.get(name)})`, name));
  }
}

async function loadStats() {
  try {
    const res = await fetch('/api/dataset/stats');
    if (!res.ok) throw new Error();
    stats = await res.json();
    updateFilters();
  } catch {
    byId('stats').textContent = 'Không tải được thống kê dataset.';
  }
}

async function next() {
  const request = ++requestId;
  current = null;
  checkButton.disabled = true;
  byId('answer').value = '';
  for (const id of ['meta', 'context', 'result', 'explain']) byId(id).textContent = '';
  byId('question').textContent = 'Đang tải câu hỏi…';
  const params = new URLSearchParams({
    grade: grade.value, subject: subject.value, topic: topic.value, level: level.value
  });
  try {
    const res = await fetch('/api/dataset/quiz?' + params);
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.error || 'Không có câu hỏi phù hợp.');
    }
    const data = await res.json();
    if (request !== requestId) return;
    current = data;
    byId('meta').textContent = `Lớp ${data.grade} · ${data.subject} · ${data.topic} · ${data.level} · ${data.difficulty} · ${data.id}`;
    byId('context').textContent = data.context || '';
    byId('question').textContent = data.question;
    checkButton.disabled = false;
  } catch (error) {
    if (request !== requestId) return;
    byId('question').textContent = '';
    byId('result').textContent = error.message || 'Không tải được câu hỏi.';
  }
}

async function check() {
  if (!current) return;
  const question = current;
  checkButton.disabled = true;
  byId('result').textContent = '';
  byId('explain').textContent = '';
  try {
    const res = await fetch('/api/dataset/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: question.id, answer: byId('answer').value })
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.error || 'Không kiểm tra được đáp án.');
    }
    const result = await res.json();
    if (question !== current) return;
    byId('result').textContent = result.correct ? 'Đúng rồi, giỏi lắm!' : 'Chưa đúng. Đáp án: ' + result.finalAnswer;
    byId('explain').textContent = result.explanation || '';
  } catch (error) {
    if (question === current) byId('result').textContent = error.message || 'Không kiểm tra được đáp án.';
  } finally {
    if (question === current) checkButton.disabled = false;
  }
}

async function startPractice() {
  const params = new URLSearchParams(location.search);
  function selectFilter(key, filter) {
    const values = params.getAll(key);
    if (values.length > 1 || (values.length && !Array.from(filter.options).some(option => option.value === values[0]))) {
      byId('result').textContent = 'Bộ lọc không hợp lệ. Hãy chọn lại để luyện tập.';
      return false;
    }
    filter.value = values[0] || '';
    return true;
  }

  checkButton.disabled = true;
  const valid = selectFilter('grade', grade) && selectFilter('subject', subject) && selectFilter('level', level);
  const loading = loadStats();
  if (!valid) return;
  // Topic options depend on the selected grade and subject. Never start a broader quiz while loading them.
  if (params.has('topic')) {
    const controls = [grade, subject, level, topic, byId('next')];
    for (const control of controls) control.disabled = true;
    await loading;
    for (const control of controls) control.disabled = false;
    if (!selectFilter('topic', topic)) return;
  }
  return next();
}

for (const filter of [grade, subject]) {
  filter.onchange = () => {
    updateFilters();
    return next();
  };
}
level.onchange = next;
topic.onchange = next;
byId('next').onclick = next;
checkButton.onclick = check;
startPractice();
