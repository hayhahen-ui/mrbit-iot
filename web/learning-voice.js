'use strict';

(() => {
  const mic = document.getElementById('mic');
  const status = document.getElementById('voice-status');
  const input = document.getElementById('request');
  const reply = document.getElementById('reply');
  const tables = document.getElementById('tables');
  const roadmap = document.getElementById('lo-trinh-lop-3');
  const respond = voiceIntent.createSession();
  const sampleRate = 16000;
  const maxSeconds = 12;
  const idle = 'Mic đang tắt';
  const typeInstead = ' Em có thể nhập bằng chữ nhé.';
  const noAudio = 'Thầy chưa nhận được tiếng từ mic. Em kiểm tra mic rồi thử lại.';
  const noPlayback = 'Chưa phát được tiếng. Em đọc câu trả lời trên màn hình và có thể nhập tiếp bằng chữ nhé.';
  let current;

  function stopMic(turn, wipe = true) {
    clearTimeout(turn.micTimer);
    if (turn.audio) turn.audio.onstatechange = null;
    turn.stream?.getTracks().forEach(track => track.stop());
    turn.stream = null;
    turn.source?.disconnect();
    turn.source = null;
    if (turn.node) {
      turn.node.port.close();
      turn.node.disconnect();
      turn.node = null;
    }
    if (wipe) turn.pcm?.fill(0);
    turn.pcm = null;
    mic.setAttribute('aria-pressed', 'false');
    mic.textContent = 'Bật mic';
  }

  function cancel(message = idle) {
    const turn = current;
    current = null;
    if (turn) {
      turn.controller.abort();
      clearTimeout(turn.speechTimer);
      stopMic(turn);
      if (turn.audio && turn.audio.state !== 'closed') void turn.audio.close().catch(() => {});
      window.speechSynthesis?.cancel();
    }
    status.textContent = message;
  }

  function begin() {
    cancel();
    const turn = { controller: new AbortController() };
    current = turn;
    // Use the device's sample rate for capture. The worklet converts to 16 kHz.
    // Unlock playback in the gesture, before waiting for any network response.
    try {
      turn.audio = new AudioContext();
      turn.resumed = turn.audio.resume().catch(() => {});
    } catch {
      // The typed response can use browser speech or stay on screen.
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
    if (!response.ok) throw Object.assign(new Error('speech request failed'), { status: response.status });
    return response;
  }

  function speakLocally(turn, text) {
    status.textContent = 'Chưa phát được giọng của thầy. Đang thử giọng của trình duyệt. Em có thể đọc và nhập bằng chữ nhé.';
    const failed = () => {
      if (current === turn) cancel(noPlayback);
    };
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'vi-VN';
      utterance.onstart = () => {
        if (current !== turn) return;
        status.textContent = 'Đang dùng giọng của trình duyệt. Em cũng có thể đọc và nhập bằng chữ nhé.';
      };
      utterance.onerror = failed;
      utterance.onend = () => {
        if (current === turn) cancel('Đã dùng giọng của trình duyệt. Em cũng có thể đọc và nhập bằng chữ nhé.');
      };
      turn.speechTimer = setTimeout(failed, 20000);
      window.speechSynthesis.speak(utterance);
    } catch {
      failed();
    }
  }

  async function answer(turn, intent) {
    const key = respond(intent);
    const text = voiceIntent.replies[key];
    reply.textContent = text;
    tables.dataset.topic = key;
    if (key === 'multiply' || key === 'divide') {
      tables.scrollIntoView({ block: 'nearest' });
    } else if (key === 'practice') {
      document.getElementById('luyen-tap').scrollIntoView({ block: 'nearest' });
    } else if (key === 'lesson') {
      document.getElementById('bai-5').scrollIntoView({ block: 'nearest' });
    } else if (key === 'roadmap') {
      roadmap.hidden = false;
      roadmap.scrollIntoView({ block: 'nearest' });
    }

    if (!turn.audio) return speakLocally(turn, text);
    status.textContent = 'Đang chuẩn bị giọng đọc…';
    try {
      const response = await gateway(turn, 'application/json', JSON.stringify({ reply: key }));
      const buffer = await turn.audio.decodeAudioData(await response.arrayBuffer());
      if (current !== turn) return;
      if (turn.audio.state !== 'running') throw new Error('playback blocked');
      const player = turn.audio.createBufferSource();
      player.buffer = buffer;
      player.connect(turn.audio.destination);
      player.onended = () => {
        if (current === turn) cancel();
      };
      turn.audio.onstatechange = () => {
        if (current === turn && turn.audio.state !== 'running') cancel(noPlayback);
      };
      player.start();
      status.textContent = 'Thầy đang đọc…';
    } catch {
      if (current === turn) speakLocally(turn, text);
    }
  }

  function asrError(error) {
    switch (error.status) {
      case 401:
      case 403: return 'Em cần đăng nhập ở trang Dịch để dùng mic.';
      case 422: return 'Thầy chưa nghe rõ. Em thử nói lại gần mic hơn nhé.';
      case 429: return 'Thầy đang nhận nhiều yêu cầu. Em thử lại sau nhé.';
      case 503: return 'Dịch vụ nhận dạng giọng nói chưa sẵn sàng.';
      default:
        return error.name === 'TimeoutError'
          ? 'Thầy chờ nhận dạng giọng nói quá lâu.'
          : 'Thầy chưa nhận dạng được giọng nói. Em thử lại nhé.';
    }
  }

  async function finish(turn) {
    if (current !== turn || !turn.pcm) return;
    const pcm = turn.pcm.subarray(0, turn.length);
    stopMic(turn, false);
    status.textContent = 'Đã tắt mic. Thầy đang nhận dạng giọng nói…';
    try {
      const response = await gateway(turn, 'application/octet-stream', pcm);
      const result = await response.json();
      if (!Object.hasOwn(result, 'intent')) throw new Error('invalid recognition reply');
      if (current === turn) return answer(turn, result.intent);
    } catch (error) {
      if (current === turn) cancel(asrError(error) + typeInstead);
    } finally {
      pcm.fill(0);
    }
  }

  async function listen() {
    const turn = begin();
    turn.opening = true;
    mic.textContent = 'Hủy';
    status.textContent = 'Đang mở mic…';
    const failed = (message = noAudio) => {
      if (current === turn) cancel(message + typeInstead);
    };
    try {
      if (!globalThis.navigator?.mediaDevices?.getUserMedia || !turn.audio?.audioWorklet) {
        return failed('Trình duyệt chưa mở được mic. Em thử trang HTTPS trên trình duyệt hỗ trợ mic.');
      }
      turn.micTimer = setTimeout(() => failed('Mở mic quá lâu. Em kiểm tra quyền truy cập mic.'), 15000);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (current !== turn) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      turn.stream = stream;
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState === 'ended') return failed();
      track.onended = track.onmute = () => failed('Mic đã ngắt. Em kiểm tra kết nối hoặc quyền dùng mic.');
      await Promise.all([turn.resumed, turn.audio.audioWorklet.addModule('/learning-mic.js')]);
      if (current !== turn) return;
      if (turn.audio.state !== 'running') return failed('Trình duyệt chưa cho phép thu tiếng từ mic.');
      turn.audio.onstatechange = () => {
        if (turn.audio.state !== 'running') failed('Trình duyệt đã dừng thu tiếng từ mic.');
      };
      turn.source = turn.audio.createMediaStreamSource(stream);
      turn.node = new AudioWorkletNode(turn.audio, 'learning-mic', {
        channelCount: 1,
        channelCountMode: 'explicit',
        outputChannelCount: [1]
      });
      turn.node.onprocessorerror = () => failed();
      turn.pcm = new Int16Array(sampleRate * maxSeconds);
      turn.length = 0;
      turn.node.port.onmessage = ({ data }) => {
        if (!turn.pcm || !data.length) return;
        if (turn.opening) {
          turn.opening = false;
          clearTimeout(turn.micTimer);
          turn.micTimer = setTimeout(() => finish(turn), maxSeconds * 1000);
          mic.setAttribute('aria-pressed', 'true');
          mic.textContent = 'Dừng mic';
          status.textContent = 'Đang nghe… Bấm để dừng.';
        }
        const chunk = data.subarray(0, turn.pcm.length - turn.length);
        turn.pcm.set(chunk, turn.length);
        turn.length += chunk.length;
        if (turn.length === turn.pcm.length) finish(turn);
      };
      turn.source.connect(turn.node);
      turn.node.connect(turn.audio.destination);
      clearTimeout(turn.micTimer);
      turn.micTimer = setTimeout(() => failed(), 3000);
    } catch (error) {
      if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
        failed('Mic chưa được cấp quyền. Em kiểm tra quyền mic của trang rồi thử lại.');
      } else if (error.name === 'NotFoundError' || error.name === 'NotReadableError') {
        failed('Chưa mở được thiết bị mic. Em kiểm tra mic đã kết nối và đang rảnh.');
      } else {
        failed();
      }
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
    return answer(begin(), text ? voiceIntent.parse(text) : { clarify: true });
  });

  window.addEventListener('pagehide', () => cancel());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && current) cancel('Đã dừng mic hoặc giọng đọc khi em rời trang.' + typeInstead);
  });
})();
