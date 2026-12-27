'use strict';

const WebSocket = require('ws');
const {
  FRAME_BYTES,
  PCM_BYTES_PER_SEC,
  WS_MAX_AUDIO_SECONDS_MAX,
  DEEPGRAM_KEEPALIVE_MS_MIN,
  DEEPGRAM_KEEPALIVE_MS_DEFAULT,
  DEEPGRAM_KEEPALIVE_MS_MAX,
  DEEPGRAM_MAX_BUFFERED_BYTES_DEFAULT,
  DEEPGRAM_MAX_REPLAY_BYTES_MAX,
  DEEPGRAM_MAX_RESULT_BYTES,
  FINAL_COVERAGE_MIN_RATIO,
  FINAL_COVERAGE_EPS_SEC,
  FINAL_TIMING_EPS_SEC,
  SPEECH_TIMEOUT_MS_MIN,
  SPEECH_TIMEOUT_MS_DEFAULT,
  validateAudioDuration
} = require('./limits');

function validateApiKey(raw) {
  if (typeof raw !== 'string') return null;
  if (/[\r\n\t\0-\x1F\x7F]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'CHANGE_ME') return null;
  if (!/^[A-Za-z0-9._~+/=:-]{1,512}$/.test(trimmed)) return null;
  return trimmed;
}

const HAN_RE = /\p{Script=Han}/u;

function normalizeToken(word) {
  return word
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function normalizeCompact(text) {
  return text
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function splitTokens(text) {
  const raw = text.split(/\s+/).filter(Boolean);
  return { raw, norm: raw.map(normalizeToken) };
}

function containsTokenSlice(haystack, needle) {
  if (!needle.length || needle.length > haystack.length) return false;
  if (needle.some(tok => !tok)) return false;
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

function longestTokenOverlap(leftNorm, rightNorm) {
  const maxK = Math.min(leftNorm.length, rightNorm.length);
  for (let k = maxK; k >= 1; k--) {
    let ok = true;
    for (let i = 0; i < k; i++) {
      const a = leftNorm[leftNorm.length - k + i];
      const b = rightNorm[i];
      if (!a || !b || a !== b) { ok = false; break; }
    }
    if (ok) return k;
  }
  return 0;
}

function longestCharOverlap(leftNorm, rightNorm) {
  const maxK = Math.min(leftNorm.length, rightNorm.length);
  for (let k = maxK; k >= 1; k--) {
    if (leftNorm.slice(leftNorm.length - k) === rightNorm.slice(0, k)) return k;
  }
  return 0;
}

function segmentsOverlap(a, b) {
  if (Math.abs(a.start - b.start) <= FINAL_TIMING_EPS_SEC) return true;
  const left = a.start <= b.start ? a : b;
  const right = left === a ? b : a;
  return right.start < left.end - FINAL_TIMING_EPS_SEC;
}

function mergeOverlappingSegments(a, b) {
  const left = (a.start < b.start - FINAL_TIMING_EPS_SEC ||
    (Math.abs(a.start - b.start) <= FINAL_TIMING_EPS_SEC && a.seq <= b.seq)) ? a : b;
  const right = left === a ? b : a;
  const start = Math.min(left.start, right.start);
  const end = Math.max(left.end, right.end);
  const sameStart = Math.abs(left.start - right.start) <= FINAL_TIMING_EPS_SEC;
  const sameEnd = Math.abs(left.end - right.end) <= FINAL_TIMING_EPS_SEC;
  const leftParts = splitTokens(left.text);
  const rightParts = splitTokens(right.text);
  const leftCompact = normalizeCompact(left.text);
  const rightCompact = normalizeCompact(right.text);
  const isCjkPair = leftParts.raw.length === 1 && rightParts.raw.length === 1 &&
    HAN_RE.test(left.text) && HAN_RE.test(right.text);

  let text;
  if (leftCompact && leftCompact === rightCompact) {
    text = left.text.length >= right.text.length ? left.text : right.text;
  } else if (isCjkPair && leftCompact && rightCompact) {
    if (leftCompact.includes(rightCompact)) {
      text = left.text;
    } else if (rightCompact.includes(leftCompact)) {
      text = right.text;
    } else {
      const k = longestCharOverlap(leftCompact, rightCompact);
      if (k > 0) {
        const rightClean = right.text.replace(/^[^\p{L}\p{N}]+/gu, '');
        text = left.text + rightClean.slice(k);
      } else {
        text = sameStart && sameEnd ? left.text : left.text + ' ' + right.text;
      }
    }
  } else if (containsTokenSlice(leftParts.norm, rightParts.norm)) {
    text = left.text;
  } else if (containsTokenSlice(rightParts.norm, leftParts.norm)) {
    text = right.text;
  } else if (sameStart && sameEnd) {
    // Same exact timestamp window with unrelated text: preserve first (legacy contract).
    text = left.text;
  } else {
    const k = longestTokenOverlap(leftParts.norm, rightParts.norm);
    if (k > 0) {
      const tail = rightParts.raw.slice(k).join(' ');
      text = tail ? left.text + ' ' + tail : left.text;
    } else {
      // Acoustic window overlap with distinct words: keep genuinely new speech.
      text = sameStart && right.end <= left.end + FINAL_TIMING_EPS_SEC
        ? left.text
        : left.text + ' ' + right.text;
    }
  }
  return { text, start, end, seq: Math.min(left.seq, right.seq) };
}

function mergeFinalEntry(finals, entry) {
  let deltaBytes = 0;
  if (entry.start === null) {
    finals.push(entry);
    return Buffer.byteLength(entry.text);
  }
  const allTimed = finals.every(part => part.start !== null);
  if (allTimed) {
    const prevBytes = finals.reduce((s, p) => s + Buffer.byteLength(p.text), 0);
    finals.push(entry);
    finals.sort((a, b) => {
      if (Math.abs(a.start - b.start) > FINAL_TIMING_EPS_SEC) return a.start - b.start;
      if (Math.abs(a.end - b.end) > FINAL_TIMING_EPS_SEC) return a.end - b.end;
      return a.seq - b.seq;
    });
    const merged = [];
    for (const part of finals) {
      if (merged.length > 0 && segmentsOverlap(merged[merged.length - 1], part)) {
        merged[merged.length - 1] = mergeOverlappingSegments(merged[merged.length - 1], part);
      } else {
        merged.push(part);
      }
    }
    finals.length = 0;
    let nextBytes = 0;
    for (const part of merged) {
      finals.push(part);
      nextBytes += Buffer.byteLength(part.text);
    }
    return nextBytes - prevBytes;
  }

  // Mixed stream: never reorder across untimed finals, still merge overlapping timed pairs.
  let mergedIdx = -1;
  for (let i = 0; i < finals.length; i++) {
    const existing = finals[i];
    if (existing.start === null) continue;
    const target = mergedIdx === -1 ? entry : finals[mergedIdx];
    if (!segmentsOverlap(existing, target)) continue;
    if (mergedIdx === -1) {
      const oldBytes = Buffer.byteLength(existing.text);
      const combined = mergeOverlappingSegments(existing, entry);
      finals[i] = combined;
      deltaBytes += Buffer.byteLength(combined.text) - oldBytes;
      mergedIdx = i;
    } else {
      const oldTargetBytes = Buffer.byteLength(finals[mergedIdx].text);
      const oldExistingBytes = Buffer.byteLength(existing.text);
      const combined = mergeOverlappingSegments(finals[mergedIdx], existing);
      finals[mergedIdx] = combined;
      finals.splice(i, 1);
      i--;
      deltaBytes += Buffer.byteLength(combined.text) - oldTargetBytes - oldExistingBytes;
    }
  }
  if (mergedIdx === -1) {
    finals.push(entry);
    return Buffer.byteLength(entry.text);
  }
  return deltaBytes;
}

// One streaming session per PTT turn, with KeepAlive, bounded backpressure,
// single mid-turn reconnect with PCM replay, and strict Metadata/duration verification.
function openDeepgram(key, language, timeout, Socket = WebSocket, options = {}) {
  const cleanKey = validateApiKey(key);
  const safeTimeout = Math.max(SPEECH_TIMEOUT_MS_MIN, Math.floor(Number(timeout) || SPEECH_TIMEOUT_MS_DEFAULT));
  const keepAliveMs = Math.min(
    DEEPGRAM_KEEPALIVE_MS_MAX,
    Math.max(DEEPGRAM_KEEPALIVE_MS_MIN, Math.floor(Number(options.keepAliveMs) || DEEPGRAM_KEEPALIVE_MS_DEFAULT))
  );
  const maxBufferedBytes = Math.max(
    FRAME_BYTES,
    Math.floor(Number(options.maxBufferedBytes) || DEEPGRAM_MAX_BUFFERED_BYTES_DEFAULT)
  );
  const maxReplayBytes = Math.min(
    DEEPGRAM_MAX_REPLAY_BYTES_MAX,
    Math.max(FRAME_BYTES, Math.floor(Number(options.maxReplayBytes) || DEEPGRAM_MAX_REPLAY_BYTES_MAX))
  );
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
  let finalSeq = 0;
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
  }, safeTimeout + WS_MAX_AUDIO_SECONDS_MAX * 1000 + 5000);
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
    finalSeq = 0;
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
    finalSeq = 0;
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
          // Without a timestamp there is no stable segment identity. Preserve
          // repeated speech rather than guessing that equal text is a duplicate.
          if (text) {
            const entry = {
              text,
              start: timed ? msg.start : null,
              end: timed ? msg.start + msg.duration : null,
              seq: ++finalSeq
            };
            const deltaBytes = mergeFinalEntry(finals, entry);
            finalBytes += deltaBytes;
            if (finals.length > maxChunks || finalBytes > DEEPGRAM_MAX_RESULT_BYTES) {
              return fail('result_limit');
            }
          }
          if (timed) {
            sawFinalTiming = true;
            finalCoveredSec = Math.max(finalCoveredSec, msg.start + msg.duration);
          }
        }
        return;
      }

      if (msg.type === 'Metadata') {
        if (!stopping || !closeSent) return;
        const expectedSec = socketSentBytes / PCM_BYTES_PER_SEC;
        const durCheck = validateAudioDuration(expectedSec, msg.duration);
        if (!durCheck.ok) {
          if (durCheck.reason !== 'missing_metadata') noReconnect = true;
          fail(durCheck.reason, durCheck.reason === 'missing_metadata'
            ? {}
            : {
                expectedSec: Number(expectedSec.toFixed(3)),
                actualSec: msg.duration,
                toleranceSec: Number(durCheck.toleranceSec.toFixed(3))
              });
          return;
        }
        if (
          expectedSec > 0 &&
          sawFinalTiming &&
          finalCoveredSec + FINAL_COVERAGE_EPS_SEC < expectedSec * FINAL_COVERAGE_MIN_RATIO
        ) {
          noReconnect = true;
          fail('duration_short', {
            expectedSec: Number(expectedSec.toFixed(3)),
            actualSec: msg.duration,
            coveredSec: Number(finalCoveredSec.toFixed(3))
          });
          return;
        }
        if (stopping) {
          onSuccess?.();
          settle(finals.map(part => part.text).join(' '));
        }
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
