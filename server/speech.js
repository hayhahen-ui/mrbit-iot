'use strict';

const { languageInfo } = require('./languages');
const { createDeepgram } = require('./deepgram');
const { stage, budget } = require('./deadline');
const keyOK = key => typeof key === 'string' && /^[a-zA-Z0-9_.-]+$/.test(key);
const { createEdgeVoice } = require('./edge');

const AUDIO = Object.freeze({ format: 'pcm16', sample_rate: 16000, channels: 1, frame_duration: 20 });
const FRAME_BYTES = AUDIO.sample_rate * 2 * AUDIO.frame_duration / 1000;
const MAX_RESPONSE = 8 * 1024 * 1024;

function hasAudio(pcm) {
  // Measure AC energy per frame so a DC offset cannot trigger Whisper.
  for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
    const end = Math.min(pcm.length, offset + FRAME_BYTES);
    let sum = 0, squares = 0;
    for (let i = offset; i + 1 < end; i += 2) {
      const sample = pcm.readInt16LE(i);
      sum += sample;
      squares += sample * sample;
    }
    const count = (end - offset) / 2;
    if (squares / count - (sum / count) ** 2 >= 128 ** 2) return true;
  }
  return false;
}

function getSpeechStatus(env = process.env, { asr, tts } = {}) {
  const asrProvider = String(env.ASR_PROVIDER || 'none').trim().toLowerCase();
  const ttsProvider = String(env.TTS_PROVIDER || 'none').trim().toLowerCase();
  const openAiKey = String(env.OPENAI_API_KEY || '').trim();
  const googleSpeechKey = String(env.GOOGLE_SPEECH_API_KEY || '').trim();
  const googleTtsKey = String(env.GOOGLE_TTS_API_KEY || googleSpeechKey || '').trim();

  const asrConfigured =
    typeof asr === 'function' ||
    (asrProvider === 'deepgram' && (keyOK(env.DEEPGRAM_API_KEY) || keyOK(env.GROQ_API_KEY))) ||
    (asrProvider === 'groq' && keyOK(env.GROQ_API_KEY)) ||
    (asrProvider === 'openai' && Boolean(openAiKey)) ||
    (asrProvider === 'google' && Boolean(googleSpeechKey));

  const ttsConfigured =
    typeof tts === 'function' ||
    ttsProvider === 'edge' ||
    (ttsProvider === 'openai' && Boolean(openAiKey)) ||
    (ttsProvider === 'google' && Boolean(googleTtsKey));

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
      valid = n >= 16 && wav.readUInt16LE(start) === 1 && wav.readUInt16LE(start + 2) === 1 &&
        wav.readUInt32LE(start + 4) === 16000 && wav.readUInt16LE(start + 14) === 16;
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

function createSpeech({ env, fetchImpl, asr, tts, deepgramSocket, edgeRender }) {
  const status = getSpeechStatus(env, { asr, tts });
  const timeout = Math.floor(Math.min(90000, Math.max(1000, Number(env.SPEECH_TIMEOUT_MS) || 20000)));
  async function post(url, headers, body, signal, binary = false) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeout);
    try {
      const response = await fetchImpl(url, {
        method: 'POST', headers, body, redirect: 'error', signal: controller.signal
      });
      if (!response.ok || Number(response.headers?.get('content-length')) > MAX_RESPONSE) {
        abort();
        throw new Error('speech_upstream');
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > MAX_RESPONSE) throw new Error('speech_size');
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      return binary ? data : JSON.parse(data.toString('utf8'));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  const google = (key, payload, url, signal) => post(url,
    { 'X-Goog-Api-Key': key.trim(), 'Content-Type': 'application/json' }, JSON.stringify(payload), signal);
  const auth = () => ({ Authorization: 'Bearer ' + env.OPENAI_API_KEY.trim() });

  const streaming = !asr && status.asrProvider === 'deepgram' && keyOK(env.DEEPGRAM_API_KEY);
  const canFallback = keyOK(env.GROQ_API_KEY);
  const deepgram = createDeepgram(deepgramSocket);
  const deepgramMs = budget(env.DEEPGRAM_TIMEOUT_MS, 2500);
  function startStream(lang) {
    if (!streaming || !languageInfo(lang)) throw new Error('invalid_stream');
    return deepgram.open(env.DEEPGRAM_API_KEY, lang, deepgramMs);
  }

  async function recognize(pcmBuffer, lang, signal, stream) {
    if (stream) {
      let transcript;
      try {
        transcript = await stage(signal, deepgramMs, 'deepgram', child => stream.finish(child));
      } catch (err) {
        if (signal.aborted || !canFallback) throw err;
      }
      if (transcript) return transcript;
      if (!canFallback) {
        if (transcript === null) throw new Error('deepgram_failed');
        return '';
      }
    }
    const groq = !asr && ['deepgram', 'groq'].includes(status.asrProvider);
    if (groq) {
      if (!canFallback) throw new Error('groq_unavailable');
      if (!hasAudio(pcmBuffer)) return '';
    }
    return stage(signal, budget(env.ASR_TIMEOUT_MS, 5500), groq ? 'groq' : 'asr',
      child => transcribe(pcmBuffer, lang, child));
  }
  async function transcribe(pcmBuffer, lang, signal) {
    const { locale, whisperCode } = languageInfo(lang);
    let result;
    if (asr) {
      result = await asr({ pcmBuffer, lang, locale, whisperCode, language: whisperCode, sampleRate: 16000, channels: 1, signal });
    } else if (['openai', 'groq', 'deepgram'].includes(status.asrProvider)) {
      const groq = status.asrProvider !== 'openai';
      const form = new FormData();
      form.append('model', groq ? 'whisper-large-v3-turbo' : env.OPENAI_ASR_MODEL || 'whisper-1');
      form.append('language', whisperCode);
      form.append('file', new Blob([pcm16ToWav(pcmBuffer)], { type: 'audio/wav' }), 'turn.wav');
      result = groq
        ? await post('https://api.groq.com/openai/v1/audio/transcriptions',
          { Authorization: 'Bearer ' + env.GROQ_API_KEY.trim() }, form, signal)
        : await post('https://api.openai.com/v1/audio/transcriptions', auth(), form, signal);
    } else {
      const json = await google(env.GOOGLE_SPEECH_API_KEY, {
        config: { encoding: 'LINEAR16', languageCode: locale, sampleRateHertz: 16000, audioChannelCount: 1 },
        audio: { content: pcmBuffer.toString('base64') }
      }, 'https://speech.googleapis.com/v1/speech:recognize', signal);
      result = (json?.results || []).map(r => r?.alternatives?.[0]?.transcript).filter(Boolean).join(' ');
    }
    return (typeof result === 'string' ? result : result?.text || '').trim();
  }

  const edge = createEdgeVoice(timeout, pcm24to16, edgeRender);
  async function synthesize(text, lang, signal) {
    const { locale } = languageInfo(lang);
    if (tts) {
      const result = await tts({ text, lang, locale, language: lang, sampleRate: 16000, channels: 1, signal });
      return Buffer.from(result?.audioBuffer || result);
    }
    if (status.ttsProvider === 'edge') return edge(text, lang, signal);
    if (status.ttsProvider === 'openai') {
      const raw = await post('https://api.openai.com/v1/audio/speech',
        { ...auth(), 'Content-Type': 'application/json' },
        JSON.stringify({ input: text, model: env.OPENAI_TTS_MODEL || 'tts-1',
          voice: env.OPENAI_TTS_VOICE || 'alloy', response_format: 'pcm' }), signal, true);
      return pcm24to16(raw);
    }
    const json = await google(env.GOOGLE_TTS_API_KEY || env.GOOGLE_SPEECH_API_KEY, {
      input: { text }, voice: { languageCode: lang === 'zh' ? 'cmn-CN' : locale },
      audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 16000 }
    }, 'https://texttospeech.googleapis.com/v1/text:synthesize', signal);
    return googlePcm(Buffer.from(json.audioContent, 'base64'));
  }

  return { status, recognize, synthesize, streaming, startStream, canFallback };
}

module.exports = { AUDIO, FRAME_BYTES, createSpeech, pcm16ToWav };
