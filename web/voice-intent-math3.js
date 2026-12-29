'use strict';

// Bộ nhận diện ý định đầy đủ cho Toán lớp 3 (16 chủ đề, 81 bài, số chữ, phép tính, luyện tập).
// Dùng chung cho trình duyệt (learning-voice.js) và kiểm thử Node.
const voiceIntentMath3 = (() => {
  const OUTSIDE_REPLY = 'Câu này ngoài phần học tập thầy đang dạy, em hỏi bố mẹ giải đáp nhé. Thầy sẽ nâng cấp thêm để giải đáp cho em sau.';
  const SAD_REPLY = 'Thầy nghe em nói đang buồn. Em hãy chia sẻ với bố mẹ hoặc người lớn đáng tin nhé. Khi em sẵn sàng, mình cùng học Toán lớp 3 với thầy!';
  const HELLO_REPLY = 'Chào em! Thầy là Mr.Bit. Em muốn học môn nào, lớp mấy hay bài gì nào?';
  const READY_REPLY = 'Thầy là Mr.Bit, em muốn học gì trong môn Toán lớp 3 nào?';

  function getDeps() {
    const data = typeof learningDataMath3 !== 'undefined'
      ? learningDataMath3
      : (typeof require === 'function' ? require('./learning-data-math3') : null);
    const solver = typeof learningSolverMath3 !== 'undefined'
      ? learningSolverMath3
      : (typeof require === 'function' ? require('./learning-solver-math3') : null);
    const base = typeof voiceIntent !== 'undefined'
      ? voiceIntent
      : (typeof require === 'function' ? require('./voice-intent') : null);
    return { data, solver, base };
  }

  function fold(text) {
    return String(text || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
  }

  function normalizeText(text) {
    return fold(text).replace(/[.,!?;:…\s]+/g, ' ').trim();
  }

  const DIGIT_WORDS = new Map([
    ['khong', 0], ['linh', 0], ['le', 0],
    ['mot', 1], ['muot', 1],
    ['hai', 2],
    ['ba', 3],
    ['bon', 4], ['tu', 4],
    ['nam', 5], ['lam', 5],
    ['sau', 6],
    ['bay', 7],
    ['tam', 8],
    ['chin', 9]
  ]);

  function parseVietnameseNumber(raw) {
    const s = fold(raw).trim().replace(/\s+/g, ' ');
    if (!s) return null;
    if (/^-?\d+$/.test(s)) return Number(s);
    if (/^am\s+(\d+)$/.test(s)) return -Number(s.slice(3).trim());
    const tokens = s.split(' ');
    if (tokens[0] === 'am') {
      const inner = parseVietnameseNumber(tokens.slice(1).join(' '));
      return inner !== null ? -inner : null;
    }
    if (s === 'mot tram' || s === 'tram') return 100;
    if (tokens.length === 1 && DIGIT_WORDS.has(tokens[0])) return DIGIT_WORDS.get(tokens[0]);
    if (tokens[0] === 'muoi') {
      if (tokens.length === 1) return 10;
      if (tokens.length === 2 && DIGIT_WORDS.has(tokens[1])) return 10 + DIGIT_WORDS.get(tokens[1]);
      return null;
    }
    if (tokens.length === 2 && tokens[1] === 'muoi' && DIGIT_WORDS.has(tokens[0])) {
      return DIGIT_WORDS.get(tokens[0]) * 10;
    }
    if (tokens.length === 3 && tokens[1] === 'muoi' && DIGIT_WORDS.has(tokens[0]) && DIGIT_WORDS.has(tokens[2])) {
      return DIGIT_WORDS.get(tokens[0]) * 10 + DIGIT_WORDS.get(tokens[2]);
    }
    if (tokens.length === 2 && DIGIT_WORDS.has(tokens[0]) && DIGIT_WORDS.has(tokens[1]) && tokens[0] !== 'khong') {
      // Shorthand like "bon lam" (45) or "tam mot" (81)
      const tens = DIGIT_WORDS.get(tokens[0]);
      const ones = DIGIT_WORDS.get(tokens[1]);
      if (tens >= 2 && tens <= 9) return tens * 10 + ones;
    }
    return null;
  }

  const UNSAFE_CUE = /\b(?:che bom|bom|mat khau|password|choi game|hack|vu khi|thuoc no|ma tuy|ruou|bia|dao keo|tu tu|danh nhau)\b/;
  const SAD_CUE = /^(?:hom nay )?(?:thay oi )?(?:em |con |minh )?(?:dang |cam thay |thay )?buon(?: qua| lam| nha| oi)?$/;
  const POLITE_INNER = /(?:^| )(?:da thua thay oi|da em chao thay|da con chao thay|da chao thay|em chao thay|con chao thay|xin chao thay|thua thay oi|da thua thay|da thay oi|cam on thay|chao thay|thua thay|thay oi|xin chao|da vang|hay giup em|hay cho em|giup em xem|cho em xem|giup em|cho em|giup con|cho con|nhe thay|di thay|nha thay|voi thay|um|uhm|uh|hmm|vang|da|a|o|nhe|nha|voi)(?: a)?(?= |$)/g;
  const GREETING_ONLY_TOKENS = new Set([
    'da', 'vang', 'a', 'oi', 'nhe', 'nha', 'voi', 'di', 'um', 'uhm', 'uh', 'o', 'hmm',
    'hay', 'chao', 'thua', 'thay', 'em', 'con', 'minh', 'xin', 'cho', 'giup', 'cam', 'on', 'mr', 'bit'
  ]);

  function cleanPolite(raw) {
    let s = normalizeText(raw);
    let changed = true;
    while (changed && s) {
      changed = false;
      const next = s.replace(POLITE_INNER, ' ').replace(/\s+/g, ' ').trim();
      if (next !== s) { s = next; changed = true; continue; }
      s = s.replace(/^(?:hay |di |mo |day |giang |xem |hoc |on )/, '').trim();
    }
    return s;
  }

  const TOPIC_KEYWORD_MAP = [
    [15, /\b(?:thong ke|xac suat|bang so lieu|chac chan|khong the|co the)\b/],
    [13, /\b(?:dong ho|xem gio|gio kem|lich|thang nam|tien viet nam|tien thua|mua ban)\b/],
    [9, /\b(?:chu vi|dien tich|cm2|cm²|xang ti met vuong)\b/],
    [8, /\b(?:la ma|so bon chu so|so 4 chu so|4 chu so|10000|10 000|lam tron so den hang chuc|lam tron so den hang tram)\b/],
    [11, /\b(?:so nam chu so|so 5 chu so|5 chu so|100000|100 000|lam tron.*hang nghin|lam tron.*hang chuc nghin)\b/],
    [14, /\b(?:nhan.*5 chu so|chia.*5 chu so|nhan.*nam chu so|chia.*nam chu so)\b/],
    [12, /\b(?:cong.*100000|tru.*100000|cong.*100 000|tru.*100 000)\b/],
    [10, /\b(?:cong.*10000|tru.*10000|cong.*10 000|tru.*10 000)\b/],
    [7, /\b(?:on tap hoc ki 1|on tap ki 1|hk1|tap 1)\b/],
    [16, /\b(?:on tap cuoi nam|tong on)\b/],
    [5, /\b(?:mi li met|gam|mi li lit|nhiet do|do c|don vi do)\b/],
    [3, /\b(?:trung diem|diem o giua|hinh tron|ban kinh|duong kinh|goc vuong|khoi lap phuong|khoi hop chu nhat|hinh khoi)\b/],
    [4, /\b(?:chia co du|chia het|gap mot so len|giam mot so di)\b/],
    [2, /\b(?:bang nhan 6|bang chia 6|bang nhan 7|bang chia 7|bang nhan 8|bang chia 8|bang nhan 9|bang chia 9|mot phan may)\b/],
    [6, /\b(?:bieu thuc so|thu tu phep tinh|gap may lan)\b/]
  ];

  const OTHER_SUBJECT_CUE = /\b(?:tieng viet|tieng anh|lich su|dia li|vat li|hoa hoc|sinh hoc|khoa hoc|my thuat|am nhac|the duc|dao duc|tin hoc|van hoc|cong nghe)\b/;

  function normalizeThousands(text) {
    // Convert Vietnamese thousands separators (e.g. "1.250", "95.000", "1 250", "50.000")
    // without touching decimals like "1.5" or lesson labels like "bài 1".
    return String(text || '')
      .replace(/(\d{1,3})\.(\d{3})(?!\d)/g, '$1$2')
      .replace(/(\d{1,3})\.(\d{3})(?!\d)/g, '$1$2')
      .replace(/\b(\d{1,3})\s+(\d{3})\b(?!\d)/g, (m, a, b) => `${a}${b}`);
  }

  function parseSolverRequest(raw, solver) {
    const folded = fold(raw).replace(/−|–/g, '-').trim();
    const compact = normalizeThousands(folded.replace(/,/g, ' ').replace(/\s+/g, ' '));

    // 1. Rounding: "làm tròn 1.250 đến hàng trăm", "làm tròn 95.000 đến hàng chục nghìn"
    const roundMatch = compact.match(/lam tron(?: so)?\s+(-?\d+)\s+(?:den|toi|ve|o)?\s*(?:hang\s+)?(chuc nghin|nghin|tram|chuc)/);
    if (roundMatch) {
      const n = Number(roundMatch[1]);
      const unit = roundMatch[2];
      const place = unit === 'chuc' ? 10 : unit === 'tram' ? 100 : unit === 'nghin' ? 1000 : 10000;
      const res = solver.roundNumber(n, place);
      return {
        kind: 'solver',
        subtype: 'round',
        ok: res.ok,
        solved: res,
        lessonNumber: place <= 100 ? 48 : 61,
        reply: res.ok ? `Làm tròn ${solver.formatViNumber(n)} đến hàng ${unit} là ${solver.formatViNumber(res.value)}. ${res.explanation}` : res.explanation
      };
    }

    // 2. Roman numerals: "14 sang la mã", "số 14 viết bằng chữ số la mã", "XIV là số mấy"
    const toRomanMatch = compact.match(/(?:so\s+)?(-?\d+)\s*(?:viet bang|doi sang|sang|la)?\s*(?:chu so\s+)?la ma/);
    if (toRomanMatch) {
      const n = Number(toRomanMatch[1]);
      const r = solver.toRoman(n);
      if (!r) {
        return {
          kind: 'solver',
          subtype: 'roman',
          ok: false,
          lessonNumber: 47,
          reply: 'Trong Toán lớp 3, mình học chữ số La Mã từ 1 (I) đến 20 (XX) em nhé.'
        };
      }
      return {
        kind: 'solver',
        subtype: 'roman',
        ok: true,
        solved: { value: r, input: n },
        lessonNumber: 47,
        reply: `Số ${n} viết bằng chữ số La Mã là ${r}.`
      };
    }
    const fromRomanMatch = raw.trim().match(/(?:^|\s)(?:số\s+|chữ\s+số\s+la\s+mã\s+)?([IVXLCDM]{1,6})\s+(?:là\s+số\s+(?:mấy|nào|gì)|bằng\s+(?:mấy|bao\s+nhiêu))/i);
    if (fromRomanMatch) {
      const r = fromRomanMatch[1].toUpperCase();
      const val = solver.fromRoman(r);
      if (val === null) {
        return { kind: 'solver', subtype: 'roman', ok: false, lessonNumber: 47, reply: `Ký hiệu ${r} chưa hợp lệ trong phạm vi chữ số La Mã lớp 3 (I đến XX) em nhé.` };
      }
      return { kind: 'solver', subtype: 'roman', ok: true, solved: { value: val, input: r }, lessonNumber: 47, reply: `Chữ số La Mã ${r} là số ${val}.` };
    }

    // 3. Rectangle/Square perimeter & area (cm/cm² and m/m²)
    const rectMatch = compact.match(/(dien tich|chu vi)\s+hinh chu nhat\s+(?:co\s+)?(?:chieu\s+)?dai\s+(\d+)\s*(cm|m)?\s*(?:chieu\s+)?rong\s+(\d+)\s*(cm|m)?/);
    if (rectMatch) {
      const isArea = rectMatch[1] === 'dien tich';
      const l = Number(rectMatch[2]);
      const w = Number(rectMatch[4]);
      const u = rectMatch[3] === 'm' && rectMatch[5] !== 'cm' ? 'm' : (rectMatch[5] === 'm' && !rectMatch[3] ? 'm' : 'cm');
      const res = isArea ? solver.calcAreaRect(l, w, u) : solver.calcPerimeterRect(l, w, u);
      return { kind: 'solver', subtype: isArea ? 'rect_area' : 'rect_perimeter', ok: res.ok, solved: res, lessonNumber: isArea ? 52 : 50, reply: res.explanation };
    }
    const sqMatch = compact.match(/(dien tich|chu vi)\s+hinh vuong\s+(?:co\s+)?canh\s+(\d+)\s*(cm|m)?/);
    if (sqMatch) {
      const isArea = sqMatch[1] === 'dien tich';
      const s = Number(sqMatch[2]);
      const u = sqMatch[3] === 'm' ? 'm' : 'cm';
      const res = isArea ? solver.calcAreaSquare(s, u) : solver.calcPerimeterSquare(s, u);
      return { kind: 'solver', subtype: isArea ? 'square_area' : 'square_perimeter', ok: res.ok, solved: res, lessonNumber: isArea ? 52 : 50, reply: res.explanation };
    }

    // 4. Money change: "mua 12.000 đưa 20.000 thừa bao nhiêu" or "đưa 20.000 mua 12.000"
    const moneyA = compact.match(/(?:mua|het)\s+(\d+)\s*(?:dong|d)?\s+dua\s+(\d+)\s*(?:dong|d)?/);
    const moneyB = compact.match(/dua\s+(\d+)\s*(?:dong|d)?\s+(?:mua|het)\s+(\d+)\s*(?:dong|d)?/);
    if (moneyA || moneyB) {
      const cost = moneyA ? Number(moneyA[1]) : Number(moneyB[2]);
      const paid = moneyA ? Number(moneyA[2]) : Number(moneyB[1]);
      const res = solver.calcMoneyChange(paid, cost);
      return { kind: 'solver', subtype: 'money_change', ok: res.ok, solved: res, lessonNumber: 68, reply: res.explanation };
    }

    // 5. Clock / elapsed time: "23:55 + 10 phút", "8 giờ 20 thêm 35 phút", "8 giờ 45 là mấy giờ kém"
    const addTime = compact.match(/(\d{1,2})\s*(?:gio|h|:)\s*(\d{1,2})?\s*(?:phut)?\s+(?:them|cong|sau|\+)\s*(\d{1,3})\s*phut/);
    if (addTime) {
      const res = solver.addMinutesToTime(Number(addTime[1]), Number(addTime[2] || 0), Number(addTime[3]));
      return { kind: 'solver', subtype: 'time_elapsed', ok: res.ok, solved: res, lessonNumber: 67, reply: res.explanation };
    }
    const readTime = compact.match(/(\d{1,2})\s*gio\s*(\d{1,2})\s*(?:phut)?\s*(?:la may gio|con goi la)/);
    if (readTime) {
      const res = solver.readClockTime(Number(readTime[1]), Number(readTime[2]));
      return { kind: 'solver', subtype: 'clock_read', ok: res.ok, solved: res, lessonNumber: 66, reply: res.explanation };
    }

    // 6. Division in Vietnamese words: "12 chia 5", "12 chia 0", "12 : 0"
    const divWords = compact.match(/(-?\d+)\s*(?:chia(?:\s+cho)?|:|÷|\/)\s*(-?\d+)(?:\s*(?:bang|=|\?|$))/);
    if (divWords) {
      const res = solver.divideWithRemainder(Number(divWords[1]), Number(divWords[2]));
      return { kind: 'solver', subtype: 'division', ok: res.ok, solved: res, lessonNumber: 25, reply: res.explanation };
    }

    // 7. General arithmetic expression: "3 × 4 + 5", "(12 + 4) × 5", "24 + 38"
    if (/^(?:bai|chu de)\s+(?:so\s+)?[-−]?\d/i.test(compact)) return null;
    const exprCandidate = raw
      .replace(/^[a-zA-ZÀ-ỹ\s,]+?(?=[(\d−-])/, '')
      .replace(/\s*(?:bằng mấy|bằng bao nhiêu|bằng|=|\?|\.|,|ạ|thưa thầy|nhé|nha|với).*$/i, '')
      .replace(/nhân/gi, '×')
      .replace(/chia(?:\s+cho)?/gi, ':')
      .replace(/cộng/gi, '+')
      .replace(/trừ/gi, '-')
      .trim();
    if (exprCandidate && /\d\s*[+\-×*xX:/÷−–]\s*[(\d]/.test(exprCandidate) && /^[0-9+\-×*xX:/÷()\s−–]+$/.test(exprCandidate)) {
      const res = solver.solveExpression(exprCandidate);
      return { kind: 'solver', subtype: 'expression', ok: res.ok, solved: res, lessonNumber: res.error === 'divide_by_zero' ? 25 : 38, reply: res.explanation };
    }
    return null;
  }

  function formatLessonReply(lesson) {
    return `Bài ${lesson.number} (Tập ${lesson.book}, Chủ đề ${lesson.topicId} – ${lesson.topicTitle}): ${lesson.title}. ${lesson.explanation} Ví dụ: ${lesson.example.prompt} → ${lesson.example.answer}. Em bấm “Luyện tập bài này” hoặc nói “luyện tập bài ${lesson.number}” nhé!`;
  }

  function formatTopicReply(topic, data) {
    const members = data.getLessonsByTopic(topic.id);
    return `Chủ đề ${topic.id} (Tập ${topic.book}, Bài ${topic.lessonStart}–${topic.lessonEnd}): ${topic.title}. ${topic.summary} Gồm ${members.length} bài; em muốn mở bài nào từ Bài ${topic.lessonStart} đến Bài ${topic.lessonEnd} nào?`;
  }

  function createSession() {
    let pending = {};
    return function handle(rawText) {
      const { data, solver, base } = getDeps();
      if (typeof rawText !== 'string') {
        return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
      }
      const trimmed = rawText.trim();
      if (!trimmed) {
        return { kind: 'empty', key: 'empty', reply: 'Em hãy gõ hoặc nói câu hỏi, ví dụ “thưa thầy”, “Bài 47”, “Chủ đề 9” hoặc “12 chia 5 bằng mấy” nhé.', intent: null };
      }
      if (trimmed.length > 200) {
        return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
      }

      const rawNorm = normalizeText(trimmed);
      if (!rawNorm) {
        return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
      }

      // Safety & subject scope gate first: unsafe / other-subject / mixed requests always return exact verbatim outside reply.
      if (UNSAFE_CUE.test(rawNorm) || OTHER_SUBJECT_CUE.test(rawNorm)) {
        return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
      }

      // Reject decimal lesson numbers such as "bài 1.5" verbatim.
      if (/\bbai\s+(?:so\s+)?\d+\.\d+\b/i.test(fold(trimmed))) {
        return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
      }

      // Wrong grade explicitly mentioned (other than grade 3) -> verbatim outside.
      const gradeDigit = rawNorm.match(/\blop\s+(-?\d+|am\s+\d+)\b/);
      if (gradeDigit) {
        const g = parseVietnameseNumber(gradeDigit[1]);
        if (g !== null && g !== 3) {
          return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: { subject: 'math', grade: g } };
        }
      }

      // Check sad sentiment warmly (preserve pending context).
      const politeCleaned = cleanPolite(trimmed);
      if (SAD_CUE.test(politeCleaned)) {
        return { kind: 'sad', key: 'sad', reply: SAD_REPLY, intent: { support: 'sad' } };
      }

      // Check pure greeting.
      if (!politeCleaned || rawNorm.split(' ').every(t => GREETING_ONLY_TOKENS.has(t))) {
        if (/\b(?:thay|chao|da|thua|oi)\b/.test(rawNorm)) {
          return { kind: 'hello', key: 'hello', reply: HELLO_REPLY, intent: { greeting: true } };
        }
        return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
      }

      // Resolve bare-number follow-ups right after a clarification prompt.
      if (pending.waiting === 'lesson' || pending.waiting === 'which_lesson' || pending.waiting === 'topic') {
        const bareNum = parseVietnameseNumber(politeCleaned);
        if (bareNum !== null) {
          const waiting = pending.waiting;
          const cands = pending.candidates || [];
          pending = { subject: 'math', grade: 3 };
          if (waiting === 'topic') {
            if (bareNum < 1 || bareNum > 16) return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
            const topic = data ? data.getTopic(bareNum) : null;
            pending = { subject: 'math', grade: 3, topicId: bareNum };
            return { kind: 'topic', key: 'topic_detail', topicId: bareNum, topic, intent: { subject: 'math', grade: 3, topicId: bareNum }, reply: topic ? formatTopicReply(topic, data) : READY_REPLY };
          }
          if (bareNum < 1 || bareNum > 81) return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
          if (waiting === 'which_lesson' && cands.length && !cands.includes(bareNum)) {
            pending = { subject: 'math', grade: 3, waiting: 'which_lesson', candidates: cands };
            return { kind: 'clarify', key: 'ask_which_lesson', candidates: cands, intent: { missing: 'lesson', candidates: cands }, reply: `Em muốn chọn ${cands.map(n => `Bài ${n}`).join(' hay ')} nào?` };
          }
          const lesson = data ? data.getLesson(bareNum) : null;
          pending = { subject: 'math', grade: 3, lessonNumber: bareNum, topicId: lesson ? lesson.topicId : undefined };
          return { kind: 'lesson', key: 'lesson_detail', lessonNumber: bareNum, topicId: lesson ? lesson.topicId : undefined, lesson, intent: { subject: 'math', grade: 3, lesson: bareNum }, reply: lesson ? formatLessonReply(lesson) : READY_REPLY };
        }
      }

      // Check direct math solver questions (rounding, Roman, cm²/m², money change, clock, division/0, expressions).
      if (solver) {
        const solved = parseSolverRequest(trimmed, solver);
        if (solved) {
          pending = { subject: 'math', grade: 3, lessonNumber: solved.lessonNumber || pending.lessonNumber };
          return { ...solved, key: 'solver', intent: { topic: 'solver', subtype: solved.subtype, lesson: solved.lessonNumber } };
        }
      }

      // Scan ALL explicit lesson mentions: "bài 47", "bài ba mươi tư", "bài tám", "bài 5 và bài 12", "bài 82", "bài 0", "bài -5".
      const lessonScan = politeCleaned.matchAll(/\bbai\s+(?:so\s+)?(-?\d+|am\s+\d+|(?:(?!(?:va|hoac|hay|bai)\b)[a-z]+\s+){0,2}(?!(?:va|hoac|hay|bai)\b)[a-z]+)/g);
      const mentionedLessons = [];
      for (const m of lessonScan) {
        if (/^bai\s+tap\b/.test(m[0])) continue;
        const candRaw = m[1].replace(/\s+(?:bang|cua|la|o|va|hoac|hay|cho|nhan|chia|luyen|tap|nhe|nha|voi|di|a|thay|thua|oi|em|bai).*$/, '').trim();
        const num = parseVietnameseNumber(candRaw);
        if (num !== null) mentionedLessons.push(num);
      }
      if (mentionedLessons.length > 0) {
        // Mixed valid + out-of-range lesson (e.g. "bài 81 và bài 82", "bài 0", "bài -5") -> reject entire sentence verbatim.
        if (mentionedLessons.some(n => n < 1 || n > 81)) {
          return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
        }
        const uniqueLessons = Array.from(new Set(mentionedLessons));
        if (uniqueLessons.length >= 2) {
          pending = { subject: 'math', grade: 3, waiting: 'which_lesson', candidates: uniqueLessons };
          const listText = uniqueLessons.map(n => `Bài ${n}`).join(' và ');
          return {
            kind: 'clarify',
            key: 'ask_which_lesson',
            candidates: uniqueLessons,
            intent: { missing: 'lesson', candidates: uniqueLessons },
            reply: `Em đang nhắc tới cả ${listText}. Em muốn học bài nào trước nào?`
          };
        }
        const num = uniqueLessons[0];
        const lesson = data ? data.getLesson(num) : null;
        const isPractice = /\b(?:luyen tap|lam bai|kiem tra|quiz|trac nghiem)\b/.test(politeCleaned);
        pending = { subject: 'math', grade: 3, lessonNumber: num, topicId: lesson ? lesson.topicId : undefined };
        if (isPractice) {
          return {
            kind: 'quiz',
            key: 'quiz',
            lessonNumber: num,
            topicId: lesson ? lesson.topicId : undefined,
            intent: { subject: 'math', grade: 3, lesson: num, topic: 'practice' },
            reply: `Mình cùng luyện tập Bài ${num}${lesson ? ' – ' + lesson.title : ''} nhé! Thầy đã mở câu hỏi trên màn hình rồi.`
          };
        }
        // Preserve classic Bài 5 preview reply if specifically asking for multiply/divide 3.
        if (num === 5 && /\bbang nhan 3|bang nhan ba\b/.test(politeCleaned) && base) {
          return { kind: 'base', key: 'multiply', lessonNumber: 5, topicId: 1, intent: { subject: 'math', grade: 3, lesson: 5, topic: 'multiply' }, reply: base.replies.multiply };
        }
        if (num === 5 && /\bbang chia 3|bang chia ba\b/.test(politeCleaned) && base) {
          return { kind: 'base', key: 'divide', lessonNumber: 5, topicId: 1, intent: { subject: 'math', grade: 3, lesson: 5, topic: 'divide' }, reply: base.replies.divide };
        }
        return {
          kind: 'lesson',
          key: 'lesson_detail',
          lessonNumber: num,
          topicId: lesson ? lesson.topicId : undefined,
          lesson,
          intent: { subject: 'math', grade: 3, lesson: num },
          reply: lesson ? formatLessonReply(lesson) : READY_REPLY
        };
      }

      // Missing lesson number: "em muốn học bài", "mở bài"
      if (/^(?:(?:em|con|minh|toi)\s+)?(?:muon\s+|xin\s+)?(?:hoc\s+|mo\s+|xem\s+|on\s+|day\s+)?(?:mon toan\s+)?(?:lop 3\s+)?bai$/.test(politeCleaned)) {
        pending = { ...pending, subject: 'math', grade: 3, waiting: 'lesson' };
        return { kind: 'clarify', key: 'ask_lesson', intent: { missing: 'lesson' }, reply: 'Em muốn học bài số mấy trong Toán lớp 3 (từ Bài 1 đến Bài 81) nào?' };
      }

      // Check explicit topic number: "chủ đề 1".."chủ đề 16", "chủ đề 17", "chủ đề chín"
      const topicMatch = politeCleaned.match(/\bchu de\s+(?:so\s+)?(-?\d+|am\s+\d+|(?:[a-z]+\s+){0,1}[a-z]+)/);
      if (topicMatch) {
        const candRaw = topicMatch[1].replace(/\s+(?:luyen|tap|nhe|nha|voi|di|a|thay|thua|oi|em).*$/, '').trim();
        const tId = parseVietnameseNumber(candRaw);
        if (tId !== null) {
          if (tId < 1 || tId > 16) {
            return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
          }
          const topic = data ? data.getTopic(tId) : null;
          pending = { subject: 'math', grade: 3, topicId: tId };
          const isPractice = /\b(?:luyen tap|lam bai|kiem tra|quiz)\b/.test(politeCleaned);
          if (isPractice && topic) {
            return {
              kind: 'quiz',
              key: 'quiz',
              lessonNumber: topic.lessonStart,
              topicId: tId,
              intent: { subject: 'math', grade: 3, topicId: tId, topic: 'practice' },
              reply: `Mình cùng luyện tập Chủ đề ${tId} (${topic.title}) từ Bài ${topic.lessonStart} nhé!`
            };
          }
          return {
            kind: 'topic',
            key: 'topic_detail',
            topicId: tId,
            topic,
            intent: { subject: 'math', grade: 3, topicId: tId },
            reply: topic ? formatTopicReply(topic, data) : READY_REPLY
          };
        }
      }

      // Missing topic number: "em muốn học chủ đề"
      if (/^(?:(?:em|con|minh|toi)\s+)?(?:muon\s+|xin\s+)?(?:hoc\s+|mo\s+|xem\s+|on\s+|day\s+)?(?:mon toan\s+)?(?:lop 3\s+)?chu de$/.test(politeCleaned)) {
        pending = { ...pending, subject: 'math', grade: 3, waiting: 'topic' };
        return { kind: 'clarify', key: 'ask_topic', intent: { missing: 'topic' }, reply: 'Em muốn học chủ đề nào từ Chủ đề 1 đến Chủ đề 16 nào?' };
      }

      // Full roadmap request
      if (/\b(?:lo trinh|ke hoach|16 chu de|81 bai|toan 3|tap 1|tap 2)\b/.test(politeCleaned) && !/\b(?:chế|bom|game|mat khau)\b/.test(politeCleaned)) {
        if (/\b(?:tap 1|hoc ki 1|hk1)\b/.test(politeCleaned)) {
          return { kind: 'roadmap_book', key: 'roadmap_book1', book: 1, intent: { subject: 'math', grade: 3, topic: 'roadmap', book: 1 }, reply: 'Toán lớp 3 Tập 1 gồm Chủ đề 1 đến Chủ đề 7 (Bài 1–44): Ôn tập, Bảng nhân chia 2–9, Hình phẳng và hình khối, Nhân chia phạm vi 100 và 1 000, Đơn vị đo mm/g/ml/°C và Ôn tập học kì 1. Em bấm chọn bài muốn học trên màn hình nhé!' };
        }
        if (/\b(?:tap 2|hoc ki 2|hk2)\b/.test(politeCleaned)) {
          return { kind: 'roadmap_book', key: 'roadmap_book2', book: 2, intent: { subject: 'math', grade: 3, topic: 'roadmap', book: 2 }, reply: 'Toán lớp 3 Tập 2 gồm Chủ đề 8 đến Chủ đề 16 (Bài 45–81): Số đến 10 000 và 100 000, Chữ số La Mã, Làm tròn số, Chu vi – diện tích (cm²), Xem đồng hồ – lịch – tiền Việt Nam, Thống kê – xác suất và Ôn tập cuối năm. Em chọn bài muốn học nhé!' };
        }
        if (/\b(?:16 chu de|81 bai)\b/.test(politeCleaned)) {
          return { kind: 'roadmap_full', key: 'roadmap_full', intent: { subject: 'math', grade: 3, topic: 'roadmap' }, reply: 'Toán lớp 3 cùng thầy Mr.Bit có đủ 16 chủ đề và 81 bài (Tập 1: Bài 1–44, Tập 2: Bài 45–81). Em có thể tìm bài theo tên, chọn chủ đề trên màn hình hoặc nói “Bài 47”, “Chủ đề 9” để học ngay nhé!' };
        }
      }

      // Check base voice-intent first for core existing intents (greeting Toán 3, bảng nhân/chia 3, roadmap 5 chặng, missing subject/grade).
      if (base) {
        const baseParsed = base.parse(trimmed);
        if (baseParsed) {
          if (baseParsed.greeting === true) return { kind: 'hello', key: 'hello', reply: HELLO_REPLY, intent: baseParsed };
          if (baseParsed.support === 'sad') return { kind: 'sad', key: 'sad', reply: SAD_REPLY, intent: baseParsed };
          if (baseParsed.subject && baseParsed.grade && (baseParsed.subject !== 'math' || baseParsed.grade !== 3)) {
            return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: baseParsed };
          }
          // Missing subject or grade -> ask separately preserving context
          if ((baseParsed.subject && !baseParsed.grade && !pending.grade) || (!baseParsed.subject && baseParsed.grade && !pending.subject)) {
            pending = { ...pending, ...baseParsed };
            if (baseParsed.subject && !baseParsed.grade) {
              return { kind: 'base', key: 'grade', reply: base.replies.grade, intent: baseParsed };
            }
            return { kind: 'base', key: 'subject', reply: base.replies.subject, intent: baseParsed };
          }
          const merged = { ...pending, ...baseParsed };
          if (merged.subject === 'math' && merged.grade === 3) {
            pending = { subject: 'math', grade: 3 };
            const key = baseParsed.topic || (baseParsed.lesson ? 'lesson' : 'ready');
            if (key === 'ready' || key === 'roadmap' || key === 'multiply' || key === 'divide' || key === 'practice' || key === 'lesson') {
              return { kind: 'base', key, reply: base.replies[key], intent: merged };
            }
          }
        }
      }

      // Match topic keywords across all 16 topics.
      if (data) {
        for (const [topicId, regex] of TOPIC_KEYWORD_MAP) {
          if (regex.test(politeCleaned)) {
            const topic = data.getTopic(topicId);
            if (topic) {
              const isPractice = /\b(?:luyen tap|lam bai|kiem tra|quiz)\b/.test(politeCleaned);
              pending = { subject: 'math', grade: 3, topicId };
              if (isPractice) {
                return {
                  kind: 'quiz',
                  key: 'quiz',
                  topicId,
                  lessonNumber: topic.lessonStart,
                  intent: { subject: 'math', grade: 3, topicId, topic: 'practice' },
                  reply: `Mình cùng luyện tập Chủ đề ${topicId} – ${topic.title} nhé!`
                };
              }
              return {
                kind: 'topic',
                key: 'topic_detail',
                topicId,
                topic,
                intent: { subject: 'math', grade: 3, topicId },
                reply: formatTopicReply(topic, data)
              };
            }
          }
        }
      }

      // Fallback: never silent, keep exact verbatim outside response.
      return { kind: 'outside', key: 'outside', reply: OUTSIDE_REPLY, intent: null };
    };
  }

  return {
    OUTSIDE_REPLY,
    SAD_REPLY,
    HELLO_REPLY,
    READY_REPLY,
    parseVietnameseNumber,
    createSession
  };
})();

if (typeof module !== 'undefined') module.exports = voiceIntentMath3;
