'use strict';

(() => {
  const el = name => document.getElementById('year-' + name);
  if (!el('course') || typeof yearMath3 === 'undefined' || typeof yearVi3 === 'undefined') return;
  const courses = [yearMath3, yearVi3];
  const sessions = courses.map(c => learningYear.session(c));
  const course = () => courses[el('course').selectedIndex];
  const session = () => sessions[el('course').selectedIndex];
  const number = () => Number(el('lesson').value);
  const item = (tag, value) => {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  };
  function options(name, rows) {
    el(name).replaceChildren(...rows.map(([id, label]) => new Option(label, id)));
  }
  let speaking;
  function quiet() {
    if (speaking) {
      speaking = null;
      window.speechSynthesis?.cancel();
    }
  }
  function listen(content) {
    quiet();
    const unavailable = () => { el('help').textContent = 'Chưa có giọng tiếng Việt trên máy. Nhờ người lớn đọc hoặc xem phần chữ.'; };
    try {
      const voice = window.speechSynthesis?.getVoices().find(v => v.localService && /^vi(-|$)/i.test(v.lang));
      if (!voice) return unavailable();
      const line = new SpeechSynthesisUtterance(content);
      line.lang = 'vi-VN';
      line.voice = voice;
      line.rate = 0.9;
      speaking = line;
      line.onerror = () => { if (speaking === line) unavailable(); };
      line.onend = () => { if (speaking === line) speaking = null; };
      window.speechSynthesis.speak(line);
    } catch { unavailable(); }
  }
  function map() {
    const c = course(), box = el('path');
    box.replaceChildren(item('p', c.entry));
    for (const term of c.terms) {
      for (const stage of term.stages) {
        box.append(item('h3', 'Kỳ ' + term.term + ' · ' + stage.title));
        const list = item('ul', '');
        for (const id of stage.topics) {
          const t = c.topics[id - 1];
          list.append(item('li', 'Tuần ' + t.from + '–' + t.to + ' · CĐ ' + t.id + ' · ' + t.title +
            ' (bài ' + t.start + '–' + t.end + '). Học trước ' +
            (t.requires.length ? 'CĐ ' + t.requires.join(', ') : 'nền lớp 2') + '. ' + t.goal + '.'));
        }
        box.append(list);
      }
    }
    box.append(item('p', c.exit));
  }
  function report() {
    const c = course(), r = session().report(), p = r.parent;
    const summary = el('report');
    summary.replaceChildren(item('h3', 'Phụ huynh · ' + c.title),
      item('p', p.complete + '/' + p.total + ' bài đạt. ' + r.errors + ' mục cần sửa, ' + r.due + ' mục đến hạn. ' +
        p.action + (p.lesson ? ' · bài ' + p.lesson : '') + '.' +
        (p.nextReviewMinutes === null ? '' : p.nextReviewMinutes === 0 ? ' Có thể ôn ngay.' :
          p.nextReviewMinutes >= 1440 ? ' Lần ôn kế tiếp sau khoảng ' + Math.ceil(p.nextReviewMinutes / 1440) + ' ngày.' :
            ' Lần ôn kế tiếp sau ' + p.nextReviewMinutes + ' phút.')),
      item('h3', 'Giáo viên · Kết quả gần nhất'),
      item('p', 'Đạt kỳ 1 / kỳ 2 / cả năm · ' + [...r.terms, r.year].map(ok => ok ? 'đạt' : 'chưa').join(' / ')),
      item('p', 'Bài cần sửa · ' + (r.teacher.gaps.join(', ') || 'chưa có') +
        '. Bài đủ điều kiện HSG · ' + (r.teacher.gifted.join(', ') || 'chưa có') + '.'));
    const list = item('ul', '');
    for (const score of Object.values(r.teacher.scores)) {
      const [scope, a, b] = score.name.split('/');
      const name = Array.from(el('scope').options).find(o => o.value === scope).textContent;
      const suffix = b ? ' ' + b + ' · ' + Array.from(el('mode').options).find(o => o.value === a).textContent : ' ' + (a || '');
      list.append(item('li', name + suffix + ' · ' + score.clean + '/' + score.total + ' độc lập'));
    }
    r.topics.forEach(t => {
      if (t.complete || r.lessons.some(l => l.count && c.lessons[l.number - 1].topic === t.id)) {
        list.append(item('li', 'CĐ ' + t.id + ' · ' + t.complete + '/' + t.total + ' bài đạt. ' +
          (t.mastered ? 'Đã qua chủ đề.' : t.ready ? 'Cần đủ bài và đạt bài kiểm tra chủ đề.' : 'Còn thiếu chủ đề nền.')));
      }
    });
    for (const l of r.lessons.filter(row => row.count)) {
      list.append(item('li', 'Bài ' + l.number + ' · ' + l.clean + '/' + l.count + ' độc lập, ' +
        l.assisted + ' có hỗ trợ, ' + l.observed + ' quan sát, ' + l.errors + ' cần ôn.'));
    }
    summary.append(list);
  }
  function gate() {
    const status = session().lessonStatus(number());
    el('mode').disabled = el('scope').value !== 'lesson';
    el('mode').options[2].disabled = !status.gifted;
    if (!status.gifted && el('mode').value === 'gifted') el('mode').value = 'basic';
    el('gate').textContent = 'Qua bài khi đạt 4/5 cơ bản, có câu tự gõ và thực hành cuối, hết lỗi cần ôn. ' +
      (status.gifted ? 'Đã mở thử thách HSG.' : 'HSG cần qua bài và đạt 5/5 nâng cao.') +
      ' Qua chủ đề khi đủ bài, đủ nền và đạt 80% đề cuối chủ đề.';
  }
  function card() {
    const c = course(), l = c.lessons[number() - 1], t = c.topics[l.topic - 1];
    const box = el('card');
    box.replaceChildren(item('strong', 'Tuần ' + l.week + ' · ' + t.stage), item('h3', l.title),
      item('p', 'Mục tiêu · ' + l.objective), item('p', 'Học trước · ' +
        (l.requires.length ? 'bài ' + l.requires.join(', ') : 'nền lớp 2') + '. Chuẩn bị · ' + l.prep.replace(/\.$/, '') + '.'),
      item('p', l.core), item('p', 'Dễ nhầm · ' + l.trap));
    if (l.passage) box.append(item('blockquote', l.passage));
    box.append(item('p', 'Thử ngay · ' + l.activity),
      item('p', 'Học mới 12 phút, luyện 10 phút, cuối tuần tự kiểm và ôn. Sau khi sai hoặc dùng gợi ý, đợi 10 phút rồi làm lại ở mục Ôn đến hạn để xóa lỗi.'));
    gate();
    report();
  }
  function stop() {
    quiet();
    session().cancel();
    el('response').replaceChildren();
    el('work').hidden = el('stop').hidden = true;
    el('card').hidden = false;
    el('note').textContent = 'Xem thử cách ly · Lịch đề xuất, chưa được duyệt. Đổi lựa chọn sẽ kết thúc lượt đang làm.';
    card();
  }
  function chooseTopic() {
    options('lesson', course().lessons.filter(l => l.topic === Number(el('topic').value)).map(l => [l.number, l.number + ' · ' + l.title]));
    stop();
  }
  function chooseTerm() {
    options('topic', course().topics.filter(t => t.term === Number(el('term').value)).map(t => [t.id, t.id + ' · ' + t.title]));
    chooseTopic();
  }
  function chooseCourse() {
    sessions.forEach(s => s.cancel());
    el('term').value = '1';
    el('scope').value = 'lesson';
    el('mode').value = 'basic';
    map();
    chooseTerm();
  }

  function render(q) {
    quiet();
    el('work').hidden = el('stop').hidden = false;
    el('card').hidden = el('next').hidden = true;
    el('map').open = false;
    el('step').textContent = 'Câu ' + q.position + '/' + q.total + (q.number ? ' · Bài ' + q.number : '') + ' · ' + q.skill;
    el('text').textContent = q.passage;
    el('note').textContent = 'Đang làm bài. Đổi lựa chọn sẽ kết thúc lượt này.';
    el('prompt').textContent = q.prompt;
    el('listen').onclick = () => listen(q.listen || q.passage + ' ' + q.prompt);
    el('hint').disabled = false;
    el('hint').onclick = () => {
      el('help').textContent = session().hint(q.id) || '';
      report();
    };
    el('help').textContent = '';
    el('feedback').textContent = q.tries ? 'Chưa đúng. Tự gõ lại một lần, không tính điểm.' : '';
    const area = el('response'), form = item('form', '');
    area.replaceChildren();
    form.autocomplete = 'off';
    function grade(kind, input) {
      const result = session().submit(q.id, kind, input);
      if (!result.ok) {
        el('feedback').textContent = 'Kiểm tra lại dữ liệu hoặc bắt đầu lượt mới.';
        return;
      }
      if (!result.terminal) {
        report();
        return render(result.retry);
      }
      quiet();
      area.replaceChildren();
      el('hint').disabled = true;
      el('help').textContent = '';
      el('feedback').textContent = (result.awarded ? 'Đạt độc lập. ' : result.correct ? 'Đúng sau hỗ trợ. ' : 'Cần ôn lại. ') +
        result.feedback + (result.result ? ' Kết quả lượt · ' + result.result.clean + '/' + result.result.total + ' độc lập.' : '');
      el('next').hidden = false;
      el('next').textContent = result.result ? 'Xem báo cáo' : 'Câu tiếp theo';
      el('next').onclick = () => {
        if (result.result) {
          stop();
          el('summary').open = true;
          el('summary').querySelector('summary').focus();
        } else render(session().current());
      };
      gate();
      report();
      el('next').focus();
    }
    if (q.listen) {
      const reader = item('details', '');
      reader.append(item('summary', 'Bản đọc cho người lớn · che màn hình khi đọc'), item('p', q.listen));
      area.append(reader);
    }
    if (q.rubric) {
      const field = item('fieldset', '');
      field.append(item('legend', 'Người lớn đánh dấu điều đã quan sát · cần tiêu chí đầu và ít nhất một tiêu chí nữa.'));
      const checks = [...q.rubric, 'Tôi đã trực tiếp nghe hoặc xem bài.'].map((label, i) => {
        const line = item('label', ''), input = item('input', '');
        input.type = 'checkbox';
        input.required = i === 3;
        line.className = 'check';
        line.append(input, label);
        field.append(line);
        return input;
      });
      form.append(field, item('button', 'Ghi nhận đánh giá'));
      form.onsubmit = e => {
        e.preventDefault();
        if (checks[3].checked) grade('observer', checks.slice(0, 3).map(c => c.checked));
      };
    } else {
      const choices = item('div', '');
      choices.className = 'year-grid';
      for (const choice of q.choices) {
        const button = item('button', choice);
        button.type = 'button';
        button.disabled = !q.clickable;
        button.onclick = () => grade('choice', choice);
        choices.append(button);
      }
      area.append(choices);
      const input = item('input', '');
      const label = item('label', q.clickable ? 'Hoặc tự gõ đáp án' :
        !q.choices.length ? 'Tự gõ đáp án (có thể kèm đơn vị)' : 'Gõ đáp án, giữ nguyên dấu câu và chữ hoa');
      input.required = true;
      input.maxLength = 160;
      input.spellcheck = false;
      input.autocapitalize = 'off';
      input.autocomplete = 'off';
      label.append(input);
      form.append(label, item('button', 'Chấm bài'));
      form.onsubmit = e => {
        e.preventDefault();
        const answer = input.value;
        input.value = '';
        grade('typed', answer);
      };
    }
    area.append(form);
    if (q.tries) form.querySelector('input').focus();
    else el('prompt').focus();
  }
  options('course', courses.map(c => [c.id, c.title]));
  el('course').onchange = chooseCourse;
  el('term').onchange = chooseTerm;
  el('topic').onchange = chooseTopic;
  el('lesson').onchange = el('mode').onchange = el('scope').onchange = stop;
  el('start').onclick = () => {
    stop();
    try {
      const q = session().start(el('scope').value, number(), el('mode').value);
      if (q) render(q);
      else el('note').textContent = 'Chưa có câu phù hợp để ôn trong phiên này.';
    } catch {
      stop();
      el('note').textContent = 'Không tạo được lượt. Kiểm tra điều kiện mở bài và dữ liệu môn học.';
    }
  };
  el('summary').ontoggle = () => { if (el('summary').open) report(); };
  el('stop').onclick = stop;
  el('reset').onclick = () => { session().reset(); stop(); };
  window.addEventListener('pagehide', () => { sessions.forEach(s => s.reset()); stop(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) quiet(); });
  chooseCourse();
})();
