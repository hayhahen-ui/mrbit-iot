'use strict';

const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const voices = {
  vi: 'vi-VN-HoaiMyNeural', ko: 'ko-KR-SunHiNeural', zh: 'zh-CN-XiaoxiaoNeural',
  ru: 'ru-RU-SvetlanaNeural', en: 'en-US-JennyNeural'
};

async function decodeMp3(mp3) {
  const { MPEGDecoder } = await import('mpg123-decoder');
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const { sampleRate, channelData, errors } = decoder.decode(mp3);
    const samples = channelData[0];
    if (sampleRate !== 24000 || !samples?.length || errors.length) throw new Error('invalid_mp3');
    const pcm = Buffer.alloc(samples.length * 2);
    for (let i = 0; i < samples.length; i++) {
      pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768))), i * 2);
    }
    return pcm;
  } finally {
    decoder.free();
  }
}

const xmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

async function renderEdge(text, voice, signal, timeout) {
  const tts = new MsEdgeTTS({ connectionTimeoutMs: timeout, synthesisTimeoutMs: timeout });
  const stop = () => tts.close();
  const timer = setTimeout(stop, timeout);
  signal.addEventListener('abort', stop, { once: true });
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const escaped = text.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, ' ')
      .replace(/[&<>"']/g, char => xmlEntities[char]);
    const { audioStream } = tts.toStream(escaped);
    const chunks = [];
    let size = 0;
    for await (const chunk of audioStream) {
      size += chunk.length;
      // Edge sends mono MP3 at 48 kbps. Bound memory before decoding.
      if (size > 1500000) throw new Error('speech_size');
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    return await decodeMp3(Buffer.concat(chunks));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    stop();
  }
}

function createEdgeVoice(timeout, resample, render = renderEdge) {
  const cache = new Map();
  let bytes = 0;
  return async (text, lang, signal) => {
    signal.throwIfAborted();
    const voice = voices[lang];
    const key = voice + ':' + text;
    if (cache.has(key)) {
      const hit = cache.get(key);
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    const raw = await render(text, voice, signal, timeout);
    signal.throwIfAborted();
    const pcm = resample(raw);
    if (!pcm.length) throw new Error('empty_audio');
    if (cache.has(key)) return cache.get(key);
    cache.set(key, pcm);
    bytes += pcm.length;
    while (bytes > 8 * 1024 * 1024 || cache.size > 128) {
      const oldest = cache.keys().next().value;
      bytes -= cache.get(oldest).length;
      cache.delete(oldest);
    }
    return pcm;
  };
}

module.exports = { createEdgeVoice };
