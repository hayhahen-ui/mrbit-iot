'use strict';

// Bộ giải và sinh câu hỏi xác định (deterministic) cho Toán lớp 3 (81 bài).
// Không dùng eval; chặn chia cho 0, số âm ngoài phạm vi và luôn kèm lời giải ngắn.
const learningSolverMath3 = (() => {
  const ROMAN_LIST = Object.freeze([
    '', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X',
    'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'
  ]);
  const ROMAN_TO_NUM = new Map(ROMAN_LIST.slice(1).map((r, i) => [r, i + 1]));

  const DEFAULT_SEED = 20261228;

  function createRng(seed = DEFAULT_SEED) {
    let state = (Number(seed) || DEFAULT_SEED) >>> 0;
    return function next() {
      state = (state + 0x6D2B79F5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randInt(rng, min, max) {
    return min + Math.floor(rng() * (max - min + 1));
  }

  function pick(rng, arr) {
    return arr[Math.floor(rng() * arr.length)];
  }

  function shuffleWithRng(rng, items) {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  function formatViNumber(n) {
    if (!Number.isFinite(n)) return String(n);
    const s = String(Math.trunc(Math.abs(n)));
    const grouped = s.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return n < 0 ? '−' + grouped : grouped;
  }

  function fold(text) {
    return String(text || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
  }

  function toRoman(n) {
    if (!Number.isInteger(n) || n < 1 || n > 20) return null;
    return ROMAN_LIST[n];
  }

  function fromRoman(raw) {
    if (typeof raw !== 'string') return null;
    const clean = raw.trim().toUpperCase();
    return ROMAN_TO_NUM.has(clean) ? ROMAN_TO_NUM.get(clean) : null;
  }

  function roundNumber(n, place) {
    if (!Number.isInteger(n) || n < 0) {
      return { ok: false, error: 'negative_out_of_scope', explanation: 'Trong Toán lớp 3, mình làm tròn các số tự nhiên từ 0 trở lên em nhé.' };
    }
    if (![10, 100, 1000, 10000].includes(place)) {
      return { ok: false, error: 'unsupported_place', explanation: 'Thầy hỗ trợ làm tròn đến hàng chục, trăm, nghìn hoặc chục nghìn.' };
    }
    const remainder = n % place;
    const half = place / 2;
    const roundUp = remainder >= half;
    const value = roundUp ? n - remainder + place : n - remainder;
    const placeLabel = place === 10 ? 'hàng chục' : place === 100 ? 'hàng trăm' : place === 1000 ? 'hàng nghìn' : 'hàng chục nghìn';
    const checkDigit = Math.floor(remainder / (place / 10));
    const checkLabel = place === 10 ? 'hàng đơn vị' : place === 100 ? 'hàng chục' : place === 1000 ? 'hàng trăm' : 'hàng nghìn';
    return {
      ok: true,
      input: n,
      place,
      value,
      roundedUp: roundUp,
      explanation: `Xét chữ số ${checkLabel} của ${formatViNumber(n)} là ${checkDigit}. Vì ${checkDigit} ${roundUp ? '≥ 5 nên làm tròn lên' : '< 5 nên làm tròn xuống'} ${placeLabel}, được ${formatViNumber(value)}.`
    };
  }

  function divideWithRemainder(dividend, divisor) {
    if (!Number.isFinite(dividend) || !Number.isFinite(divisor)) {
      return { ok: false, error: 'invalid_number', explanation: 'Em nhập số tự nhiên hợp lệ nhé.' };
    }
    if (dividend < 0 || divisor < 0) {
      return { ok: false, error: 'negative_out_of_scope', explanation: 'Trong Toán lớp 3, mình chỉ chia các số không âm em nhé.' };
    }
    const a = Math.trunc(dividend);
    const b = Math.trunc(divisor);
    if (b === 0) {
      return {
        ok: false,
        error: 'divide_by_zero',
        explanation: 'Không thể chia cho 0 được đâu em ạ! Trong Toán học, số chia luôn phải khác 0.'
      };
    }
    const quotient = Math.floor(a / b);
    const remainder = a % b;
    const formatted = remainder === 0 ? `${quotient}` : `${quotient} dư ${remainder}`;
    const explanation = remainder === 0
      ? `${formatViNumber(a)} : ${formatViNumber(b)} = ${formatViNumber(quotient)} (chia hết vì ${formatViNumber(quotient)} × ${formatViNumber(b)} = ${formatViNumber(a)}).`
      : `${formatViNumber(a)} : ${formatViNumber(b)} = ${formatViNumber(quotient)} dư ${formatViNumber(remainder)} (kiểm tra: ${formatViNumber(quotient)} × ${formatViNumber(b)} + ${formatViNumber(remainder)} = ${formatViNumber(a)}, số dư ${formatViNumber(remainder)} < ${formatViNumber(b)}).`;
    return {
      ok: true,
      dividend: a,
      divisor: b,
      quotient,
      remainder,
      formatted,
      expression: `${formatViNumber(a)} : ${formatViNumber(b)}`,
      explanation
    };
  }

  function calcPerimeterRect(length, width, unit = 'cm') {
    if (length <= 0 || width <= 0) {
      return { ok: false, error: 'invalid_dimension', explanation: 'Chiều dài và chiều rộng phải lớn hơn 0 em nhé.' };
    }
    const u = unit === 'm' ? 'm' : 'cm';
    const value = (length + width) * 2;
    return { ok: true, value, unit: u, formatted: `${formatViNumber(value)} ${u}`, explanation: `Chu vi hình chữ nhật = (${length} + ${width}) × 2 = ${value} ${u}.` };
  }

  function calcAreaRect(length, width, unit = 'cm') {
    if (length <= 0 || width <= 0) {
      return { ok: false, error: 'invalid_dimension', explanation: 'Chiều dài và chiều rộng phải lớn hơn 0 em nhé.' };
    }
    const u = unit === 'm' ? 'm²' : 'cm²';
    const value = length * width;
    return { ok: true, value, unit: u, formatted: `${formatViNumber(value)} ${u}`, explanation: `Diện tích hình chữ nhật = ${length} × ${width} = ${value} ${u}.` };
  }

  function calcPerimeterSquare(side, unit = 'cm') {
    if (side <= 0) {
      return { ok: false, error: 'invalid_dimension', explanation: 'Độ dài cạnh hình vuông phải lớn hơn 0 em nhé.' };
    }
    const u = unit === 'm' ? 'm' : 'cm';
    const value = side * 4;
    return { ok: true, value, unit: u, formatted: `${formatViNumber(value)} ${u}`, explanation: `Chu vi hình vuông = ${side} × 4 = ${value} ${u}.` };
  }

  function calcAreaSquare(side, unit = 'cm') {
    if (side <= 0) {
      return { ok: false, error: 'invalid_dimension', explanation: 'Độ dài cạnh hình vuông phải lớn hơn 0 em nhé.' };
    }
    const u = unit === 'm' ? 'm²' : 'cm²';
    const value = side * side;
    return { ok: true, value, unit: u, formatted: `${formatViNumber(value)} ${u}`, explanation: `Diện tích hình vuông = ${side} × ${side} = ${value} ${u}.` };
  }

  function calcMoneyChange(paid, cost) {
    if (paid < 0 || cost < 0) {
      return { ok: false, error: 'negative_out_of_scope', explanation: 'Số tiền phải lớn hơn hoặc bằng 0 em nhé.' };
    }
    if (paid < cost) {
      const short = cost - paid;
      return {
        ok: false,
        error: 'not_enough_money',
        shortage: short,
        explanation: `Đưa ${formatViNumber(paid)} đồng thì chưa đủ để trả ${formatViNumber(cost)} đồng (còn thiếu ${formatViNumber(short)} đồng).`
      };
    }
    const change = paid - cost;
    return {
      ok: true,
      paid,
      cost,
      change,
      unit: 'đồng',
      formatted: `${formatViNumber(change)} đồng`,
      explanation: `Tiền thừa = ${formatViNumber(paid)} − ${formatViNumber(cost)} = ${formatViNumber(change)} đồng.`
    };
  }

  function readClockTime(hour, minute) {
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { ok: false, error: 'invalid_time', explanation: 'Giờ từ 0 đến 23 và phút từ 0 đến 59 em nhé.' };
    }
    const paddedMin = String(minute).padStart(2, '0');
    const standard = `${hour} giờ ${minute === 0 ? 'đúng' : minute + ' phút'}`;
    let alt = '';
    if (minute > 30) {
      const nextHour = (hour + 1) % 24;
      alt = ` (còn gọi là ${nextHour} giờ kém ${60 - minute} phút)`;
    }
    return {
      ok: true,
      hour,
      minute,
      formatted: `${hour}:${paddedMin}`,
      spoken: `${standard}${alt}`,
      explanation: `Đồng hồ chỉ ${standard}${alt}.`
    };
  }

  function addMinutesToTime(hour, minute, deltaMinutes) {
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || !Number.isInteger(deltaMinutes) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { ok: false, error: 'invalid_time', explanation: 'Em nhập giờ, phút hợp lệ nhé.' };
    }
    const rawTotal = hour * 60 + minute + deltaMinutes;
    const dayOffset = Math.floor(rawTotal / 1440);
    const total = ((rawTotal % 1440) + 1440) % 1440;
    const h = Math.floor(total / 60);
    const m = total % 60;
    const res = readClockTime(h, m);
    const daySuffix = dayOffset === 1 ? ' hôm sau'
      : dayOffset > 1 ? ` (${dayOffset} ngày sau)`
      : dayOffset === -1 ? ' hôm trước'
      : dayOffset < -1 ? ` (${Math.abs(dayOffset)} ngày trước)`
      : '';
    return {
      ...res,
      dayOffset,
      formatted: `${res.formatted}${daySuffix}`,
      spoken: `${res.spoken}${daySuffix}`,
      explanation: `${hour} giờ ${String(minute).padStart(2, '0')} phút ${deltaMinutes >= 0 ? 'thêm' : 'lùi'} ${Math.abs(deltaMinutes)} phút là ${res.spoken}${daySuffix}.`
    };
  }

  // Safe recursive-descent arithmetic parser for Grade-3 expressions (no eval).
  function solveExpression(rawExpr) {
    if (typeof rawExpr !== 'string' || !rawExpr.trim() || rawExpr.length > 80) {
      return { ok: false, error: 'invalid_expression', explanation: 'Em nhập phép tính đơn giản nhé.' };
    }
    const cleaned = rawExpr
      .replace(/\s+/g, '')
      .replace(/[×xX*]/g, '*')
      .replace(/[:/÷]/g, '/')
      .replace(/[−–]/g, '-');
    if (!/^[0-9+\-*/()]+$/.test(cleaned)) {
      return { ok: false, error: 'invalid_expression', explanation: 'Phép tính có ký hiệu chưa phù hợp với Toán lớp 3.' };
    }
    // Block unary negative numbers as outside Grade-3 scope.
    if (/^-/.test(cleaned) || /[+\-*/(]-/.test(cleaned)) {
      return { ok: false, error: 'negative_out_of_scope', explanation: 'Trong Toán lớp 3 mình chưa học số âm em nhé.' };
    }

    // Fast path: single division "a / b" preserves remainder explicitly.
    const singleDiv = cleaned.match(/^(\d+)\/(\d+)$/);
    if (singleDiv) {
      return divideWithRemainder(Number(singleDiv[1]), Number(singleDiv[2]));
    }

    const tokens = cleaned.match(/\d+|[+\-*/()]/g);
    if (!tokens || tokens.join('') !== cleaned) {
      return { ok: false, error: 'invalid_expression', explanation: 'Phép tính chưa đúng dạng.' };
    }

    let pos = 0;
    let error = null;

    function parseFactor() {
      const tok = tokens[pos];
      if (!tok) { error = 'invalid_expression'; return NaN; }
      if (tok === '(') {
        pos++;
        const val = parseAddSub();
        if (tokens[pos] !== ')') { error = 'invalid_expression'; return NaN; }
        pos++;
        return val;
      }
      if (/^\d+$/.test(tok)) {
        pos++;
        return Number(tok);
      }
      error = 'invalid_expression';
      return NaN;
    }

    function parseMulDiv() {
      let left = parseFactor();
      while (!error && (tokens[pos] === '*' || tokens[pos] === '/')) {
        const op = tokens[pos++];
        const right = parseFactor();
        if (error) return NaN;
        if (op === '*') {
          left = left * right;
        } else {
          if (right === 0) { error = 'divide_by_zero'; return NaN; }
          if (left % right !== 0) { error = 'non_exact_division_in_expr'; return NaN; }
          left = left / right;
        }
      }
      return left;
    }

    function parseAddSub() {
      let left = parseMulDiv();
      while (!error && (tokens[pos] === '+' || tokens[pos] === '-')) {
        const op = tokens[pos++];
        const right = parseMulDiv();
        if (error) return NaN;
        if (op === '+') {
          left = left + right;
        } else {
          if (left < right) { error = 'negative_out_of_scope'; return NaN; }
          left = left - right;
        }
      }
      return left;
    }

    const value = parseAddSub();
    if (error === 'divide_by_zero') {
      return { ok: false, error, explanation: 'Không thể chia cho 0 được đâu em ạ! Trong Toán học, số chia luôn phải khác 0.' };
    }
    if (error === 'negative_out_of_scope') {
      return { ok: false, error, explanation: 'Kết quả phép trừ này nhỏ hơn 0, ngoài phạm vi Toán lớp 3 em nhé.' };
    }
    if (error === 'non_exact_division_in_expr') {
      return { ok: false, error, explanation: 'Biểu thức có phép chia không hết. Em thử tách riêng phép chia để thầy tính thương và số dư nhé.' };
    }
    if (error || pos !== tokens.length || !Number.isFinite(value)) {
      return { ok: false, error: 'invalid_expression', explanation: 'Em kiểm tra lại phép tính nhé.' };
    }
    return {
      ok: true,
      value,
      formatted: formatViNumber(value),
      explanation: `${rawExpr.trim()} = ${formatViNumber(value)}.`
    };
  }

  function buildNumericChoices(rng, answer, step = 1, min = 0) {
    const choices = new Set([answer]);
    const offsets = shuffleWithRng(rng, [-3, -2, -1, 1, 2, 3, 5, 10]);
    for (const off of offsets) {
      if (choices.size >= 3) break;
      const cand = answer + off * step;
      if (cand >= min && cand !== answer) choices.add(cand);
    }
    while (choices.size < 3) choices.add(answer + choices.size * step);
    return shuffleWithRng(rng, Array.from(choices)).map(v => String(v));
  }

  const MODE_NAMES = Object.freeze(['basic', 'advanced', 'gifted']);

  function normalizeMode(mode) {
    return MODE_NAMES.includes(mode) ? mode : 'basic';
  }

  function hintsForType(type) {
    const hints = {
      div_rem: ['Xác định số bị chia và số chia.', 'Tìm thương gần đúng rồi nhân ngược để kiểm tra.', 'Số dư phải nhỏ hơn số chia.'],
      div_zero_guard: ['Kiểm tra số chia trước khi tính.', 'Phép chia chỉ thực hiện khi số chia khác 0.', 'Nêu kết luận bằng lời, không tự đặt thương.'],
      round_10: ['Xác định hàng cần làm tròn.', 'Nhìn chữ số ngay bên phải hàng đó.', 'Chữ số từ 5 trở lên thì làm tròn lên.'],
      round_100: ['Xác định hàng cần làm tròn.', 'Nhìn chữ số ngay bên phải hàng đó.', 'Chữ số từ 5 trở lên thì làm tròn lên.'],
      round_1000: ['Xác định hàng cần làm tròn.', 'Nhìn chữ số ngay bên phải hàng đó.', 'Chữ số từ 5 trở lên thì làm tròn lên.'],
      round_10000: ['Xác định hàng cần làm tròn.', 'Nhìn chữ số ngay bên phải hàng đó.', 'Chữ số từ 5 trở lên thì làm tròn lên.'],
      rect_perimeter: ['Chu vi là độ dài đường bao quanh hình.', 'Dùng hai cạnh dài và hai cạnh rộng.', 'Kiểm tra đơn vị là đơn vị độ dài.'],
      rect_area: ['Diện tích là phần mặt phẳng bên trong hình.', 'Dùng số đo dài nhân số đo rộng.', 'Kiểm tra đơn vị diện tích có số mũ hai.'],
      square_perimeter: ['Hình vuông có bốn cạnh bằng nhau.', 'Cộng bốn cạnh hoặc nhân cạnh với bốn.', 'Kiểm tra đơn vị là đơn vị độ dài.'],
      square_area: ['Hình vuông có hai cạnh vuông góc làm thành một ô.', 'Nhân cạnh với chính cạnh đó.', 'Kiểm tra đơn vị diện tích có số mũ hai.'],
      money_change: ['Tính tổng tiền mua trước.', 'So sánh số tiền đưa với giá phải trả.', 'Tiền thừa bằng tiền đưa trừ tiền mua.'],
      time_elapsed: ['Tách phần giờ và phần phút.', 'Cộng phút trước rồi đổi đủ sáu mươi phút thành một giờ.', 'Viết lại mốc giờ sau khi đổi.'],
      clock_read: ['Xác định số giờ và số phút trên mặt đồng hồ.', 'Nếu phút lớn hơn ba mươi, có thể nói giờ kém.', 'Số phút còn thiếu đến một giờ là sáu mươi trừ số phút đã có.'],
      prob_event: ['Đọc kỹ tất cả vật hoặc khả năng trong tình huống.', 'Hỏi sự kiện xảy ra mọi lần, không lần nào hay chỉ một số lần.', 'Đối chiếu tình huống với ba loại sự kiện đã học.']
    };
    return Object.freeze((hints[type] || [
      'Đọc chậm đề bài và gạch chân dữ kiện quan trọng.',
      'Xác định phép tính hoặc quy tắc cần dùng.',
      'Tự kiểm tra kết quả bằng phép tính ngược hoặc ước lượng.'
    ]).slice());
  }

  function makeGiftedQuestion(lessonNumber, rng, idx) {
    const base = { id: `q-b${lessonNumber}-g${idx + 1}`, lessonNumber, type: 'gifted_reasoning', unit: '' };
    const family = idx % 3;
    if (family === 0) {
      const start = randInt(rng, 2, 9);
      const step = randInt(rng, 2, 7);
      const second = start + step;
      const third = second + step;
      const answer = third + step;
      return {
        ...base,
        subtype: 'pattern',
        prompt: `Dãy số ${start}, ${second}, ${third}, ... Số tiếp theo là?`,
        answer,
        answerDisplay: String(answer),
        choices: buildNumericChoices(rng, answer, step, 0),
        explanation: `Mỗi số tăng ${step}: ${third} + ${step} = ${answer}.`
      };
    }
    if (family === 1) {
      const width = randInt(rng, 3, 8);
      const length = randInt(rng, width + 2, width + 8);
      const perimeter = (length + width) * 2;
      const answer = width;
      return {
        ...base,
        subtype: 'reverse_geometry',
        unit: 'cm',
        prompt: `Hình chữ nhật có chu vi ${perimeter} cm và chiều dài ${length} cm. Chiều rộng là?`,
        answer,
        answerDisplay: `${answer} cm`,
        choices: buildNumericChoices(rng, answer, 1, 1).map(v => `${v} cm`),
        explanation: `Nửa chu vi là ${perimeter} : 2. Lấy nửa chu vi trừ chiều dài để tìm chiều rộng, được ${answer} cm.`
      };
    }
    const tens = randInt(rng, 2, 8);
    const ones = randInt(rng, 1, 9);
    const answer = tens * 10 + ones;
    return {
      ...base,
      subtype: 'place_reasoning',
      prompt: `Tìm số có hai chữ số, hàng chục là ${tens}, hàng đơn vị là ${ones}.`,
      answer,
      answerDisplay: String(answer),
      choices: buildNumericChoices(rng, answer, 1, 10),
      explanation: `Số cần tìm là ${tens} chục và ${ones} đơn vị, tức ${answer}.`
    };
  }

  function decorateQuestion(question, mode) {
    const normalized = normalizeMode(mode);
    return {
      ...question,
      mode: normalized,
      difficulty: normalized === 'basic' ? 1 : normalized === 'advanced' ? 2 : 3,
      attemptLimit: 2,
      requireTypedAfterMiss: true,
      hints: hintsForType(question.type)
    };
  }

  function makeQuestion(type, lessonNumber, rng, idx) {
    const id = `q-b${lessonNumber}-${idx + 1}`;
    const base = { id, lessonNumber, type, unit: '' };

    if (type === 'mul_table_3') {
      const b = randInt(rng, 1, 10);
      const ans = 3 * b;
      return { ...base, prompt: `3 × ${b} = ?`, answer: ans, answerDisplay: String(ans), choices: buildNumericChoices(rng, ans, 3, 3), explanation: `3 × ${b} = ${ans} (cộng ${b} lần số 3).` };
    }
    if (type === 'div_table_3') {
      const b = randInt(rng, 1, 10);
      const a = 3 * b;
      return { ...base, prompt: `${a} : 3 = ?`, answer: b, answerDisplay: String(b), choices: buildNumericChoices(rng, b, 1, 1), explanation: `${a} : 3 = ${b} vì 3 × ${b} = ${a}.` };
    }
    const tableMatch = type.match(/^(mul|div)_table_(\d)$/);
    if (tableMatch) {
      const op = tableMatch[1];
      const n = Number(tableMatch[2]);
      const b = randInt(rng, 1, 10);
      if (op === 'mul') {
        const ans = n * b;
        return { ...base, prompt: `${n} × ${b} = ?`, answer: ans, answerDisplay: String(ans), choices: buildNumericChoices(rng, ans, n, n), explanation: `${n} × ${b} = ${ans}.` };
      }
      const a = n * b;
      return { ...base, prompt: `${a} : ${n} = ?`, answer: b, answerDisplay: String(b), choices: buildNumericChoices(rng, b, 1, 1), explanation: `${a} : ${n} = ${b} vì ${n} × ${b} = ${a}.` };
    }
    if (type === 'mul_table_2_5' || type === 'div_table_2_5' || type === 'mul_table_any' || type === 'div_table_any') {
      const pool = type.endsWith('2_5') ? [2, 5] : [6, 7, 8, 9];
      const n = pick(rng, pool);
      const b = randInt(rng, 1, 10);
      if (type.startsWith('mul')) {
        const ans = n * b;
        return { ...base, prompt: `${n} × ${b} = ?`, answer: ans, answerDisplay: String(ans), choices: buildNumericChoices(rng, ans, n, n), explanation: `${n} × ${b} = ${ans}.` };
      }
      const a = n * b;
      return { ...base, prompt: `${a} : ${n} = ?`, answer: b, answerDisplay: String(b), choices: buildNumericChoices(rng, b, 1, 1), explanation: `${a} : ${n} = ${b} vì ${n} × ${b} = ${a}.` };
    }
    if (type === 'compare_1000' || type === 'compare_10000' || type === 'compare_100000') {
      const max = type === 'compare_1000' ? 999 : type === 'compare_10000' ? 9999 : 99999;
      const min = type === 'compare_1000' ? 100 : type === 'compare_10000' ? 1000 : 10000;
      const a = randInt(rng, min, max);
      const b = randInt(rng, min, max);
      const sym = a > b ? '>' : a < b ? '<' : '=';
      return { ...base, prompt: `Điền dấu (>, <, =): ${formatViNumber(a)} ... ${formatViNumber(b)}`, answer: sym, answerDisplay: sym, choices: ['<', '=', '>'], explanation: `So sánh từ hàng lớn nhất sang phải: ${formatViNumber(a)} ${sym} ${formatViNumber(b)}.` };
    }
    if (type === 'place_value' || type === 'place_value_4d' || type === 'place_value_5d') {
      const a = type === 'place_value' ? randInt(rng, 120, 987) : type === 'place_value_4d' ? randInt(rng, 1234, 9876) : randInt(rng, 12345, 98765);
      const s = String(a);
      const d = Number(s[1]);
      const label = type === 'place_value' ? 'hàng chục' : type === 'place_value_4d' ? 'hàng trăm' : 'hàng nghìn';
      return { ...base, prompt: `Chữ số ${label} của số ${formatViNumber(a)} là?`, answer: d, answerDisplay: String(d), choices: buildNumericChoices(rng, d, 1, 0).slice(0, 3), explanation: `Số ${formatViNumber(a)} có chữ số ${label} là ${d}.` };
    }
    if (type === 'add_1000' || type === 'add_10000' || type === 'add_100000') {
      const max = type === 'add_1000' ? 490 : type === 'add_10000' ? 4900 : 49000;
      const min = type === 'add_1000' ? 110 : type === 'add_10000' ? 1100 : 11000;
      const a = randInt(rng, min, max);
      const b = randInt(rng, min, max);
      const ans = a + b;
      return { ...base, prompt: `${formatViNumber(a)} + ${formatViNumber(b)} = ?`, answer: ans, answerDisplay: formatViNumber(ans), choices: buildNumericChoices(rng, ans, Math.max(10, Math.floor(min / 10)), 0).map(v => formatViNumber(Number(v))), explanation: `${formatViNumber(a)} + ${formatViNumber(b)} = ${formatViNumber(ans)}.` };
    }
    if (type === 'sub_1000' || type === 'sub_10000' || type === 'sub_100000') {
      const max = type === 'sub_1000' ? 980 : type === 'sub_10000' ? 9800 : 98000;
      const min = type === 'sub_1000' ? 150 : type === 'sub_10000' ? 1500 : 15000;
      const b = randInt(rng, min, Math.floor(max / 2));
      const a = randInt(rng, b + 50, max);
      const ans = a - b;
      return { ...base, prompt: `${formatViNumber(a)} − ${formatViNumber(b)} = ?`, answer: ans, answerDisplay: formatViNumber(ans), choices: buildNumericChoices(rng, ans, Math.max(10, Math.floor(min / 10)), 0).map(v => formatViNumber(Number(v))), explanation: `${formatViNumber(a)} − ${formatViNumber(b)} = ${formatViNumber(ans)}.` };
    }
    if (type === 'find_unknown_addsub') {
      const b = randInt(rng, 12, 45);
      const x = randInt(rng, 10, 48);
      const sum = x + b;
      if (idx % 3 !== 0) {
        const missingFirst = idx % 3 === 1;
        const answer = missingFirst ? sum : x;
        const expr = missingFirst ? `x − ${b} = ${x}` : `${sum} − x = ${b}`;
        const proof = missingFirst ? `${x} + ${b}` : `${sum} − ${b}`;
        return { ...base, prompt: `Tìm x biết: ${expr}`, answer, answerDisplay: String(answer),
          choices: buildNumericChoices(rng, answer, 2, 1), explanation: `x = ${proof} = ${answer}.` };
      }
      return { ...base, prompt: `Tìm x biết: x + ${b} = ${sum}`, answer: x, answerDisplay: String(x), choices: buildNumericChoices(rng, x, 2, 1), explanation: `x = ${sum} − ${b} = ${x}.` };
    }
    if (type === 'find_unknown_muldiv') {
      const d = randInt(rng, 3, 9);
      const q = randInt(rng, 2, 9);
      const a = d * q;
      return { ...base, prompt: `Tìm x biết: ${a} : x = ${d}`, answer: q, answerDisplay: String(q), choices: buildNumericChoices(rng, q, 1, 1), explanation: `x = ${a} : ${d} = ${q}.` };
    }
    if (type === 'fraction_of_number') {
      const d = randInt(rng, 2, 8);
      const q = randInt(rng, 2, 12);
      const n = d * q;
      return { ...base, prompt: `Tìm 1/${d} của ${n}?`, answer: q, answerDisplay: String(q), choices: buildNumericChoices(rng, q, 1, 1), explanation: `1/${d} của ${n} là ${n} : ${d} = ${q}.` };
    }
    if (type === 'midpoint') {
      const half = randInt(rng, 3, 18);
      return { ...base, unit: 'cm', prompt: `M là trung điểm của đoạn AB dài ${half * 2} cm. Đoạn AM dài mấy cm?`, answer: half, answerDisplay: `${half} cm`, choices: buildNumericChoices(rng, half, 1, 1).map(v => `${v} cm`), explanation: `AM = ${half * 2} : 2 = ${half} cm.` };
    }
    if (type === 'circle_radius_diameter') {
      const r = randInt(rng, 3, 15);
      return { ...base, unit: 'cm', prompt: `Hình tròn có bán kính ${r} cm. Đường kính dài mấy cm?`, answer: r * 2, answerDisplay: `${r * 2} cm`, choices: buildNumericChoices(rng, r * 2, 2, 2).map(v => `${v} cm`), explanation: `Đường kính = 2 × ${r} = ${r * 2} cm.` };
    }
    if (type === 'geometry_count') {
      const items = [
        { p: 'Hình chữ nhật có mấy góc vuông?', a: 4, e: 'Hình chữ nhật có 4 góc vuông.' },
        { p: 'Hình tam giác có mấy cạnh?', a: 3, e: 'Hình tam giác có 3 cạnh và 3 đỉnh.' },
        { p: 'Hình tứ giác có mấy cạnh?', a: 4, e: 'Hình tứ giác có 4 cạnh và 4 đỉnh.' },
        { p: 'Hình vuông có mấy góc vuông?', a: 4, e: 'Hình vuông có 4 góc vuông.' },
        { p: 'Hình chữ nhật có mấy đỉnh?', a: 4, e: 'Hình chữ nhật có 4 đỉnh.' },
        { p: 'Hình tam giác có mấy đỉnh?', a: 3, e: 'Hình tam giác có 3 đỉnh.' },
        { p: 'Hình tứ giác có mấy đỉnh?', a: 4, e: 'Hình tứ giác có 4 đỉnh.' },
        { p: 'Hình vuông có mấy cạnh?', a: 4, e: 'Hình vuông có 4 cạnh.' }
      ];
      const item = pick(rng, lessonNumber === 7 ? items.filter(i => !i.p.includes('góc')) : items);
      return { ...base, prompt: item.p, answer: item.a, answerDisplay: String(item.a), choices: ['3', '4', '5'], explanation: item.e };
    }
    if (type === 'solid_count') {
      const items = [
        { p: 'Khối lập phương có mấy mặt?', a: 6, e: 'Khối lập phương có 6 mặt hình vuông bằng nhau.' },
        { p: 'Khối hộp chữ nhật có mấy đỉnh?', a: 8, e: 'Khối hộp chữ nhật có 8 đỉnh.' },
        { p: 'Khối lập phương có mấy cạnh?', a: 12, e: 'Khối lập phương có 12 cạnh bằng nhau.' },
        { p: 'Khối hộp chữ nhật có mấy mặt?', a: 6, e: 'Khối hộp chữ nhật có 6 mặt.' },
        { p: 'Khối hộp chữ nhật có mấy cạnh?', a: 12, e: 'Khối hộp chữ nhật có 12 cạnh.' },
        { p: 'Khối lập phương có mấy đỉnh?', a: 8, e: 'Khối lập phương có 8 đỉnh.' },
        { p: 'Hai khối lập phương rời nhau có tổng cộng mấy mặt?', a: 12, e: 'Mỗi khối có 6 mặt. Hai khối có 12 mặt.' }
      ];
      const item = pick(rng, items);
      const choices = ['6', '8', '12'];
      return { ...base, prompt: item.p, answer: item.a, answerDisplay: String(item.a), choices, explanation: item.e };
    }
    if (type === 'mul_2d_1d' || type === 'mul_3d_1d' || type === 'mul_4d_1d' || type === 'mul_5d_1d') {
      const [min, max] = type === 'mul_2d_1d' ? [12, 25] : type === 'mul_3d_1d' ? [105, 250] : type === 'mul_4d_1d' ? [1020, 2400] : [10200, 24000];
      const a = randInt(rng, min, max);
      const b = randInt(rng, 2, 4);
      const ans = a * b;
      return { ...base, prompt: `${formatViNumber(a)} × ${b} = ?`, answer: ans, answerDisplay: formatViNumber(ans), choices: buildNumericChoices(rng, ans, Math.max(2, Math.floor(min / 10)), 1).map(v => formatViNumber(Number(v))), explanation: `${formatViNumber(a)} × ${b} = ${formatViNumber(ans)}.` };
    }
    if (type === 'div_2d_1d' || type === 'div_3d_1d' || type === 'div_4d_1d' || type === 'div_5d_1d') {
      const [min, max] = type === 'div_2d_1d' ? [12, 24] : type === 'div_3d_1d' ? [102, 240] : type === 'div_4d_1d' ? [1012, 2300] : [10120, 23000];
      const b = randInt(rng, 2, 4);
      const q = randInt(rng, min, max);
      const a = q * b;
      return { ...base, prompt: `${formatViNumber(a)} : ${b} = ?`, answer: q, answerDisplay: formatViNumber(q), choices: buildNumericChoices(rng, q, Math.max(1, Math.floor(min / 10)), 1).map(v => formatViNumber(Number(v))), explanation: `${formatViNumber(a)} : ${b} = ${formatViNumber(q)}.` };
    }
    if (type === 'div_rem') {
      const b = randInt(rng, 3, 9);
      const r = randInt(rng, 1, b - 1);
      const digits = lessonNumber === 57 ? 4 : [71, 78].includes(lessonNumber) ? 5 : 2;
      const q = randInt(rng, Math.ceil((10 ** (digits - 1) - r) / b), Math.floor((10 ** digits - 1 - r) / b));
      const a = q * b + r;
      const ans = `${q} dư ${r}`;
      const wrong1 = `${q} dư ${r + 1 < b ? r + 1 : r - 1 || 1}`;
      const wrong2 = `${q + 1} dư ${r}`;
      return { ...base, prompt: `Tính phép chia có dư: ${a} : ${b} = ?`, answer: ans, answerDisplay: ans, choices: shuffleWithRng(rng, [ans, wrong1, wrong2]), explanation: divideWithRemainder(a, b).explanation };
    }
    if (type === 'div_zero_guard') {
      const a = randInt(rng, 5, 45);
      return { ...base, prompt: `Có thực hiện được phép chia ${a} : 0 không?`, answer: 'Không chia được', answerDisplay: 'Không chia được', choices: ['Không chia được', String(a), '0'], explanation: 'Không thể chia cho 0 được đâu em ạ! Trong Toán học, số chia luôn phải khác 0.' };
    }
    if (type === 'scale_up') {
      const a = randInt(rng, 4, 15);
      const k = randInt(rng, 2, 6);
      const ans = a * k;
      return { ...base, prompt: `Gấp ${a} lên ${k} lần được mấy?`, answer: ans, answerDisplay: String(ans), choices: buildNumericChoices(rng, ans, a, 1), explanation: `${a} × ${k} = ${ans}.` };
    }
    if (type === 'scale_down') {
      const k = randInt(rng, 2, 6);
      const ans = randInt(rng, 3, 15);
      const a = ans * k;
      return { ...base, prompt: `Giảm ${a} đi ${k} lần được mấy?`, answer: ans, answerDisplay: String(ans), choices: buildNumericChoices(rng, ans, 1, 1), explanation: `${a} : ${k} = ${ans}.` };
    }
    if (type === 'ratio_times') {
      const small = randInt(rng, 3, 9);
      const k = randInt(rng, 2, 7);
      const big = small * k;
      return { ...base, prompt: `${big} gấp mấy lần ${small}?`, answer: k, answerDisplay: `${k} lần`, choices: buildNumericChoices(rng, k, 1, 1).map(v => `${v} lần`), explanation: `${big} : ${small} = ${k} lần.` };
    }
    if (type === 'two_step_word') {
      const a = randInt(rng, 10, 25);
      const diff = randInt(rng, 3, 8);
      const b = a - diff;
      const ans = a + b;
      return { ...base, prompt: `Ngăn trên có ${a} quyển sách, ngăn dưới ít hơn ${diff} quyển. Cả hai ngăn có mấy quyển?`, answer: ans, answerDisplay: String(ans), choices: buildNumericChoices(rng, ans, 2, 1), explanation: `Ngăn dưới có ${a} − ${diff} = ${b} quyển. Cả hai ngăn có ${a} + ${b} = ${ans} quyển.` };
    }
    if (type === 'unit_length_basic') {
      const m = randInt(rng, 1, 8);
      const cm = randInt(rng, 1, 99);
      const answer = m * 100 + cm;
      return { ...base, unit: 'cm', prompt: `Đổi ${m} m ${cm} cm = ? cm`, answer, answerDisplay: `${answer} cm`,
        choices: buildNumericChoices(rng, answer, 5, 1).map(v => `${v} cm`), explanation: `${m} × 100 + ${cm} = ${answer} cm.` };
    }
    if (type === 'unit_mm') {
      const cm = randInt(rng, 2, 9);
      const mm = randInt(rng, 1, 8);
      const ans = cm * 10 + mm;
      return { ...base, unit: 'mm', prompt: `Đổi ${cm} cm ${mm} mm = ? mm`, answer: ans, answerDisplay: `${ans} mm`, choices: buildNumericChoices(rng, ans, 5, 1).map(v => `${v} mm`), explanation: `${cm} cm = ${cm * 10} mm; ${cm * 10} + ${mm} = ${ans} mm.` };
    }
    if (type === 'unit_gram' || type === 'unit_ml') {
      const [big, unit] = type === 'unit_gram' ? ['kg', 'g'] : ['l', 'ml'];
      const part = randInt(rng, 1, 95) * 10;
      const answer = 1000 - part;
      return { ...base, unit, prompt: `1 ${big} bớt ${part} ${unit} còn bao nhiêu ${unit}?`, answer, answerDisplay: `${answer} ${unit}`,
        choices: shuffleWithRng(rng, [answer, answer + 10, answer - 10]).map(v => `${v} ${unit}`),
        explanation: `1 ${big} = 1 000 ${unit}. 1 000 − ${part} = ${answer} ${unit}.` };
    }
    if (type === 'unit_temp') {
      const morning = randInt(rng, 18, 28);
      const delta = randInt(rng, 3, 9);
      const ans = morning + delta;
      return { ...base, unit: '°C', prompt: `Sáng ${morning} °C, trưa tăng thêm ${delta} °C. Trưa bao nhiêu °C?`, answer: ans, answerDisplay: `${ans} °C`, choices: buildNumericChoices(rng, ans, 2, 1).map(v => `${v} °C`), explanation: `${morning} + ${delta} = ${ans} °C.` };
    }
    if (type === 'expr_basic') {
      const a = randInt(rng, 2, 5);
      const b = randInt(rng, 2, 10);
      const c = randInt(rng, 1, 12);
      const answer = a * b + c;
      return { ...base, prompt: `Tính ${a} × ${b} rồi cộng thêm ${c}.`, answer, answerDisplay: String(answer),
        choices: buildNumericChoices(rng, answer), explanation: `${a} × ${b} = ${a * b}. Thêm ${c} được ${answer}.` };
    }
    if (type === 'expr_order') {
      const a = randInt(rng, 10, 30);
      const b = randInt(rng, 2, 7);
      const c = randInt(rng, 2, 6);
      if (idx % 2) {
        const answer = (a + b) * c;
        return { ...base, prompt: `Tính giá trị biểu thức: (${a} + ${b}) × ${c} = ?`, answer,
          answerDisplay: String(answer), choices: buildNumericChoices(rng, answer, 3, 1),
          explanation: `Tính trong ngoặc trước: ${a} + ${b} = ${a + b}. Nhân với ${c} được ${answer}.` };
      }
      const ans = a + b * c;
      return { ...base, prompt: `Tính giá trị biểu thức: ${a} + ${b} × ${c} = ?`, answer: ans, answerDisplay: String(ans), choices: buildNumericChoices(rng, ans, 3, 1), explanation: `Nhân trước: ${b} × ${c} = ${b * c}; cộng sau: ${a} + ${b * c} = ${ans}.` };
    }
    if (type === 'roman_to_arabic') {
      const n = randInt(rng, 1, 20);
      const r = toRoman(n);
      return { ...base, prompt: `Chữ số La Mã ${r} là số nào?`, answer: n, answerDisplay: String(n), choices: buildNumericChoices(rng, n, 1, 1), explanation: `${r} = ${n}.` };
    }
    if (type === 'arabic_to_roman') {
      const n = randInt(rng, 1, 20);
      const r = toRoman(n);
      const wrong1 = toRoman(n < 20 ? n + 1 : 18);
      const wrong2 = toRoman(n > 1 ? n - 1 : 3);
      return { ...base, prompt: `Số ${n} viết bằng chữ số La Mã là?`, answer: r, answerDisplay: r, choices: shuffleWithRng(rng, [r, wrong1, wrong2]), explanation: `Số ${n} viết bằng chữ số La Mã là ${r}.` };
    }
    if (type === 'round_10' || type === 'round_100' || type === 'round_1000' || type === 'round_10000') {
      const place = type === 'round_10' ? 10 : type === 'round_100' ? 100 : type === 'round_1000' ? 1000 : 10000;
      const baseNum = randInt(rng, 1, 8) * place;
      // Include exact boundary 5 frequently so the rule is reinforced.
      const offset = idx % 2 === 0 ? place / 2 : randInt(rng, 1, place - 1);
      const n = baseNum + offset;
      const res = roundNumber(n, place);
      const label = place === 10 ? 'hàng chục' : place === 100 ? 'hàng trăm' : place === 1000 ? 'hàng nghìn' : 'hàng chục nghìn';
      return { ...base, prompt: `Làm tròn số ${formatViNumber(n)} đến ${label}?`, answer: res.value, answerDisplay: formatViNumber(res.value), choices: shuffleWithRng(rng, [baseNum, baseNum + place, baseNum + 2 * place]).map(v => formatViNumber(v)), explanation: res.explanation };
    }
    if (type === 'rect_perimeter') {
      const l = randInt(rng, 6, 15);
      const w = randInt(rng, 3, l - 1);
      const res = calcPerimeterRect(l, w);
      return { ...base, unit: 'cm', prompt: `Chu vi hình chữ nhật dài ${l} cm, rộng ${w} cm là?`, answer: res.value, answerDisplay: res.formatted, choices: buildNumericChoices(rng, res.value, 2, 4).map(v => `${v} cm`), explanation: res.explanation };
    }
    if (type === 'rect_area') {
      const l = randInt(rng, 5, 12);
      const w = randInt(rng, 3, l - 1);
      const res = calcAreaRect(l, w);
      return { ...base, unit: 'cm²', prompt: `Diện tích hình chữ nhật dài ${l} cm, rộng ${w} cm là?`, answer: res.value, answerDisplay: res.formatted, choices: buildNumericChoices(rng, res.value, w, 1).map(v => `${v} cm²`), explanation: res.explanation };
    }
    if (type === 'square_perimeter') {
      const s = randInt(rng, 3, 12);
      const res = calcPerimeterSquare(s);
      return { ...base, unit: 'cm', prompt: `Chu vi hình vuông cạnh ${s} cm là?`, answer: res.value, answerDisplay: res.formatted, choices: buildNumericChoices(rng, res.value, 4, 4).map(v => `${v} cm`), explanation: res.explanation };
    }
    if (type === 'square_area') {
      const s = randInt(rng, 2, 10);
      const res = calcAreaSquare(s);
      return { ...base, unit: 'cm²', prompt: `Diện tích hình vuông cạnh ${s} cm là?`, answer: res.value, answerDisplay: res.formatted, choices: buildNumericChoices(rng, res.value, s, 1).map(v => `${v} cm²`), explanation: res.explanation };
    }
    if (type === 'money_change') {
      const paid = pick(rng, [10000, 20000, 50000]);
      const cost = randInt(rng, 2, Math.floor(paid / 1000) - 1) * 1000;
      const res = calcMoneyChange(paid, cost);
      return { ...base, unit: 'đồng', prompt: `Mua hàng hết ${formatViNumber(cost)} đồng, đưa ${formatViNumber(paid)} đồng. Tiền thừa là?`, answer: res.change, answerDisplay: res.formatted, choices: buildNumericChoices(rng, res.change, 1000, 0).map(v => `${formatViNumber(Number(v))} đồng`), explanation: res.explanation };
    }
    if (type === 'money_sum') {
      const a = randInt(rng, 2, 9) * 1000;
      const b = randInt(rng, 2, 9) * 1000;
      const ans = a + b;
      return { ...base, unit: 'đồng', prompt: `Mua bút ${formatViNumber(a)} đồng và vở ${formatViNumber(b)} đồng. Tổng cộng hết?`, answer: ans, answerDisplay: `${formatViNumber(ans)} đồng`, choices: buildNumericChoices(rng, ans, 1000, 1000).map(v => `${formatViNumber(Number(v))} đồng`), explanation: `${formatViNumber(a)} + ${formatViNumber(b)} = ${formatViNumber(ans)} đồng.` };
    }
    if (type === 'clock_read') {
      const h = randInt(rng, 1, 11);
      const m = randInt(rng, 31, 59);
      const ans = `${h + 1} giờ kém ${60 - m} phút`;
      const wrong1 = `${h} giờ kém ${60 - m} phút`;
      const wrong2 = `${h + 1} giờ ${60 - m} phút`;
      return { ...base, prompt: `${h} giờ ${m} phút còn gọi là?`, answer: ans, answerDisplay: ans, choices: shuffleWithRng(rng, [ans, wrong1, wrong2]), explanation: readClockTime(h, m).explanation };
    }
    if (type === 'time_elapsed') {
      const h = randInt(rng, 7, 15);
      const m = pick(rng, [20, 30, 40, 45]);
      const delta = pick(rng, [25, 30, 35, 40]);
      const res = addMinutesToTime(h, m, delta);
      const wrong1 = addMinutesToTime(h, m, delta + 10).formatted;
      const wrong2 = addMinutesToTime(h, m, delta - 10).formatted;
      return { ...base, prompt: `Bắt đầu lúc ${h}:${String(m).padStart(2, '0')}, sau ${delta} phút là mấy giờ?`, answer: res.formatted, answerDisplay: res.formatted, choices: shuffleWithRng(rng, [res.formatted, wrong1, wrong2]), explanation: res.explanation };
    }
    if (type === 'calendar_days') {
      const months = [
        { m: 1, d: 31 }, { m: 4, d: 30 }, { m: 6, d: 30 }, { m: 7, d: 31 }, { m: 9, d: 30 }, { m: 10, d: 31 }, { m: 11, d: 30 }, { m: 12, d: 31 }
      ];
      const item = pick(rng, months);
      return { ...base, prompt: `Tháng ${item.m} có bao nhiêu ngày?`, answer: item.d, answerDisplay: `${item.d} ngày`, choices: ['28 ngày', '30 ngày', '31 ngày'], explanation: `Tháng ${item.m} có ${item.d} ngày.` };
    }
    if (type === 'stats_table') {
      const a = randInt(rng, 4, 12);
      const b = randInt(rng, 4, 12);
      const c = randInt(rng, 4, 12);
      const ans = a + b + c;
      return { ...base, prompt: `Số sao: An ${a}, Bình ${b}, Chi ${c}. Cả ba bạn được mấy sao?`, answer: ans, answerDisplay: String(ans), choices: buildNumericChoices(rng, ans, 1, 3), explanation: `${a} + ${b} + ${c} = ${ans} sao.` };
    }
    if (type === 'prob_event') {
      const items = [
        { p: 'Hộp chỉ có bi xanh. Rút được bi đỏ là sự kiện gì?', a: 'Không thể', e: 'Trong hộp không có bi đỏ nên không thể rút được bi đỏ.' },
        { p: 'Hộp chỉ có bi vàng. Rút được bi vàng là sự kiện gì?', a: 'Chắc chắn', e: 'Trong hộp chỉ toàn bi vàng nên chắc chắn rút được bi vàng.' },
        { p: 'Tung 1 đồng xu. Xuất hiện mặt ngửa là sự kiện gì?', a: 'Có thể', e: 'Đồng xu có cả mặt sấp và mặt ngửa nên có thể ra mặt ngửa.' },
        { p: 'Túi có bi đỏ và bi xanh. Rút được bi đỏ là sự kiện gì?', a: 'Có thể', e: 'Túi có bi đỏ nên có thể rút được bi đỏ, nhưng không phải lần nào cũng rút được.' },
        { p: 'Hộp chỉ có thẻ số chẵn. Lấy được thẻ số chẵn là sự kiện gì?', a: 'Chắc chắn', e: 'Mọi thẻ trong hộp đều mang số chẵn.' },
        { p: 'Trong hộp chỉ có 3 viên bi đỏ. Rút được bi đỏ là sự kiện gì?', a: 'Chắc chắn', e: 'Trong hộp chỉ có bi đỏ nên rút một viên sẽ chắc chắn được bi đỏ.' },
        { p: 'Từ hộp chỉ có bút chì, rút được một chiếc bút mực là sự kiện gì?', a: 'Không thể', e: 'Hộp không có bút mực nên không thể rút được bút mực.' },
        { p: 'Tung xúc xắc sáu mặt. Xuất hiện mặt 7 là sự kiện gì?', a: 'Không thể', e: 'Xúc xắc sáu mặt chỉ có các mặt từ 1 đến 6.' }
      ];
      const item = pick(rng, items);
      return { ...base, prompt: item.p, answer: item.a, answerDisplay: item.a, choices: shuffleWithRng(rng, ['Chắc chắn', 'Có thể', 'Không thể']), explanation: item.e };
    }
    if (type === 'right_angle') {
      const [object, answer] = pick(rng, [
        ['Góc ở mỗi đỉnh hình chữ nhật', 'Góc vuông'], ['Góc ở mỗi đỉnh hình vuông', 'Góc vuông'],
        ['Góc nhỏ giữa hai kim đồng hồ lúc 3 giờ', 'Góc vuông'], ['Góc nhỏ giữa hai kim đồng hồ lúc 9 giờ', 'Góc vuông'],
        ...[1, 2, 4, 5, 7, 8, 10, 11].map(h => [`Góc nhỏ giữa hai kim đồng hồ lúc ${h} giờ`, h < 3 || h > 9 ? 'Nhỏ hơn góc vuông' : 'Lớn hơn góc vuông'])
      ]);
      return { ...base, prompt: `${object} thuộc loại nào?`, answer, answerDisplay: answer,
        choices: ['Góc vuông', 'Nhỏ hơn góc vuông', 'Lớn hơn góc vuông'], explanation: `Đặt ê ke trùng đỉnh và một cạnh để đối chiếu. ${object}: ${answer}.` };
    }
    if (type === 'compose_4d' || type === 'compose_5d') {
      const five = type === 'compose_5d';
      const digits = five
        ? [randInt(rng, 1, 9), randInt(rng, 0, 9), randInt(rng, 0, 9), randInt(rng, 0, 9), randInt(rng, 0, 9)]
        : [randInt(rng, 1, 9), randInt(rng, 0, 9), randInt(rng, 0, 9), randInt(rng, 0, 9)];
      const answer = Number(digits.join(''));
      const placeLabels = five ? ['chục nghìn', 'nghìn', 'trăm', 'chục', 'đơn vị'] : ['nghìn', 'trăm', 'chục', 'đơn vị'];
      const parts = digits.map((digit, index) => `${digit} ${placeLabels[index]}`).join(', ');
      return { ...base, prompt: `Viết số gồm ${parts}.`, answer, answerDisplay: formatViNumber(answer), choices: buildNumericChoices(rng, answer, 10, 0).map(v => formatViNumber(Number(v))), explanation: `${parts} tạo thành số ${formatViNumber(answer)}.` };
    }
    if (type === 'order_10000' || type === 'order_100000') {
      const max = type === 'order_10000' ? 9999 : 99999;
      const min = type === 'order_10000' ? 1000 : 10000;
      const values = [randInt(rng, min, max), randInt(rng, min, max), randInt(rng, min, max)];
      // If the first pair collides, rerolling only the third can never terminate.
      for (let j = 1; j < 3; j++) {
        const used = values.slice(0, j);
        for (let k = 0; k < j && used.includes(values[j]); k++) {
          values[j] = values[j] === max ? min : values[j] + 1;
        }
      }
      const sorted = values.slice().sort((a, b) => a - b);
      const answer = sorted.join(' < ');
      const choices = shuffleWithRng(rng, [answer, `${sorted[1]} < ${sorted[0]} < ${sorted[2]}`, `${sorted[2]} < ${sorted[1]} < ${sorted[0]}`]);
      return { ...base, prompt: `Sắp xếp từ bé đến lớn: ${values.map(formatViNumber).join(', ')}.`, answer, answerDisplay: answer, choices, explanation: `So sánh từng hàng rồi được ${answer}.` };
    }
    if (type === 'polygon_perimeter') {
      const a = randInt(rng, 3, 8);
      const b = randInt(rng, 3, 8);
      const sides = [a, b, randInt(rng, Math.abs(a - b) + 1, a + b - 1)];
      const answer = sides.reduce((sum, side) => sum + side, 0);
      return { ...base, unit: 'cm', prompt: `Một hình tam giác có ba cạnh ${sides.join(', ')} cm. Chu vi là?`, answer, answerDisplay: `${answer} cm`, choices: buildNumericChoices(rng, answer, 1, 1).map(v => `${v} cm`), explanation: `Chu vi = ${sides.join(' + ')} = ${answer} cm.` };
    }
    if (type === 'grid_area') {
      const rows = randInt(rng, 2, 6);
      const cols = randInt(rng, 2, 8);
      const answer = rows * cols;
      return { ...base, unit: 'cm²', prompt: `Một hình chữ nhật phủ bởi ${rows} hàng, mỗi hàng ${cols} ô vuông 1 cm². Diện tích là?`, answer, answerDisplay: `${answer} cm²`, choices: buildNumericChoices(rng, answer, 1, 1).map(v => `${v} cm²`), explanation: `${rows} × ${cols} = ${answer} ô vuông 1 cm².` };
    }
    if (type === 'stock_change') {
      const start = randInt(rng, 20000, 60000);
      const sold = randInt(rng, 2000, 12000);
      const added = randInt(rng, 2000, 12000);
      const answer = start - sold + added;
      return { ...base, unit: 'kg', prompt: `Kho có ${formatViNumber(start)} kg, bán ${formatViNumber(sold)} kg rồi nhập thêm ${formatViNumber(added)} kg. Kho còn?`, answer, answerDisplay: `${formatViNumber(answer)} kg`, choices: buildNumericChoices(rng, answer, 1000, 0).map(v => `${formatViNumber(Number(v))} kg`), explanation: `${formatViNumber(start)} − ${formatViNumber(sold)} + ${formatViNumber(added)} = ${formatViNumber(answer)} kg.` };
    }
    if (type === 'calendar_shift') {
      const month = pick(rng, [1, 3, 4, 6, 7, 9, 10, 12]);
      const daysInMonth = [4, 6, 9].includes(month) ? 30 : 31;
      const day = randInt(rng, 3, daysInMonth - 4);
      const delta = randInt(rng, 1, 3);
      const answer = day + delta;
      return { ...base, unit: 'ngày', prompt: `Ngày ${day} tháng ${month}, sau ${delta} ngày là ngày bao nhiêu của tháng đó?`, answer, answerDisplay: `${answer}`, choices: buildNumericChoices(rng, answer, 1, 1).map(String), explanation: `${day} + ${delta} = ${answer}, vẫn trong tháng ${month}.` };
    }
    if (type === 'classify_data') {
      const values = [randInt(rng, 1, 5), randInt(rng, 1, 5), randInt(rng, 1, 5)];
      const answer = Math.max(...values);
      return { ...base, prompt: `Ba nhóm có số lượng lần lượt ${values.join(', ')}. Nhóm có số lượng lớn nhất là bao nhiêu?`, answer, answerDisplay: String(answer), choices: buildNumericChoices(rng, answer, 1, 1), explanation: `So sánh ${values.join(', ')} thì số lớn nhất là ${answer}.` };
    }
    // Safe fallback
    const x = randInt(rng, 1, 10);
    return { ...base, prompt: `3 × ${x} = ?`, answer: 3 * x, answerDisplay: String(3 * x), choices: buildNumericChoices(rng, 3 * x, 3, 3), explanation: `3 × ${x} = ${3 * x}.` };
  }

  function generateQuiz(lessonNumber, count = 5, seed = DEFAULT_SEED, options = {}) {
    const data = typeof learningDataMath3 !== 'undefined'
      ? learningDataMath3
      : (typeof require === 'function' ? require('./learning-data-math3') : null);
    const lesson = data ? data.getLesson(lessonNumber) : null;
    const types = lesson && lesson.practiceTypes && lesson.practiceTypes.length
      ? lesson.practiceTypes
      : ['mul_table_3', 'div_table_3'];
    const mode = options && typeof options === 'object' ? normalizeMode(options.mode) : 'basic';
    const questionIndex = Number.isInteger(options?.questionIndex) && options.questionIndex >= 0 ? options.questionIndex : 0;
    const rng = createRng((Number.isFinite(Number(seed)) ? Number(seed) : DEFAULT_SEED) + lessonNumber * 97 + questionIndex * 104729 + (mode === 'advanced' ? 1009 : mode === 'gifted' ? 2017 : 0));
    const questions = [];
    const seenPrompts = new Set();
    for (let i = 0; i < count; i++) {
      const index = questionIndex + i;
      const type = types[index % types.length];
      let raw = mode === 'gifted'
        ? makeGiftedQuestion(lessonNumber, rng, index)
        : makeQuestion(type, lessonNumber, rng, index);
      let retries = 0;
      while (seenPrompts.has(raw.prompt) && retries < 12) {
        raw = mode === 'gifted'
          ? makeGiftedQuestion(lessonNumber, rng, index)
          : makeQuestion(type, lessonNumber, rng, index);
        retries++;
      }
      seenPrompts.add(raw.prompt);
      questions.push(decorateQuestion(raw, mode));
    }
    return questions;
  }

  function extractUnit(raw) {
    const s = fold(String(raw ?? ''));
    if (/(?:cm²|cm2|xang[- ]ti[- ]met vuong)/.test(s)) return 'cm2';
    if (/(?:m²|m2|\bmet vuong)/.test(s)) return 'm2';
    if (/\bmm\b/.test(s)) return 'mm';
    if (/\bcm\b/.test(s)) return 'cm';
    if (/\bkm\b/.test(s)) return 'km';
    if (/\bml\b/.test(s)) return 'ml';
    if (/\bkg\b/.test(s)) return 'kg';
    if (/(?:°c|\bdo c\b)/.test(s)) return '°c';
    if (/\bdong\b/.test(s)) return 'dong';
    if (/\bg\b/.test(s)) return 'g';
    if (/\bl\b/.test(s)) return 'l';
    if (/\bm\b/.test(s)) return 'm';
    return '';
  }

  function normalizeUserAnswer(raw) {
    return fold(String(raw ?? ''))
      .replace(/cm²|cm2|xang[- ]ti[- ]met vuong/g, '')
      .replace(/m²|m2|\bmet vuong/g, '')
      .replace(/dong|d\b/g, '')
      .replace(/phut/g, '')
      .replace(/lan/g, '')
      .replace(/ngay/g, '')
      .replace(/\b(?:mm|ml|°c|kg|km|cm|g|l|m)\b|°c/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function gradeAnswer(question, userAnswer) {
    if (!question) {
      return { ok: false, correct: false, feedback: 'Chưa có câu hỏi để chấm.', explanation: '' };
    }
    const rawUser = String(userAnswer ?? '').trim();
    if (!rawUser) {
      return { ok: false, correct: false, expected: question.answer, expectedDisplay: question.answerDisplay, feedback: 'Em hãy chọn hoặc nhập đáp án nhé.', explanation: question.explanation };
    }

    let correct = false;
    let unitMismatch = false;
    const expectedUnit = extractUnit(question.unit || question.answerDisplay || '');
    const userUnit = extractUnit(rawUser);
    if (expectedUnit && userUnit && userUnit !== expectedUnit) {
      correct = false;
      unitMismatch = true;
    } else if (typeof question.answer === 'number') {
      const parts = fold(rawUser).match(/^([−-]?[\d. ]+?)\s*([^\d. ].*)?$/);
      const suffix = parts?.[2] || '';
      const aliases = { cm2: ['cm2', 'cm²', 'xang-ti-met vuong', 'xang ti met vuong'],
        m2: ['m2', 'm²', 'met vuong'], dong: ['dong', 'd'], '°c': ['°c', 'do c'] };
      const allowed = aliases[expectedUnit] || [expectedUnit];
      const displaySuffix = fold(question.answerDisplay || '').replace(/^[\d. ]+/, '');
      unitMismatch = Boolean(suffix && !allowed.includes(suffix) && suffix !== displaySuffix);
      const value = (parts?.[1] || '').trim().replace(/−/g, '-');
      const numText = /^-?\d{1,3}([. ])\d{3}(?:\1\d{3})*$/.test(value) ? value.replace(/[. ]/g, '') : value;
      correct = !unitMismatch && /^-?\d+$/.test(numText) && Number(numText) === question.answer;
    } else if (question.type === 'div_rem') {
      const normU = fold(rawUser).replace(/\s+/g, ' ').trim();
      const normA = fold(question.answer).replace(/\s+/g, ' ').trim();
      correct = normU === normA;
    } else if (question.type === 'arabic_to_roman') {
      correct = rawUser.trim().toUpperCase() === question.answer.toUpperCase();
    } else {
      const normU = fold(rawUser).replace(/\s+/g, ' ').trim();
      const normA = fold(String(question.answer)).replace(/\s+/g, ' ').trim();
      const normD = fold(String(question.answerDisplay || '')).replace(/\s+/g, ' ').trim();
      correct = normU === normA || normU === normD || normalizeUserAnswer(rawUser) === normalizeUserAnswer(question.answer);
    }

    const display = question.answerDisplay || String(question.answer);
    return {
      ok: true,
      correct,
      unitMismatch,
      expected: question.answer,
      expectedDisplay: display,
      feedback: correct
        ? `Đúng rồi! Đáp án là ${display}.`
        : (unitMismatch
          ? `Chưa đúng đơn vị (${question.unit}). Đáp án đúng là ${display}.`
          : `Chưa đúng. Đáp án đúng là ${display}.`),
      explanation: question.explanation || ''
    };
  }

  function gradeWithPolicy(question, userAnswer, attempt = 1, hintsUsed = 0) {
    const raw = gradeAnswer(question, userAnswer);
    if (!raw.ok) {
      return { ok: false, correct: false, feedback: raw.feedback, terminal: false, awarded: 0, firstTryCorrect: false, hintsUsed: Math.max(0, Number(hintsUsed) || 0), revealed: false };
    }
    if (raw.correct) {
      const cleanFirstTry = Number(attempt) === 1 && Math.max(0, Number(hintsUsed) || 0) === 0;
      return {
        ...raw,
        terminal: true,
        firstTryCorrect: cleanFirstTry,
        awarded: cleanFirstTry ? 1 : 0,
        hintsUsed: Math.max(0, Number(hintsUsed) || 0),
        revealed: false
      };
    }
    const limit = Number(question?.attemptLimit) === 2 ? 2 : 2;
    if (Number(attempt) < limit) {
      return {
        ok: true,
        correct: false,
        terminal: false,
        firstTryCorrect: false,
        awarded: 0,
        unitMismatch: Boolean(raw.unitMismatch),
        feedback: raw.unitMismatch ? `Chưa đúng đơn vị (${question.unit}). Em xem gợi ý rồi thử lại.` : 'Chưa đúng. Em xem gợi ý rồi thử lại.',
        explanation: '',
        hintsUsed: Math.max(0, Number(hintsUsed) || 0),
        revealed: false
      };
    }
    return {
      ...raw,
      terminal: true,
      firstTryCorrect: false,
      awarded: 0,
      hintsUsed: Math.max(0, Number(hintsUsed) || 0),
      revealed: true
    };
  }

  function getHint(question, level = 1) {
    const hints = Array.isArray(question?.hints) && question.hints.length ? question.hints : hintsForType(question?.type);
    const index = Math.max(0, Math.min(hints.length - 1, Number(level) - 1 || 0));
    return hints[index];
  }

  function auditGenerators({ seeds = [1, 7, 42, 20261228], perLesson = 3 } = {}) {
    const errors = [];
    for (let lessonNumber = 1; lessonNumber <= 81; lessonNumber++) {
      for (const mode of MODE_NAMES) {
        for (const seed of seeds) {
          const questions = generateQuiz(lessonNumber, perLesson, seed, { mode });
          questions.forEach((q, index) => {
            if (!q.prompt || !q.explanation || !Array.isArray(q.choices) || q.choices.length < 3) {
              errors.push(`b${lessonNumber}/${mode}/${seed}/${index}: incomplete`);
              return;
            }
            const normalizedChoices = q.choices.map(choice => fold(choice).replace(/\s+/g, ' ').trim());
            if (new Set(normalizedChoices).size !== normalizedChoices.length) errors.push(`b${lessonNumber}/${mode}/${seed}/${index}: duplicate_choices`);
            if (!q.choices.some(choice => gradeAnswer(q, choice).correct)) errors.push(`b${lessonNumber}/${mode}/${seed}/${index}: missing_correct_choice`);
            for (const hint of q.hints || []) {
              const answerText = fold(q.answerDisplay || q.answer);
              if (answerText.length > 1 && fold(hint).includes(answerText)) errors.push(`b${lessonNumber}/${mode}/${seed}/${index}: answer_in_hint`);
            }
          });
        }
      }
    }
    return errors;
  }

  return {
    DEFAULT_SEED,
    createRng,
    formatViNumber,
    toRoman,
    fromRoman,
    roundNumber,
    divideWithRemainder,
    calcPerimeterRect,
    calcAreaRect,
    calcPerimeterSquare,
    calcAreaSquare,
    calcMoneyChange,
    readClockTime,
    addMinutesToTime,
    solveExpression,
    generateQuiz,
    gradeAnswer,
    gradeWithPolicy,
    getHint,
    auditGenerators,
    MODE_NAMES
  };
})();

if (typeof module !== 'undefined') module.exports = learningSolverMath3;
