'use strict';

const fs = require('node:fs');
const path = require('node:path');

function normalize(answer) {
  return String(answer ?? '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
}

function countBy(rows, key) {
  const counts = new Map();
  for (const row of rows) {
    const value = key(row);
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  return Object.fromEntries(counts);
}

function readDataset(directory) {
  for (const [name, version] of [['dataset-v3.json', 'v3'], ['dataset-g3-v1.json', 'g3-v2']]) {
    try {
      const rows = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
      if (!Array.isArray(rows) || !rows.length) throw new Error('Empty or invalid dataset');
      for (const row of rows) {
        row.grade = Number(row.grade);
        row.level ||= 'chuan_sgk';
      }
      return { rows, version };
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Cannot load dataset:', name);
    }
  }
  return { rows: [], version: 'g3-v2' };
}

function loadDataset(directory) {
  const { rows, version } = readDataset(directory);
  const byGrade = countBy(rows, row => row.grade);
  const summary = {
    total: rows.length,
    version,
    grades: Object.keys(byGrade).map(Number),
    byGrade,
    bySubject: countBy(rows, row => row.subject),
    byTopic: countBy(rows, row => row.subject + '|' + row.topic),
    byLevel: countBy(rows, row => row.level)
  };
  if (version === 'g3-v2') summary.grade = 3;

  function quiz(subject, topic, level, grade) {
    const selectedGrade = grade == null || grade === '' ? null : Number(grade);
    const pool = rows.filter(row =>
      (!subject || row.subject === subject) &&
      (!topic || row.topic === topic) &&
      (!level || row.level === level) &&
      (selectedGrade === null || row.grade === selectedGrade)
    );
    if (!pool.length) return null;
    const row = pool[Math.floor(Math.random() * pool.length)];
    return {
      id: row.id,
      grade: row.grade,
      subject: row.subject,
      topic: row.topic,
      level: row.level,
      difficulty: row.difficulty,
      context: row.context || '',
      question: row.question
    };
  }

  function check(id, answer) {
    const row = rows.find(item => item.id === id);
    if (!row) return null;
    const given = normalize(answer);
    const expected = normalize(row.final_answer);
    // Keep the original grade 3 short-answer rule. For grade 4 only a unit may be omitted.
    const shortAnswer = row.grade === 3
      ? expected.startsWith(given)
      : row.subject === 'Toán' && expected.match(/^(-?\d+) [\p{L}²³]+$/u)?.[1] === given;
    const correct = given.length > 0 && (expected === given || shortAnswer);
    return { correct, finalAnswer: row.final_answer, explanation: row.answer_explanation };
  }

  return { stats: () => summary, quiz, check, count: () => rows.length };
}

module.exports = { ...loadDataset(__dirname), loadDataset };
