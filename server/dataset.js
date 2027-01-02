'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DATASET_PATH = path.join(__dirname, 'dataset-v3.json');
let rows = [];

function load(filePath = DEFAULT_DATASET_PATH) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      rows = [];
      console.error(`[dataset] expected JSON array in ${filePath}`);
      return 0;
    }
    rows = parsed;
    return rows.length;
  } catch (err) {
    rows = [];
    console.error(`[dataset] failed to load ${filePath}: ${err.message}`);
    return 0;
  }
}

load();

function stats() {
  const byGrade = {};
  const bySubject = {};
  const byTopic = {};
  const byLevel = {};
  const gradeSet = new Set();

  for (const r of rows) {
    const gradeNum = Number(r.grade);
    if (Number.isInteger(gradeNum)) {
      gradeSet.add(gradeNum);
      byGrade[gradeNum] = (byGrade[gradeNum] || 0) + 1;
    }
    const subject = r.subject || 'unknown';
    bySubject[subject] = (bySubject[subject] || 0) + 1;
    const topicKey = `${subject}|${r.topic || 'unknown'}`;
    byTopic[topicKey] = (byTopic[topicKey] || 0) + 1;
    const level = r.level || 'chuan_sgk';
    byLevel[level] = (byLevel[level] || 0) + 1;
  }

  return {
    total: rows.length,
    version: 'v3',
    grades: [...gradeSet].sort((a, b) => a - b),
    byGrade,
    bySubject,
    byTopic,
    byLevel
  };
}

function quiz(subject, topic, level, grade) {
  let gradeFilter = null;
  if (grade !== undefined && grade !== null && String(grade).trim() !== '') {
    const parsedGrade = Number(String(grade).trim());
    if (!Number.isInteger(parsedGrade)) return null;
    gradeFilter = parsedGrade;
  }

  const pool = rows.filter((r) => (
    (gradeFilter === null || Number(r.grade) === gradeFilter) &&
    (!subject || r.subject === subject) &&
    (!topic || r.topic === topic) &&
    (!level || (r.level || 'chuan_sgk') === level)
  ));
  if (!pool.length) return null;
  const r = pool[Math.floor(Math.random() * pool.length)];
  return {
    id: r.id,
    grade: r.grade,
    subject: r.subject,
    topic: r.topic,
    level: r.level || 'chuan_sgk',
    difficulty: r.difficulty,
    context: r.context || '',
    question: r.question
  };
}

function norm(s) {
  let out = String(s || '').toLowerCase().trim().replace(/\s+/g, ' ');
  // Strip trailing sentence punctuation, but preserve internal decimal points like "1.5".
  out = out.replace(/\.+$/g, '').trim();
  // Normalize Vietnamese thousands-grouped integers (e.g. "73.879" -> "73879") without collapsing "1.5".
  while (/(\d)\.(\d{3})(?=\D|$)/.test(out)) {
    out = out.replace(/(\d)\.(\d{3})(?=\D|$)/g, '$1$2');
  }
  return out;
}

function check(id, answer) {
  const r = rows.find((x) => x.id === id);
  if (!r) return null;
  const user = norm(answer);
  const expected = norm(r.final_answer);
  let ok = user.length > 0 && user === expected;
  if (!ok && user.length > 0) {
    // Allow omitting the trailing unit for numeric answers (e.g. "223" for "223 bông", "1.5" for "1.5 kg"),
    // without accepting overly short prefixes like "2" for "223 bông" or "15" for "1.5".
    const numWithUnit = expected.match(/^(-?\d+(?:[.,]\d+)?)\s+\S/);
    if (numWithUnit && user === numWithUnit[1]) {
      ok = true;
    }
  }
  return {
    correct: ok,
    finalAnswer: r.final_answer,
    explanation: r.answer_explanation
  };
}

module.exports = {
  stats,
  quiz,
  check,
  load,
  count: () => rows.length
};
