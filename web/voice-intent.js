'use strict';

// Shared by the gateway (ASR result) and the preview (typed input).
const voiceIntent = (() => {
  const { topics, lessons } = typeof module !== 'undefined' ? require('./math3-course') : math3Course;
  const { solve } = typeof module !== 'undefined' ? require('./math3-solver') : math3Solver;
  const courseReplies = {};
  for (const { id, title, first, last } of topics) {
    courseReplies['unit:' + id] = `Chủ đề ${id}. ${title}, từ Bài ${first} đến Bài ${last}. Em chọn một bài để bắt đầu nhé!`;
  }
  for (const item of lessons) {
    courseReplies['lesson:' + item.id] = `Bài ${item.id}. ${item.title}. ${item.rule} ${item.example}`;
    courseReplies['practice:' + item.id] = `Cùng luyện Bài ${item.id}. ${item.title}. Em chọn đáp án đúng nhé!`;
    for (const n of item.bases || []) {
      courseReplies['multiply:' + n] = `Bảng nhân ${n}. Bốn nhóm, mỗi nhóm ${n} viên bi, có ${n} nhân 4 bằng ${n * 4} viên bi.`;
      courseReplies['divide:' + n] = `Bảng chia ${n}. Chia ${n * 4} viên bi thành các nhóm ${n} viên, được ${n * 4} chia ${n} bằng 4 nhóm.`;
    }
  }
  const replies = Object.freeze({
    outside: 'Câu này ngoài phần học tập thầy đang dạy, em hỏi bố mẹ giải đáp nhé. Thầy sẽ nâng cấp thêm để giải đáp cho em sau.',
    sad: 'Thầy nghe em nói đang buồn. Em hãy chia sẻ với bố mẹ hoặc người lớn đáng tin nhé. Khi em sẵn sàng, mình cùng học Toán lớp 3 với thầy!',
    hello: 'Chào em! Thầy là Mr.Bit. Em muốn học môn nào, lớp mấy hay bài gì nào?',
    subject: 'Em muốn học môn gì nào?',
    grade: 'Em học lớp mấy nào?',
    both: 'Em muốn học môn gì, lớp mấy nào?',
    ready: 'Thầy là Mr.Bit, em muốn học gì trong môn Toán lớp 3 nào?',
    roadmap: 'Toán lớp 3 có 16 chủ đề với 81 bài. Em có thể bắt đầu từ Bài 1, ôn các bảng nhân chia, rồi học hình học, đo lường, tính đến một trăm nghìn và đọc số liệu. Em nói số bài hoặc số chủ đề để học nhé!',
    lesson: courseReplies['lesson:5'],
    multiply: 'Bảng nhân 3. Mỗi nhóm có 3 chấm, 4 nhóm có 12 chấm. 3 nhân 4 bằng 12. Thêm một nhóm thì kết quả tăng thêm 3.',
    divide: 'Bảng chia 3. Có 12 chấm, chia thành các nhóm mỗi nhóm 3 chấm thì được 4 nhóm. 12 chia 3 bằng 4, vì 3 nhân 4 bằng 12.',
    practice: 'Mình cùng luyện tập nhé! Em chọn đáp án đúng cho câu hỏi trên màn hình.',
    needLesson: 'Em muốn học bài số mấy, từ 1 đến 81?',
    needTopic: 'Em chọn chủ đề số mấy, từ 1 đến 16?',
    needCalculation: 'Em đọc đủ hai số và phép tính nhé. Ví dụ, mười bảy chia năm.',
    ...courseReplies
  });

  const roadmaps = {
    math3: topics.map(({ id, first, last, title }) => ({
      stage: id, title, badge: `Bài ${first}–${last}`, goal: lessons[first - 1].title, status: 'ready'
    }))
  };

  const sadPattern = /^(?:hom nay )?(?:thay oi )?(?:em |con |minh )?(?:dang |cam thay |thay )?buon(?: qua| lam| nha| oi)?$/;
  const roadmapCuePattern = /\b(?:lo trinh|ke hoach)\b/;

  // Only preset keys or bounded solver inputs can produce text for synthesis.
  function allowedReply(key) {
    if (typeof key !== 'string' || key.length > 64) return null;
    if (Object.hasOwn(replies, key)) return replies[key];
    if (!/^calc:[a-zA-Z]+(?::(?:0|[1-9]\d{0,5}|[IVX]{1,5})){1,3}$/.test(key)) return null;
    const [, op, ...args] = key.split(':');
    const problem = solve(op, ...args.map(value => /^\d+$/.test(value) ? Number(value) : value));
    if (!problem) return null;
    const expression = problem.expression.replace(' : ', ' chia ').replace(' × ', ' nhân ')
      .replace(' + ', ' cộng ').replace(' − ', ' trừ ');
    const joiner = op === 'div' && args[1] === '0' ? '. ' : ' bằng ';
    return [expression + joiner + problem.answer + '.', problem.explanation].join(' ').trim();
  }

  function replyText(key) {
    return allowedReply(key) || replies.outside;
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

  const digits = ['khong', 'mot', 'hai', 'ba', 'bon', 'nam', 'sau', 'bay', 'tam', 'chin'];
  function spokenNumbers(words) {
    return words.replace(/\b(?:(hai|ba|bon|nam|sau|bay|tam|chin) )?muoi(?: (mot|hai|ba|bon|tu|lam|nam|sau|bay|tam|chin))?\b/g,
      (_, tens, ones) => {
        const digit = { tu: 4, lam: 5 }[ones] ?? digits.indexOf(ones);
        return String((tens ? digits.indexOf(tens) : 1) * 10 + Math.max(0, digit));
      })
      .replace(/\b(khong|mot|hai|ba|bon|nam|sau|bay|tam|chin)\b/g, word => digits.indexOf(word))
      .replace(/\b(\d) tram\b(?: (?:linh |le )?(\d{1,2})\b)?/g, (_, hundreds, rest) => Number(hundreds) * 100 + Number(rest || 0))
      .replace(/\b(\d{1,3}) (?:nghin|ngan)\b(?: (\d{1,3})\b)?/g, (_, thousands, rest) => Number(thousands) * 1000 + Number(rest || 0));
  }

  function calculation(words) {
    const s = words.replace(/^(?:phep tinh|tinh|giai) /, '')
      .replace(/(?: (?:bang|la))? (?:bao nhieu|may|gi)$| *=$| bang$/, '').trim();
    let match = s.match(/^(\d+) *(cong|tru|nhan|chia|[+×x*:÷/−-]) *(\d+)$/);
    if (match) {
      const ops = { cong: 'add', '+': 'add', tru: 'sub', '-': 'sub', '−': 'sub',
        nhan: 'mul', '×': 'mul', x: 'mul', '*': 'mul', chia: 'div', ':': 'div', '÷': 'div', '/': 'div' };
      return ['calc', ops[match[2]], Number(match[1]), Number(match[3])].join(':');
    }
    match = s.match(/^lam tron (?:so )?(\d+) (?:den |toi )?(?:hang )?(chuc|tram|nghin|chuc nghin)$/);
    if (match) {
      const places = { chuc: 10, tram: 100, nghin: 1000, 'chuc nghin': 10000 };
      return 'calc:round:' + match[1] + ':' + places[match[2]];
    }
    match = s.match(/^(?:viet |doi )?(?:so )?(\d+) (?:sang |thanh |bang )?(?:so |chu so )?la ma$/);
    if (match) return 'calc:roman:' + match[1];
    match = s.match(/^(?:doc )?(?:so )?la ma (\d+|[ivx]+)$/);
    if (match) return (/^\d/.test(match[1]) ? 'calc:roman:' : 'calc:readRoman:') + match[1].toUpperCase();
    match = s.match(/^(dien tich|chu vi) (?:hinh )?(?:chu nhat (?:dai )?(\d+)(?: *cm)? (?:va |rong |x )?(\d+)|vuong (?:canh )?(\d+))(?: *cm)?$/);
    if (match) return ['calc', match[1] === 'chu vi' ? 'perimeter' : 'area', match[2] || match[4], match[3] || match[4]].join(':');
    match = s.match(/^(?:tien thua (?:khi )?)?dua (\d+)(?: dong)? (?:mua|tra|gia)(?: het)? (\d+)(?: dong)?(?: con lai| con thua| thua)?$/);
    if (match) return 'calc:change:' + match[1] + ':' + match[2];
    match = s.match(/^(\d+)(?: *gio *|:)(\d+)?(?: *phut)? *(?:them|cong|\+) *(\d+) *phut$/);
    if (match) return ['calc', 'time', match[1], match[2] || 0, match[3]].join(':');
    match = s.match(/^(?:doi )?(\d+) *(cm|m|kg|l|gio) (?:sang |ra |bang )?(?:bao nhieu )?(mm|cm|g|ml|phut)$/);
    if (match && { cm: 'mm', m: 'cm', kg: 'g', l: 'ml', gio: 'phut' }[match[2]] === match[3]) {
      return 'calc:' + (match[2] === 'gio' ? 'h' : match[2]) + ':' + match[1];
    }
    return null;
  }

  function parse(text) {
    if (typeof text !== 'string' || text.length > 200) return null;
    const rawWords = normalize(text);
    if (!rawWords) return null;
    // Preserve division and clock notation through the punctuation filter.
    const input = foldVietnamese(text).replace(/\b(?:(lop|bai|de|toan) )?(\d{1,3})[ .](\d{3})\b/g,
      (match, label, thousands, rest) => label ? match : thousands + rest)
      .replace(/(\d+):(\d\d)(?=\s*(?:them|cong|\+))/g, '$1 gio $2 ')
      .replace(/(\d)\s*:\s*(?=\d)/g, '$1 chia ');
    const politeWords = stripPoliteness(stripPunctuatedFillers(input));
    if (!politeWords) return isPureGreeting(rawWords) ? { greeting: true } : null;
    if (sadPattern.test(politeWords)) return { support: 'sad' };
    let words = stripPoliteness(politeWords.replace(requestLeadPattern, ''));
    if (words === 'hoc' || words === 'on tap') return {};
    if (!words) return isPureGreeting(rawWords) ? { greeting: true } : null;
    if (sadPattern.test(words)) return { support: 'sad' };
    words = spokenNumbers(words).replace(/^mo /, '');
    if (/^\d{1,2}$/.test(words)) return { number: Number(words) };
    const slots = {};
    if (roadmapCuePattern.test(words)) {
      slots.topic = 'roadmap';
      words = words.replace(/\b(?:theo )?(?:lo trinh|ke hoach)(?: hoc(?: tap)?)?(?: mon)?\b/, ' ')
        .replace(/\s+/g, ' ').trim().replace(/^cua /, '');
    }
    while (words) {
      const subject = words.match(/^(?:mon )?toan(?: (3)(?= |$))?(?: |$)/);
      const grade = words.match(/^lop (\d{1,2})(?: |$)/);
      const lesson = words.match(/^bai (?:so )?(\d{1,2})(?: |$)/);
      const unit = words.match(/^chu de (?:so )?(\d{1,2})(?: |$)/);
      const practice = words.match(/^(?:luyen tap|lam bai tap|luyen)(?: |$)/);
      const table = words.match(/^bang (nhan|chia) ([2-9])$/);
      if (subject && !slots.subject && !(subject[1] && slots.grade !== undefined)) {
        slots.subject = 'math';
        if (subject[1]) slots.grade = 3;
        words = words.slice(subject[0].length);
      } else if (grade && slots.grade === undefined) {
        slots.grade = Number(grade[1]);
        words = words.slice(grade[0].length);
      } else if (lesson && !slots.lesson && lessons[Number(lesson[1]) - 1]) {
        slots.lesson = Number(lesson[1]);
        words = words.slice(lesson[0].length);
      } else if (unit && !slots.unit && topics[Number(unit[1]) - 1]) {
        slots.unit = Number(unit[1]);
        words = words.slice(unit[0].length);
      } else if (practice && !slots.topic) {
        slots.topic = 'practice';
        words = words.slice(practice[0].length);
      } else if (table && !slots.topic) {
        const item = lessons.find(l => l.bases?.includes(Number(table[2])));
        if (slots.lesson && slots.lesson !== item.id) return null;
        slots.topic = table[1] === 'nhan' ? 'multiply' : 'divide';
        if (item.id !== 5) slots.base = Number(table[2]);
        break;
      } else if (!slots.topic && !slots.lesson && !slots.unit) {
        const missing = { bai: 'needLesson', 'bai so': 'needLesson', 'chu de': 'needTopic',
          'phep tinh': 'needCalculation', tinh: 'needCalculation' };
        if (/^(?:tinh )?\d+ (?:cong|tru|nhan|chia)$/.test(words)) return { ...slots, topic: 'needCalculation' };
        slots.topic = Object.hasOwn(missing, words) ? missing[words] : calculation(words);
        if (!allowedReply(slots.topic)) return null;
        break;
      } else {
        return null;
      }
    }
    return Object.keys(slots).length ? slots : null;
  }

  function createSession() {
    let pending = {};
    let requestedNumber;
    return function respond(intent) {
      if (!intent || typeof intent !== 'object') return 'outside';
      if (intent.support === 'sad') return 'sad';
      if (intent.greeting === true) return 'hello';
      if (intent.number !== undefined) {
        if (requestedNumber === 'needLesson' && lessons[intent.number - 1]) intent = { lesson: intent.number };
        else if (requestedNumber === 'needTopic' && topics[intent.number - 1]) intent = { unit: intent.number };
        else if (pending.subject && intent.number === 3) intent = { grade: 3 };
        else return 'outside';
      }
      requestedNumber = undefined;
      if (intent.grade !== undefined && intent.grade !== 3) return 'outside';
      if (intent.subject !== undefined && intent.subject !== 'math') return 'outside';
      const context = { ...pending, ...intent };
      if (!context.subject && !context.grade && (context.topic || context.lesson || context.unit)) {
        context.subject = 'math';
        context.grade = 3;
      }
      if (!context.subject || !context.grade) {
        pending = context;
        if (!context.subject && !context.grade) return 'both';
        return context.subject ? 'grade' : 'subject';
      }
      pending = {};
      const { unit, lesson, topic } = context;
      if (lesson !== undefined && !lessons[lesson - 1]) return 'outside';
      if (unit !== undefined && !topics[unit - 1]) return 'outside';
      if (lesson && unit && lessons[lesson - 1]?.topic !== unit) return 'outside';
      if (topic === 'multiply' || topic === 'divide') {
        const item = lessons.find(l => l.bases?.includes(context.base || 3));
        if (!item || (unit && item.topic !== unit) || (lesson && item.id !== lesson)) return 'outside';
        return context.base ? topic + ':' + context.base : topic;
      }
      if (topic === 'practice') {
        const id = lesson || topics[unit - 1]?.first;
        return id ? 'practice:' + id : 'practice';
      }
      if (topic === 'needLesson' || topic === 'needTopic') requestedNumber = topic;
      if (topic && topic !== 'roadmap') return allowedReply(topic) ? topic : 'outside';
      if (lesson) return lesson === 5 ? 'lesson' : 'lesson:' + lesson;
      if (unit) return 'unit:' + unit;
      return topic || 'ready';
    };
  }

  return { parse, createSession, replies, roadmaps, replyText, allowedReply, foldVietnamese };
})();

if (typeof module !== 'undefined') module.exports = voiceIntent;
