'use strict';

// RFC 6455 server transport for /ws/audio. No compression or extensions.
// Adapted from the gateway at 24b6fd8. Parse synchronously, including upgrade head.
const crypto = require('node:crypto');
const { STATUS_CODES } = require('node:http');
const { once } = require('node:events');
const decoder = new TextDecoder('utf-8', { fatal: true });
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function computeWsAccept(secWebSocketKey) {
  return crypto
    .createHash('sha1')
    .update(`${secWebSocketKey}${WS_GUID}`, 'utf8')
    .digest('base64');
}

function encodeWsFrame(opcode, payloadBuffer) {
  const payload = Buffer.isBuffer(payloadBuffer)
    ? payloadBuffer
    : Buffer.from(payloadBuffer || '');
  const len = payload.length;

  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

function reject(socket, status, code, extra = {}) {
  const body = JSON.stringify({ code, error: code });
  socket.end([
    'HTTP/1.1 ' + status + ' ' + STATUS_CODES[status],
    'Connection: close', 'Cache-Control: no-store', 'Content-Type: application/json',
    'Content-Length: ' + Buffer.byteLength(body),
    ...Object.entries(extra).map(([k, v]) => k + ': ' + v),
    '', body
  ].join('\r\n'));
}

function upgrade(req, socket, head, { limit, textLimit, receive, onClose, heartbeatMs = 30000 }) {
  const h = req.headers;
  const key = h['sec-websocket-key'] || '';
  if (h['sec-websocket-version'] !== '13') {
    return reject(socket, 426, 'websocket_version', { 'Sec-WebSocket-Version': 13 });
  }
  if (req.method !== 'GET' || req.httpVersion !== '1.1' || !h.host ||
      h.upgrade?.toLowerCase() !== 'websocket' || !/\bupgrade\b/i.test(h.connection || '') ||
      !/^[A-Za-z0-9+/]{22}==$/.test(key) || Buffer.from(key, 'base64').toString('base64') !== key ||
      h['transfer-encoding'] || Number(h['content-length'] || 0) !== 0) {
    return reject(socket, 400, 'bad_handshake');
  }
  const maxFrameBytes = Math.max(64, Math.floor(Number(limit) || 16384));
  const maxTextBytes = Math.max(
    64,
    Math.min(maxFrameBytes, Math.floor(Number(textLimit || maxFrameBytes) || maxFrameBytes))
  );
  const maxStepBytes = maxFrameBytes + 14;
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + computeWsAccept(key) + '\r\n\r\n');
  let ended = false, pending = Buffer.alloc(0);
  let parts = [], kind = 0, bytes = 0;
  let heartbeat = null, alive = true;
  function cleanup() {
    if (ended) return;
    ended = true;
    if (heartbeat) clearInterval(heartbeat);
    socket.off('data', feed);
    pending = Buffer.alloc(0);
    parts = [];
    bytes = 0;
    onClose();
  }
  function close(code) {
    if (ended) return;
    cleanup();
    const data = Buffer.alloc(2);
    data.writeUInt16BE(code);
    socket.end(encodeWsFrame(8, data));
    socket.setTimeout(2000, () => socket.destroy());
  }
  function send(op, data) {
    if (ended || !socket.writable) return false;
    if (socket.writableLength > 128 * 1024) {
      close(1009);
      return false;
    }
    return socket.write(encodeWsFrame(op, data));
  }
  const ws = {
    json: message => send(1, JSON.stringify(message)),
    close,
    async binary(data, signal) {
      if (ended || signal.aborted) return;
      if (!send(2, data) && !ended) await once(socket, 'drain', { signal });
    }
  };

  function drainPending() {
    while (!ended && pending.length >= 2) {
      const fin = pending[0] & 128, op = pending[0] & 15;
      let size = pending[1] & 127, index = 2;
      if ((pending[0] & 112) || !(pending[1] & 128) || ![0, 1, 2, 8, 9, 10].includes(op) ||
          (op >= 8 && (!fin || size > 125))) return close(1002);
      if (size === 126) {
        if (pending.length < 4) return;
        size = pending.readUInt16BE(2);
        if (size < 126) return close(1002);
        index = 4;
      } else if (size === 127) {
        if (pending.length < 10) return;
        const large = pending.readBigUInt64BE(2);
        if (large < 65536n || (pending[2] & 128)) return close(1002);
        const msgLimit = (op === 1 || (op === 0 && kind === 1)) ? maxTextBytes : maxFrameBytes;
        if (large > BigInt(msgLimit)) return close(1009);
        size = Number(large);
        index = 10;
      }
      if (op < 8 && (op === 0) !== Boolean(kind)) return close(1002);
      const effectiveLimit = (op === 1 || (op === 0 && kind === 1)) ? maxTextBytes : maxFrameBytes;
      if (op < 8 && (size + bytes > effectiveLimit || parts.length >= 128)) return close(1009);
      if (pending.length < index + 4 + size) return;
      const payload = Buffer.allocUnsafe(size);
      for (let i = 0; i < size; i++) payload[i] = pending[index + 4 + i] ^ pending[index + (i & 3)];
      pending = pending.subarray(index + 4 + size);
      if (op === 8) {
        if (!size) return close(1000);
        if (size === 1) return close(1002);
        const code = payload.readUInt16BE(0);
        if (code < 1000 || [1004, 1005, 1006].includes(code) ||
            (code > 1014 && code < 3000) || code > 4999) return close(1002);
        try { decoder.decode(payload.subarray(2)); } catch { return close(1007); }
        return close(code);
      }
      if (op === 9) { send(10, payload); continue; }
      if (op === 10) { alive = true; continue; }
      if (op) kind = op;
      parts.push(payload);
      bytes += size;
      if (!fin) continue;
      let message = parts.length === 1 ? payload : Buffer.concat(parts, bytes);
      if (kind === 1) {
        try { message = decoder.decode(message); } catch { return close(1007); }
      }
      parts = [];
      kind = bytes = 0;
      receive(ws, message);
    }
  }

  function feed(chunk) {
    if (ended || !chunk || !chunk.length) return;
    let offset = 0;
    while (!ended && offset < chunk.length) {
      const slice = chunk.subarray(offset, offset + maxStepBytes);
      offset += slice.length;
      if (pending.length + slice.length > maxStepBytes * 2) {
        return close(1009);
      }
      pending = pending.length ? Buffer.concat([pending, slice]) : slice;
      drainPending();
    }
  }
  socket.setTimeout(120000, () => socket.destroy());
  // Heartbeat (ghep tu ban noi bo v6): ping dinh ky, mat pong 1 nhip thi dong.
  if (heartbeatMs > 0) {
    heartbeat = setInterval(() => {
      if (ended) return;
      if (!alive) return close(1001);
      alive = false;
      send(9, Buffer.alloc(0));
    }, heartbeatMs);
    heartbeat.unref?.();
  }
  socket.on('end', () => socket.destroy());
  socket.on('close', cleanup);
  socket.on('data', feed);
  if (head.length) feed(head);
  return ws;
}

module.exports = { reject, upgrade };
