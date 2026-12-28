'use strict';

const facts = document.getElementById('facts');
const questions = [];
for (let factor = 1; factor <= 10; factor++) {
  const product = 3 * factor;
  const row = facts.insertRow();
  const pair = [
    { expression: `3 × ${factor}`, answer: product, step: 3 },
    { expression: `${product} : 3`, answer: factor, step: 1 }
  ];
  for (const question of pair) {
    const result = document.createElement('b');
    result.textContent = question.answer;
    row.insertCell().append(question.expression + ' = ', result);
    questions.push(question);
  }
}

const position = document.getElementById('position');
const score = document.getElementById('score');
const progress = document.getElementById('progress');
const promptText = document.getElementById('question');
const answers = document.getElementById('answers');
const feedback = document.getElementById('feedback');
const next = document.getElementById('next');
const restart = document.getElementById('restart');
progress.max = questions.length;
let index = 0;
let points = 0;

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function grade(choice) {
  const { expression, answer } = questions[index];
  const correct = choice === answer;
  if (correct) points++;
  progress.value = index + 1;
  score.textContent = `Điểm ${points}/${questions.length}`;
  for (const button of answers.children) {
    button.disabled = true;
    if (Number(button.value) === answer) button.className = 'correct';
    else if (Number(button.value) === choice) button.className = 'incorrect';
  }
  feedback.className = correct ? 'correct' : 'incorrect';
  feedback.textContent = `${correct ? 'Đúng rồi!' : 'Chưa đúng.'} ${expression} = ${answer}.`;
  if (index + 1 === questions.length) {
    position.textContent = 'Hoàn thành';
    feedback.textContent += ` Hoàn thành ${questions.length} câu, đúng ${points} câu.`;
    restart.focus();
  } else {
    next.hidden = false;
    next.focus();
  }
}

function showQuestion() {
  const { expression, answer, step } = questions[index];
  position.textContent = `Câu ${index + 1}/${questions.length}`;
  promptText.textContent = expression + ' = ?';
  feedback.textContent = '';
  next.hidden = true;
  answers.replaceChildren();
  const alternatives = Array.from({ length: 10 }, (_, i) => (i + 1) * step)
    .filter(value => value !== answer);
  const choices = [answer, ...shuffle(alternatives).slice(0, 2)];
  for (const choice of shuffle(choices)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.value = choice;
    button.textContent = choice;
    button.addEventListener('click', () => grade(choice));
    answers.append(button);
  }
}

function start() {
  shuffle(questions);
  index = 0;
  points = 0;
  progress.value = 0;
  score.textContent = `Điểm 0/${questions.length}`;
  showQuestion();
}

next.addEventListener('click', () => {
  index++;
  showQuestion();
  promptText.focus();
});
restart.addEventListener('click', () => {
  start();
  promptText.focus();
});
start();

function initMrBitTutor() {
  const pttBtn = document.getElementById('mrbit-ptt');
  const resetBtn = document.getElementById('mrbit-reset');
  const form = document.getElementById('mrbit-form');
  const textInput = document.getElementById('mrbit-text');
  const statusEl = document.getElementById('mrbit-status');
  const transcriptEl = document.getElementById('mrbit-transcript');
  const replyEl = document.getElementById('mrbit-reply');
  const contextEl = document.getElementById('mrbit-context');
  const syncListEl = document.getElementById('mrbit-sync-list');
  const suggestionsEl = document.getElementById('mrbit-suggestions');
  if (!pttBtn || !replyEl || !contextEl || !syncListEl) return;

  const lessonTable = facts && facts.parentElement ? facts.parentElement : null;
  const SpeechRecognition =
    typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
  const canFetch = typeof fetch === 'function';

  let context = { subject: null, grade: null, lesson: null };
  let activeRecognition = null;
  let activeHold = false;
  let finalTranscript = '';
  let currentAudio = null;
  let currentAudioUrl = null;
  let turnSeq = 0;

  function setStatus(message) {
    if (statusEl) statusEl.textContent = message;
  }

  function releaseAudio() {
    if (currentAudio) {
      try {
        currentAudio.pause?.();
        currentAudio.src = '';
      } catch (_) {
        // ignore audio stop errors
      }
      currentAudio = null;
    }
    if (currentAudioUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(currentAudioUrl);
      } catch (_) {
        // ignore revoke errors
      }
      currentAudioUrl = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis && typeof window.speechSynthesis.cancel === 'function') {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {
        // ignore synthesis cancel errors
      }
    }
  }

  function playReplyVoice(result) {
    releaseAudio();
    if (!result || !result.speechText) return;
    if (
      result.ttsAvailable &&
      result.ttsAudioBase64 &&
      typeof Audio === 'function' &&
      typeof Blob === 'function' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function' &&
      typeof atob === 'function'
    ) {
      try {
        const binary = atob(result.ttsAudioBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: result.ttsMimeType || 'audio/wav' });
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        currentAudio = audio;
        currentAudioUrl = url;
        const done = () => {
          if (currentAudio === audio) releaseAudio();
        };
        audio.onended = done;
        audio.onerror = done;
        const p = audio.play?.();
        if (p && typeof p.catch === 'function') p.catch(done);
        return;
      } catch (_) {
        releaseAudio();
      }
    }
    if (
      typeof window !== 'undefined' &&
      window.speechSynthesis &&
      typeof window.SpeechSynthesisUtterance === 'function' &&
      typeof window.speechSynthesis.speak === 'function'
    ) {
      try {
        const utter = new window.SpeechSynthesisUtterance(result.speechText);
        utter.lang = 'vi-VN';
        window.speechSynthesis.speak(utter);
      } catch (_) {
        // ignore speechSynthesis fallback errors
      }
    }
  }

  function renderContext(nextContext, intent) {
    const subjectText = intent && intent.subjectLabel
      ? intent.subjectLabel
      : (nextContext && nextContext.subject ? nextContext.subject : 'chưa rõ');
    const gradeText = nextContext && Number.isInteger(nextContext.grade)
      ? `${nextContext.grade}`
      : 'chưa rõ';
    const lessonText = intent && intent.lessonLabel ? intent.lessonLabel : 'chưa chọn';
    contextEl.replaceChildren();
    for (const label of [`Môn: ${subjectText}`, `Lớp: ${gradeText}`, `Bài: ${lessonText}`]) {
      const chip = document.createElement('span');
      chip.textContent = label;
      contextEl.append(chip);
    }
  }

  function renderResult(result) {
    if (result.context) context = { ...result.context };
    renderContext(context, result.intent);
    replyEl.textContent = result.speechText || '';

    const screen = result.screen || {};
    if (lessonTable) {
      lessonTable.className = screen.highlightTable ? `highlight-${screen.highlightTable}` : '';
    }
    syncListEl.replaceChildren();
    if (Array.isArray(screen.rows) && screen.rows.length > 0) {
      for (const row of screen.rows) {
        if (row.expression) {
          const item = document.createElement('span');
          item.textContent = row.expression;
          syncListEl.append(item);
        } else if (row.multiplication && row.division) {
          const m = document.createElement('span');
          m.textContent = row.multiplication;
          const d = document.createElement('span');
          d.textContent = row.division;
          syncListEl.append(m, d);
        }
      }
      syncListEl.hidden = false;
    } else {
      syncListEl.hidden = true;
    }

    if (suggestionsEl && Array.isArray(screen.suggestions) && screen.suggestions.length > 0) {
      suggestionsEl.replaceChildren();
      for (const text of screen.suggestions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = text;
        btn.addEventListener('click', () => sendTurn(text));
        suggestionsEl.append(btn);
      }
    }

    playReplyVoice(result);
  }

  async function sendTurn(utterance) {
    const clean = typeof utterance === 'string' ? utterance.trim() : '';
    const mySeq = ++turnSeq;
    if (transcriptEl) transcriptEl.textContent = clean ? `Con nói: "${clean}"` : '';
    if (!canFetch) {
      setStatus('Trình duyệt không hỗ trợ gửi yêu cầu tới thầy Mr.Bit.');
      return;
    }
    setStatus('Thầy Mr.Bit đang trả lời...');
    try {
      const response = await fetch('/api/learning/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript: clean, context, wantTts: true })
      });
      if (mySeq !== turnSeq) return;
      const data = await response.json();
      if (!response.ok || !data || !data.ok) {
        setStatus((data && data.error) || 'Chưa nhận được phản hồi, con thử lại nhé.');
        return;
      }
      renderResult(data);
      setStatus('Sẵn sàng. Chỉ nghe khi con giữ nút nói (không lưu ghi âm).');
    } catch (_) {
      if (mySeq !== turnSeq) return;
      setStatus('Mất kết nối tạm thời. Con thử nhấn giữ nói hoặc gửi lại nhé.');
    }
  }

  function cleanupHold() {
    activeHold = false;
    activeRecognition = null;
    if (pttBtn.classList && pttBtn.classList.remove) pttBtn.classList.remove('recording');
    if (pttBtn.setAttribute) pttBtn.setAttribute('aria-pressed', 'false');
  }

  function startHold() {
    if (activeHold) return;
    releaseAudio();
    if (!SpeechRecognition) {
      setStatus('Trình duyệt chưa hỗ trợ mic trực tiếp. Con dùng ô nhập hoặc gợi ý nhanh bên dưới nhé.');
      return;
    }
    finalTranscript = '';
    try {
      const recognition = new SpeechRecognition();
      recognition.lang = 'vi-VN';
      recognition.interimResults = true;
      recognition.continuous = true;
      activeHold = true;
      activeRecognition = recognition;
      if (pttBtn.classList && pttBtn.classList.add) pttBtn.classList.add('recording');
      if (pttBtn.setAttribute) pttBtn.setAttribute('aria-pressed', 'true');
      setStatus('Đang nghe khi con giữ nút nói... (không lưu ghi âm)');

      recognition.onresult = (event) => {
        if (!activeHold) return;
        let combined = '';
        let committed = '';
        for (let i = 0; i < event.results.length; i++) {
          const item = event.results[i];
          const text = item && item[0] && item[0].transcript ? item[0].transcript : '';
          combined += text;
          if (item && item.isFinal) committed += text;
        }
        finalTranscript = (committed || combined).trim();
        if (transcriptEl) transcriptEl.textContent = combined.trim() ? `Đang nghe: "${combined.trim()}"` : '';
      };

      recognition.onerror = () => {
        cleanupHold();
        setStatus('Không nghe rõ hoặc chưa có quyền micro. Con thử lại hoặc dùng gợi ý nhanh nhé.');
      };

      recognition.onend = () => {
        const spoken = finalTranscript;
        cleanupHold();
        if (spoken) sendTurn(spoken);
        else setStatus('Thầy chưa nghe thấy tiếng. Con giữ nút nói rồi nói rõ hơn nhé.');
      };

      recognition.start();
    } catch (_) {
      cleanupHold();
      setStatus('Không bật được micro. Con có thể dùng ô nhập hoặc gợi ý nhanh bên dưới.');
    }
  }

  function stopHold() {
    if (!activeHold || !activeRecognition) return;
    try {
      activeRecognition.stop();
    } catch (_) {
      const spoken = finalTranscript;
      cleanupHold();
      if (spoken) sendTurn(spoken);
    }
  }

  pttBtn.addEventListener('pointerdown', (e) => {
    if (e && e.preventDefault) e.preventDefault();
    startHold();
  });
  pttBtn.addEventListener('pointerup', stopHold);
  pttBtn.addEventListener('pointerleave', stopHold);
  pttBtn.addEventListener('pointercancel', stopHold);
  pttBtn.addEventListener('keydown', (e) => {
    if (e && (e.key === ' ' || e.key === 'Enter') && !e.repeat) {
      e.preventDefault();
      startHold();
    }
  });
  pttBtn.addEventListener('keyup', (e) => {
    if (e && (e.key === ' ' || e.key === 'Enter')) stopHold();
  });
  pttBtn.addEventListener('blur', stopHold);

  if (form && textInput) {
    form.addEventListener('submit', (e) => {
      if (e && e.preventDefault) e.preventDefault();
      const val = textInput.value.trim();
      if (!val) return;
      textInput.value = '';
      sendTurn(val);
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      releaseAudio();
      sendTurn('đặt lại');
    });
  }

  if (suggestionsEl && Array.isArray(suggestionsEl.children)) {
    for (const btn of suggestionsEl.children) {
      const utterance = btn.getAttribute ? btn.getAttribute('data-utterance') : btn.textContent;
      if (utterance) btn.addEventListener('click', () => sendTurn(utterance));
    }
  }
}

initMrBitTutor();
