'use strict';

(() => {
  const mic = document.getElementById('mic');
  const status = document.getElementById('voice-status');
  const input = document.getElementById('request');
  const reply = document.getElementById('reply');
  const tables = document.getElementById('tables');
  const roadmapEl = document.getElementById('roadmap-stages');
  const respond = voiceIntent.createSession();
  const targetSampleRate = 16000;
  const maxSeconds = 12;
  const speechFinalWaitMs = 1500;
  const minDurationMs = 250;
  const minRms = 64;
  const minPeak = 128;
  const idle = 'Mic đang tắt';
  const micError = 'Thầy chưa nghe rõ. Em thử lại hoặc nhập bằng chữ nhé.';
  const fallbackReply = 'Thầy chưa xử lý được lượt này. Em thử lại hoặc nhập bằng chữ như “Toán lớp 3”, “lộ trình học Toán lớp 3”, “bảng nhân 3” nhé.';
  let current;

  function clampPcm16(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.max(-32768, Math.min(32767, Math.round(value)));
  }

  function resamplePcm16(inputSamples, fromRate, toRate = targetSampleRate) {
    if (!inputSamples || !inputSamples.length) return new Int16Array(0);
    const srcRate = Number(fromRate) > 0 ? Number(fromRate) : toRate;
    const dstRate = Number(toRate) > 0 ? Number(toRate) : targetSampleRate;
    if (srcRate === dstRate) {
      const out = new Int16Array(inputSamples.length);
      for (let i = 0; i < inputSamples.length; i++) out[i] = clampPcm16(inputSamples[i]);
      return out;
    }
    const ratio = srcRate / dstRate;
    const outLength = Math.max(1, Math.floor(inputSamples.length / ratio));
    const out = new Int16Array(outLength);
    if (ratio > 1) {
      // Box-average downsampling reduces aliasing from 44.1/48 kHz device mics.
      for (let i = 0; i < outLength; i++) {
        const start = i * ratio;
        const end = Math.min(inputSamples.length, (i + 1) * ratio);
        const first = Math.floor(start);
        const last = Math.min(inputSamples.length - 1, Math.floor(end));
        let sum = 0;
        let weight = 0;
        for (let j = first; j <= last; j++) {
          const left = Math.max(start, j);
          const right = Math.min(end, j + 1);
          const w = Math.max(0, right - left);
          if (w > 0) {
            sum += inputSamples[j] * w;
            weight += w;
          }
        }
        out[i] = weight > 0 ? clampPcm16(sum / weight) : 0;
      }
    } else {
      for (let i = 0; i < outLength; i++) {
        const pos = i * ratio;
        const idx = Math.min(inputSamples.length - 1, Math.floor(pos));
        const next = Math.min(inputSamples.length - 1, idx + 1);
        const frac = pos - idx;
        out[i] = clampPcm16(inputSamples[idx] + (inputSamples[next] - inputSamples[idx]) * frac);
      }
    }
    return out;
  }

  function assessPcm(pcm, sampleRate = targetSampleRate) {
    if (!pcm || !pcm.length) {
      return { ok: false, reason: 'empty', message: 'Thầy chưa thu được âm thanh nào. Em bấm mic, nói gần hơn hoặc nhập bằng chữ nhé.' };
    }
    const minSamples = Math.floor((sampleRate * minDurationMs) / 1000);
    if (pcm.length < minSamples) {
      return { ok: false, reason: 'too_short', message: 'Em nói hơi ngắn nên thầy chưa nghe kịp. Em bấm mic nói rõ hơn hoặc nhập bằng chữ nhé.' };
    }
    let sum = 0;
    let squares = 0;
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const sample = pcm[i];
      sum += sample;
      squares += sample * sample;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
    }
    const mean = sum / pcm.length;
    const acRms = Math.sqrt(Math.max(0, squares / pcm.length - mean * mean));
    if (peak === 0) {
      return { ok: false, reason: 'all_zero', message: 'Micro chỉ gửi tín hiệu im lặng (toàn số 0). Em kiểm tra micro, tắt chế độ câm rồi thử lại, hoặc nhập bằng chữ nhé.' };
    }
    if (peak < minPeak || acRms < minRms) {
      return { ok: false, reason: 'too_quiet', message: 'Âm thanh hơi nhỏ nên thầy chưa nghe rõ. Em kiểm tra mic, nói gần hơn hoặc nhập bằng chữ nhé.' };
    }
    return { ok: true, durationMs: Math.round((pcm.length * 1000) / sampleRate), rms: Math.round(acRms), peak };
  }

  function describeSpeechError(errOrCode) {
    const code = typeof errOrCode === 'string'
      ? errOrCode
      : (errOrCode && errOrCode.error ? String(errOrCode.error) : '');
    if (code === 'not-allowed' || code === 'permission-denied') {
      return 'Trình duyệt chưa được phép dùng micro (not-allowed). Em mở quyền micro cho trang này rồi thử lại, hoặc nhập bằng chữ nhé.';
    }
    if (code === 'service-not-allowed') {
      return 'Dịch vụ nhận dạng giọng nói đang bị trình duyệt chặn (service-not-allowed). Thầy sẽ chuyển sang thu âm trực tiếp hoặc em nhập bằng chữ nhé.';
    }
    if (code === 'audio-capture') {
      return 'Chưa thu được âm thanh từ micro (audio-capture). Em kiểm tra micro đang cắm, không bị ứng dụng khác dùng, hoặc nhập bằng chữ nhé.';
    }
    if (code === 'network') {
      return 'Lỗi mạng khi nhận dạng giọng nói (network). Thầy sẽ chuyển sang thu âm trực tiếp hoặc em nhập bằng chữ nhé.';
    }
    if (code === 'no-speech') {
      return 'Thầy chưa nghe thấy lời nói nào (no-speech). Em bấm mic nói gần hơn hoặc nhập bằng chữ nhé.';
    }
    if (code === 'aborted') {
      return 'Lượt nghe đã dừng giữa chừng (aborted). Em bấm lại để thử hoặc nhập bằng chữ nhé.';
    }
    if (code === 'language-not-supported') {
      return 'Trình duyệt chưa hỗ trợ nhận dạng tiếng Việt (language-not-supported). Thầy sẽ chuyển sang thu âm trực tiếp hoặc em nhập bằng chữ nhé.';
    }
    return 'Nhận dạng giọng nói gặp lỗi không xác định. Thầy sẽ chuyển sang thu âm trực tiếp hoặc em nhập bằng chữ nhé.';
  }

  function describeMicError(err) {
    const name = err && err.name ? String(err.name) : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Trình duyệt chưa được phép dùng micro. Em mở quyền micro cho trang này rồi thử lại, hoặc nhập bằng chữ nhé.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Chưa tìm thấy micro trên thiết bị. Em kiểm tra tai nghe/micro rồi thử lại, hoặc nhập bằng chữ nhé.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Micro đang bị ứng dụng khác dùng hoặc tạm lỗi. Em đóng ứng dụng kia rồi thử lại, hoặc nhập bằng chữ nhé.';
    }
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
      return 'Micro chưa hỗ trợ cấu hình âm thanh yêu cầu. Em thử lại hoặc nhập bằng chữ nhé.';
    }
    if (name === 'SecurityError') {
      return 'Trình duyệt chặn micro vì lý do bảo mật (cần kết nối HTTPS). Em vẫn có thể nhập bằng chữ nhé.';
    }
    if (name === 'AbortError') {
      return 'Đã dừng mở micro giữa chừng. Em bấm lại để thử hoặc nhập bằng chữ nhé.';
    }
    if (err && err.message === 'insecure_context') {
      return 'Trang chưa chạy trên kết nối bảo mật HTTPS nên trình duyệt không mở micro. Em vẫn có thể nhập bằng chữ nhé.';
    }
    if (err && err.message === 'no_media_devices') {
      return 'Trình duyệt này chưa hỗ trợ micro trực tiếp. Em dùng Chrome/Safari mới hoặc nhập bằng chữ nhé.';
    }
    if (err && err.message === 'audio_closed') {
      return 'Âm thanh trình duyệt đã bị đóng. Em bấm lại nút mic hoặc nhập bằng chữ nhé.';
    }
    if (err && err.message === 'audio_not_running') {
      return 'Âm thanh trình duyệt đang bị tạm dừng nên chưa thu được. Em bấm lại nút mic hoặc nhập bằng chữ nhé.';
    }
    if (err && err.message === 'no_capture_backend') {
      return 'Trình duyệt chưa hỗ trợ thu âm trực tiếp. Em hãy nhập câu hỏi bằng chữ nhé.';
    }
    return micError;
  }

  function describeHttpError(statusCode, code) {
    if (statusCode === 401 || statusCode === 403) {
      return 'Cần đăng nhập ở trang Dịch để dùng mic. Em vẫn có thể nhập bằng chữ.';
    }
    if (statusCode === 503) {
      return 'Nhận dạng giọng nói chưa sẵn sàng trên máy chủ. Em nhập bằng chữ nhé.';
    }
    if (statusCode === 422 || code === 'no_speech') {
      return 'Thầy chưa nghe rõ chữ nào. Em nói gần micro hơn hoặc nhập bằng chữ nhé.';
    }
    if (statusCode === 413 || code === 'payload_too_large') {
      return 'Lượt nói hơi dài (tối đa 12 giây). Em nói ngắn lại hoặc nhập bằng chữ nhé.';
    }
    if (statusCode === 429) {
      return 'Em gửi hơi nhanh rồi. Nghỉ vài giây rồi thử lại hoặc nhập bằng chữ nhé.';
    }
    if (statusCode === 400 || code === 'unsupported_audio_format' || code === 'invalid_pcm') {
      return 'Định dạng âm thanh chưa hợp lệ. Em thử nói lại hoặc nhập bằng chữ nhé.';
    }
    if (statusCode === 504 || code === 'speech_timeout') {
      return 'Máy chủ nhận giọng phản hồi chậm. Em thử lại hoặc nhập bằng chữ nhé.';
    }
    if (statusCode >= 500) {
      return 'Dịch vụ nhận giọng đang bận. Em thử lại sau hoặc nhập bằng chữ nhé.';
    }
    return micError;
  }

  function ensureReplyText(text) {
    const clean = typeof text === 'string' && text.trim() ? text.trim() : fallbackReply;
    reply.textContent = clean;
    return clean;
  }

  function renderRoadmap(visible) {
    if (!roadmapEl) return;
    roadmapEl.replaceChildren();
    if (!visible || !voiceIntent.roadmaps || !Array.isArray(voiceIntent.roadmaps.math3)) {
      roadmapEl.hidden = true;
      return;
    }
    for (const item of voiceIntent.roadmaps.math3) {
      const li = document.createElement('li');
      li.className = item.status === 'ready' ? 'is-ready' : 'is-upcoming';
      const title = document.createElement('strong');
      title.textContent = `Chặng ${item.stage}: ${item.title}`;
      const badge = document.createElement('small');
      badge.textContent = item.badge;
      const goal = document.createElement('span');
      goal.textContent = item.goal;
      li.append(title, badge, goal);
      roadmapEl.append(li);
    }
    roadmapEl.hidden = false;
  }

  function stopMic(turn, wipe = true) {
    clearTimeout(turn.timer);
    turn.timer = null;
    if (turn.audio && turn.audioStateHandler) {
      try {
        turn.audio.removeEventListener?.('statechange', turn.audioStateHandler);
      } catch {
        // ignore listener cleanup errors
      }
      turn.audioStateHandler = null;
    }
    if (turn.stream) {
      turn.stream.getTracks().forEach(track => {
        track.onended = null;
        try { track.stop(); } catch { /* ignore */ }
      });
      turn.stream = null;
    }
    if (turn.source) {
      try { turn.source.disconnect(); } catch { /* ignore */ }
      turn.source = null;
    }
    if (turn.node) {
      try { turn.node.port?.close?.(); } catch { /* ignore */ }
      try { turn.node.onaudioprocess = null; } catch { /* ignore */ }
      try { turn.node.disconnect(); } catch { /* ignore */ }
      turn.node = null;
    }
    if (turn.sink) {
      try { turn.sink.disconnect(); } catch { /* ignore */ }
      turn.sink = null;
    }
    if (wipe && turn.pcm) turn.pcm.fill(0);
    turn.pcm = null;
    mic.setAttribute('aria-pressed', 'false');
    mic.textContent = 'Bật mic';
  }

  function cleanupWebSpeech(turn, abortRec = false) {
    if (turn.stopTimer) {
      clearTimeout(turn.stopTimer);
      turn.stopTimer = null;
    }
    if (turn.maxTimer) {
      clearTimeout(turn.maxTimer);
      turn.maxTimer = null;
    }
    if (turn.rec) {
      const rec = turn.rec;
      turn.rec = null;
      try { rec.onresult = null; } catch { /* ignore */ }
      try { rec.onerror = null; } catch { /* ignore */ }
      try { rec.onend = null; } catch { /* ignore */ }
      try {
        if (abortRec && typeof rec.abort === 'function') rec.abort();
        else if (typeof rec.stop === 'function') rec.stop();
      } catch {
        // ignore stop/abort errors on detached recognizer
      }
    }
  }

  function cancel(message = idle, updateReply = false) {
    const turn = current;
    current = null;
    if (turn) {
      turn.cancelled = true;
      turn.settled = true;
      turn.controller.abort();
      cleanupWebSpeech(turn, true);
      stopMic(turn, true);
      if (turn.audio) {
        try { turn.audio.close?.()?.catch?.(() => {}); } catch { /* ignore */ }
        turn.audio = null;
      }
      try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    }
    status.textContent = message || idle;
    if (updateReply) ensureReplyText(message);
  }

  function createAudioContext() {
    const Ctor = typeof AudioContext === 'function'
      ? AudioContext
      : (typeof window !== 'undefined' && typeof window.webkitAudioContext === 'function'
        ? window.webkitAudioContext
        : null);
    if (!Ctor) return null;
    try {
      // Never force sampleRate: use the device's native rate and resample to 16 kHz PCM16.
      return new Ctor();
    } catch {
      return null;
    }
  }

  async function ensureAudioRunning(audio) {
    if (!audio) return false;
    if (audio.state === 'closed') throw new Error('audio_closed');
    if ((audio.state === 'suspended' || audio.state === 'interrupted') && typeof audio.resume === 'function') {
      await audio.resume();
    }
    if (audio.state === 'closed') throw new Error('audio_closed');
    return audio.state === 'running';
  }

  function begin() {
    cancel();
    const turn = { controller: new AbortController(), settled: false, stopping: false };
    current = turn;
    // Create and unlock AudioContext inside the user gesture; callers await resumePromise.
    turn.audio = createAudioContext();
    if (turn.audio && (turn.audio.state === 'suspended' || turn.audio.state === 'interrupted') && typeof turn.audio.resume === 'function') {
      turn.resumePromise = ensureAudioRunning(turn.audio).catch(err => {
        turn.resumeError = err;
        return false;
      });
    } else {
      turn.resumePromise = null;
    }
    return turn;
  }

  async function gateway(turn, headers, body) {
    const signals = [turn.controller.signal];
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      signals.push(AbortSignal.timeout(25000));
    }
    const signal = signals.length > 1 && typeof AbortSignal.any === 'function'
      ? AbortSignal.any(signals)
      : turn.controller.signal;
    const response = await fetch('/api/learning/voice', {
      method: 'POST',
      headers,
      body,
      signal
    });
    if (!response) throw new Error('empty_response');
    if (!response.ok) {
      let code = '';
      try {
        const errBody = await response.json();
        if (errBody && typeof errBody.code === 'string') code = errBody.code;
      } catch {
        // ignore non-JSON error body
      }
      const err = new Error(code || 'speech_unavailable');
      err.httpStatus = response.status;
      err.serverCode = code;
      throw err;
    }
    return response;
  }

  function speakLocally(turn, text) {
    const failed = () => {
      if (current === turn) status.textContent = 'Chưa phát được tiếng. Em đọc câu trả lời trên màn hình nhé.';
    };
    if (typeof SpeechSynthesisUtterance !== 'function' || !window.speechSynthesis || typeof window.speechSynthesis.speak !== 'function') {
      failed();
      return;
    }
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
    let key = 'outside';
    try {
      key = respond(intent);
    } catch {
      key = 'outside';
    }
    const text = ensureReplyText(
      typeof voiceIntent.replyText === 'function' ? voiceIntent.replyText(key) : voiceIntent.replies[key]
    );
    status.textContent = idle;
    if (tables && tables.dataset) tables.dataset.topic = key;
    renderRoadmap(key === 'roadmap');
    if (key === 'multiply' || key === 'divide') {
      tables?.scrollIntoView?.({ block: 'nearest' });
    } else if (key === 'practice') {
      document.getElementById('luyen-tap')?.scrollIntoView?.({ block: 'nearest' });
    } else if (key === 'lesson') {
      document.getElementById('bai-5')?.scrollIntoView?.({ block: 'nearest' });
    } else if (key === 'roadmap') {
      roadmapEl?.scrollIntoView?.({ block: 'nearest' });
    }

    if (!turn.audio) return speakLocally(turn, text);
    try {
      await ensureAudioRunning(turn.audio);
      if (current !== turn) return;
      const response = await gateway(
        turn,
        { 'Content-Type': 'application/json' },
        JSON.stringify({ reply: key })
      );
      const buffer = await turn.audio.decodeAudioData(await response.arrayBuffer());
      if (current !== turn) return;
      if (turn.audio.state !== 'running') throw new Error('playback_blocked');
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
    const rawPcm = turn.pcm.subarray(0, turn.length);
    const inputRate = turn.inputSampleRate || targetSampleRate;
    stopMic(turn, false);
    status.textContent = 'Đã tắt mic. Thầy đang xử lý…';
    let pcm16 = null;
    try {
      pcm16 = resamplePcm16(rawPcm, inputRate, targetSampleRate);
      const check = assessPcm(pcm16, targetSampleRate);
      if (!check.ok) {
        return cancel(check.message, true);
      }
      const response = await gateway(
        turn,
        {
          'Content-Type': 'application/octet-stream',
          'X-Audio-Sample-Rate': String(targetSampleRate),
          'X-Audio-Channels': '1',
          'X-Audio-Encoding': 'pcm16'
        },
        pcm16
      );
      let payload;
      try {
        payload = await response.json();
      } catch {
        return cancel('Phản hồi nhận giọng bị lỗi định dạng. Em thử lại hoặc nhập bằng chữ nhé.', true);
      }
      if (!payload || typeof payload !== 'object' || !Object.hasOwn(payload, 'intent')) {
        return cancel('Phản hồi nhận giọng thiếu dữ liệu ý định. Em thử lại hoặc nhập bằng chữ nhé.', true);
      }
      if (current === turn) await answer(turn, payload.intent);
    } catch (err) {
      if (current !== turn) return;
      if (err && err.name === 'TimeoutError') {
        return cancel(describeHttpError(504, 'speech_timeout'), true);
      }
      if (err && Number.isInteger(err.httpStatus)) {
        return cancel(describeHttpError(err.httpStatus, err.serverCode), true);
      }
      if (err && err.name === 'TypeError') {
        return cancel('Mạng tạm thời gián đoạn. Em thử lại hoặc nhập bằng chữ nhé.', true);
      }
      cancel(micError, true);
    } finally {
      rawPcm.fill(0);
      if (pcm16) pcm16.fill(0);
    }
  }

  async function requestMicStream() {
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      throw new Error('insecure_context');
    }
    if (!media || typeof media.getUserMedia !== 'function') {
      throw new Error('no_media_devices');
    }
    try {
      return await media.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
      });
    } catch (err) {
      if (err && (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError')) {
        return media.getUserMedia({ audio: true });
      }
      throw err;
    }
  }

  async function setupCaptureNode(turn, inputRate) {
    const pushChunk = (chunk) => {
      if (!turn.pcm || !chunk || !chunk.length) return;
      const room = turn.pcm.length - turn.length;
      if (room <= 0) return;
      const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
      turn.pcm.set(slice, turn.length);
      turn.length += slice.length;
      if (turn.length >= turn.pcm.length) finish(turn);
    };
    const failed = () => {
      if (current === turn && turn.stream) cancel(micError, true);
    };

    if (turn.audio.audioWorklet && typeof turn.audio.audioWorklet.addModule === 'function' && typeof AudioWorkletNode === 'function') {
      try {
        await turn.audio.audioWorklet.addModule('/learning-mic.js');
        if (current !== turn) return false;
        turn.node = new AudioWorkletNode(turn.audio, 'learning-mic', { numberOfOutputs: 0 });
        turn.node.onprocessorerror = failed;
        turn.node.port.onmessage = ({ data }) => pushChunk(data);
        turn.source.connect(turn.node);
        return true;
      } catch {
        // Fall through to ScriptProcessorNode fallback if AudioWorklet is unavailable.
      }
    }

    if (typeof turn.audio.createScriptProcessor === 'function') {
      const processor = turn.audio.createScriptProcessor(4096, 1, 1);
      const gain = typeof turn.audio.createGain === 'function' ? turn.audio.createGain() : null;
      if (gain && gain.gain) gain.gain.value = 0;
      processor.onaudioprocess = (event) => {
        if (!turn.pcm || !event || !event.inputBuffer) return;
        const floatSamples = event.inputBuffer.getChannelData(0);
        const pcm = new Int16Array(floatSamples.length);
        for (let i = 0; i < floatSamples.length; i++) {
          const val = floatSamples[i];
          if (!Number.isFinite(val)) pcm[i] = 0;
          else {
            const clamped = Math.max(-1, Math.min(1, val));
            pcm[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
          }
        }
        pushChunk(pcm);
        pcm.fill(0);
      };
      turn.node = processor;
      turn.sink = gain;
      turn.source.connect(processor);
      if (gain && turn.audio.destination) {
        processor.connect(gain);
        gain.connect(turn.audio.destination);
      }
      return true;
    }

    throw new Error('no_capture_backend');
  }

  function getSpeechRecognitionCtor() {
    if (typeof SpeechRecognition === 'function') return SpeechRecognition;
    if (typeof window !== 'undefined') {
      if (typeof window.SpeechRecognition === 'function') return window.SpeechRecognition;
      if (typeof window.webkitSpeechRecognition === 'function') return window.webkitSpeechRecognition;
    }
    return null;
  }

  function combineTranscript(turn) {
    return [turn.finalText, turn.interimText]
      .map(part => (typeof part === 'string' ? part.trim() : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  function settleWebSpeech(turn, transcript) {
    if (current !== turn || turn.settled) return;
    turn.settled = true;
    turn.stopping = true;
    cleanupWebSpeech(turn, false);
    mic.setAttribute('aria-pressed', 'false');
    mic.textContent = 'Bật mic';
    status.textContent = 'Đang xử lý…';
    const clean = typeof transcript === 'string' ? transcript.trim() : '';
    if (!clean) {
      return cancel(describeSpeechError('no-speech'), true);
    }
    return answer(turn, voiceIntent.parse(clean));
  }

  function fallbackToPcm(turn, code, message) {
    if (current !== turn || turn.settled) return;
    turn.settled = true;
    cleanupWebSpeech(turn, true);
    const notice = message || describeSpeechError(code);
    ensureReplyText(notice);
    status.textContent = notice;

    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      return cancel(`${notice} ${describeMicError(new Error('insecure_context'))}`, true);
    }
    if (!media || typeof media.getUserMedia !== 'function') {
      return cancel(`${notice} ${describeMicError(new Error('no_media_devices'))}`, true);
    }
    const savedAudio = turn.audio || createAudioContext();
    turn.audio = null;
    if (!savedAudio) {
      return cancel(`${notice} ${describeMicError(new Error('no_capture_backend'))}`, true);
    }

    const nextTurn = {
      controller: new AbortController(),
      settled: false,
      stopping: false,
      fallbackNotice: notice,
      audio: savedAudio,
      resumePromise: turn.resumePromise || null,
      resumeError: turn.resumeError || null
    };
    current = nextTurn;
    return startPcmCapture(nextTurn, { notice });
  }

  function requestStopWebSpeech(turn) {
    if (current !== turn || turn.settled || turn.stopping) return;
    if (turn.finalText && !turn.interimText) {
      return settleWebSpeech(turn, turn.finalText);
    }
    turn.stopping = true;
    clearTimeout(turn.maxTimer);
    turn.maxTimer = null;
    mic.setAttribute('aria-pressed', 'false');
    mic.textContent = 'Đang xử lý…';
    status.textContent = 'Đang xử lý…';
    try {
      turn.rec?.stop?.();
    } catch {
      // Wait for onend or stopTimer if stop() throws.
    }
    turn.stopTimer = setTimeout(() => {
      if (current !== turn || turn.settled) return;
      const text = combineTranscript(turn);
      if (text) return settleWebSpeech(turn, text);
      return fallbackToPcm(turn, turn.lastSpeechError || 'no-speech', describeSpeechError(turn.lastSpeechError || 'no-speech'));
    }, speechFinalWaitMs);
  }

  function startWebSpeechTurn(turn, SpeechRecognitionCtor) {
    turn.mode = 'webspeech';
    turn.opening = false;
    turn.finalText = '';
    turn.interimText = '';
    turn.lastSpeechError = null;
    turn.stopTimer = null;
    turn.maxTimer = null;

    let rec;
    try {
      rec = new SpeechRecognitionCtor();
      rec.lang = 'vi-VN';
      rec.interimResults = true;
      rec.continuous = true;
      rec.maxAlternatives = 1;
    } catch (err) {
      return fallbackToPcm(turn, 'unknown', describeSpeechError(err));
    }

    turn.rec = rec;
    rec.onresult = (event) => {
      if (current !== turn || turn.settled) return;
      const results = event && event.results ? event.results : [];
      const finals = [];
      const interims = [];
      for (let i = 0; i < results.length; i++) {
        const res = results[i];
        const text = res && res[0] && typeof res[0].transcript === 'string' ? res[0].transcript.trim() : '';
        if (!text) continue;
        if (res.isFinal) finals.push(text);
        else interims.push(text);
      }
      turn.finalText = finals.join(' ').trim();
      turn.interimText = interims.join(' ').trim();
      if (turn.stopping && turn.finalText) {
        return settleWebSpeech(turn, combineTranscript(turn));
      }
      status.textContent = turn.stopping ? 'Đang xử lý…' : 'Đang nghe… Thả hoặc bấm để dừng.';
    };

    rec.onerror = (event) => {
      if (current !== turn || turn.settled) return;
      const code = event && event.error ? String(event.error) : 'unknown';
      turn.lastSpeechError = code;
      const finalCombined = combineTranscript(turn);
      if (turn.finalText && finalCombined) {
        return settleWebSpeech(turn, finalCombined);
      }
      if (code === 'not-allowed' || code === 'permission-denied') {
        return cancel(describeSpeechError(code), true);
      }
      if (code === 'aborted' && turn.cancelled) {
        return cancel(idle, false);
      }
      return fallbackToPcm(turn, code, describeSpeechError(code));
    };

    rec.onend = () => {
      if (current !== turn || turn.settled) return;
      clearTimeout(turn.stopTimer);
      turn.stopTimer = null;
      clearTimeout(turn.maxTimer);
      turn.maxTimer = null;
      const combined = combineTranscript(turn);
      if (turn.finalText && combined) {
        return settleWebSpeech(turn, combined);
      }
      if (turn.interimText && !turn.lastSpeechError) {
        return settleWebSpeech(turn, turn.interimText);
      }
      const code = turn.lastSpeechError || 'no-speech';
      if (code === 'not-allowed' || code === 'permission-denied') {
        return cancel(describeSpeechError(code), true);
      }
      return fallbackToPcm(turn, code, describeSpeechError(code));
    };

    mic.setAttribute('aria-pressed', 'true');
    mic.textContent = 'Dừng mic';
    status.textContent = 'Đang nghe… Bấm hoặc thả để dừng.';
    turn.maxTimer = setTimeout(() => requestStopWebSpeech(turn), maxSeconds * 1000);

    try {
      rec.start();
    } catch (err) {
      return fallbackToPcm(turn, 'unknown', describeSpeechError(err));
    }
  }

  async function startPcmCapture(turn, options = {}) {
    const notice = options.notice || '';
    turn.mode = 'pcm';
    turn.opening = true;
    mic.textContent = 'Hủy';
    status.textContent = notice ? `${notice} Đang mở mic dự phòng…` : 'Đang mở mic…';
    try {
      if (!turn.audio) throw new Error('no_capture_backend');
      if (turn.resumePromise) {
        await turn.resumePromise;
        turn.resumePromise = null;
        if (current !== turn) return;
        if (turn.resumeError && turn.audio.state !== 'running') {
          throw turn.resumeError;
        }
      }
      const stream = await requestMicStream();
      if (current !== turn) {
        stream.getTracks().forEach(track => { try { track.stop(); } catch { /* ignore */ } });
        return;
      }
      turn.stream = stream;
      const track = stream.getAudioTracks()[0];
      const trackSettings = track && typeof track.getSettings === 'function' ? track.getSettings() : {};
      const running = await ensureAudioRunning(turn.audio);
      if (current !== turn) return;
      if (!running) throw new Error('audio_not_running');

      const inputRate = Number(turn.audio.sampleRate) || Number(trackSettings.sampleRate) || targetSampleRate;
      turn.inputSampleRate = inputRate;
      turn.audioStateHandler = () => {
        if (current === turn && turn.stream && turn.audio && (turn.audio.state === 'closed' || turn.audio.state === 'interrupted')) {
          cancel('Luồng âm thanh bị gián đoạn. Em bấm lại mic hoặc nhập bằng chữ nhé.', true);
        }
      };
      turn.audio.addEventListener?.('statechange', turn.audioStateHandler);

      const failed = () => {
        if (current === turn && turn.stream) cancel('Micro đã ngắt kết nối. Em kiểm tra mic rồi thử lại nhé.', true);
      };
      if (track) track.onended = failed;

      turn.source = turn.audio.createMediaStreamSource(stream);
      turn.pcm = new Int16Array(Math.ceil(inputRate * maxSeconds));
      turn.length = 0;

      const ready = await setupCaptureNode(turn, inputRate);
      if (!ready || current !== turn) return;

      turn.timer = setTimeout(() => finish(turn), maxSeconds * 1000);
      turn.opening = false;
      mic.setAttribute('aria-pressed', 'true');
      mic.textContent = 'Dừng mic';
      status.textContent = notice
        ? `${notice} · Đang nghe dự phòng (${inputRate} Hz → 16 kHz)…`
        : `Đang nghe (${inputRate} Hz → 16 kHz)… Bấm để dừng.`;
    } catch (err) {
      if (current === turn) {
        const micMsg = describeMicError(err);
        cancel(notice ? `${notice} ${micMsg}` : micMsg, true);
      }
    }
  }

  function stopActiveTurn(turn) {
    if (!turn || current !== turn || turn.settled) return;
    if (turn.mode === 'webspeech') return requestStopWebSpeech(turn);
    if (turn.pcm) return finish(turn);
  }

  function listen() {
    const turn = begin();
    const SpeechRecognitionCtor = getSpeechRecognitionCtor();
    if (SpeechRecognitionCtor) {
      return startWebSpeechTurn(turn, SpeechRecognitionCtor);
    }
    return startPcmCapture(turn);
  }

  mic.addEventListener('click', () => {
    if (current?.stopping && !current?.settled) return;
    if (current?.opening) return cancel();
    if (current?.mode === 'webspeech' && !current?.settled) return requestStopWebSpeech(current);
    if (current?.pcm) return finish(current);
    return listen();
  });

  mic.addEventListener('pointerup', () => {
    if (current && !current.opening && !current.stopping) {
      stopActiveTurn(current);
    }
  });
  mic.addEventListener('pointercancel', () => {
    if (current && !current.opening && !current.stopping) {
      stopActiveTurn(current);
    } else if (current?.opening) {
      cancel('Đã hủy lượt thu âm. Em bấm lại mic hoặc nhập bằng chữ nhé.', true);
    }
  });
  mic.addEventListener('touchcancel', () => {
    if (current && !current.opening && !current.stopping) {
      stopActiveTurn(current);
    } else if (current?.opening) {
      cancel('Đã hủy lượt thu âm. Em bấm lại mic hoặc nhập bằng chữ nhé.', true);
    }
  });

  document.getElementById('ask').addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    input.value = '';
    if (!text) {
      ensureReplyText('Em hãy gõ hoặc nói câu hỏi, ví dụ “Toán lớp 3” hoặc “lộ trình học Toán lớp 3” nhé.');
      status.textContent = idle;
      return;
    }
    return answer(begin(), voiceIntent.parse(text));
  });

  window.addEventListener('pagehide', () => cancel());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancel();
  });

  if (typeof window !== 'undefined') {
    window.mrbitLearningAudio = Object.freeze({
      targetSampleRate,
      speechFinalWaitMs,
      resamplePcm16,
      assessPcm,
      describeSpeechError,
      describeMicError,
      describeHttpError
    });
  }
})();
