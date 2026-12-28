'use strict';

// Shared by the gateway (ASR result) and the preview (typed input).
const voiceIntent = (() => {
  const replies = Object.freeze({
    outside: 'Câu này ngoài phần học tập thầy đang dạy, em hỏi bố mẹ giải đáp nhé. Thầy sẽ nâng cấp thêm để giải đáp cho em sau.',
    sad: 'Thầy nghe em nói đang buồn. Em hãy chia sẻ với bố mẹ hoặc người lớn đáng tin nhé. Khi em sẵn sàng, mình cùng học Toán lớp 3 với thầy!',
    hello: 'Chào em! Thầy là Mr.Bit. Em muốn học môn nào, lớp mấy hay bài gì nào?',
    subject: 'Em muốn học môn gì nào?',
    grade: 'Em học lớp mấy nào?',
    both: 'Em muốn học môn gì, lớp mấy nào?',
    ready: 'Thầy là Mr.Bit, em muốn học gì trong môn Toán lớp 3 nào?',
    roadmap: 'Lộ trình học Toán lớp 3 cùng thầy Mr.Bit gồm 5 chặng: Chặng 1, khởi đầu và ôn nền (định hướng, sẽ bổ sung sau). Chặng 2, Bài 5 – Bảng nhân 3 từ 3 nhân 1 đến 3 nhân 10 (đã có sẵn). Chặng 3, Bài 5 – Bảng chia 3 từ 3 chia 3 đến 30 chia 3 (đã có sẵn). Chặng 4, luyện tập và kiểm tra ngắn 20 câu nhân chia 3 (đã có sẵn). Chặng 5, các bài tiếp theo của Toán lớp 3 (định hướng, sẽ nâng cấp sau). Em bắt đầu ngay với Bài 5: nói hoặc gõ “bảng nhân 3”, “bảng chia 3” hoặc “luyện tập” nhé!',
    lesson: 'Bài 5 gồm bảng nhân 3 và bảng chia 3. Em muốn học bảng nào hay luyện tập?',
    multiply: 'Bảng nhân 3. Mỗi nhóm có 3 chấm, 4 nhóm có 12 chấm. 3 nhân 4 bằng 12. Thêm một nhóm thì kết quả tăng thêm 3.',
    divide: 'Bảng chia 3. Có 12 chấm, chia thành các nhóm mỗi nhóm 3 chấm thì được 4 nhóm. 12 chia 3 bằng 4, vì 3 nhân 4 bằng 12.',
    practice: 'Mình cùng luyện tập nhé! Em chọn đáp án đúng cho phép tính trên màn hình.'
  });

  const roadmaps = Object.freeze({
    math3: Object.freeze([
      Object.freeze({
        stage: 1,
        title: 'Khởi đầu & ôn nền',
        goal: 'Nhắc lại phép cộng, trừ và làm quen các nhóm bằng nhau trước khi vào bảng nhân.',
        status: 'upcoming',
        badge: 'Định hướng · Sẽ bổ sung sau'
      }),
      Object.freeze({
        stage: 2,
        title: 'Bài 5: Bảng nhân 3',
        goal: 'Thuộc và hiểu các phép nhân từ 3 × 1 = 3 đến 3 × 10 = 30.',
        status: 'ready',
        badge: 'Có sẵn · Bắt đầu ngay'
      }),
      Object.freeze({
        stage: 3,
        title: 'Bài 5: Bảng chia 3',
        goal: 'Hiểu phép chia ngược với phép nhân từ 3 : 3 = 1 đến 30 : 3 = 10.',
        status: 'ready',
        badge: 'Có sẵn · Bắt đầu ngay'
      }),
      Object.freeze({
        stage: 4,
        title: 'Luyện tập & kiểm tra ngắn',
        goal: 'Làm nhanh 20 câu trộn bảng nhân 3 và bảng chia 3 ngay trên màn hình.',
        status: 'ready',
        badge: 'Có sẵn · 20 câu'
      }),
      Object.freeze({
        stage: 5,
        title: 'Chặng tiếp theo',
        goal: 'Mở rộng các bài Toán lớp 3 tiếp theo sau khi hoàn thành Bài 5.',
        status: 'upcoming',
        badge: 'Định hướng · Nâng cấp sau'
      })
    ])
  });

  // Match the whole request. A school keyword inside another request is insufficient.
  const topics = new Map([
    ['bang nhan 3', 'multiply'], ['bang nhan ba', 'multiply'],
    ['bang chia 3', 'divide'], ['bang chia ba', 'divide'],
    ['luyen tap', 'practice'], ['lam bai tap', 'practice']
  ]);
  const sadPattern = /^(?:hom nay )?(?:thay oi )?(?:em |con |minh )?(?:dang |cam thay |thay )?buon(?: qua| lam| nha| oi)?$/;
  const roadmapCuePattern = /\b(?:lo trinh|ke hoach)\b/;

  function replyText(key) {
    if (typeof key === 'string' && Object.hasOwn(replies, key) && typeof replies[key] === 'string' && replies[key].trim()) {
      return replies[key];
    }
    return replies.outside;
  }

  function foldVietnamese(text) {
    return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
  }

  function normalize(text) {
    return foldVietnamese(text).replace(/[.,!?;:…\s]+/g, ' ').trim();
  }

  // Strip polite salutations/fillers repeatedly at boundaries, around punctuation,
  // and safe multi-word/non-content fillers inside sentences.
  const leadingPolite = [
    'da thua thay oi', 'da em chao thay', 'da con chao thay', 'da chao thay',
    'em chao thay', 'con chao thay', 'xin chao thay', 'thua thay oi', 'da thua thay',
    'da thay oi', 'chao thay', 'thua thay', 'thay oi', 'cam on thay', 'xin chao',
    'da vang', 'hay giup em', 'hay cho em', 'giup em xem', 'cho em xem',
    'giup em', 'cho em', 'giup con', 'cho con', 'giup minh', 'cho minh',
    'chao mr bit',
    'da', 'vang', 'a', 'oi', 'nhe', 'nha', 'voi', 'di', 'um', 'uhm', 'uh', 'o', 'hmm', 'hay', 'chao'
  ];
  const trailingPolite = [
    'da thua thay oi', 'da em chao thay', 'da con chao thay', 'da chao thay',
    'em chao thay', 'con chao thay', 'xin chao thay', 'thua thay oi', 'da thua thay',
    'da thay oi', 'cam on thay', 'chao thay', 'thua thay', 'thay oi', 'xin chao',
    'da vang', 'nhe thay', 'di thay', 'nha thay', 'voi thay', 'giup em', 'cho em',
    'giup con', 'cho con', 'giup minh', 'cho minh', 'chao mr bit',
    'voi a', 'nhe a', 'di a', 'nha a', 'thay a',
    'da', 'vang', 'a', 'oi', 'nhe', 'nha', 'voi', 'di', 'um', 'uhm', 'uh', 'o', 'hmm'
  ];
  const innerPolitePattern = /(?:^| )(?:da thua thay oi|da em chao thay|da con chao thay|da chao thay|em chao thay|con chao thay|xin chao thay|thua thay oi|da thua thay|da thay oi|cam on thay|chao thay|thua thay|thay oi|xin chao|da vang|hay giup em|hay cho em|giup em xem|cho em xem|giup em|cho em|giup con|cho con|giup minh|cho minh|chao mr bit|nhe thay|di thay|nha thay|voi thay|voi a|nhe a|di a|nha a|um|uhm|uh|hmm|vang|da|a|o)(?: a)?(?= |$)/g;
  const punctuatedFillerTokens = new Set([
    'da', 'vang', 'a', 'oi', 'nhe', 'nha', 'voi', 'di', 'um', 'uhm', 'uh', 'o', 'hmm',
    'hay', 'chao', 'thua', 'thay', 'em', 'con', 'minh', 'xin', 'cho', 'giup', 'cam', 'on', 'mr', 'bit'
  ]);
  const greetingCuePattern = /\b(?:thay|chao|da|thua|oi)\b/;
  const requestLeadPattern = /^(?:thay oi |thay )?(?:hay )?(?:cho (?:em|con|minh|toi) (?:xem |xin |hoc )?)?(?:em |con |minh |toi )?(?:muon |xin )?(?:hoc |on |xem |nghe |giang |day )?(?:cho (?:em|con|minh|toi) |(?:em|con|minh|toi) )?/;

  function stripPunctuatedFillers(text) {
    // Strip filler-only clauses and boundary polite particles per punctuation clause
    // (e.g. "môn toán ạ! lớp ba, với, nha" -> "mon toan lop ba").
    const folded = foldVietnamese(text);
    return folded.split(/([.,!?;:…]+)/).map(part => {
      if (!part || /^[.,!?;:…]+$/.test(part)) return ' ';
      const trimmed = part.trim().replace(/\s+/g, ' ');
      if (!trimmed) return ' ';
      const tokens = trimmed.split(' ');
      if (tokens.every(tok => punctuatedFillerTokens.has(tok))) return ' ';
      return stripPoliteness(trimmed);
    }).join(' ').replace(/\s+/g, ' ').trim();
  }

  function stripPoliteness(rawWords) {
    let s = rawWords;
    let changed = true;
    while (changed && s) {
      changed = false;
      const nextInner = s.replace(innerPolitePattern, ' ').replace(/\s+/g, ' ').trim();
      if (nextInner !== s) {
        s = nextInner;
        changed = true;
        continue;
      }
      for (const phrase of leadingPolite) {
        if (s === phrase) return '';
        if (s.startsWith(phrase + ' ')) {
          s = s.slice(phrase.length + 1).trim();
          changed = true;
          break;
        }
      }
      if (changed) continue;
      for (const phrase of trailingPolite) {
        if (s === phrase) return '';
        if (s.endsWith(' ' + phrase)) {
          s = s.slice(0, -(phrase.length + 1)).trim();
          changed = true;
          break;
        }
      }
    }
    return s;
  }

  function isPureGreeting(rawWords) {
    if (!rawWords || !greetingCuePattern.test(rawWords)) return false;
    return rawWords.split(' ').every(tok => punctuatedFillerTokens.has(tok));
  }

  function parseRoadmap(words) {
    // Allow natural Vietnamese ordering such as:
    // "hãy cho em lộ trình học toán lớp 3", "lộ trình toán 3",
    // "em muốn học toán lớp ba theo lộ trình", "cho em kế hoạch học Toán lớp 3".
    let cleaned = words
      .replace(requestLeadPattern, '')
      .replace(/\b(?:theo )?(?:lo trinh|ke hoach)(?: hoc(?: tap)?)?\b/g, ' ')
      .replace(/\b(?:hoc|xem|xin|giup|voi|cho|em|con|minh|toi|cua|de|nhe|nha|di|a|da|vang|thua|chao|thay|oi|theo|hay|um|uhm|uh|o|hmm)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const slots = { topic: 'roadmap' };
    if (!cleaned) return slots;
    // Shorthand "toan 3" / "toan ba" is accepted specifically in roadmap requests.
    let rest = cleaned;
    while (rest) {
      const subjectGradeShort = rest.match(/^(?:mon )?toan (ba|[1-9]|1[012])(?: |$)/);
      const subject = rest.match(/^(?:mon )?toan(?: |$)/);
      const grade = rest.match(/^lop (ba|[1-9]|1[012])(?: |$)/);
      const lesson = rest.match(/^bai (?:so )?(?:5|nam)(?: |$)/);
      if (subjectGradeShort && !slots.subject && !slots.grade) {
        slots.subject = 'math';
        slots.grade = subjectGradeShort[1] === 'ba' ? 3 : Number(subjectGradeShort[1]);
        rest = rest.slice(subjectGradeShort[0].length);
      } else if (subject && !slots.subject) {
        slots.subject = 'math';
        rest = rest.slice(subject[0].length);
      } else if (grade && !slots.grade) {
        slots.grade = grade[1] === 'ba' ? 3 : Number(grade[1]);
        rest = rest.slice(grade[0].length);
      } else if (lesson && !slots.lesson) {
        slots.lesson = 5;
        rest = rest.slice(lesson[0].length);
      } else {
        return null;
      }
    }
    return slots;
  }

  function parse(text) {
    if (typeof text !== 'string' || text.length > 200) return null;
    const rawWords = normalize(text);
    if (!rawWords) return null;
    const dePunctuated = stripPunctuatedFillers(text);
    if (!dePunctuated) {
      return isPureGreeting(rawWords) ? { greeting: true } : null;
    }
    const politeWords = stripPoliteness(dePunctuated);
    if (!politeWords) {
      return isPureGreeting(rawWords) ? { greeting: true } : null;
    }
    if (sadPattern.test(politeWords)) return { support: 'sad' };
    if (roadmapCuePattern.test(politeWords)) return parseRoadmap(politeWords);
    const words = stripPoliteness(politeWords.replace(requestLeadPattern, ''));
    if (!words) {
      return isPureGreeting(rawWords) ? { greeting: true } : null;
    }
    if (sadPattern.test(words)) return { support: 'sad' };
    const slots = {};
    let rest = words;
    while (rest) {
      const subject = rest.match(/^(?:mon )?toan(?: |$)/);
      const grade = rest.match(/^lop (ba|[1-9]|1[012])(?: |$)/);
      const lesson = rest.match(/^bai (?:so )?(?:5|nam)(?: |$)/);
      if (subject && !slots.subject) {
        slots.subject = 'math';
        rest = rest.slice(subject[0].length);
      } else if (grade && !slots.grade) {
        slots.grade = grade[1] === 'ba' ? 3 : Number(grade[1]);
        rest = rest.slice(grade[0].length);
      } else if (lesson && !slots.lesson) {
        slots.lesson = 5;
        rest = rest.slice(lesson[0].length);
      } else if (topics.has(rest)) {
        slots.topic = topics.get(rest);
        break;
      } else {
        return null;
      }
    }
    return Object.keys(slots).length ? slots : null;
  }

  function createSession() {
    let pending = {};
    return function respond(intent) {
      if (!intent || typeof intent !== 'object') return 'outside';
      if (intent.support === 'sad') return 'sad';
      if (intent.greeting === true) return 'hello';
      // A standalone table or practice command refers to the open Bài 5 preview.
      const newRequest = pending.subject && pending.grade && (intent.subject || intent.grade);
      const context = newRequest ? { ...intent } : { ...pending, ...intent };
      if (context.topic && context.topic !== 'roadmap' && !context.subject && !context.grade) {
        context.subject = 'math';
        context.grade = 3;
      }
      if (!context.subject || !context.grade) {
        pending = context;
        if (!context.subject && !context.grade) return 'both';
        return context.subject ? 'grade' : 'subject';
      }
      pending = {};
      if (context.subject !== 'math' || context.grade !== 3) return 'outside';
      pending = { subject: 'math', grade: 3 };
      return context.topic || (context.lesson ? 'lesson' : 'ready');
    };
  }

  return { parse, createSession, replies, roadmaps, replyText };
})();

if (typeof module !== 'undefined') module.exports = voiceIntent;
