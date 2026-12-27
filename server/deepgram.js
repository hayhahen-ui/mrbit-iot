'use strict';

const WebSocket = require('ws');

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
  const keepAliveMs = Math.max(25, Math.floor(Number(options.keepAliveMs) || 8000));
  const maxBufferedBytes = Math.max(640, Math.floor(Number(options.maxBufferedBytes) || 512 * 1024));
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

  const pending = [];
  let pendingBytes = 0;
  const unflushedChunks = [];
  let unflushedBytes = 0;
  let replayable = true;
  const parts = [];
  let finalCoveredSec = 0;
  let sawFinalTiming = false;

  let socket = null;
  let socketSentBytes = 0;
  let stopping = false;
  let done = false;
  let metadataReceived = false;
  let abortedByCaller = false;
  let noReconnect = false;
  let reconnects = 0;
  let failureReason = null;
  let failureMeta = null;
  let lastSendAt = Date.now();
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
      clearInterval(keepAliveTimer);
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
    pending.length = 0;
    pendingBytes = 0;
    unflushedChunks.length = 0;
    unflushedBytes = 0;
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
    if (
      done ||
      stopping ||
      abortedByCaller ||
      noReconnect ||
      !replayable ||
      reconnects >= maxReconnects
    ) {
      return false;
    }
    reconnects += 1;
    parts.length = 0; finalCoveredSec = 0; sawFinalTiming = false; // discard old finals
    clearKeepAlive();
    terminateSocket(prevSocket);
    log?.('reconnect', { attempt: reconnects, code: closeCode || 0 });
    pending.length = 0;
    pendingBytes = 0;
    for (const chunk of unflushedChunks) {
      pending.push(chunk);
      pendingBytes += chunk.length;
    }
    const delay = reconnectBaseMs ? reconnectBaseMs * 2 ** (reconnects - 1) : 0;
    if (delay > 0) {
      reconnectTimer = setTimeout(() => { reconnectTimer = null; if (!done && !stopping) connectSocket(); }, delay);
      reconnectTimer.unref?.();
    } else connectSocket();
    return true;
  }

  function startKeepAlive(ws) {
    clearKeepAlive();
    keepAliveTimer = setInterval(() => {
      if (done || stopping || ws !== socket) {
        clearKeepAlive();
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastSendAt < Math.max(10, keepAliveMs - 5)) return;
      try {
        ws.send(JSON.stringify({ type: 'KeepAlive' }));
        lastSendAt = Date.now();
      } catch (_) {
        if (!tryReconnect(ws, 0)) fail('keepalive_send_failed');
      }
    }, keepAliveMs);
    keepAliveTimer.unref?.();
  }

  function rawSendOnOpen(ws, item) {
    const len = typeof item === 'string' ? Buffer.byteLength(item) : item.length;
    if ((ws.bufferedAmount || 0) + len > maxBufferedBytes) {
      noReconnect = true;
      fail('backpressure');
      return false;
    }
    try {
      ws.send(item);
      lastSendAt = Date.now();
      if (Buffer.isBuffer(item) || item instanceof Uint8Array) {
        socketSentBytes += item.length;
      }
      return true;
    } catch (_) {
      if (!tryReconnect(ws, 0)) fail('send_failed');
      return false;
    }
  }

  function connectSocket() {
    if (done) return;
    const maxPayloadBytes = Math.min(
      1024 * 1024,
      Math.max(4096, Math.floor(Number(options.maxPayloadBytes) || 256 * 1024))
    );
    let ws;
    try {
      ws = new Socket(endpointUrl, {
        headers: { Authorization: 'Token ' + cleanKey },
        handshakeTimeout: safeTimeout,
        maxPayload: maxPayloadBytes,
        perMessageDeflate: false
      });
    } catch (_) {
      noReconnect = true;
      fail('connect_throw');
      return;
    }

    socket = ws;
    socketSentBytes = 0;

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
      try {
        res?.resume?.();
        res?.destroy?.();
        req?.destroy?.();
      } catch (_) {
        // ignore cleanup errors
      }
      if (statusCode === 401 || statusCode === 403 || statusCode === 429 || (statusCode >= 400 && statusCode < 500)) {
        noReconnect = true;
      }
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
      lastSendAt = Date.now();
      const queued = pending.splice(0, pending.length);
      pendingBytes = 0;
      for (const item of queued) {
        if (!rawSendOnOpen(ws, item)) return;
      }
      if (stopping) {
        rawSendOnOpen(ws, JSON.stringify({ type: 'CloseStream' }));
      } else {
        startKeepAlive(ws);
      }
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
          if (text) parts.push(text);
          if (Number.isFinite(msg.start) && Number.isFinite(msg.duration)) {
            sawFinalTiming = true;
            finalCoveredSec = Math.max(finalCoveredSec, msg.start + msg.duration);
          }
          replayable = true; // keep PCM for whole-recording replay on reconnect (Devin)
        }
        return;
      }

      if (msg.type === 'Metadata') {
        if (typeof msg.duration === 'number' && Number.isFinite(msg.duration)) {
          const expectedSec = socketSentBytes / 32000;
          // Detect truncated stream where processed audio duration is substantially shorter than sent PCM
          if (
            expectedSec > 0 &&
            (msg.duration <= 0 || Math.abs(msg.duration - expectedSec) > Math.max(0.05, expectedSec * 0.5) ||
             (sawFinalTiming && finalCoveredSec + 0.005 < expectedSec * 0.9))
          ) {
            noReconnect = true;
            fail('duration_short', { expectedSec: Number(expectedSec.toFixed(3)), actualSec: msg.duration });
            return;
          }
        }
        if (stopping) {
          metadataReceived = true;
          onSuccess?.();
          settle(parts.join(' '));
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
      if (stopping && code === 1000 && !metadataReceived) {
        fail('missing_metadata', { closeCode: code });
        return;
      }
      fail(failureReason || 'socket_closed', { closeCode: code });
    });
  }

  connectSocket();

  function send(data) {
    if (done) return;
    const isBinary = Buffer.isBuffer(data) || data instanceof Uint8Array;
    if (isBinary && !stopping) {
      if (replayable && unflushedBytes + data.length <= maxBufferedBytes) {
        unflushedChunks.push(data);
        unflushedBytes += data.length;
      } else {
        replayable = false;
        unflushedChunks.length = 0;
        unflushedBytes = 0;
      }
    }

    if (!socket) {
      fail(failureReason || 'socket_closed');
      return;
    }

    if (socket.readyState === WebSocket.CONNECTING) {
      const len = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
      if (pendingBytes + len > maxBufferedBytes) {
        noReconnect = true;
        fail('backpressure');
        return;
      }
      pending.push(data);
      pendingBytes += len;
      return;
    }

    if (socket.readyState === WebSocket.OPEN) {
      rawSendOnOpen(socket, data);
      return;
    }

    if (!tryReconnect(socket, 0)) {
      fail(failureReason || 'socket_not_open');
    } else if (!done) {
      send(data);
    }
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
        rawSendOnOpen(socket, JSON.stringify({ type: 'CloseStream' }));
      } else if (!socket || socket.readyState !== WebSocket.CONNECTING) {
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
