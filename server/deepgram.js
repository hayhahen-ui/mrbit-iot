'use strict';

const WebSocket = require('ws');
const { AUDIO, FRAME_BYTES, PCM_BYTES_PER_SECOND, MAX_AUDIO_SECONDS } = require('./audio-format');

const FRAME_SEC = AUDIO.frame_duration / 1000;
const TIME_EPSILON_SEC = 1e-9; // Floating-point roundoff, far below one PCM sample.
const MAX_REPLAY_BYTES = MAX_AUDIO_SECONDS * PCM_BYTES_PER_SECOND;

// Find the longest suffix of the timed, overlapping output that matches the
// prefix of this final. A prefix table bounds the work even on repeated words.
function finalOverlap(output, words, start) {
  let begin = output.length;
  while (begin > 0 && output.length - begin < words.length &&
      output[begin - 1].end > start + TIME_EPSILON_SEC) begin--;
  if (begin === output.length) return 0;
  const prefix = new Array(words.length).fill(0);
  for (let i = 1, n = 0; i < words.length; i++) {
    while (n && words[i].key !== words[n].key) n = prefix[n - 1];
    if (words[i].key === words[n].key) n++;
    prefix[i] = n;
  }
  let n = 0;
  for (let i = begin; i < output.length; i++) {
    while (n && output[i].key !== words[n]?.key) n = prefix[n - 1];
    if (output[i].key === words[n]?.key) n++;
  }
  return n;
}

function mergeFinals(finals) {
  if (finals.every(part => part.start !== null)) finals.sort((a, b) => a.start - b.start);
  const output = [];
  for (const { words, start, end } of finals) {
    // Untimed parts and touching/disjoint spans cannot establish overlap.
    const overlap = start !== null && end > start + TIME_EPSILON_SEC
      ? finalOverlap(output, words, start) : 0;
    for (let i = 0; i < overlap; i++) {
      const existing = output[output.length - overlap + i];
      existing.end = Math.max(existing.end, end);
    }
    for (let i = overlap; i < words.length; i++) output.push({ ...words[i], end });
  }
  return output.map(word => word.text).join(' ');
}

function validateApiKey(raw) {
  if (typeof raw !== 'string') return null;
  if (/[\r\n\t\0-\x1F\x7F]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'CHANGE_ME') return null;
  if (!/^[A-Za-z0-9._~+/=:-]{1,512}$/.test(trimmed)) return null;
  return trimmed;
}

// One streaming session per PTT turn, with KeepAlive, bounded backpressure,
// single mid-turn reconnect with PCM replay, and strict Metadata/duration verification.
function openDeepgram(key, language, timeout, Socket = WebSocket, options = {}) {
  const cleanKey = validateApiKey(key);
  const safeTimeout = Math.max(50, Math.floor(Number(timeout) || 20000));
  const keepAliveMs = Math.min(8000, Math.max(25, Math.floor(Number(options.keepAliveMs) || 4000)));
  const maxBufferedBytes = Math.max(FRAME_BYTES, Math.floor(Number(options.maxBufferedBytes) || 512 * 1024));
  const maxReplayBytes = Math.min(MAX_REPLAY_BYTES, Math.max(FRAME_BYTES,
    Math.floor(Number(options.maxReplayBytes) || MAX_REPLAY_BYTES)));
  const maxChunks = Math.ceil(maxReplayBytes / FRAME_BYTES);
  const maxReconnects = Number.isInteger(options.maxReconnects) ? Math.max(0, options.maxReconnects) : 1;
  const reconnectBaseMs = Math.max(0, Math.floor(Number(options.reconnectBaseMs) || 0));
  let reconnectTimer = null;
  const onFailure = typeof options.onFailure === 'function' ? options.onFailure : null;
  const onSuccess = typeof options.onSuccess === 'function' ? options.onSuccess : null;
  const log = typeof options.log === 'function' ? options.log : null;

  if (!cleanKey) {
    log?.('invalid_key', {});
    onFailure?.({ reason: 'invalid_key', fatal: true });
    return {
      reason: () => 'invalid_key',
      send() {},
      cancel() {},
      async finish(signal) {
        signal?.throwIfAborted?.();
        return null;
      }
    };
  }

  const query = new URLSearchParams({
    model: 'nova-3',
    language,
    encoding: 'linear16',
    sample_rate: String(AUDIO.sample_rate),
    channels: String(AUDIO.channels),
    // PTT turn: no server endpointing/interim chopping (Devin graft).
    endpointing: 'false',
    interim_results: 'false'
  });
  const endpointUrl = 'wss://api.deepgram.com/v1/listen?' + query;

  // A turn owns one bounded PCM journal. The cursor belongs to an upstream
  // socket generation, never to the caller or to the previous conversation.
  const chunks = [];
  let retainedBytes = 0;
  let cursor = 0;
  let flushTimer = null;
  let closeSent = false;
  const finals = [];
  const finalOffsets = new Map();
  let finalBytes = 0;
  let finalCoveredSec = 0;
  let sawFinalTiming = false;

  let socket = null;
  let socketSentBytes = 0;
  let stopping = false;
  let done = false;
  let abortedByCaller = false;
  let noReconnect = false;
  let reconnects = 0;
  let failureReason = null;
  let failureMeta = null;
  let keepAliveTimer = null;
  let resolveResult;

  const result = new Promise((complete) => {
    resolveResult = complete;
  });

  let timer = setTimeout(() => {
    noReconnect = true;
    fail('stream_timeout');
  }, safeTimeout + 60000);
  timer.unref?.();

  function clearKeepAlive() {
    if (keepAliveTimer) {
      clearTimeout(keepAliveTimer);
      keepAliveTimer = null;
    }
  }

  function terminateSocket(ws) {
    if (!ws) return;
    try {
      if (typeof ws.terminate === 'function') ws.terminate();
      else if (typeof ws.close === 'function') ws.close();
    } catch (_) {
      // ignore socket teardown errors
    }
  }

  function settle(text) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    clearKeepAlive();
    clearTimeout(flushTimer);
    chunks.length = 0;
    finals.length = 0;
    finalOffsets.clear();
    const ws = socket;
    socket = null;
    resolveResult(text);
    terminateSocket(ws);
  }

  function fail(reason, meta = {}) {
    if (done) return;
    if (!failureReason) {
      failureReason = reason || 'deepgram_error';
      failureMeta = meta;
    }
    if (!abortedByCaller) {
      log?.(failureReason, meta);
      onFailure?.({ reason: failureReason, ...failureMeta });
    }
    settle(null);
  }

  function cancel() {
    abortedByCaller = true;
    noReconnect = true;
    settle(null);
  }

  function tryReconnect(prevSocket, closeCode) {
    if (done || prevSocket !== socket || abortedByCaller || noReconnect || reconnects >= maxReconnects) {
      return false;
    }
    reconnects += 1;
    // Detach first: late events and synchronous close callbacks are stale.
    socket = null;
    clearKeepAlive();
    clearTimeout(flushTimer);
    flushTimer = null;
    finals.length = 0;
    finalOffsets.clear();
    finalBytes = 0;
    finalCoveredSec = 0;
    sawFinalTiming = false;
    terminateSocket(prevSocket);
    log?.('reconnect', { attempt: reconnects, code: closeCode || 0 });
    const delay = reconnectBaseMs * 2 ** (reconnects - 1);
    if (delay > 0) {
      reconnectTimer = setTimeout(() => { reconnectTimer = null; connectSocket(); }, delay);
      reconnectTimer.unref?.();
    } else connectSocket();
    return true;
  }

  function rawSend(ws, item) {
    try {
      ws.send(item);
      if (socket !== ws || done) return false;
      armKeepAlive(ws);
      return true;
    } catch (_) {
      if (!tryReconnect(ws, 0) && socket === ws) fail('send_failed');
      return false;
    }
  }

  function flush(ws) {
    if (done || ws !== socket || ws.readyState !== WebSocket.OPEN || flushTimer) return;
    const defer = () => {
      flushTimer = setTimeout(() => { flushTimer = null; flush(ws); }, 5);
      flushTimer.unref?.();
    };
    // Bound both the ws write queue and work per event-loop iteration.
    for (let sent = 0; cursor < chunks.length; sent++) {
      const item = chunks[cursor];
      if (sent >= 64 || (ws.bufferedAmount || 0) + item.length > maxBufferedBytes) return defer();
      if (!rawSend(ws, item)) return;
      cursor++;
      socketSentBytes += item.length;
    }
    if (stopping && !closeSent) {
      const close = JSON.stringify({ type: 'CloseStream' });
      if ((ws.bufferedAmount || 0) + Buffer.byteLength(close) > maxBufferedBytes) return defer();
      closeSent = true;
      rawSend(ws, close);
    }
  }

  function armKeepAlive(ws) {
    if (done || stopping || ws !== socket || ws.readyState !== WebSocket.OPEN) return;
    // Reset the idle deadline on a successful write. The old periodic check
    // could skip just after PCM, then postpone KeepAlive for up to 16 seconds.
    clearKeepAlive();
    keepAliveTimer = setTimeout(() => {
      keepAliveTimer = null;
      if (done || stopping || ws !== socket || ws.readyState !== WebSocket.OPEN) return;
      const keepAlive = JSON.stringify({ type: 'KeepAlive' });
      if ((ws.bufferedAmount || 0) + Buffer.byteLength(keepAlive) > maxBufferedBytes) {
        if (!tryReconnect(ws, 0)) fail('backpressure');
        return;
      }
      rawSend(ws, keepAlive);
    }, keepAliveMs);
    keepAliveTimer.unref?.();
  }

  function connectSocket() {
    if (done) return;
    let ws;
    try {
      ws = new Socket(endpointUrl, {
        headers: { Authorization: 'Token ' + cleanKey },
        handshakeTimeout: safeTimeout,
        maxPayload: 1024 * 1024,
        perMessageDeflate: false
      });
    } catch (_) {
      noReconnect = true;
      fail('connect_throw');
      return;
    }

    socket = ws;
    socketSentBytes = 0;
    cursor = 0;
    closeSent = false;

    ws.on('unexpected-response', (req, res) => {
      if (ws !== socket || done) {
        res?.destroy?.();
        req?.destroy?.();
        return;
      }
      const statusCode = Number(res?.statusCode) || 0;
      const rawRetry = Number(res?.headers?.['retry-after']);
      const retryAfterSeconds =
        Number.isFinite(rawRetry) && rawRetry > 0 ? Math.ceil(rawRetry) : undefined;
      if (statusCode >= 400 && statusCode < 500) noReconnect = true;
      try {
        res?.resume?.();
        res?.destroy?.();
        req?.destroy?.();
      } catch (_) {
        // ignore cleanup errors
      }
      if (ws !== socket || done) return;
      const code = statusCode ? `http_${statusCode}` : 'unexpected_response';
      if (!noReconnect && tryReconnect(ws, statusCode)) return;
      fail(code, { statusCode: statusCode || undefined, retryAfterSeconds });
    });

    ws.on('error', () => {
      if (ws !== socket || done) return;
      if (tryReconnect(ws, 0)) return;
      fail(failureReason || 'ws_error');
    });

    ws.on('open', () => {
      if (ws !== socket || done) {
        terminateSocket(ws);
        return;
      }
      if (!stopping) armKeepAlive(ws);
      flush(ws);
    });

    ws.on('message', (data) => {
      if (ws !== socket || done) return;
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch (_) {
        return; // ignore malformed upstream frame; Metadata/duration still gate the result
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'Results') {
        const alternatives = msg.channel && Array.isArray(msg.channel.alternatives)
          ? msg.channel.alternatives
          : null;
        const first = alternatives && alternatives.length > 0 ? alternatives[0] : null;
        const text = first && typeof first.transcript === 'string' ? first.transcript.trim() : '';
        if (msg.is_final) {
          const timed = Number.isFinite(msg.start) && msg.start >= 0 &&
            Number.isFinite(msg.duration) && msg.duration >= 0;
          const end = timed ? msg.start + msg.duration : null;
          const existing = timed ? finalOffsets.get(msg.start) : undefined;
          if (text && (!existing || (timed && end > existing.end + TIME_EPSILON_SEC))) {
            const words = text.split(/\s+/u).map(text => ({ text, key: text.normalize() }));
            // At the same offset keep the first final, except for a strictly
            // longer timed cumulative extension with an identical word prefix.
            if (!existing || (words.length > existing.words.length &&
                existing.words.every((w, i) => w.key === words[i].key))) {
              const bytes = Buffer.byteLength(text);
              finalBytes += bytes - (existing?.bytes ?? 0);
              if ((!existing && finals.length >= maxChunks) || finalBytes > 64 * 1024) return fail('result_limit');
              if (existing) Object.assign(existing, { words, end, bytes });
              else {
                const part = { words, start: timed ? msg.start : null, end, bytes };
                finals.push(part);
                if (timed) finalOffsets.set(msg.start, part);
              }
            }
          }
          if (timed) {
            sawFinalTiming = true;
            finalCoveredSec = Math.max(finalCoveredSec, end);
          }
        }
        return;
      }

      if (msg.type === 'Metadata') {
        if (!stopping || !closeSent) return;
        if (!Number.isFinite(msg.duration)) return fail('missing_metadata');
        const expectedSec = socketSentBytes / PCM_BYTES_PER_SECOND;
        // PCM16 mono at 16 kHz: a 640-byte frame is 320 samples / 20 ms.
        // Allow one frame of boundary jitter, not a percentage of Metadata.
        // Keep the 90% final coverage gate and reduce its slack on tiny turns
        // so a one-frame final cannot validate a two-frame recording.
        const finalSlack = Math.min(FRAME_SEC, expectedSec / 4);
        if (expectedSec > 0 && (msg.duration <= 0 ||
            Math.abs(msg.duration - expectedSec) > FRAME_SEC + TIME_EPSILON_SEC ||
            (sawFinalTiming && finalCoveredSec + finalSlack + TIME_EPSILON_SEC < expectedSec * 0.9))) {
          noReconnect = true;
          fail('duration_short', { expectedSec: Number(expectedSec.toFixed(3)), actualSec: msg.duration });
          return;
        }
        onSuccess?.();
        settle(mergeFinals(finals));
        return;
      }

      if (msg.type === 'Error') {
        noReconnect = true;
        fail('deepgram_error');
      }
    });

    ws.on('close', (code) => {
      if (ws !== socket || done) return;
      if (tryReconnect(ws, code)) return;
      // Even on clean 1000 close, missing Metadata after CloseStream means the final tail
      // was never confirmed flushed — fail over to Groq WAV fallback instead of returning partial text.
      if (stopping && code === 1000) {
        fail('missing_metadata', { closeCode: code });
        return;
      }
      fail(failureReason || 'socket_closed', { closeCode: code });
    });
  }

  connectSocket();

  function send(data) {
    if (done || stopping) return;
    if (!(Buffer.isBuffer(data) || data instanceof Uint8Array) || !data.length || data.length > maxBufferedBytes) {
      return fail('backpressure');
    }
    if (chunks.length >= maxChunks || retainedBytes + data.length > maxReplayBytes) return fail('replay_limit');
    if ((!reconnects && retainedBytes - socketSentBytes + data.length > maxBufferedBytes) ||
        (socket?.readyState === WebSocket.OPEN && (socket.bufferedAmount || 0) >= maxBufferedBytes)) {
      return fail('backpressure');
    }
    chunks.push(Buffer.from(data));
    retainedBytes += data.length;
    if (socket?.readyState === WebSocket.OPEN) flush(socket);
    else if (socket && socket.readyState !== WebSocket.CONNECTING && !tryReconnect(socket, 0)) fail('socket_not_open');
  }

  async function finish(signal, finishTimeoutMs) {
    signal.throwIfAborted();
    const waitMs = Math.max(25, Math.min(safeTimeout, Math.floor(Number(finishTimeoutMs) || safeTimeout)));
    if (!done && !stopping) {
      stopping = true;
      clearKeepAlive();
      clearTimeout(timer);
      timer = setTimeout(() => {
        noReconnect = true;
        fail('finish_timeout');
      }, waitMs);
      timer.unref?.();
      signal.addEventListener('abort', cancel, { once: true });
      if (socket && socket.readyState === WebSocket.OPEN) {
        flush(socket);
      } else if (!reconnectTimer && (!socket || socket.readyState !== WebSocket.CONNECTING) && !tryReconnect(socket, 0)) {
        fail(failureReason || 'socket_closed');
      }
    } else if (!done) {
      signal.addEventListener('abort', cancel, { once: true });
    }
    const text = await result;
    signal.removeEventListener('abort', cancel);
    signal.throwIfAborted();
    return text;
  }

  return {
    send,
    finish,
    cancel,
    reason: () => failureReason
  };
}

// Devin-compatible factory: breaker + backoff reconnect over Anti openDeepgram.
function createDeepgram(Socket = WebSocket, keepAliveMs = 4000) {
  let retryAt = 0;
  return {
    open(key, language, timeout) {
      if (!validateApiKey(key) || Date.now() < retryAt) throw new Error('deepgram_unavailable');
      return openDeepgram(key, language, timeout, Socket, {
        keepAliveMs, maxReconnects: 2, reconnectBaseMs: 100, maxBufferedBytes: 128 * 1024,
        onFailure: () => { retryAt = Date.now() + 15000; }
      });
    }
  };
}

module.exports = { openDeepgram, validateApiKey, createDeepgram, validSpeechKey: (k) => Boolean(validateApiKey(k)) };
