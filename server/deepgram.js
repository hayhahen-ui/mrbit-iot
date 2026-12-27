'use strict';

const WebSocket = require('ws');
const {
  AUDIO,
  FRAME_BYTES,
  PCM_BYTES_PER_SEC,
  WS_MAX_AUDIO_SECONDS_MAX,
  SPEECH_TIMEOUT_MS_MIN,
  SPEECH_TIMEOUT_MS_DEFAULT,
  DEEPGRAM_KEEPALIVE_MS_MIN,
  DEEPGRAM_KEEPALIVE_MS_DEFAULT,
  DEEPGRAM_KEEPALIVE_MS_MAX,
  DEEPGRAM_MAX_BUFFERED_BYTES_DEFAULT,
  DEEPGRAM_MAX_REPLAY_BYTES_MAX,
  DEEPGRAM_MAX_RESULT_BYTES,
  DURATION_EPS_SEC,
  validateAudioDuration,
  finalTailToleranceSec
} = require('./limits');

function validateApiKey(raw) {
  if (typeof raw !== 'string') return null;
  if (/[\r\n\t\0-\x1F\x7F]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'CHANGE_ME') return null;
  if (!/^[A-Za-z0-9._~+/=:-]{1,512}$/.test(trimmed)) return null;
  return trimmed;
}

const HAN_CHAR_RE = /\p{Script=Han}/u;
const TOKEN_RE = /\p{Script=Han}|[^\s\p{Script=Han}]+/gu;
const EDGE_PUNCT_RE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

function tokenizeForOverlap(text) {
  const tokens = [];
  for (const match of text.matchAll(TOKEN_RE)) {
    const raw = match[0];
    const norm = raw.normalize('NFC').replace(EDGE_PUNCT_RE, '').toLowerCase();
    if (!norm) continue;
    tokens.push({ norm, end: match.index + raw.length });
  }
  return tokens;
}

// Merge two partially overlapping ASR segments only when the tail of `left`
// matches the head of `right` on normalized word/CJK tokens. Returning null
// keeps conflicting or unrelated partial overlaps rejected as ambiguous_final.
function mergeOverlappingText(left, right) {
  const leftTokens = tokenizeForOverlap(left);
  const rightTokens = tokenizeForOverlap(right);
  if (!leftTokens.length || !rightTokens.length) return null;
  const maxOverlap = Math.min(leftTokens.length, rightTokens.length);
  for (let k = maxOverlap; k >= 1; k--) {
    let match = true;
    for (let i = 0; i < k; i++) {
      if (leftTokens[leftTokens.length - k + i].norm !== rightTokens[i].norm) {
        match = false;
        break;
      }
    }
    if (match) {
      const tail = right.slice(rightTokens[k - 1].end);
      return left + tail;
    }
  }
  // Fallback guard for non-whitespace CJK strings if tokenization somehow saw
  // a single combined run containing Han characters.
  if (HAN_CHAR_RE.test(left) && HAN_CHAR_RE.test(right)) {
    const lChars = Array.from(left.normalize('NFC'));
    const rChars = Array.from(right.normalize('NFC'));
    const maxChars = Math.min(lChars.length, rChars.length);
    for (let k = maxChars; k >= 1; k--) {
      let match = true;
      for (let i = 0; i < k; i++) {
        if (lChars[lChars.length - k + i] !== rChars[i]) {
          match = false;
          break;
        }
      }
      if (match && HAN_CHAR_RE.test(rChars[k - 1])) {
        return left + rChars.slice(k).join('');
      }
    }
  }
  return null;
}

// One streaming session per PTT turn, with KeepAlive, bounded backpressure,
// single mid-turn reconnect with PCM replay, and strict Metadata/duration verification.
function openDeepgram(key, language, timeout, Socket = WebSocket, options = {}) {
  const cleanKey = validateApiKey(key);
  const safeTimeout = Math.max(SPEECH_TIMEOUT_MS_MIN, Math.floor(Number(timeout) || SPEECH_TIMEOUT_MS_DEFAULT));
  const keepAliveMs = Math.min(DEEPGRAM_KEEPALIVE_MS_MAX, Math.max(DEEPGRAM_KEEPALIVE_MS_MIN, Math.floor(Number(options.keepAliveMs) || DEEPGRAM_KEEPALIVE_MS_DEFAULT)));
  const maxBufferedBytes = Math.max(FRAME_BYTES, Math.floor(Number(options.maxBufferedBytes) || DEEPGRAM_MAX_BUFFERED_BYTES_DEFAULT));
  const maxReplayBytes = Math.min(DEEPGRAM_MAX_REPLAY_BYTES_MAX, Math.max(FRAME_BYTES,
    Math.floor(Number(options.maxReplayBytes) || DEEPGRAM_MAX_REPLAY_BYTES_MAX)));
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
    sample_rate: '16000',
    channels: '1',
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
  let finalBytes = 0;
  let finalEnd = 0;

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
  }, safeTimeout + WS_MAX_AUDIO_SECONDS_MAX * 1000);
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
    finalBytes = 0;
    finalEnd = 0;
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
      ws.send(item, err => {
        if (err && !done && socket === ws && !tryReconnect(ws, 0)) fail('send_failed');
      });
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

  function addFinal(text, msg) {
    // Compare half-open ranges in PCM samples so adjacent decimal timestamps
    // (e.g. 0.1 + 0.2 and 0.3) cannot create a spurious overlap.
    const timed = Number.isFinite(msg.start) && msg.start >= 0 &&
      Number.isFinite(msg.duration) && msg.duration >= 0;
    const start = timed ? Math.round(msg.start * AUDIO.sample_rate) : null;
    const end = timed ? Math.max(start + 1, Math.round((msg.start + msg.duration) * AUDIO.sample_rate)) : null;
    if (timed) {
      if (!Number.isSafeInteger(end)) return fail('ambiguous_final');
      // An empty, timed final can acknowledge silence without replacing speech.
      finalEnd = Math.max(finalEnd, end);
    }
    if (!text) return;
    let insert = finals.length;
    let nextText = text;
    let nextStart = start;
    let nextEnd = end;
    const removeIndices = [];
    if (timed) {
      let leftIdx = -1;
      let rightIdx = -1;
      for (let i = 0; i < finals.length; i++) {
        const old = finals[i];
        if (old.start === null || end <= old.start || start >= old.end) continue;
        if (old.start <= start && old.end >= end) {
          if (old.start === start && old.end === end && old.text !== text) return fail('ambiguous_final');
          return; // duplicate or late subset of a longer final
        }
        if (start <= old.start && end >= old.end) {
          // A cumulative revision supersedes *every* range it contains.
          removeIndices.push(i);
        } else if (old.start < start && old.end < end) {
          leftIdx = i;
        } else if (old.start > start && old.end > end) {
          rightIdx = i;
        } else {
          return fail('ambiguous_final');
        }
      }
      if (leftIdx !== -1) {
        const left = finals[leftIdx];
        const merged = mergeOverlappingText(left.text, nextText);
        if (merged === null) return fail('ambiguous_final');
        nextText = merged;
        nextStart = left.start;
        removeIndices.push(leftIdx);
      }
      if (rightIdx !== -1) {
        const right = finals[rightIdx];
        const merged = mergeOverlappingText(nextText, right.text);
        if (merged === null) return fail('ambiguous_final');
        nextText = merged;
        nextEnd = right.end;
        removeIndices.push(rightIdx);
      }
    }
    let removedBytes = 0;
    for (const idx of removeIndices) {
      removedBytes += Buffer.byteLength(finals[idx].text);
      if (idx < insert) insert = idx;
    }
    const nextFinalBytes = finalBytes - removedBytes + Buffer.byteLength(nextText);
    const nextCount = finals.length - removeIndices.length;
    if (nextCount >= maxChunks || nextFinalBytes > DEEPGRAM_MAX_RESULT_BYTES) return fail('result_limit');
    if (removeIndices.length) {
      removeIndices.sort((a, b) => b - a);
      for (const idx of removeIndices) finals.splice(idx, 1);
    }
    finalBytes = nextFinalBytes;
    finals.splice(insert, 0, { start: nextStart, end: nextEnd, text: nextText });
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
        if (msg.is_final === true && typeof first?.transcript === 'string') {
          addFinal(first.transcript.trim(), msg);
        }
        return;
      }

      if (msg.type === 'Metadata') {
        if (!stopping || !closeSent) return;
        if (!Number.isFinite(msg.duration)) return fail('missing_metadata');
        // Only Metadata measures audio received. Even a one-frame loss fails.
        const expectedSec = socketSentBytes / PCM_BYTES_PER_SEC;
        const durCheck = validateAudioDuration(expectedSec, msg.duration);
        if (!durCheck.ok) {
          return fail(durCheck.reason, { expectedSec, actualSec: msg.duration, toleranceSec: durCheck.toleranceSec });
        }
        if (finals.length && finals.every(part => part.start !== null)) {
          finals.sort((a, b) => a.start - b.start);
          // Speech can end before PCM. Allow one trailing frame plus clock
          // rounding, capped proportionally for very short clips. Mixed timing
          // has no reliable endpoint, so preserve arrival order and skip this test.
          const speechEnd = finalEnd / AUDIO.sample_rate;
          const tailTolerance = finalTailToleranceSec(expectedSec);
          if (speechEnd + tailTolerance + DURATION_EPS_SEC < expectedSec) {
            return fail('incomplete_final', { expectedSec, speechEnd, toleranceSec: tailTolerance });
          }
        }
        onSuccess?.();
        settle(finals.map(part => part.text).join(' '));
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

  function handOffDuringBackoff() {
    if (!reconnectTimer || !options.batchOnGap) return false;
    failureReason = 'reconnect_gap';
    settle(null);
    return true;
  }

  function send(data) {
    if (done || stopping || handOffDuringBackoff()) return;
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
    if (!done && !stopping && !handOffDuringBackoff()) {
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
function createDeepgram(Socket = WebSocket, keepAliveMs = DEEPGRAM_KEEPALIVE_MS_DEFAULT) {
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
