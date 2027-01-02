'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DATASET_PATH = path.join(__dirname, 'dataset-v3.json');
const LEVELS = ['chuan_sgk', 'nang_cao', 'hoc_sinh_gioi'];
const DISTRIBUTION = {
  '3|Toán': [500, 250, 250],
  '3|Tiếng Việt': [250, 0, 0],
  '4|Toán': [500, 250, 250],
  '4|Tiếng Việt': [992, 250, 250]
};

let rows = [];
let byId = new Map();

function validate(data) {
  if (!Array.isArray(data) || data.length !== 3742) throw new Error('Expected 3742 rows');
  const index = new Map();
  const counts = new Map();
  for (const row of data) {
    for (const field of ['id', 'question', 'topic', 'final_answer']) {
      if (typeof row?.[field] !== 'string' || !row[field].trim()) throw new Error('Invalid ' + field);
    }
    if (index.has(row.id)) throw new Error('Duplicate ID ' + row.id);
    index.set(row.id, row);
    const group = row.grade + '|' + row.subject;
    if (![3, 4].includes(row.grade) || !Object.hasOwn(DISTRIBUTION, group) || !LEVELS.includes(row.level)) {
      throw new Error('Invalid grade, subject or level for ' + row.id);
    }
    const key = group + '|' + row.level;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  for (const [group, expected] of Object.entries(DISTRIBUTION)) {
    for (const [i, level] of LEVELS.entries()) {
      const key = group + '|' + level;
      if ((counts.get(key) || 0) !== expected[i]) throw new Error('Invalid count for ' + key);
    }
  }
  return index;
}

function load(filePath = DEFAULT_DATASET_PATH) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    byId = validate(data);
    rows = data;
  } catch (err) {
    rows = [];
    byId = new Map();
    console.error('[dataset] failed to load ' + filePath + ': ' + err.message);
  }
  return rows.length;
}

load();

function stats() {
  const byGrade = {};
  const bySubject = {};
  const byGradeSubject = {};
  const byTopic = {};
  const byLevel = {};
  for (const { grade, subject, topic, level } of rows) {
    const group = grade + '|' + subject;
    const topicKey = group + '|' + topic;
    byGrade[grade] = (byGrade[grade] || 0) + 1;
    bySubject[subject] = (bySubject[subject] || 0) + 1;
    byGradeSubject[group] = (byGradeSubject[group] || 0) + 1;
    byTopic[topicKey] = (byTopic[topicKey] || 0) + 1;
    byLevel[level] = (byLevel[level] || 0) + 1;
  }
  return {
    total: rows.length,
    version: 'v3',
    grades: Object.keys(byGrade).map(Number),
    byGrade,
    bySubject,
    byGradeSubject,
    byTopic,
    byLevel
  };
}

function quiz(subject = '', topic = '', level = '', grade = '') {
  if (!['', 3, 4, '3', '4'].includes(grade)) return null;
  const pool = rows.filter(row =>
    (grade === '' || row.grade === Number(grade)) &&
    (subject === '' || row.subject === subject) &&
    (topic === '' || row.topic === topic) &&
    (level === '' || row.level === level)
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

function normalize(value) {
  return String(value).normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ').replace(/\.$/, '').trim();
}

// Only a complete, single quantity may omit its unit. A remainder or a
// second result (e.g. "65 bao, dư 2 bao") is part of the answer.
const UNITS = new Set([
  'mm', 'cm', 'dm', 'm', 'km', 'cm²', 'dm²', 'm²', 'km²', 'cm³', 'm³', 'km/h',
  'mg', 'g', 'kg', 'tạ', 'tấn', 'ml', 'lít', 'đồng', 'yên', 'giây', 'phút', 'giờ',
  'ngày', 'năm', 'tuổi', 'bông', 'chiếc', 'hòn', 'viên', 'cây', 'quả', 'quyển', 'bao',
  'mét', 'mét vuông', 'xăng-ti-mét', 'xăng-ti-mét vuông', 'ki-lô-gam', 'ki-lô-mét'
]);

function quantity(text) {
  const match = text.match(/^(-?\d[\d.,]*)\s*([^\d.,]*)$/u);
  if (!match) return null;
  const [, raw, unit] = match;
  if (unit && !UNITS.has(unit)) return null;
  // A dot groups thousands in Vietnamese. A comma always marks decimals.
  if (/^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(raw)) {
    return { value: raw.replaceAll('.', '').replace(',', '.'), unit };
  }
  if (!/^-?\d+(?:[.,]\d+)?$/.test(raw)) return null;
  return { value: raw.replace(',', '.'), unit };
}

function matches(row, answer) {
  if (typeof answer !== 'string' && !Number.isFinite(answer)) return false;
  const given = normalize(answer);
  const expected = normalize(row.final_answer);
  if (!given) return false;
  if (given === expected) return true;
  if (row.subject !== 'Toán') return false;
  const target = quantity(expected);
  const input = quantity(given);
  return Boolean(target && input && target.value === input.value && (!input.unit || input.unit === target.unit));
}

function check(id, answer) {
  const row = byId.get(id);
  if (!row) return null;
  return {
    correct: matches(row, answer),
    finalAnswer: row.final_answer,
    explanation: row.answer_explanation
  };
}

module.exports = { stats, quiz, check, load, count: () => rows.length };
