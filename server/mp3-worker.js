'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { parentPort } = require('node:worker_threads');

const MAX_DECODED_SAMPLES_PER_SEC = 180; // Cap ~180s mono equivalent against MP3 decompression bombs

let decoderPromise = null;

async function loadDecoderClass() {
  // Load MPEGDecoder directly to avoid MPEGDecoderWebWorker / @eshaz/web-worker
  // side effects on Node 22/24 global Worker prototypes.
  try {
    const entryPath = require.resolve('mpg123-decoder');
    const directPath = path.join(path.dirname(entryPath), 'src', 'MPEGDecoder.js');
    const mod = await import(pathToFileURL(directPath).href);
    if (typeof mod.default === 'function') return mod.default;
  } catch (_) {
    // Fall back to package entrypoint if internal layout changes
  }
  const mod = await import('mpg123-decoder');
  return mod.MPEGDecoder;
}

async function getDecoder() {
  if (!decoderPromise) {
    decoderPromise = (async () => {
      const MPEGDecoder = await loadDecoderClass();
      const instance = new MPEGDecoder();
      await instance.ready;
      return instance;
    })().catch((err) => {
      decoderPromise = null;
      throw err;
    });
  }
  return decoderPromise;
}

async function decodeMp3Buffer(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []);
  if (bytes.byteLength < 4) {
    throw new Error('invalid_mp3');
  }
  const decoder = await getDecoder();
  await decoder.reset();

  // Suppress noisy direct console.error inside mpg123-decoder WASM wrapper
  // because errors are already returned structurally in decoded.errors.
  const origConsoleError = console.error;
  let decoded;
  try {
    console.error = (...args) => {
      if (typeof args[0] === 'string' && args[0].startsWith('mpg123-decoder:')) return;
      origConsoleError.apply(console, args);
    };
    decoded = decoder.decode(bytes);
  } catch (err) {
    await decoder.reset().catch(() => { decoderPromise = null; });
    throw new Error('invalid_mp3', { cause: err });
  } finally {
    console.error = origConsoleError;
  }

  const { sampleRate, channelData, errors } = decoded || {};
  const left = channelData && channelData[0];
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate < 8000 ||
    sampleRate > 96000 ||
    !left ||
    !left.length ||
    (Array.isArray(errors) && errors.length > 0)
  ) {
    throw new Error('invalid_mp3');
  }

  const maxSamples = sampleRate * MAX_DECODED_SAMPLES_PER_SEC;
  if (left.length > maxSamples) {
    throw new Error('speech_size');
  }

  const right = channelData.length > 1 && channelData[1]?.length === left.length ? channelData[1] : null;
  const pcm = Buffer.allocUnsafe(left.length * 2);
  for (let i = 0; i < left.length; i++) {
    const sample = right ? (left[i] + right[i]) * 0.5 : left[i];
    const scaled = Math.round(sample * 32768);
    const clamped = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
    pcm.writeInt16LE(clamped, i * 2);
  }

  return { pcm, sampleRate };
}

if (parentPort) {
  parentPort.on('message', async (msg) => {
    const { id, type, mp3 } = msg || {};
    if (type === 'close') {
      if (decoderPromise) {
        try {
          const dec = await decoderPromise;
          dec.free();
        } catch (_) {
          // ignore teardown errors
        }
        decoderPromise = null;
      }
      parentPort.postMessage({ id, ok: true });
      return;
    }
    try {
      const { pcm, sampleRate } = await decodeMp3Buffer(mp3);
      const out = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      // Copy into dedicated ArrayBuffer if pooled so transferList is always valid
      const transferable =
        out.byteOffset === 0 && out.byteLength === out.buffer.byteLength
          ? out
          : out.slice();
      parentPort.postMessage(
        { id, ok: true, pcm: transferable, sampleRate },
        [transferable.buffer]
      );
    } catch (err) {
      const code = err && typeof err.message === 'string' ? err.message : 'invalid_mp3';
      parentPort.postMessage({ id, ok: false, error: code });
    }
  });
}

module.exports = { decodeMp3Buffer };
