'use strict';

const WebSocket = require('ws');
const MAX_BUFFERED = 128 * 1024;
const CLOSE = JSON.stringify({ type: 'CloseStream' });

function validSpeechKey(key) {
  return typeof key === 'string' && /^[a-zA-Z0-9_.-]+$/.test(key);
}

function createDeepgram(Socket = WebSocket, keepAliveMs = 4000) {
  let failures = 0, retryAt = 0;
  function failed() {
    if (++failures >= 3) retryAt = Date.now() + 15000;
  }
  function open(key, language, timeout) {
    if (!validSpeechKey(key) || Date.now() < retryAt) throw new Error('deepgram_unavailable');
    const query = new URLSearchParams({
      model: 'nova-3', language, encoding: 'linear16', sample_rate: '16000', channels: '1',
      endpointing: 'false', interim_results: 'false'
    });
    // References to the gateway's PCM, only while replay fits the queue.
    const replay = [];
    let bytes = 0, retries = 0, socket, heartbeat, reconnect, done = false, stopping = false;
    let resolve;
    const result = new Promise(complete => { resolve = complete; });
    function disconnect() {
      clearInterval(heartbeat);
      clearTimeout(reconnect);
      const previous = socket;
      socket = null;
      previous?.terminate();
    }
    function settle(value) {
      if (done) return;
      done = true;
      disconnect();
      replay.length = 0;
      resolve(value);
    }
    function cancel() { settle(null); }
    function fail(retry = false) {
      failed();
      disconnect();
      if (retry && !stopping && bytes <= MAX_BUFFERED && retries < 2 && Date.now() >= retryAt) {
        reconnect = setTimeout(connect, 100 * 2 ** retries++);
      } else cancel();
    }
    function write(data) {
      if (!socket || socket.readyState === WebSocket.CONNECTING) return;
      if (socket.bufferedAmount + data.length > MAX_BUFFERED) return fail();
      try { socket.send(data); } catch { fail(true); }
    }
    function connect() {
      if (done || Date.now() < retryAt) return cancel();
      try {
        socket = new Socket('wss://api.deepgram.com/v1/listen?' + query, {
          headers: { Authorization: 'Token ' + key },
          handshakeTimeout: timeout, maxPayload: 1024 * 1024, perMessageDeflate: false
        });
      } catch {
        failed();
        cancel();
        if (!retries) throw new Error('deepgram_init_failed');
        return;
      }
      const current = socket;
      const parts = [];
      let covered = 0, gap = false;
      const lost = () => { if (current === socket) fail(true); };
      current.on('error', lost);
      current.on('close', lost);
      current.on('open', () => {
        if (socket !== current) return;
        for (const chunk of replay) {
          if (socket !== current) return;
          write(chunk);
        }
        if (socket !== current) return;
        if (stopping) write(CLOSE);
        else heartbeat = setInterval(() => write('{"type":"KeepAlive"}'), keepAliveMs);
      });
      current.on('message', data => {
        if (socket !== current) return;
        let msg;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        if (msg?.type === 'Error') return fail();
        if (msg?.type === 'Results' && msg.is_final === true) {
          const text = msg.channel?.alternatives?.[0]?.transcript;
          if (typeof text !== 'string' || !Number.isFinite(msg.start) || !Number.isFinite(msg.duration) ||
              msg.duration <= 0 || msg.start < 0) return;
          if (Math.abs(msg.start - covered) > 0.001) gap = true;
          covered = msg.start + msg.duration;
          if (text.trim()) parts.push(text.trim());
          if (parts.length > 1000) fail();
        }
        if (msg?.type !== 'Metadata' || !stopping || !Number.isFinite(msg.duration)) return;
        if (gap || Math.abs(msg.duration - bytes / 32000) > 0.001 ||
            Math.abs(covered - msg.duration) > 0.001) return fail();
        failures = retryAt = 0;
        settle(parts.join(' '));
      });
    }
    connect();
    function send(frame) {
      if (done || stopping) return;
      bytes += frame.length;
      if (bytes <= MAX_BUFFERED) replay.push(frame);
      else if (socket?.readyState !== WebSocket.OPEN) return fail();
      else replay.length = 0;
      write(frame);
    }
    async function finish(signal) {
      signal.throwIfAborted();
      stopping = true;
      clearInterval(heartbeat);
      const stop = () => {
        if (signal.reason?.message === 'deepgram_timeout') failed();
        cancel();
      };
      signal.addEventListener('abort', stop, { once: true });
      try {
        if (!done) write(CLOSE);
        return await result;
      } finally {
        signal.removeEventListener('abort', stop);
      }
    }
    return { send, finish, cancel };
  }
  return { open };
}

module.exports = { createDeepgram, validSpeechKey };
