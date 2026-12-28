'use strict';

(() => {
  const mic = document.getElementById('mic');
  const status = document.getElementById('voice-status');
  const input = document.getElementById('request');
  const reply = document.getElementById('reply');
  const tables = document.getElementById('tables');
  const respond = voiceIntent.createSession();
  const sampleRate = 16000;
  const maxSeconds = 12;
  const idle = 'Mic đang tắt';
  const micError = 'Thầy chưa nghe rõ. Em thử lại hoặc nhập bằng chữ nhé.';
  let current;

  function stopMic(turn, wipe = true) {
    clearTimeout(turn.timer);
    turn.stream?.getTracks().forEach(track => track.stop());
    turn.stream = null;
    turn.source?.disconnect();
    turn.source = null;
    if (turn.node) {
      turn.node.port.close();
      turn.node.disconnect();
      turn.node = null;
    }
    if (wipe && turn.pcm) turn.pcm.fill(0);
    turn.pcm = null;
    mic.setAttribute('aria-pressed', 'false');
    mic.textContent = 'Bật mic';
  }

  function cancel(message = idle) {
    const turn = current;
    current = null;
    if (turn) {
      turn.controller.abort();
      stopMic(turn);
      turn.audio?.close();
      window.speechSynthesis?.cancel();
    }
    status.textContent = message;
  }

  function begin() {
    cancel();
    const turn = { controller: new AbortController() };
    current = turn;
    // Unlock playback in the button gesture, before waiting for a network reply.
    try {
      turn.audio = new AudioContext({ sampleRate });
      turn.audio.resume().catch(() => {});
    } catch {
      // Typed requests still work without Web Audio.
    }
    return turn;
  }

  async function gateway(turn, type, body) {
    const response = await fetch('/api/learning/voice', {
      method: 'POST',
      headers: { 'Content-Type': type },
      body,
      signal: AbortSignal.any([turn.controller.signal, AbortSignal.timeout(25000)])
    });
    if (!response.ok) {
      if ([401, 403].includes(response.status)) turn.authRequired = true;
      if (response.status === 503) turn.unavailable = true;
      throw new Error('speech unavailable');
    }
    return response;
  }

  function speakLocally(turn, text) {
    const failed = () => {
      if (current === turn) status.textContent = 'Chưa phát được tiếng. Em đọc câu trả lời trên màn hình nhé.';
    };
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'vi-VN';
      utterance.onerror = failed;
      window.speechSynthesis.speak(utterance);
    } catch {
      failed();
    }
  }

  async function answer(turn, intent) {
    const key = respond(intent);
    const text = voiceIntent.replies[key];
    reply.textContent = text;
    status.textContent = idle;
    tables.dataset.topic = key;
    if (key === 'multiply' || key === 'divide') {
      tables.scrollIntoView({ block: 'nearest' });
    } else if (key === 'practice') {
      document.getElementById('luyen-tap').scrollIntoView({ block: 'nearest' });
    } else if (key === 'lesson') {
      document.getElementById('bai-5').scrollIntoView({ block: 'nearest' });
    }

    if (!turn.audio) return speakLocally(turn, text);
    try {
      const response = await gateway(turn, 'application/json', JSON.stringify({ reply: key }));
      const buffer = await turn.audio.decodeAudioData(await response.arrayBuffer());
      if (current !== turn) return;
      if (turn.audio.state !== 'running') throw new Error('playback blocked');
      const player = turn.audio.createBufferSource();
      player.buffer = buffer;
      player.connect(turn.audio.destination);
      player.start();
    } catch {
      if (current === turn) speakLocally(turn, text);
    }
  }

  async function finish(turn) {
    if (current !== turn || !turn.pcm) return;
    const pcm = turn.pcm.subarray(0, turn.length);
    stopMic(turn, false);
    status.textContent = 'Đã tắt mic. Thầy đang xử lý…';
    try {
      if (!pcm.length) throw new Error('no audio');
      const response = await gateway(turn, 'application/octet-stream', pcm);
      const { intent } = await response.json();
      if (current === turn) await answer(turn, intent);
    } catch {
      if (current !== turn) return;
      if (turn.authRequired) return cancel('Cần đăng nhập ở trang Dịch để dùng mic. Em vẫn có thể nhập bằng chữ.');
      if (turn.unavailable) return cancel('Nhận dạng giọng nói chưa sẵn sàng. Em nhập bằng chữ nhé.');
      cancel(micError);
    } finally {
      pcm.fill(0);
    }
  }

  async function listen() {
    const turn = begin();
    turn.opening = true;
    mic.textContent = 'Hủy';
    status.textContent = 'Đang mở mic…';
    try {
      if (turn.audio.sampleRate !== sampleRate) throw new Error('unsupported sample rate');
      await turn.audio.audioWorklet.addModule('/learning-mic.js');
      if (current !== turn) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (current !== turn) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      turn.stream = stream;
      const failed = () => {
        if (current === turn && turn.stream) cancel(micError);
      };
      stream.getAudioTracks()[0].onended = failed;
      turn.source = turn.audio.createMediaStreamSource(stream);
      turn.node = new AudioWorkletNode(turn.audio, 'learning-mic', { numberOfOutputs: 0 });
      turn.node.onprocessorerror = failed;
      turn.pcm = new Int16Array(sampleRate * maxSeconds);
      turn.length = 0;
      turn.node.port.onmessage = ({ data }) => {
        if (!turn.pcm) return;
        const chunk = data.subarray(0, turn.pcm.length - turn.length);
        turn.pcm.set(chunk, turn.length);
        turn.length += chunk.length;
        if (turn.length === turn.pcm.length) finish(turn);
      };
      turn.source.connect(turn.node);
      turn.timer = setTimeout(() => finish(turn), maxSeconds * 1000);
      turn.opening = false;
      mic.setAttribute('aria-pressed', 'true');
      mic.textContent = 'Dừng mic';
      status.textContent = 'Đang nghe… Bấm để dừng.';
    } catch {
      if (current === turn) cancel(micError);
    }
  }

  mic.addEventListener('click', () => {
    if (current?.opening) return cancel();
    if (current?.pcm) return finish(current);
    return listen();
  });

  document.getElementById('ask').addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    input.value = '';
    if (text) return answer(begin(), voiceIntent.parse(text));
  });

  window.addEventListener('pagehide', () => cancel());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancel();
  });
})();
