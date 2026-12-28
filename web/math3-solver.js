'use strict';

// Shared by exercises, typed questions and the gateway's closed TTS vocabulary.
const math3Solver = (() => {
  const romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X',
    'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];
  const symbols = { add: '+', sub: '−', mul: '×', div: ':' };
  const conversions = {
    cm: [10, 'mm'], m: [100, 'cm'], kg: [1000, 'g'], l: [1000, 'ml'], h: [60, 'phút']
  };

  function result(expression, answer, explanation = '') {
    return { expression, answer: String(answer), explanation };
  }

  function solve(op, ...values) {
    const [a, b, c] = values;
    if (op === 'readRoman') {
      if (values.length !== 1 || !romans.includes(a)) return null;
      return result('Đọc số La Mã ' + a, romans.indexOf(a) + 1);
    }
    if (!values.every(n => Number.isInteger(n) && n >= 0 && n <= 100000)) return null;
    if (values.length === 1) {
      if (op === 'roman' && a >= 1 && a <= romans.length) return result('Viết ' + a + ' bằng số La Mã', romans[a - 1]);
      if (Object.hasOwn(conversions, op)) {
        const [factor, unit] = conversions[op];
        if (a * factor > 100000) return null;
        return result(`Đổi ${a} ${op === 'h' ? 'giờ' : op} sang ${unit}`, `${a * factor} ${unit}`, `${a} × ${factor} = ${a * factor}.`);
      }
    }
    if (op === 'time' && values.length === 3 && a < 24 && b < 60 && c < 1440) {
      const total = a * 60 + b + c;
      const clock = `${Math.floor(total / 60) % 24} giờ ${total % 60} phút`;
      return result(`${a} giờ ${b} phút thêm ${c} phút`, clock + (total >= 1440 ? ' hôm sau' : ''), 'Cứ đủ 60 phút, em đổi thành 1 giờ.');
    }
    if (values.length !== 2) return null;
    const expression = `${a} ${symbols[op]} ${b}`;
    switch (op) {
      case 'add':
        if (a + b > 100000) return null;
        return result(expression, a + b, `Thử lại bằng ${a + b} − ${b} = ${a}.`);
      case 'sub':
        if (a < b) return null;
        return result(expression, a - b, `Thử lại bằng ${a - b} + ${b} = ${a}.`);
      case 'mul':
        if (a * b > 100000) return null;
        return result(expression, a * b, b ? `Thử lại bằng ${a * b} : ${b} = ${a}.` : 'Nhân số nào với 0 cũng được 0.');
      case 'div': {
        if (!b) return result(expression, 'Không thể chia cho 0', 'Em chọn số chia khác 0 nhé.');
        const quotient = Math.floor(a / b);
        const remainder = a % b;
        return result(expression, remainder ? `${quotient} dư ${remainder}` : quotient,
          `Kiểm tra bằng ${quotient} × ${b}${remainder ? ' + ' + remainder : ''} = ${a}.`);
      }
      case 'compare': return result(`So sánh ${a} với ${b}`, a === b ? '=' : a > b ? '>' : '<');
      case 'round': {
        const places = { 10: 'chục', 100: 'trăm', 1000: 'nghìn', 10000: 'chục nghìn' };
        if (!Object.hasOwn(places, b)) return null;
        const digit = Math.floor(a % b / (b / 10));
        return result(`Làm tròn ${a} đến hàng ${places[b]}`, Math.round(a / b) * b,
          `Chữ số ngay bên phải là ${digit}, nên em ${digit >= 5 ? 'làm tròn lên' : 'giữ chữ số ở hàng cần làm tròn'}.`);
      }
      case 'area':
      case 'perimeter': {
        if (!a || !b) return null;
        const area = op === 'area';
        const value = area ? a * b : (a + b) * 2;
        if (value > 100000) return null;
        const shape = a === b ? `hình vuông cạnh ${a} cm` : `hình chữ nhật ${a} cm và ${b} cm`;
        return result((area ? 'Diện tích ' : 'Chu vi ') + shape, `${value} ${area ? 'cm²' : 'cm'}`,
          area ? `${a} × ${b} = ${value}.` : `(${a} + ${b}) × 2 = ${value}.`);
      }
      case 'change':
        if (a < b) return result(`Đưa ${a} đồng, mua hết ${b} đồng`, `Còn thiếu ${b - a} đồng`);
        return result(`Tiền thừa khi đưa ${a} đồng, mua hết ${b} đồng`, `${a - b} đồng`, `${a} − ${b} = ${a - b}.`);
      default: return null;
    }
  }

  return { solve };
})();

if (typeof module !== 'undefined') module.exports = math3Solver;
