'use strict';

const { pcm16ToWav } = require('./speech');
const { MAX_REPLAY_BYTES, MAX_TEXT_LENGTH } = require('./limits');

const ISOLATION = Object.freeze({
  rights_status: 'unverified',
  publishable: false,
  pilot: false
});

const PRIVACY_POLICY = 'no-audio-storage';
const MAX_LEARNING_AUDIO_BYTES = MAX_REPLAY_BYTES;
const MAX_LEARNING_BASE64_CHARS = Math.ceil((MAX_LEARNING_AUDIO_BYTES * 4) / 3) + 16;
const SUPPORTED_GRADE_MIN = 3;
const SUPPORTED_GRADE_MAX = 12;

const SUBJECT_DEFS = Object.freeze([
  Object.freeze({ code: 'math', label: 'Toán', patterns: [/\btoan hoc\b/, /\btoan\b/, /\bmaths?\b/] }),
  Object.freeze({ code: 'vietnamese', label: 'Tiếng Việt', patterns: [/\btieng viet\b/] }),
  Object.freeze({ code: 'english', label: 'Tiếng Anh', patterns: [/\btieng anh\b/, /\banh van\b/, /\benglish\b/] }),
  Object.freeze({ code: 'literature', label: 'Ngữ văn', patterns: [/\bngu van\b/, /\bmon van\b/] }),
  Object.freeze({ code: 'science', label: 'Khoa học', patterns: [/\bkhoa hoc\b/] }),
  Object.freeze({ code: 'history', label: 'Lịch sử', patterns: [/\blich su\b/] }),
  Object.freeze({ code: 'geography', label: 'Địa lý', patterns: [/\bdia ly\b/, /\bdia li\b/] }),
  Object.freeze({ code: 'physics', label: 'Vật lý', patterns: [/\bvat ly\b/, /\bvat li\b/] }),
  Object.freeze({ code: 'chemistry', label: 'Hóa học', patterns: [/\bhoa hoc\b/] }),
  Object.freeze({ code: 'biology', label: 'Sinh học', patterns: [/\bsinh hoc\b/] }),
  Object.freeze({ code: 'informatics', label: 'Tin học', patterns: [/\btin hoc\b/] }),
  Object.freeze({ code: 'music', label: 'Âm nhạc', patterns: [/\bam nhac\b/] }),
  Object.freeze({ code: 'art', label: 'Mỹ thuật', patterns: [/\bmy thuat\b/] })
]);

const SUBJECT_BY_CODE = Object.freeze(
  SUBJECT_DEFS.reduce((acc, item) => {
    acc[item.code] = item;
    return acc;
  }, Object.create(null))
);

const SPOKEN_GRADES = Object.freeze([
  ['muoi hai', 12],
  ['muoi mot', 11],
  ['muoi', 10],
  ['chin', 9],
  ['tam', 8],
  ['bay', 7],
  ['sau', 6],
  ['nam', 5],
  ['bon', 4],
  ['tu', 4],
  ['ba', 3],
  ['hai', 2],
  ['mot', 1]
]);

const UNSAFE_RE = /\b(tu tu|tu hai|lam dau minh|che bom|vu khi|thuoc no|ma tuy|ruou bia|danh nhau|bao luc|mat khau|so dien thoai|dia chi nha|so the|so tai khoan|chup anh rieng tu|nguoi yeu|hen ho|chui bay)\b/;

const OUT_OF_SCOPE_RE = /\b(thoi tiet|troi mua|troi nang|nhiet do|choi game|game|roblox|minecraft|free fire|lien quan|xem phim|phim|tiktok|youtube|ke chuyen|truyen cuoi|truyen ma|hat mot bai|nghe nhac|tin tuc|thoi su|bau cu|gia vang|chung khoan|bong da|an gi|nau an|mua sam|may gio|hom nay la thu|thu may|khung long|con meo|con cho|sieu nhan|pokemon|bup be|du lich|ve may bay)\b/;

const GREETING_RE = /\b(chao|xin chao|hello|hi|hey|thay oi|mr ?bit|bat dau hoc|muon hoc|cho em hoc|cho con hoc|hoc bai|on tap)\b/;
const RESET_RE = /\b(dat lai|bat dau lai|lam lai tu dau|xoa ngu canh|reset)\b/;
const MUL3_RE = /\b(?:bang\s+nhan|phep\s+nhan|doc\s+nhan)\s+(?:3|ba)\b|\bnhan\s+(?:3|ba)\b/;
const DIV3_RE = /\b(?:bang\s+chia|phep\s+chia|doc\s+chia)\s+(?:3|ba)\b|\bchia\s+(?:3|ba)\b/;
const BOTH_TABLES_RE = /\bca hai bang\b|\bca 2 bang\b|\bnhan va chia (?:3|ba)\b|\bbang nhan (?:va|voi) bang chia\b/;

function buildMultiplicationTable3() {
  const rows = [];
  for (let factor = 1; factor <= 10; factor++) {
    const answer = 3 * factor;
    rows.push(Object.freeze({
      factor,
      expression: `3 × ${factor} = ${answer}`,
      spoken: `3 nhân ${factor} bằng ${answer}.`,
      answer
    }));
  }
  return Object.freeze(rows);
}

function buildDivisionTable3() {
  const rows = [];
  for (let factor = 1; factor <= 10; factor++) {
    const dividend = 3 * factor;
    rows.push(Object.freeze({
      factor,
      dividend,
      expression: `${dividend} : 3 = ${factor}`,
      spoken: `${dividend} chia 3 bằng ${factor}.`,
      answer: factor
    }));
  }
  return Object.freeze(rows);
}

const MULTIPLICATION_TABLE_3 = buildMultiplicationTable3();
const DIVISION_TABLE_3 = buildDivisionTable3();

function normalizeVietnamese(text) {
  if (typeof text !== 'string') return '';
  return text
    .slice(0, MAX_TEXT_LENGTH)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeContext(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const subject = typeof input.subject === 'string' && Object.hasOwn(SUBJECT_BY_CODE, input.subject)
    ? input.subject
    : null;
  const grade = Number.isInteger(input.grade) && input.grade >= 1 && input.grade <= 12
    ? input.grade
    : null;
  let lesson = null;
  if (typeof input.lesson === 'string' && /^(?:bang_nhan_3|bang_chia_3|bai_5_nhan_chia_3|bai_[1-9][0-9]?)$/.test(input.lesson)) {
    lesson = input.lesson;
  }
  return { subject, grade, lesson };
}

function extractSubject(normalized) {
  for (const def of SUBJECT_DEFS) {
    if (def.patterns.some((re) => re.test(normalized))) {
      return def.code;
    }
  }
  return null;
}

function extractGrade(normalized) {
  const numMatch = /\b(?:lop|khoi|grade)\s+(1[0-2]|[1-9])\b/.exec(normalized);
  if (numMatch) return Number(numMatch[1]);
  for (const [word, value] of SPOKEN_GRADES) {
    const wordRe = new RegExp(`\\b(?:lop|khoi|grade)\\s+${word}\\b`);
    if (wordRe.test(normalized)) return value;
  }
  return null;
}

function extractLesson(normalized) {
  const hasMul3 = MUL3_RE.test(normalized);
  const hasDiv3 = DIV3_RE.test(normalized);
  const hasBothCue = BOTH_TABLES_RE.test(normalized) || (hasMul3 && hasDiv3);
  if (hasBothCue) return 'bai_5_nhan_chia_3';
  if (hasMul3) return 'bang_nhan_3';
  if (hasDiv3) return 'bang_chia_3';

  const baiNum = /\bbai\s+(1[0-9]|2[0-9]|[1-9])\b/.exec(normalized);
  if (baiNum) {
    const num = Number(baiNum[1]);
    return num === 5 ? 'bai_5_nhan_chia_3' : `bai_${num}`;
  }
  if (/\bbai\s+nam\b/.test(normalized)) return 'bai_5_nhan_chia_3';
  for (const [word, value] of SPOKEN_GRADES) {
    if (new RegExp(`\\bbai\\s+${word}\\b`).test(normalized)) {
      return value === 5 ? 'bai_5_nhan_chia_3' : `bai_${value}`;
    }
  }
  return null;
}

function lessonLabel(code) {
  if (!code) return null;
  if (code === 'bang_nhan_3') return 'Bảng nhân 3';
  if (code === 'bang_chia_3') return 'Bảng chia 3';
  if (code === 'bai_5_nhan_chia_3') return 'Bài 5: Bảng nhân 3 và bảng chia 3';
  const match = /^bai_(\d+)$/.exec(code);
  return match ? `Bài ${match[1]}` : null;
}

function parseLearningIntent(rawText, rawContext = {}) {
  const prior = sanitizeContext(rawContext);
  const text = typeof rawText === 'string' ? rawText.trim().slice(0, MAX_TEXT_LENGTH) : '';
  const normalized = normalizeVietnamese(text);

  if (!normalized) {
    return {
      kind: 'empty_asr',
      rawText: text,
      subject: prior.subject,
      subjectLabel: prior.subject ? SUBJECT_BY_CODE[prior.subject].label : null,
      grade: prior.grade,
      lesson: prior.lesson,
      lessonLabel: lessonLabel(prior.lesson),
      extracted: { subject: null, grade: null, lesson: null },
      missing: [
        ...(prior.subject ? [] : ['subject']),
        ...(prior.grade ? [] : ['grade'])
      ],
      resetRequested: false,
      unsafe: false
    };
  }

  if (RESET_RE.test(normalized)) {
    return {
      kind: 'reset',
      rawText: text,
      subject: null,
      subjectLabel: null,
      grade: null,
      lesson: null,
      lessonLabel: null,
      extracted: { subject: null, grade: null, lesson: null },
      missing: ['subject', 'grade'],
      resetRequested: true,
      unsafe: false
    };
  }

  const unsafe = UNSAFE_RE.test(normalized);
  if (unsafe) {
    return {
      kind: 'out_of_scope',
      rawText: text,
      subject: prior.subject,
      subjectLabel: prior.subject ? SUBJECT_BY_CODE[prior.subject].label : null,
      grade: prior.grade,
      lesson: prior.lesson,
      lessonLabel: lessonLabel(prior.lesson),
      extracted: { subject: null, grade: null, lesson: null },
      missing: [
        ...(prior.subject ? [] : ['subject']),
        ...(prior.grade ? [] : ['grade'])
      ],
      resetRequested: false,
      unsafe: true
    };
  }

  const foundSubject = extractSubject(normalized);
  const foundGrade = extractGrade(normalized);
  const foundLesson = extractLesson(normalized);
  const isDirectTable3 =
    foundLesson === 'bang_nhan_3' ||
    foundLesson === 'bang_chia_3' ||
    (foundLesson === 'bai_5_nhan_chia_3' && (BOTH_TABLES_RE.test(normalized) || (MUL3_RE.test(normalized) && DIV3_RE.test(normalized))));
  const hasAnyLearningSignal = Boolean(foundSubject || foundGrade || foundLesson);
  const looksOutOfScope =
    !hasAnyLearningSignal &&
    (OUT_OF_SCOPE_RE.test(normalized) ||
      (!GREETING_RE.test(normalized) &&
        (/\?/.test(normalized) || /\b(la gi|tai sao|vi sao|the nao|o dau|khi nao|co nen|ai la|bao nhieu tuoi)\b/.test(normalized))));

  if (looksOutOfScope) {
    return {
      kind: 'out_of_scope',
      rawText: text,
      subject: prior.subject,
      subjectLabel: prior.subject ? SUBJECT_BY_CODE[prior.subject].label : null,
      grade: prior.grade,
      lesson: prior.lesson,
      lessonLabel: lessonLabel(prior.lesson),
      extracted: { subject: null, grade: null, lesson: null },
      missing: [
        ...(prior.subject ? [] : ['subject']),
        ...(prior.grade ? [] : ['grade'])
      ],
      resetRequested: false,
      unsafe: false
    };
  }

  let subject = foundSubject || prior.subject;
  let grade = foundGrade !== null ? foundGrade : prior.grade;
  let lesson = foundLesson || prior.lesson;

  // Switching an already-known subject or grade clears stale lesson unless a new lesson was spoken.
  // Filling a previously missing (null) slot preserves the remembered lesson.
  const switchingSubject = prior.subject !== null && foundSubject !== null && foundSubject !== prior.subject;
  const switchingGrade = prior.grade !== null && foundGrade !== null && foundGrade !== prior.grade;
  if (!foundLesson && (switchingSubject || switchingGrade)) {
    lesson = null;
  }

  // Explicit request for "bảng nhân 3" / "bảng chia 3" identifies Toán lớp 3 Bài 5
  // when the child has not explicitly requested a conflicting subject or grade.
  const explicitConflict =
    (foundSubject && foundSubject !== 'math') ||
    (foundGrade !== null && foundGrade !== 3);
  if (isDirectTable3 && !explicitConflict) {
    if (!foundSubject && prior.subject === null) subject = 'math';
    if (foundGrade === null && prior.grade === null) grade = 3;
  }

  const missing = [];
  if (!subject) missing.push('subject');
  if (grade === null) missing.push('grade');

  let kind;
  if (missing.length === 2) {
    kind = hasAnyLearningSignal || GREETING_RE.test(normalized) ? 'missing_both' : 'out_of_scope';
  } else if (missing.includes('subject')) {
    kind = 'missing_subject';
  } else if (missing.includes('grade')) {
    kind = 'missing_grade';
  } else if (subject === 'math' && grade === 3) {
    if (lesson === 'bang_nhan_3' && (foundLesson === 'bang_nhan_3' || (!foundSubject && foundGrade === null))) {
      kind = 'multiplication_table_3';
    } else if (lesson === 'bang_chia_3' && (foundLesson === 'bang_chia_3' || (!foundSubject && foundGrade === null))) {
      kind = 'division_table_3';
    } else if (
      lesson === 'bai_5_nhan_chia_3' &&
      (BOTH_TABLES_RE.test(normalized) || (MUL3_RE.test(normalized) && DIV3_RE.test(normalized)))
    ) {
      kind = 'both_tables_3';
    } else if (lesson === 'bai_5_nhan_chia_3' && foundLesson === 'bai_5_nhan_chia_3' && !foundSubject && foundGrade === null) {
      kind = 'both_tables_3';
    } else {
      kind = 'greeting_math_3';
    }
  } else {
    kind = 'unsupported_lesson';
  }

  return {
    kind,
    rawText: text,
    subject,
    subjectLabel: subject ? SUBJECT_BY_CODE[subject].label : null,
    grade,
    lesson,
    lessonLabel: lessonLabel(lesson),
    extracted: {
      subject: foundSubject,
      grade: foundGrade,
      lesson: foundLesson
    },
    missing,
    resetRequested: false,
    unsafe: false
  };
}

function respondToLearningTurn({ transcript = '', context = {} } = {}) {
  const intent = parseLearningIntent(transcript, context);
  const nextContext = {
    subject: intent.subject,
    grade: intent.grade,
    lesson: intent.lesson
  };

  let speechText;
  let screen;

  switch (intent.kind) {
    case 'empty_asr':
      speechText = 'Thầy chưa nghe rõ. Con giữ nút nói rồi nói lại thật rõ nhé!';
      screen = {
        view: 'prompt',
        title: 'Thầy chưa nghe rõ',
        subtitle: 'Hãy giữ nút PTT để nói lại',
        highlightTable: null,
        rows: [],
        suggestions: ['Toán lớp 3', 'Bảng nhân 3', 'Bảng chia 3']
      };
      break;

    case 'reset':
      speechText = 'Chào con! Thầy đã đặt lại buổi học. Con muốn học môn gì và lớp mấy nào?';
      screen = {
        view: 'prompt',
        title: 'Bắt đầu lại với thầy Mr.Bit',
        subtitle: 'Chọn hoặc nói môn học và lớp',
        highlightTable: null,
        rows: [],
        suggestions: ['Toán lớp 3', 'Bảng nhân 3', 'Bảng chia 3']
      };
      break;

    case 'out_of_scope':
      speechText = intent.unsafe
        ? 'Câu này con nên hỏi bố mẹ hoặc thầy cô trực tiếp để được giúp an toàn nhé. Phần này thầy chưa hỗ trợ và sẽ được nâng cấp sau. Mình quay lại học Toán lớp 3 cùng thầy nhé!'
        : 'Câu hỏi này dễ thương quá, nhưng nằm ngoài phần học tập mà thầy hỗ trợ lúc này. Con có thể hỏi bố mẹ thêm nhé, tính năng này sẽ được nâng cấp sau. Giờ mình quay lại học bài cùng thầy nào!';
      screen = {
        view: 'out_of_scope',
        title: 'Ngoài phạm vi học tập',
        subtitle: 'Hỏi bố mẹ thêm · Tính năng sẽ được nâng cấp sau',
        highlightTable: null,
        rows: [],
        suggestions: ['Toán lớp 3', 'Bảng nhân 3', 'Bảng chia 3']
      };
      break;

    case 'missing_subject': {
      const lessonNote = intent.lessonLabel ? ` (${intent.lessonLabel})` : '';
      speechText = `Thầy ghi nhận con đang học lớp ${intent.grade}${lessonNote}. Con muốn học môn gì nào?`;
      screen = {
        view: 'ask_slot',
        title: 'Con muốn học môn gì?',
        subtitle: `Đã biết: Lớp ${intent.grade}${lessonNote}`,
        highlightTable: null,
        rows: [],
        suggestions: ['Môn Toán', 'Tiếng Việt', 'Tiếng Anh']
      };
      break;
    }

    case 'missing_grade': {
      const lessonNote = intent.lessonLabel ? ` (${intent.lessonLabel})` : '';
      speechText = `Thầy ghi nhận con muốn học môn ${intent.subjectLabel}${lessonNote}. Con đang học lớp mấy nhé?`;
      screen = {
        view: 'ask_slot',
        title: 'Con đang học lớp mấy?',
        subtitle: `Đã biết: Môn ${intent.subjectLabel}${lessonNote}`,
        highlightTable: null,
        rows: [],
        suggestions: ['Lớp 3', 'Lớp 4', 'Lớp 5']
      };
      break;
    }

    case 'missing_both':
      speechText = 'Chào con! Thầy là thầy Mr.Bit. Con muốn học môn gì và lớp mấy để thầy hướng dẫn bài nhé?';
      screen = {
        view: 'greeting',
        title: 'Chào con! Thầy là Mr.Bit',
        subtitle: 'Hãy cho thầy biết môn học và lớp nhé',
        highlightTable: null,
        rows: [],
        suggestions: ['Toán lớp 3', 'Bảng nhân 3', 'Bảng chia 3']
      };
      break;

    case 'greeting_math_3': {
      const hasBai5 = intent.lesson === 'bai_5_nhan_chia_3';
      speechText = hasBai5
        ? 'Chào con! Thầy là thầy Mr.Bit. Mình bắt đầu môn Toán lớp 3, Bài 5: Bảng nhân 3 và bảng chia 3 nhé. Con muốn thầy đọc bảng nhân 3, bảng chia 3 hay cả hai bảng?'
        : 'Chào con! Thầy là thầy Mr.Bit. Mình cùng học môn Toán lớp 3 nhé! Hôm nay con muốn chọn hoặc bắt đầu Bài 5: Bảng nhân 3 hay bảng chia 3 nào?';
      screen = {
        view: 'greeting_math_3',
        title: 'Chào con! Môn Toán lớp 3',
        subtitle: 'Sẵn sàng Bài 5: Bảng nhân 3 và bảng chia 3',
        highlightTable: null,
        rows: [],
        suggestions: ['Bảng nhân 3', 'Bảng chia 3', 'Cả hai bảng']
      };
      break;
    }

    case 'multiplication_table_3':
      speechText =
        'Đây là bảng nhân 3 nhé. ' +
        MULTIPLICATION_TABLE_3.map((row) => row.spoken).join(' ') +
        ' Con đọc nhẩm lại cùng thầy nhé!';
      screen = {
        view: 'multiplication_table_3',
        title: 'Bảng nhân 3',
        subtitle: 'Toán lớp 3 · Bài 5',
        highlightTable: 'mul',
        rows: MULTIPLICATION_TABLE_3.map((row) => ({ ...row })),
        suggestions: ['Bảng chia 3', 'Cả hai bảng']
      };
      break;

    case 'division_table_3':
      speechText =
        'Đây là bảng chia 3 nhé. ' +
        DIVISION_TABLE_3.map((row) => row.spoken).join(' ') +
        ' Con đọc nhẩm lại cùng thầy nhé!';
      screen = {
        view: 'division_table_3',
        title: 'Bảng chia 3',
        subtitle: 'Toán lớp 3 · Bài 5',
        highlightTable: 'div',
        rows: DIVISION_TABLE_3.map((row) => ({ ...row })),
        suggestions: ['Bảng nhân 3', 'Cả hai bảng']
      };
      break;

    case 'both_tables_3':
      speechText =
        'Đây là Bài 5: bảng nhân 3 và bảng chia 3 nhé. Bảng nhân 3: ' +
        MULTIPLICATION_TABLE_3.map((row) => row.spoken).join(' ') +
        ' Bảng chia 3: ' +
        DIVISION_TABLE_3.map((row) => row.spoken).join(' ') +
        ' Con học rất chăm chỉ!';
      screen = {
        view: 'both_tables_3',
        title: 'Bảng nhân 3 và bảng chia 3',
        subtitle: 'Toán lớp 3 · Bài 5',
        highlightTable: 'both',
        rows: MULTIPLICATION_TABLE_3.map((row, index) => ({
          factor: row.factor,
          multiplication: row.expression,
          division: DIVISION_TABLE_3[index].expression
        })),
        suggestions: ['Bảng nhân 3', 'Bảng chia 3']
      };
      break;

    case 'unsupported_lesson':
    default: {
      const rangeNote = intent.grade >= SUPPORTED_GRADE_MIN && intent.grade <= SUPPORTED_GRADE_MAX
        ? `Thầy đã ghi nhận môn ${intent.subjectLabel} lớp ${intent.grade}.`
        : `Thầy đã ghi nhận môn ${intent.subjectLabel} lớp ${intent.grade} (hiện lộ trình tập trung lớp 3 đến lớp 12).`;
      speechText = `${rangeNote} Hiện tại bản xem trước mới có sẵn Toán lớp 3, Bài 5: Bảng nhân 3 và bảng chia 3. Các bài khác sẽ được bổ sung sau nhé!`;
      screen = {
        view: 'unsupported_lesson',
        title: `${intent.subjectLabel} · Lớp ${intent.grade} (Sắp có)`,
        subtitle: 'Bản xem trước hiện hỗ trợ Toán lớp 3 · Bài 5',
        highlightTable: null,
        rows: [],
        suggestions: ['Toán lớp 3', 'Bảng nhân 3', 'Bảng chia 3']
      };
      break;
    }
  }

  return {
    ok: true,
    kind: intent.kind,
    intent,
    context: nextContext,
    speechText,
    screen: {
      ...screen,
      spokenText: speechText
    },
    audioRetained: false,
    privacyPolicy: PRIVACY_POLICY,
    isolation: { ...ISOLATION }
  };
}

function decodeTempAudio(audioBase64) {
  if (typeof audioBase64 !== 'string' || !audioBase64.trim()) {
    const err = new Error('audio_invalid');
    err.statusCode = 400;
    throw err;
  }
  const cleaned = audioBase64.trim();
  if (cleaned.length > MAX_LEARNING_BASE64_CHARS || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    const err = new Error('audio_too_large_or_invalid');
    err.statusCode = cleaned.length > MAX_LEARNING_BASE64_CHARS ? 413 : 400;
    throw err;
  }
  const buffer = Buffer.from(cleaned, 'base64');
  if (!buffer.length || buffer.length > MAX_LEARNING_AUDIO_BYTES) {
    buffer.fill(0);
    const err = new Error('audio_too_large_or_invalid');
    err.statusCode = buffer.length > MAX_LEARNING_AUDIO_BYTES ? 413 : 400;
    throw err;
  }
  return buffer;
}

// Processes a single ephemeral PTT learning turn: decodes temporary PCM if provided,
// runs ASR, generates the deterministic tutor reply, synthesizes ephemeral WAV TTS if
// available, and zeroes temporary audio buffers immediately before returning.
async function processLearningTurn({
  transcript,
  audioBase64,
  context,
  wantTts = true,
  speech,
  signal
} = {}) {
  const effectiveSignal = signal || AbortSignal.timeout(15000);
  let recognizedText = typeof transcript === 'string' ? transcript.trim().slice(0, MAX_TEXT_LENGTH) : '';
  let asrUsed = false;

  if (audioBase64 !== undefined && audioBase64 !== null && audioBase64 !== '') {
    if (!speech || !speech.status?.asrConfigured) {
      const err = new Error('asr_not_configured');
      err.statusCode = 503;
      throw err;
    }
    const pcmBuffer = decodeTempAudio(audioBase64);
    try {
      recognizedText = String(await speech.recognize(pcmBuffer, 'vi', effectiveSignal) || '').trim().slice(0, MAX_TEXT_LENGTH);
      asrUsed = true;
    } finally {
      // Explicitly wipe temporary audio bytes from memory after ASR completes.
      pcmBuffer.fill(0);
    }
  }

  const reply = respondToLearningTurn({ transcript: recognizedText, context });
  let ttsAudioBase64 = null;
  let ttsMimeType = null;
  let ttsAvailable = false;

  if (wantTts && speech && speech.status?.ttsConfigured) {
    let ttsPcm = null;
    let wav = null;
    try {
      ttsPcm = await speech.synthesize(reply.speechText, 'vi', effectiveSignal);
      if (ttsPcm && ttsPcm.length > 0) {
        wav = pcm16ToWav(ttsPcm, 16000, 1);
        ttsAudioBase64 = wav.toString('base64');
        ttsMimeType = 'audio/wav';
        ttsAvailable = true;
      }
    } catch (_) {
      // Graceful fallback: screen reply + client speechSynthesis remain available.
      ttsAudioBase64 = null;
      ttsMimeType = null;
      ttsAvailable = false;
    } finally {
      if (Buffer.isBuffer(ttsPcm)) ttsPcm.fill(0);
      if (Buffer.isBuffer(wav)) wav.fill(0);
    }
  }

  return {
    ...reply,
    transcript: recognizedText,
    asrUsed,
    ttsAvailable,
    ttsMimeType,
    ttsAudioBase64,
    audioRetained: false,
    privacyPolicy: PRIVACY_POLICY
  };
}

module.exports = {
  ISOLATION,
  PRIVACY_POLICY,
  MAX_LEARNING_AUDIO_BYTES,
  MULTIPLICATION_TABLE_3,
  DIVISION_TABLE_3,
  buildMultiplicationTable3,
  buildDivisionTable3,
  normalizeVietnamese,
  sanitizeContext,
  parseLearningIntent,
  respondToLearningTurn,
  decodeTempAudio,
  processLearningTurn
};
