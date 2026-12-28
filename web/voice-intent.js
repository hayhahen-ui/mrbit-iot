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
    practice: 'Mình cùng luyện tập nhé! Em chọn đáp án đúng cho phép tính trên màn hình.',
    roadmap: 'Đây là lộ trình Toán lớp 3. Em có thể học Bài 5, gồm bảng nhân 3, bảng chia 3 và luyện tập. Các bài khác sẽ sớm có trên màn hình này.',
    clarify: 'Thầy chưa rõ em muốn học phần nào. Em chọn bảng nhân 3, bảng chia 3, luyện tập hay xem lộ trình nhé?'
  });

  // Match the whole request. A school keyword inside another request is insufficient.
  const topics = new Map([
    ['bang nhan 3', 'multiply'], ['bang nhan ba', 'multiply'],
    ['bang chia 3', 'divide'], ['bang chia ba', 'divide'],
    ['luyen tap', 'practice'], ['lam bai tap', 'practice']
  ]);
  const sadPattern = /^(?:hom nay )?(?:thay oi )?(?:em |con |minh )?(?:dang |cam thay |thay )?buon(?: qua| lam| nha| oi)?$/;
  const learningFollowup = /^(?:(?:giup |huong dan )?(?:em )?(?:giai |lam )?bai (?:tap )?nay(?: lam the nao| lam sao)?|(?:em )?chua hieu(?: bai(?: nay)?)?|(?:hoc|on tap)(?: gi(?: bay gio)?| tiep)?|(?:phep )?(?:cong|tru|nhan|chia)|(?:cac )?bai (?:tap|hoc))$/;

  function parse(text) {
    if (typeof text !== 'string' || text.length > 200) return null;
    const words = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd')
      .replace(/[.,!?;:…\s]+/g, ' ').trim()
      .replace(/^(?:thay oi |thay )?(?:em |con |minh )?(?:muon |xin |hay )?(?:cho em )?(?:hoc |on |xem |nghe |giang |day )?(?:cho em |em )?/, '')
      .replace(/ (?:di thay|nhe thay|thay oi|voi a|a|nhe|voi|di)$/, '');
    if (sadPattern.test(words)) return { support: 'sad' };
    const slots = {};
    let rest = words;
    while (rest) {
      const subject = rest.match(/^(?:mon )?toan(?: |$)/);
      const grade = rest.match(/^lop (ba|[1-9]|1[012])(?: |$)/);
      const lesson = rest.match(/^bai (?:so )?(?:5|nam)(?: |$)/);
      const roadmap = rest.match(/^lo trinh(?: hoc)?(?: |$)/);
      if (subject && !slots.subject) {
        slots.subject = 'math';
        rest = rest.slice(subject[0].length);
      } else if (grade && !slots.grade) {
        slots.grade = grade[1] === 'ba' ? 3 : Number(grade[1]);
        rest = rest.slice(grade[0].length);
      } else if (lesson && !slots.lesson) {
        slots.lesson = 5;
        rest = rest.slice(lesson[0].length);
      } else if (roadmap && !slots.topic) {
        slots.topic = 'roadmap';
        rest = rest.slice(roadmap[0].length);
      } else if (!slots.topic && topics.has(rest)) {
        slots.topic = topics.get(rest);
        break;
      } else if (!slots.topic && learningFollowup.test(rest)) {
        slots.clarify = true;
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
      if (intent.clarify && !intent.subject && !intent.grade) return 'clarify';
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
      return context.topic || (context.clarify ? 'clarify' : context.lesson ? 'lesson' : 'ready');
    };
  }

  return { parse, createSession, replies };
})();

if (typeof module !== 'undefined') module.exports = voiceIntent;
