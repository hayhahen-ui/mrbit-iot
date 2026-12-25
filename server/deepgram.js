'use strict';

const WebSocket = require('ws');

// One socket per PTT turn. CloseStream flushes the last partial utterance.
function openDeepgram(key, language, timeout, Socket = WebSocket) {
  const query = new URLSearchParams({
    model: 'nova-3', language, encoding: 'linear16', sample_rate: '16000', channels: '1'
  });
  const socket = new Socket('wss://api.deepgram.com/v1/listen?' + query, {
    headers: { Authorization: 'Token ' + key },
    handshakeTimeout: timeout, maxPayload: 1024 * 1024, perMessageDeflate: false
  });
  const pending = [];
  const parts = [];
  let stopping = false, done = false, resolve;
  // Failure can precede listen.stop. Keep it as a value until fallback is possible.
  const result = new Promise(complete => { resolve = complete; });
  let timer = setTimeout(cancel, timeout + 60000);

  function settle(text) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    pending.length = 0;
    resolve(text);
    socket.terminate();
  }
  function cancel() { settle(null); }
  function send(data) {
    if (done) return;
    if (socket.readyState === WebSocket.CONNECTING) pending.push(data);
    else if (socket.readyState === WebSocket.OPEN) socket.send(data);
    else cancel();
  }
  socket.on('error', cancel);
  socket.on('open', () => {
    for (const data of pending) send(data);
    pending.length = 0;
  });
  socket.on('message', data => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'Results' && msg.is_final) {
        const text = msg.channel.alternatives[0].transcript.trim();
        if (text) parts.push(text);
      } else if (msg.type === 'Metadata' && stopping) {
        settle(parts.join(' '));
      } else if (msg.type === 'Error') cancel();
    } catch { cancel(); }
  });
  socket.on('close', code => {
    if (stopping && code === 1000 && parts.length) settle(parts.join(' '));
    else cancel();
  });
  async function finish(signal) {
    signal.throwIfAborted();
    if (!done) {
      stopping = true;
      clearTimeout(timer);
      timer = setTimeout(cancel, timeout);
      signal.addEventListener('abort', cancel, { once: true });
      send(JSON.stringify({ type: 'CloseStream' }));
    }
    const text = await result;
    signal.removeEventListener('abort', cancel);
    signal.throwIfAborted();
    return text;
  }
  return { send, finish, cancel };
}

module.exports = { openDeepgram };
