'use strict';

const { languageInfo } = require('./languages');
const { openDeepgram, validateApiKey } = require('./deepgram');
const { createEdgeVoice, classifyEdgeError } = require('./edge');

const AUDIO = Object.freeze({ format: 'pcm16', sample_rate: 16000, channels: 1, frame_duration: 20 });
const FRAME_BYTES = (AUDIO.sample_rate * 2 * AUDIO.frame_duration) / 1000;
const MAX_RESPONSE = 8 * 1024 * 1024;

// AC-energy silence gate (Devin graft): DC offset / silence must not
// trigger Groq Whisper hallucination on fallback.
function hasAudio(pcm) {
  const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || []);
  for (let offset = 0; offset < buf.length; offset += FRAME_BYTES) {
    const end = Math.min(buf.length, offset + FRAME_BYTES);
    let sum = 0, squares = 0;
    for (let i = offset; i + 1 < end; i += 2) {
      const sample = buf.readInt16LE(i);
      sum += sample; squares += sample * sample;
    }
    const count = (end - offset) / 2;
    if (count && squares / count - (sum / count) ** 2 >= 128 ** 2) return true;
  }
  return false;
}

function safeReason(code, fallback = 'upstream_error') {
  const raw = typeof code === 'string' ? code : '';
  return /^[a-z0-9_]{1,48}$/.test(raw) ? raw : fallback;
}

function resolveKeys(env = process.env, onInvalid) {
  const check = (name) => {
    const raw = env[name];
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const valid = validateApiKey(raw);
    if (!valid && typeof onInvalid === 'function') onInvalid(name);
    return valid;
  };
  const deepgramKey = check('DEEPGRAM_API_KEY');
  const groqKey = check('GROQ_API_KEY');
  const openAiKey = check('OPENAI_API_KEY');
  const googleSpeechKey = check('GOOGLE_SPEECH_API_KEY');
  const explicitGoogleTts = check('GOOGLE_TTS_API_KEY');
  const googleTtsKey = explicitGoogleTts || googleSpeechKey;
  return { deepgramKey, groqKey, openAiKey, googleSpeechKey, googleTtsKey };
}

function getSpeechStatus(env = process.env, { asr, tts, onInvalidKey } = {}) {
  const asrProvider = String(env.ASR_PROVIDER || 'none').trim().toLowerCase();
  const ttsProvider = String(env.TTS_PROVIDER || 'none').trim().toLowerCase();
  const keys = resolveKeys(env, onInvalidKey);

  const asrConfigured =
    typeof asr === 'function' ||
    (asrProvider === 'deepgram' && Boolean(keys.deepgramKey || keys.groqKey)) ||
    (asrProvider === 'groq' && Boolean(keys.groqKey)) ||
    (asrProvider === 'openai' && Boolean(keys.openAiKey)) ||
    (asrProvider === 'google' && Boolean(keys.googleSpeechKey));

  const ttsConfigured =
    typeof tts === 'function' ||
    ttsProvider === 'edge' ||
    (ttsProvider === 'openai' && Boolean(keys.openAiKey)) ||
    (ttsProvider === 'google' && Boolean(keys.googleTtsKey));

  return {
    asrProvider,
    ttsProvider,
    asrConfigured,
    ttsConfigured
  };
}

function pcm16ToWav(pcmBuffer, sampleRate = 16000, channels = 1) {
  const pcm = Buffer.isBuffer(pcmBuffer) ? pcmBuffer : Buffer.from(pcmBuffer || []);
  const bitsPerSample = 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // Subchunk1Size (PCM)
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

// LINEAR16 from Google includes a RIFF header. Skip ancillary chunks safely.
function googlePcm(wav) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('invalid_wav');
  }
  let valid = false;
  for (let i = 12; i + 8 <= wav.length;) {
    const type = wav.toString('ascii', i, i + 4);
    const n = wav.readUInt32LE(i + 4);
    const start = i + 8;
    if (start + n > wav.length) break;
    if (type === 'fmt ') {
      valid =
        n >= 16 &&
        wav.readUInt16LE(start) === 1 &&
        wav.readUInt16LE(start + 2) === 1 &&
        wav.readUInt32LE(start + 4) === 16000 &&
        wav.readUInt16LE(start + 14) === 16;
    }
    if (valid && type === 'data' && n % 2 === 0) return wav.subarray(start, start + n);
    i = start + n + (n & 1);
  }
  throw new Error('invalid_wav');
}

// OpenAI raw PCM is 24 kHz mono. Integrate 1.5 input samples per output sample.
function pcm24to16(data) {
  if (data.length % 2) throw new Error('invalid_pcm');
  const result = Buffer.alloc(Math.floor(data.length / 3) * 2);
  for (let i = 0, j = 0; j < result.length; i += 6, j += 4) {
    const b = data.readInt16LE(i + 2);
    result.writeInt16LE(Math.round((data.readInt16LE(i) * 2 + b) / 3), j);
    if (j + 2 < result.length) result.writeInt16LE(Math.round((b + data.readInt16LE(i + 4) * 2) / 3), j + 2);
  }
  return result;
}

function createDeepgramBreaker({ env = process.env, now = () => Date.now(), warn }) {
  const cooldownMs = Math.max(50, Math.floor(Number(env.DEEPGRAM_COOLDOWN_MS) || 30000));
  const threshold = Math.max(1, Math.floor(Number(env.DEEPGRAM_FAILURE_THRESHOLD) || 3));
  let failures = 0;
  let openUntil = 0;
  let lastReason = null;

  return {
    isOpen() {
      return now() < openUntil;
    },
    state() {
      const active = now() < openUntil;
      return { open: active, failures, openUntil: active ? openUntil : 0, lastReason };
    },
    onSuccess() {
      failures = 0;
      openUntil = 0;
      lastReason = null;
    },
    onFailure({ reason, statusCode, retryAfterSeconds, fatal } = {}) {
      const code = safeReason(reason, 'deepgram_error');
      lastReason = code;
      const at = now();
      if (fatal || statusCode === 401 || statusCode === 403) {
        failures += 1;
        openUntil = at + Math.max(cooldownMs, 60000);
      } else if (statusCode === 429 || (statusCode >= 500 && statusCode <= 599)) {
        failures += 1;
        const waitMs = retryAfterSeconds ? retryAfterSeconds * 1000 : cooldownMs;
        openUntil = at + Math.max(50, waitMs);
      } else {
        failures += 1;
        if (failures >= threshold) {
          openUntil = at + cooldownMs;
        }
      }
      if (openUntil > at && typeof warn === 'function') {
        warn(`[asr] provider=deepgram circuit=open reason=${code} cooldownMs=${openUntil - at}`);
      }
    }
  };
}

function createSpeech({
  env = process.env,
  fetchImpl = globalThis.fetch,
  asr,
  tts,
  deepgramSocket,
  deepgramOptions,
  edgeRender,
  edgeOptions,
  logger,
  now = () => Date.now()
} = {}) {
  const warn = typeof logger === 'function' ? logger : (line) => console.warn(line);
  const warnedInvalidKeys = new Set();
  const onInvalidKey = (name) => {
    if (warnedInvalidKeys.has(name)) return;
    warnedInvalidKeys.add(name);
    warn(`[speech] key=${name} status=invalid_format`);
  };

  const keys = resolveKeys(env, onInvalidKey);
  const status = getSpeechStatus(env, { asr, tts });
  const timeout = Math.floor(Math.min(90000, Math.max(50, Number(env.SPEECH_TIMEOUT_MS) || 20000)));
  const breaker = createDeepgramBreaker({ env, now, warn });

  function budgetLeft(deadlineAt) {
    if (!Number.isFinite(deadlineAt)) return timeout;
    return Math.floor(Math.min(timeout, deadlineAt - performance.now()));
  }

  async function post(url, headers, body, signal, binary = false, stepTimeoutMs = timeout) {
    signal.throwIfAborted();
    for (const val of Object.values(headers || {})) {
      if (typeof val !== 'string' || /[\r\n\0]/.test(val)) {
        throw new Error('invalid_header');
      }
    }
    const waitMs = Math.max(25, Math.min(timeout, Math.floor(Number(stepTimeoutMs) || timeout)));
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort(signal.aborted ? signal.reason : undefined);
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, waitMs);
    timer.unref?.();
    try {
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers,
          body,
          redirect: 'error',
          signal: controller.signal
        });
      } catch (err) {
        if (signal.aborted) throw signal.reason || err;
        const wrapped = new Error(timedOut ? 'speech_timeout' : 'speech_network');
        wrapped.speechCode = timedOut ? 'timeout' : 'network_error';
        throw wrapped;
      }
      if (!response || !response.ok || Number(response.headers?.get('content-length')) > MAX_RESPONSE) {
        const statusCode = response && Number.isInteger(response.status) ? response.status : 0;
        controller.abort();
        const err = new Error('speech_upstream');
        err.upstreamStatus = statusCode || undefined;
        err.speechCode = statusCode ? `http_${statusCode}` : 'speech_upstream';
        throw err;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buf.length;
        if (size > MAX_RESPONSE) throw new Error('speech_size');
        chunks.push(buf);
      }
      const data = Buffer.concat(chunks, size);
      return binary ? data : JSON.parse(data.toString('utf8'));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }

  const google = (key, payload, url, signal, budgetMs) => {
    if (!key) throw new Error('invalid_api_key');
    return post(
      url,
      { 'X-Goog-Api-Key': key, 'Content-Type': 'application/json' },
      JSON.stringify(payload),
      signal,
      false,
      budgetMs
    );
  };

  const openAiHeaders = () => {
    if (!keys.openAiKey) throw new Error('invalid_api_key');
    return { Authorization: 'Bearer ' + keys.openAiKey };
  };

  const streaming = !asr && status.asrProvider === 'deepgram' && Boolean(keys.deepgramKey);

  function startStream(lang, streamOpts = {}) {
    if (!streaming) return null;
    if (breaker.isOpen()) {
      warn(`[asr] provider=deepgram action=circuit_bypass fallback=${keys.groqKey ? 'groq' : 'none'}`);
      return {
        send() {},
        cancel() {},
        reason: () => 'circuit_open',
        async finish(signal) {
          signal?.throwIfAborted?.();
          return null;
        }
      };
    }
    const streamTimeout = Math.max(50, Math.min(timeout, Math.floor(Number(streamOpts.timeoutMs) || timeout)));
    return openDeepgram(keys.deepgramKey, lang, streamTimeout, deepgramSocket, {
      keepAliveMs: Number(env.DEEPGRAM_KEEPALIVE_MS) || undefined,
      maxBufferedBytes: Number(env.DEEPGRAM_MAX_BUFFERED_BYTES) || undefined,
      reconnectBaseMs: Number(env.DEEPGRAM_RECONNECT_BASE_MS) || 25,
      // The default keeps the journal through backoff. Batch handoff is
      // optional and requires an actual fallback key.
      batchOnGap: Boolean(keys.groqKey) && env.DEEPGRAM_BATCH_ON_GAP === '1',
      ...deepgramOptions,
      ...streamOpts,
      onSuccess: () => breaker.onSuccess(),
      onFailure: (info) => breaker.onFailure(info),
      log: (reason, meta) => {
        if (reason === 'reconnect') {
          warn(`[asr] provider=deepgram action=reconnect attempt=${meta?.attempt || 1}`);
        } else {
          warn(`[asr] provider=deepgram status=failed reason=${safeReason(reason)}`);
        }
      }
    });
  }

  async function recognize(pcmBuffer, lang, signal, stream, options = {}) {
    signal.throwIfAborted();
    const { locale, whisperCode } = languageInfo(lang);
    const deadlineAt = options.deadlineAt;

    if (options.prerecorded && streaming) {
      // A complete recording may end with silence. The device streaming
      // transport's final-word timing check is for detecting a dropped tail.
      const url = new URL('https://api.deepgram.com/v1/listen');
      url.search = new URLSearchParams({ model: 'nova-3', language: lang });
      const wav = pcm16ToWav(pcmBuffer);
      const rem = budgetLeft(deadlineAt);
      try {
        const json = await post(url.toString(), {
          Authorization: 'Token ' + keys.deepgramKey,
          'Content-Type': 'audio/wav'
        }, wav, signal, false, keys.groqKey ? Math.floor(rem * 0.65) : rem);
        const text = json.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim();
        if (text || !keys.groqKey) return text || '';
        warn('[asr] provider=deepgram fallback=groq reason=empty_transcript');
      } catch (err) {
        if (signal.aborted || !keys.groqKey) throw err;
        warn(`[asr] provider=deepgram fallback=groq reason=${safeReason(err.speechCode, 'deepgram_failed')}`);
      } finally {
        wav.fill(0);
      }
    }

    if (stream) {
      const dgBudget = budgetLeft(options.asrDeadlineAt ?? deadlineAt);
      if (dgBudget <= 25) throw new Error('turn_timeout');
      // Reserve slice for Groq fallback if Groq is configured and budget is tight
      let finishMs = keys.groqKey && Number.isFinite(deadlineAt) && dgBudget >= 100
        ? Math.floor(dgBudget * 0.65)
        : dgBudget;
      const dgCap = Math.floor(Number(env.DEEPGRAM_TIMEOUT_MS) || 0);
      finishMs = Math.min(finishMs, dgCap > 0 ? dgCap : 2500);
      const transcript = await stream.finish(signal, finishMs);
      if (transcript) return transcript;
      if (!keys.groqKey) {
        if (transcript === null) throw new Error('deepgram_failed');
        return '';
      }
      const reason = safeReason(stream.reason?.() || (transcript === '' ? 'empty_transcript' : 'deepgram_failed'));
      warn(`[asr] provider=deepgram fallback=groq reason=${reason}`);
    }

    const rem = budgetLeft(deadlineAt);
    if (rem <= 25) throw new Error('turn_timeout');

    let result;
    if (asr) {
      result = await asr({
        pcmBuffer,
        lang,
        locale,
        whisperCode,
        language: whisperCode,
        sampleRate: 16000,
        channels: 1,
        signal
      });
    } else if (['openai', 'groq', 'deepgram'].includes(status.asrProvider)) {
      const groq = status.asrProvider !== 'openai';
      if (groq && !hasAudio(pcmBuffer)) return '';
      const apiKey = groq ? keys.groqKey : keys.openAiKey;
      if (!apiKey) throw new Error('asr_not_configured');
      const form = new FormData();
      form.append('model', groq ? 'whisper-large-v3-turbo' : env.OPENAI_ASR_MODEL || 'whisper-1');
      form.append('language', whisperCode);
      form.append('file', new Blob([pcm16ToWav(pcmBuffer)], { type: 'audio/wav' }), 'turn.wav');
      result = groq
        ? await post(
            'https://api.groq.com/openai/v1/audio/transcriptions',
            { Authorization: 'Bearer ' + apiKey },
            form,
            signal,
            false,
            rem
          )
        : await post(
            'https://api.openai.com/v1/audio/transcriptions',
            openAiHeaders(),
            form,
            signal,
            false,
            rem
          );
    } else {
      const json = await google(
        keys.googleSpeechKey,
        {
          config: { encoding: 'LINEAR16', languageCode: locale, sampleRateHertz: 16000, audioChannelCount: 1 },
          audio: { content: pcmBuffer.toString('base64') }
        },
        'https://speech.googleapis.com/v1/speech:recognize',
        signal,
        rem
      );
      result = (json.results || []).map((r) => r.alternatives?.[0]?.transcript).filter(Boolean).join(' ');
    }
    return (typeof result === 'string' ? result : result?.text || '').trim();
  }

  async function synthesizeOpenAi(text, signal, budgetMs) {
    const raw = await post(
      'https://api.openai.com/v1/audio/speech',
      { ...openAiHeaders(), 'Content-Type': 'application/json' },
      JSON.stringify({
        input: text,
        model: env.OPENAI_TTS_MODEL || 'tts-1',
        voice: env.OPENAI_TTS_VOICE || 'alloy',
        response_format: 'pcm'
      }),
      signal,
      true,
      budgetMs
    );
    return pcm24to16(raw);
  }

  async function synthesizeGoogle(text, lang, locale, signal, budgetMs) {
    const json = await google(
      keys.googleTtsKey,
      {
        input: { text },
        voice: { languageCode: lang === 'zh' ? 'cmn-CN' : locale },
        audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 16000 }
      },
      'https://texttospeech.googleapis.com/v1/text:synthesize',
      signal,
      budgetMs
    );
    return googlePcm(Buffer.from(json.audioContent, 'base64'));
  }

  function resolveEdgeFallbacks() {
    const preferred = String(env.TTS_FALLBACK_PROVIDER || '').trim().toLowerCase();
    if (preferred === 'none') return [];
    const list = [];
    if (preferred === 'google' && keys.googleTtsKey) list.push('google');
    if (keys.openAiKey) list.push('openai');
    if (keys.googleTtsKey && !list.includes('google')) list.push('google');
    return list;
  }

  const edge = createEdgeVoice(timeout, pcm24to16, edgeRender, {
    logger: warn,
    retryBaseMs: Number(env.EDGE_TTS_RETRY_BASE_MS) || undefined,
    maxAttempts: Number(env.EDGE_TTS_MAX_ATTEMPTS) || undefined,
    ...edgeOptions
  });

  async function synthesize(text, lang, signal, options = {}) {
    signal.throwIfAborted();
    const { locale } = languageInfo(lang);
    const deadlineAt = options.deadlineAt;
    const rem = budgetLeft(deadlineAt);
    if (rem <= 25) throw new Error('turn_timeout');

    if (tts) {
      const result = await tts({
        text,
        lang,
        locale,
        language: lang,
        sampleRate: 16000,
        channels: 1,
        signal
      });
      return Buffer.from(result?.audioBuffer || result);
    }

    if (status.ttsProvider === 'edge') {
      const fallbacks = resolveEdgeFallbacks();
      const edgeBudget = fallbacks.length && Number.isFinite(deadlineAt) && rem > 600
        ? Math.max(250, Math.floor(rem * 0.7))
        : rem;
      try {
        return await edge(text, lang, signal, edgeBudget);
      } catch (edgeErr) {
        if (signal.aborted) throw signal.reason || edgeErr;
        const edgeCode = safeReason(classifyEdgeError(edgeErr), 'edge_failed');
        if (!fallbacks.length) {
          warn(`[tts] provider=edge fallback=none reason=${edgeCode}`);
          throw edgeErr;
        }
        for (const fb of fallbacks) {
          const fbRem = budgetLeft(deadlineAt);
          if (fbRem <= 40) break;
          warn(`[tts] provider=edge fallback=${fb} reason=${edgeCode}`);
          try {
            if (fb === 'openai') return await synthesizeOpenAi(text, signal, fbRem);
            if (fb === 'google') return await synthesizeGoogle(text, lang, locale, signal, fbRem);
          } catch (fbErr) {
            if (signal.aborted) throw signal.reason || fbErr;
            const fbCode = safeReason(fbErr?.speechCode || fbErr?.message, 'fallback_failed');
            warn(`[tts] provider=${fb} status=failed reason=${fbCode}`);
          }
        }
        throw edgeErr;
      }
    }

    if (status.ttsProvider === 'openai') {
      return synthesizeOpenAi(text, signal, rem);
    }
    return synthesizeGoogle(text, lang, locale, signal, rem);
  }

  async function close() {
    await edge.close?.();
  }

  return {
    status,
    recognize,
    synthesize,
    streaming,
    canFallback: Boolean(keys.groqKey),
    startStream,
    breakerState: () => breaker.state(),
    close
  };
}

module.exports = {
  AUDIO,
  FRAME_BYTES,
  getSpeechStatus,
  createSpeech,
  pcm16ToWav,
  pcm24to16,
  validateApiKey
};
