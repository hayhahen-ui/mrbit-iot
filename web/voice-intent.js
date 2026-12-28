'use strict';

// Shared by the gateway (ASR result) and the preview (typed input).
const voiceIntent = (() => {
  const replies = Object.freeze({
    outside: 'Câu này ngoài phần học tập thầy đang dạy, em hỏi bố mẹ giải đáp nhé. Thầy sẽ nâng cấp thêm để giải đáp cho em sau.',
    sad: 'Thầy nghe em nói đang buồn. Em hãy chia sẻ với bố mẹ hoặc người lớn đáng tin nhé. Khi em sẵn sàng, mình cùng học Toán lớp 3 với thầy!',
    subject: 'Em muốn học môn gì nào?',
    grade: 'Em học lớp mấy nào?',
    both: 'Em muốn học môn gì, lớp mấy nào?',
    ready: 'Thầy là Mr.Bit, em muốn học gì trong môn Toán lớp 3 nào?',
    lesson: 'Bài 5 gồm bảng nhân 3 và bảng chia 3. Em muốn học bảng nào hay luyện tập?',
    multiply: 'Bảng nhân 3. Mỗi nhóm có 3 chấm, 4 nhóm có 12 chấm. 3 nhân 4 bằng 12. Thêm một nhóm thì kết quả tăng thêm 3.',
    divide: 'Bảng chia 3. Có 12 chấm, chia thành các nhóm mỗi nhóm 3 chấm thì được 4 nhóm. 12 chia 3 bằng 4, vì 3 nhân 4 bằng 12.',
    practice: 'Mình cùng luyện tập nhé! Em chọn đáp án đúng cho phép tính trên màn hình.'
  });

  // Match the whole request. A school keyword inside another request is insufficient.
  const topics = new Map([
    ['bang nhan 3', 'multiply'], ['bang nhan ba', 'multiply'],
    ['bang chia 3', 'divide'], ['bang chia ba', 'divide'],
    ['luyen tap', 'practice'], ['lam bai tap', 'practice']
  ]);
  const sadPattern = /^(?:hom nay )?(?:thay oi )?(?:em |con |minh )?(?:dang |cam thay |thay )?buon(?: qua| lam| nha| oi)?$/;

  function parse(text) {
    if (typeof text !== 'string' || text.length > 200) return null;
    const words = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd')
      .replace(/[.,!?;:…\s]+/g, ' ').trim()
      .replace(/^(?:thay oi |thay )?(?:em |con |minh )?(?:muon |xin )?(?:hoc |on |xem |nghe |giang |day )?(?:cho em |em )?/, '')
      .replace(/ (?:di thay|nhe thay|thay oi|voi a|a|nhe|voi|di)$/, '');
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
      if (!intent) return 'outside';
      if (intent.support === 'sad') return 'sad';
      // A standalone table or practice command refers to the open Bài 5 preview.
      const newRequest = pending.subject && pending.grade && (intent.subject || intent.grade);
      const context = newRequest ? { ...intent } : { ...pending, ...intent };
      if (context.topic && !context.subject && !context.grade) {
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

  return { parse, createSession, replies };
})();

if (typeof module !== 'undefined') module.exports = voiceIntent;
