'use strict';

(() => {
  const sessionWatcher = window.watchSession?.();
  const mic = document.getElementById('mic');
  const status = document.getElementById('voice-status');
  const input = document.getElementById('request');
  const reply = document.getElementById('reply');
  const tables = document.getElementById('tables');
  const roadmapEl = document.getElementById('roadmap-stages');
  const respond = voiceIntent.createSession();
  const handleMath3 = typeof voiceIntentMath3 !== 'undefined' ? voiceIntentMath3.createSession() : null;
  const targetSampleRate = 16000;
  const maxSeconds = 12;
  const speechFinalWaitMs = 1500;
  const minDurationMs = 250;
  const minRms = 64;
  const minPeak = 128;
  const idle = 'Mic đang tắt';
  const micError = 'Thầy chưa nghe rõ. Em nói lại gần mic hơn, chậm hơn hoặc gõ chữ nhé.';
  const fallbackReply = 'Thầy chưa nghe rõ câu này. Em thử nói lại hoặc gõ chữ như “thưa thầy”, “Toán lớp 3”, “bảng nhân 3” nhé.';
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
      return { ok: false, reason: 'empty', message: 'Thầy chưa nghe thấy tiếng nào. Em bấm mic, nói gần hơn hoặc gõ chữ nhé.' };
    }
    const minSamples = Math.floor((sampleRate * minDurationMs) / 1000);
    if (pcm.length < minSamples) {
      return { ok: false, reason: 'too_short', message: 'Em nói nhanh quá nên thầy chưa nghe kịp. Em nói chậm hơn một chút hoặc gõ chữ nhé.' };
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
      return { ok: false, reason: 'all_zero', message: 'Mic đang im lặng. Em nhờ bố mẹ kiểm tra mic có đang tắt không, rồi nói lại hoặc gõ chữ nhé.' };
    }
    if (peak < minPeak || acRms < minRms) {
      return { ok: false, reason: 'too_quiet', message: 'Tiếng hơi nhỏ nên thầy chưa nghe rõ. Em nói to hơn, gần mic hơn hoặc gõ chữ nhé.' };
    }
    return { ok: true, durationMs: Math.round((pcm.length * 1000) / sampleRate), rms: Math.round(acRms), peak };
  }

  function describeSpeechError(errOrCode) {
    const code = typeof errOrCode === 'string'
      ? errOrCode
      : (errOrCode && errOrCode.error ? String(errOrCode.error) : '');
    if (code === 'not-allowed' || code === 'permission-denied') {
      return 'Thầy chưa được mở mic. Em bấm cho phép mic ở đầu trang rồi thử lại, hoặc gõ chữ nhé.';
    }
    if (code === 'service-not-allowed') {
      return 'Cách nghe này đang tạm nghỉ. Thầy đổi sang cách nghe khác cho em, hoặc em gõ chữ nhé.';
    }
    if (code === 'audio-capture') {
      return 'Mic đang bận hoặc chưa cắm kỹ. Em kiểm tra lại mic rồi nói thử, hoặc gõ chữ nhé.';
    }
    if (code === 'network') {
      return 'Mạng đang hơi chập chờn. Thầy thử cách nghe khác cho em, hoặc em gõ chữ nhé.';
    }
    if (code === 'no-speech') {
      return 'Thầy chưa nghe thấy em nói. Em nói to hơn, gần mic hơn hoặc gõ chữ nhé.';
    }
    if (code === 'aborted') {
      return 'Lượt nghe vừa dừng lại. Em bấm mic nói lại hoặc gõ chữ nhé.';
    }
    if (code === 'language-not-supported') {
      return 'Máy chưa nghe được tiếng Việt bằng cách này. Thầy đổi sang cách nghe khác cho em, hoặc em gõ chữ nhé.';
    }
    return 'Thầy chưa nghe rõ lúc này. Thầy thử cách nghe khác cho em, hoặc em gõ chữ nhé.';
  }

  function describeMicError(err) {
    const name = err && err.name ? String(err.name) : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Thầy chưa được mở mic. Em bấm cho phép mic ở đầu trang rồi thử lại, hoặc gõ chữ nhé.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Chưa thấy mic trên máy. Em nhờ bố mẹ kiểm tra tai nghe hoặc mic, hoặc em gõ chữ nhé.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Mic đang được ứng dụng khác dùng. Em nhờ bố mẹ tắt ứng dụng đó rồi thử lại, hoặc gõ chữ nhé.';
    }
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
      return 'Mic chưa nghe được ngay. Em bấm thử lại hoặc gõ chữ nhé.';
    }
    if (name === 'SecurityError') {
      return 'Trang này chưa mở được mic an toàn. Em nhờ bố mẹ xem lại đường dẫn web, hoặc em gõ chữ nhé.';
    }
    if (name === 'AbortError') {
      return 'Em vừa dừng mở mic. Em bấm lại khi sẵn sàng hoặc gõ chữ nhé.';
    }
    if (err && err.message === 'insecure_context') {
      return 'Trang này chưa mở được mic an toàn. Em nhờ bố mẹ mở bằng trang web bảo mật, hoặc em gõ chữ nhé.';
    }
    if (err && err.message === 'no_media_devices') {
      return 'Máy này chưa hỗ trợ nói qua mic. Em gõ chữ để học cùng thầy nhé.';
    }
    if (err && err.message === 'audio_closed') {
      return 'Âm thanh vừa tạm tắt. Em bấm lại nút mic hoặc gõ chữ nhé.';
    }
    if (err && err.message === 'audio_not_running') {
      return 'Âm thanh đang tạm nghỉ nên thầy chưa nghe được. Em bấm lại nút mic hoặc gõ chữ nhé.';
    }
    if (err && err.message === 'no_capture_backend') {
      return 'Máy này chưa thu được giọng nói. Em gõ chữ để hỏi thầy nhé.';
    }
    return micError;
  }

  function describeHttpError(statusCode, code) {
    if (statusCode === 401) sessionWatcher?.refresh();
    if (statusCode === 401 || statusCode === 403) {
      return 'Em nhờ bố mẹ đăng nhập ở trang Dịch để dùng mic nhé. Bây giờ em vẫn gõ chữ học được!';
    }
    if (statusCode === 503) {
      return 'Thầy tạm chưa nghe được bằng giọng nói. Em gõ chữ để học cùng thầy nhé.';
    }
    if (statusCode === 422 || code === 'no_speech') {
      return 'Thầy chưa nghe rõ chữ nào. Em nói to hơn, gần mic hơn, chậm hơn hoặc gõ chữ nhé.';
    }
    if (statusCode === 413 || code === 'payload_too_large') {
      return 'Em nói hơi dài rồi (tối đa 12 giây). Em nói ngắn lại từng câu hoặc gõ chữ nhé.';
    }
    if (statusCode === 429) {
      return 'Em gửi hơi nhanh rồi. Nghỉ vài giây rồi nói lại hoặc gõ chữ nhé.';
    }
    if (statusCode === 400 || code === 'unsupported_audio_format' || code === 'invalid_pcm') {
      return 'Tiếng vừa gửi chưa rõ. Em bấm mic nói lại gần hơn hoặc gõ chữ nhé.';
    }
    if (statusCode === 504 || code === 'speech_timeout') {
      return 'Mạng hơi chậm nên thầy chưa nghe kịp. Em nói lại gần mic hơn hoặc gõ chữ nhé.';
    }
    if (statusCode >= 500) {
      return 'Thầy đang hơi bận một chút. Em thử nói lại sau ít giây hoặc gõ chữ nhé.';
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
      if (current === turn) status.textContent = 'Chưa đọc to được lúc này. Em đọc câu trả lời của thầy trên màn hình nhé.';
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

  async function answerText(turn, rawText) {
    if (!handleMath3) {
      return answer(turn, voiceIntent.parse(rawText));
    }
    let res;
    try {
      res = handleMath3(rawText);
    } catch {
      res = { kind: 'outside', key: 'outside', reply: voiceIntent.replies.outside, intent: null };
    }
    if (!res || typeof res !== 'object') {
      return answer(turn, null);
    }
    if (res.kind === 'base' || res.kind === 'hello' || res.kind === 'sad' || res.kind === 'outside') {
      return answer(turn, res.intent);
    }
    const text = ensureReplyText(res.reply);
    status.textContent = idle;
    renderRoadmap(false);
    const ui = typeof window !== 'undefined' ? window.mrbitMath3UI : null;
    if (ui) {
      if (res.kind === 'lesson' && res.lessonNumber) ui.openLesson(res.lessonNumber, { scroll: true });
      else if (res.kind === 'topic' && res.topicId) ui.openTopic(res.topicId);
      else if (res.kind === 'quiz' && res.lessonNumber) ui.startQuiz(res.lessonNumber);
      else if (res.kind === 'roadmap_book' && res.book) ui.setBookFilter(res.book);
      else if (res.kind === 'solver' && res.lessonNumber) ui.openLesson(res.lessonNumber, { scroll: false });
    }
    speakLocally(turn, text);
  }

  async function finish(turn) {
    if (current !== turn || !turn.pcm) return;
    const rawPcm = turn.pcm.subarray(0, turn.length);
    const inputRate = turn.inputSampleRate || targetSampleRate;
    stopMic(turn, false);
    status.textContent = 'Đã tắt mic. Thầy đang nghe lại…';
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
        return cancel('Thầy chưa đọc được câu trả lời lúc này. Em thử lại hoặc gõ chữ nhé.', true);
      }
      if (!payload || typeof payload !== 'object' || !Object.hasOwn(payload, 'intent')) {
        return cancel('Thầy chưa nghe rõ ý em muốn hỏi. Em nói lại hoặc gõ chữ nhé.', true);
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
        return cancel('Mạng đang hơi chập chờn. Em thử lại sau ít giây hoặc gõ chữ nhé.', true);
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
    return answerText(turn, clean);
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
    status.textContent = notice ? `${notice} Đang chuyển sang cách nghe khác…` : 'Đang mở mic…';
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
      if (status.dataset) status.dataset.inputRate = String(inputRate);
      turn.audioStateHandler = () => {
        if (current === turn && turn.stream && turn.audio && (turn.audio.state === 'closed' || turn.audio.state === 'interrupted')) {
          cancel('Âm thanh vừa bị ngắt. Em bấm lại mic hoặc gõ chữ nhé.', true);
        }
      };
      turn.audio.addEventListener?.('statechange', turn.audioStateHandler);

      const failed = () => {
        if (current === turn && turn.stream) cancel('Mic vừa bị ngắt. Em kiểm tra mic rồi thử lại hoặc gõ chữ nhé.', true);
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
        ? `${notice} · Thầy đang nghe lại… Bấm để dừng.`
        : 'Đang nghe em nói… Bấm để dừng.';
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
      cancel('Đã dừng mở mic. Em bấm lại mic hoặc gõ chữ nhé.', true);
    }
  });
  mic.addEventListener('touchcancel', () => {
    if (current && !current.opening && !current.stopping) {
      stopActiveTurn(current);
    } else if (current?.opening) {
      cancel('Đã dừng mở mic. Em bấm lại mic hoặc gõ chữ nhé.', true);
    }
  });

  document.getElementById('ask').addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    input.value = '';
    if (!text) {
      ensureReplyText('Em hãy gõ hoặc nói câu hỏi, ví dụ “thưa thầy”, “Toán lớp 3” hoặc “lộ trình học Toán lớp 3” nhé.');
      status.textContent = idle;
      return;
    }
    return answerText(begin(), text);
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
