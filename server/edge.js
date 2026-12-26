'use strict';

const { Worker, workerData, parentPort } = require('node:worker_threads');
const { stage } = require('./deadline');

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

async function renderEdge({ text, voice, timeout }) {
  const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
  const tts = new MsEdgeTTS({ connectionTimeoutMs: timeout, synthesisTimeoutMs: timeout });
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
    return await decodeMp3(Buffer.concat(chunks));
  } finally {
    tts.close();
  }
}

function edgeFailure(err) {
  const known = ['edge_timeout', 'worker_exit', 'empty_audio', 'invalid_mp3', 'speech_size'];
  return known.includes(err?.message) ? err.message : 'render_failed';
}

if (parentPort && workerData?.edgeVoice) {
  renderEdge(workerData).then(
    pcm => parentPort.postMessage({ pcm }),
    err => parentPort.postMessage({ reason: edgeFailure(err) })
  );
}

async function renderInWorker(text, voice, signal, timeout) {
  const worker = new Worker(__filename, { workerData: { edgeVoice: true, text, voice, timeout } });
  let abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('worker_exit')));
      worker.once('message', ({ pcm, reason }) => pcm ? resolve(Buffer.from(pcm)) : reject(new Error(reason)));
    });
  } finally {
    signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}

function createEdgeVoice(timeout, resample, render = renderInWorker) {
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
    let pcm;
    const attemptMs = Math.min(3000, timeout);
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const raw = await stage(signal, attemptMs, 'edge', child => render(text, voice, child, attemptMs));
        pcm = resample(raw);
        if (!pcm.length) throw new Error('empty_audio');
        break;
      } catch (err) {
        signal.throwIfAborted();
        console.warn('[edge]', voice, attempt, edgeFailure(err), attempt === 1 ? 'retry' : 'text_only');
        if (attempt === 2) throw new Error('edge_failed');
      }
    }
    signal.throwIfAborted();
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
