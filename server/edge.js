'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { setTimeout: wait } = require('node:timers/promises');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

if (!globalThis.crypto) {
  globalThis.crypto = crypto.webcrypto;
}

const voices = Object.freeze({
  vi: 'vi-VN-HoaiMyNeural',
  ko: 'ko-KR-SunHiNeural',
  zh: 'zh-CN-XiaoxiaoNeural',
  ru: 'ru-RU-SvetlanaNeural',
  en: 'en-US-JennyNeural'
});

const xmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const WORKER_SCRIPT = path.join(__dirname, 'mp3-worker.js');

function classifyEdgeError(err) {
  if (!err) return 'unknown_error';
  if (err.ttsCode && /^[a-z0-9_]{1,40}$/.test(err.ttsCode)) return err.ttsCode;
  const msg = String(err.message || '');
  if (msg === 'speech_size' || msg === 'invalid_mp3' || msg === 'empty_audio' || msg === 'mp3_decode_timeout') {
    return msg;
  }
  if (err.name === 'AbortError' || /aborted/i.test(msg)) return 'aborted';
  const status = Number(err.statusCode ?? err.cause?.statusCode);
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    return `http_${status}`;
  }
  const match = /Unexpected server response:\s*(\d{3})/i.exec(msg);
  if (match) return `http_${match[1]}`;
  if (/timed out/i.test(msg)) return 'timeout';
  if (/no turn\.end|truncated/i.test(msg)) return 'truncated_stream';
  if (/closed before initialization|not open/i.test(msg)) return 'ws_closed';
  if (/WebSocket error/i.test(msg)) return 'ws_error';
  return 'edge_failed';
}

function isRetryableEdgeCode(code) {
  return (
    code === 'http_403' ||
    code === 'http_408' ||
    code === 'http_429' ||
    /^http_5\d\d$/.test(code) ||
    code === 'timeout' ||
    code === 'truncated_stream' ||
    code === 'ws_closed' ||
    code === 'ws_error' ||
    code === 'edge_failed'
  );
}

function safeVoiceLabel(voice) {
  return typeof voice === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(voice) ? voice : 'unknown';
}

function resampleLinearPcm16(pcm, fromRate, toRate = 16000) {
  if (pcm.length % 2 !== 0) throw new Error('invalid_pcm');
  if (fromRate === toRate) return pcm;
  const inSamples = pcm.length / 2;
  if (inSamples === 0) return Buffer.alloc(0);
  const outSamples = Math.max(1, Math.floor((inSamples * toRate) / fromRate));
  const out = Buffer.allocUnsafe(outSamples * 2);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outSamples; i++) {
    const pos = i * ratio;
    const idx = Math.min(inSamples - 1, Math.floor(pos));
    const next = Math.min(inSamples - 1, idx + 1);
    const frac = pos - idx;
    const s0 = pcm.readInt16LE(idx * 2);
    const s1 = pcm.readInt16LE(next * 2);
    const val = Math.round(s0 + (s1 - s0) * frac);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, val)), i * 2);
  }
  return out;
}

function createMp3WorkerClient() {
  let worker = null;
  let workerBroken = false;
  let seq = 0;
  const inflight = new Map();

  function failAll(code) {
    const entries = Array.from(inflight.values());
    inflight.clear();
    for (const job of entries) {
      job.cleanup();
      const err = new Error(code);
      err.ttsCode = code;
      job.reject(err);
    }
  }

  function killWorker() {
    if (!worker) return;
    const current = worker;
    worker = null;
    current.removeAllListeners();
    try {
      current.terminate();
    } catch (_) {
      // ignore worker terminate errors
    }
  }

  function ensureWorker() {
    if (worker) return worker;
    const w = new Worker(WORKER_SCRIPT);
    w.unref();
    w.on('message', (msg) => {
      const job = inflight.get(msg?.id);
      if (!job) return;
      inflight.delete(msg.id);
      if (inflight.size === 0) w.unref();
      job.cleanup();
      if (msg.ok && msg.pcm) {
        const buf = Buffer.from(msg.pcm.buffer, msg.pcm.byteOffset, msg.pcm.byteLength);
        job.resolve({ pcm: buf, sampleRate: msg.sampleRate });
      } else {
        const code = typeof msg?.error === 'string' ? msg.error : 'invalid_mp3';
        const err = new Error(code);
        err.ttsCode = code;
        job.reject(err);
      }
    });
    w.on('error', () => {
      if (worker === w) worker = null;
      failAll('mp3_worker_error');
    });
    w.on('exit', (code) => {
      if (worker === w) worker = null;
      if (inflight.size > 0) {
        failAll(code === 0 ? 'mp3_worker_closed' : 'mp3_worker_exit');
      }
    });
    worker = w;
    return w;
  }

  async function decode(mp3Buffer, signal, timeoutMs = 10000) {
    signal?.throwIfAborted?.();
    const bytes = Buffer.isBuffer(mp3Buffer) ? mp3Buffer : Buffer.from(mp3Buffer || []);
    if (bytes.length < 4) {
      const err = new Error('invalid_mp3');
      err.ttsCode = 'invalid_mp3';
      throw err;
    }

    if (workerBroken) {
      const { decodeMp3Buffer } = require('./mp3-worker');
      return decodeMp3Buffer(bytes);
    }

    let w;
    try {
      w = ensureWorker();
    } catch (_) {
      workerBroken = true;
      const { decodeMp3Buffer } = require('./mp3-worker');
      return decodeMp3Buffer(bytes);
    }

    const id = ++seq;
    const waitMs = Math.max(50, Math.floor(Number(timeoutMs) || 10000));
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (!inflight.delete(id)) return;
        if (inflight.size === 0) worker?.unref();
        cleanup();
        reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      };
      const timer = setTimeout(() => {
        if (!inflight.delete(id)) return;
        cleanup();
        // Hung WASM decode -> recycle worker so subsequent turns get a fresh thread
        killWorker();
        failAll('mp3_decode_timeout');
        const err = new Error('mp3_decode_timeout');
        err.ttsCode = 'mp3_decode_timeout';
        reject(err);
      }, waitMs);
      timer.unref?.();

      function cleanup() {
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
      }

      signal?.addEventListener?.('abort', onAbort, { once: true });
      inflight.set(id, { resolve, reject, cleanup });
      w.ref();
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      try {
        w.postMessage({ id, type: 'decode', mp3: copy }, [copy.buffer]);
      } catch (err) {
        inflight.delete(id);
        if (inflight.size === 0) w.unref();
        cleanup();
        reject(err);
      }
    });
  }

  async function close() {
    failAll('mp3_worker_closed');
    killWorker();
  }

  return { decode, close };
}

const defaultDecoderPool = createMp3WorkerClient();

async function decodeMp3(mp3, signal, timeoutMs) {
  const { pcm, sampleRate } = await defaultDecoderPool.decode(mp3, signal, timeoutMs);
  if (sampleRate === 24000) return pcm;
  return { pcm, sampleRate };
}

async function renderEdgeOnce(text, voice, signal, timeout, TTSClass = MsEdgeTTS) {
  signal.throwIfAborted();
  const stepMs = Math.max(50, Math.min(2147483647, Math.floor(Number(timeout) || 10000)));
  const tts = new TTSClass({ connectionTimeoutMs: stepMs, synthesisTimeoutMs: stepMs });
  let closed = false;
  const stop = () => {
    if (closed) return;
    closed = true;
    try {
      tts.close();
    } catch (_) {
      // ignore close errors
    }
  };
  const timer = setTimeout(stop, stepMs);
  timer.unref?.();
  signal.addEventListener('abort', stop, { once: true });
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    signal.throwIfAborted();
    const escaped = String(text || '')
      .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, ' ')
      .replace(/[&<>"']/g, (char) => xmlEntities[char]);
    const { audioStream } = tts.toStream(escaped);
    const chunks = [];
    let size = 0;
    for await (const chunk of audioStream) {
      signal.throwIfAborted();
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      // Edge sends mono MP3 at 48 kbps. Bound memory before decoding.
      if (size > 1500000) {
        const err = new Error('speech_size');
        err.ttsCode = 'speech_size';
        throw err;
      }
      chunks.push(buf);
    }
    signal.throwIfAborted();
    if (!size) {
      const err = new Error('empty_audio');
      err.ttsCode = 'empty_audio';
      throw err;
    }
    return await defaultDecoderPool.decode(Buffer.concat(chunks, size), signal, stepMs);
  } catch (err) {
    if (signal.aborted) throw signal.reason || err;
    const code = classifyEdgeError(err);
    err.ttsCode = code;
    if (code === 'http_403' && !err?.cause?.serverDate) {
      TTSClass._clockOffsetMs = 0;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    stop();
  }
}

function createEdgeVoice(timeout, resample, render = renderEdgeOnce, options = {}) {
  const cache = new Map();
  let bytes = 0;
  const maxAttempts = Math.max(1, Math.min(5, Math.floor(Number(options.maxAttempts) || 3)));
  const retryBaseMs = Math.max(5, Math.floor(Number(options.retryBaseMs) || 100));
  const warn = typeof options.logger === 'function' ? options.logger : (line) => console.warn(line);

  const synthesize = async (text, lang, signal, totalBudgetMs) => {
    signal.throwIfAborted();
    const voice = voices[lang];
    if (!voice) {
      const err = new Error('unsupported_voice');
      err.ttsCode = 'unsupported_voice';
      throw err;
    }
    const key = voice + ':' + text;
    if (cache.has(key)) {
      const hit = cache.get(key);
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }

    const overallBudget = Math.max(50, Math.floor(Number(totalBudgetMs) || Number(timeout) || 20000));
    const startedAt = performance.now();
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      signal.throwIfAborted();
      const elapsed = performance.now() - startedAt;
      const remaining = Math.floor(overallBudget - elapsed);
      if (remaining <= 20) {
        const err = lastError || new Error('timeout');
        err.ttsCode = err.ttsCode || 'timeout';
        throw err;
      }
      // Divide budget so a single stalled attempt cannot starve retries when multiple attempts remain
      const stepTimeout =
        attempt < maxAttempts && remaining > 400
          ? Math.max(150, Math.min(Math.floor(Number(timeout) || remaining), Math.floor(remaining * 0.6)))
          : Math.min(Math.floor(Number(timeout) || remaining), remaining);

      try {
        const rendered = await render(text, voice, signal, stepTimeout);
        signal.throwIfAborted();

        let pcm;
        if (Buffer.isBuffer(rendered) || rendered instanceof Uint8Array) {
          pcm = resample(Buffer.isBuffer(rendered) ? rendered : Buffer.from(rendered));
        } else if (rendered && (Buffer.isBuffer(rendered.pcm) || rendered.pcm instanceof Uint8Array)) {
          const rawBuf = Buffer.isBuffer(rendered.pcm) ? rendered.pcm : Buffer.from(rendered.pcm);
          const rate = Number(rendered.sampleRate) || 24000;
          if (rate === 24000) pcm = resample(rawBuf);
          else if (rate === 16000) pcm = rawBuf;
          else pcm = resampleLinearPcm16(rawBuf, rate, 16000);
        } else {
          const err = new Error('empty_audio');
          err.ttsCode = 'empty_audio';
          throw err;
        }

        if (!pcm || !pcm.length) {
          const err = new Error('empty_audio');
          err.ttsCode = 'empty_audio';
          throw err;
        }
        if (cache.has(key)) return cache.get(key);
        cache.set(key, pcm);
        bytes += pcm.length;
        while (bytes > 8 * 1024 * 1024 || cache.size > 128) {
          const oldest = cache.keys().next().value;
          bytes -= cache.get(oldest).length;
          cache.delete(oldest);
        }
        return pcm;
      } catch (err) {
        if (signal.aborted) throw signal.reason || err;
        const code = classifyEdgeError(err);
        err.ttsCode = code;
        lastError = err;
        const canRetry = attempt < maxAttempts && isRetryableEdgeCode(code);
        warn(
          `[tts] provider=edge voice=${safeVoiceLabel(voice)} attempt=${attempt}/${maxAttempts} ` +
            `status=${canRetry ? 'retry' : 'failed'} reason=${code}`
        );
        if (!canRetry) break;
        const jitter = Math.floor(Math.random() * Math.max(4, Math.floor(retryBaseMs * 0.3)));
        const backoff = retryBaseMs * Math.pow(2, attempt - 1) + jitter;
        const leftAfter = overallBudget - (performance.now() - startedAt);
        if (leftAfter <= backoff + 30) break;
        await wait(backoff, undefined, { signal });
      }
    }

    throw lastError || Object.assign(new Error('edge_failed'), { ttsCode: 'edge_failed' });
  };

  synthesize.close = () => defaultDecoderPool.close();
  return synthesize;
}

module.exports = {
  voices,
  decodeMp3,
  classifyEdgeError,
  resampleLinearPcm16,
  createMp3WorkerClient,
  createEdgeVoice,
  closeMp3Worker: () => defaultDecoderPool.close()
};
