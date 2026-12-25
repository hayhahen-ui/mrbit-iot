'use strict';

const { setTimeout: wait } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { AUDIO, FRAME_BYTES, createSpeech } = require('./speech');
const { normalizeLanguage, languageInfo } = require('./languages');
const { reject, upgrade } = require('./websocket');
const { createTradeService } = require('./trade');

const WS_PATH = '/ws/audio';
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_.-]{1,96}$/.test(id);
const textOK = text => typeof text === 'string' && text.trim() && text.length <= 2000;

function deviceTokens(env, injected) {
  const tokens = new Map();
  const raw = injected ?? env.DEVICE_TOKENS;
  if (typeof raw === 'string') {
    for (const pair of raw.split(',')) {
      const i = pair.indexOf(':');
      if (i > 0) tokens.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  } else if (raw) {
    for (const [k, v] of raw instanceof Map ? raw : Object.entries(raw)) tokens.set(k, v);
  }
  if (!injected && !raw && env.DEVICE_TOKEN?.trim()) {
    tokens.set(env.DEVICE_ID?.trim() || '*', env.DEVICE_TOKEN.trim());
  }
  for (const [id, token] of tokens) {
    if ((!validId(id) && id !== '*') || typeof token !== 'string' || !/^\S+$/.test(token)) tokens.delete(id);
  }
  return tokens;
}

function createDeviceGateway(options) {
  const { env, authorize, makeLimiter, clientKey, now, translate, takeTranslation } = options;
  const speech = createSpeech(options);
  const trade = createTradeService(options);
  const tokens = deviceTokens(env, options.deviceTokens);
  const journalKey = String(env.JOURNAL_ACCESS_TOKEN || '').trim();
  const upgrades = makeLimiter(env.WS_UPGRADE_RATE_LIMIT_PER_MINUTE || env.WS_RATE_LIMIT_PER_MINUTE);
  const controls = makeLimiter(env.WS_RATE_LIMIT_PER_MINUTE);
  const journal = makeLimiter(env.JOURNAL_RATE_LIMIT_PER_MINUTE);
  const sockets = new Set();
  const maxConnections = Math.min(128, Math.max(1, Number(env.WS_MAX_CONNECTIONS) || 16));
  const seconds = Math.min(60, Math.max(1, Math.floor(Number(env.WS_MAX_AUDIO_SECONDS) || 55)));
  const limit = Math.min(65536, Math.max(FRAME_BYTES, Number(env.WS_MAX_FRAME_BYTES) || 16384));
  const heartbeatMs = Math.min(120000, Math.max(50, Number(env.WS_HEARTBEAT_MS) || 30000));
  const maxTurns = Math.min(1000, Math.max(1, Math.floor(Number(env.WS_MAX_TURNS_PER_SESSION) || 100)));

  function authenticate(req, allowJournal = false) {
    const id = req.headers['device-id'] ?? req.headers['x-device-id'];
    if (allowJournal && journalKey && authorize(req, [journalKey])) return { admin: true };
    if (!tokens.size && !(allowJournal && journalKey)) return { status: 503, code: 'auth_not_configured' };
    const expected = tokens.get(id) ?? tokens.get('*');
    if (!validId(id) || !expected || !authorize(req, [expected])) return { status: 401, code: 'unauthorized' };
    return { id };
  }

  async function journalHttp(req, url, send, read) {
    const rate = journal.take(clientKey(req), now());
    if (!rate.allowed) return send(429, { code: 'rate_limited' }, { 'Retry-After': rate.retryAfterSeconds });
    const auth = authenticate(req, true);
    if (auth.status) return send(auth.status, { code: auth.code });
    try {
      if (req.method === 'GET') {
        const count = url.searchParams.get('limit') ?? '50';
        if (!/^[1-9]\d{0,3}$/.test(count) || Number(count) > 500) return send(400, { code: 'invalid_limit' });
        return send(200, { ok: true, ...await trade.listJournal(Number(count), auth.id), executed: false });
      }
      if (req.method !== 'POST') return send(405, { code: 'method_not_allowed' }, { Allow: 'GET, POST' });
      const body = await read();
      const deviceId = body.deviceId ?? auth.id ?? 'http-client';
      if (!validId(deviceId) || (!auth.admin && deviceId !== auth.id) || !textOK(body.text)) {
        return send(400, { code: 'invalid_journal' });
      }
      const { record, shadow, llm } = await trade.recordJournal({ text: body.text, deviceId });
      return send(200, { ok: true, entry: record, shadow, llm, executed: false });
    } catch (err) {
      if ([400, 413, 415].includes(err.statusCode)) {
        return send(err.statusCode, { code: 'bad_request' }, err.statusCode === 413 ? { Connection: 'close' } : {});
      }
      return send(503, { code: 'journal_unavailable', executed: false });
    }
  }

  function session(deviceId, ip) {
    const session_id = randomUUID();
    let ready = false, frames = null, job = null, turns = 0;
    let stream = null;
    const lifetime = new AbortController();
    let source = 'vi', target = 'ko';
    const send = (ws, message) => ws.json({ session_id, ...message });
    const error = (ws, code, extra) => send(ws, { type: 'error', code, ...extra });
    function abort() {
      if (stream) countAudio(frames.length);
      stream?.cancel();
      stream = null;
      frames = null;
      job?.abort();
      job = null;
    }

    function countAudio(frameCount) {
      // Usage is independent of trade detection, translation success and fallback attempts.
      return trade.recordAsr(deviceId, frameCount * AUDIO.frame_duration).catch(() => {
        // The store exposes write failures through journalStorageError.
      });
    }

    async function save(ws, text, auto, signal, asrMinutes) {
      const rate = journal.take(ip, now());
      if (!rate.allowed) return error(ws, 'rate_limited', { scope: 'journal', status: 429, retryAfter: rate.retryAfterSeconds });
      const { entry, shadow } = await trade.recordJournal({ text, deviceId, asrMinutes });
      if (signal.aborted) return;
      send(ws, { type: 'journal', entry, auto, executed: false });
      send(ws, { type: 'shadow', entryId: entry.id, ...shadow, shadow: true, executed: false });
    }

    async function processTurn(ws, pcm, signal, live) {
      if (!speech.status.asrConfigured) return error(ws, 'asr_not_configured');
      const frameCount = pcm.length / FRAME_BYTES;
      const asrMinutes = frameCount * AUDIO.frame_duration / 60000;
      const usage = countAudio(frameCount);
      const text = await speech.recognize(pcm, source, signal, live).finally(() => usage);
      if (signal.aborted) return;
      if (text.length > 2000) return error(ws, 'transcript_too_long');
      send(ws, { type: 'stt', text, source, locale: languageInfo(source).locale });
      const state = (state, extra) => send(ws, { type: 'tts', state, ...extra });
      if (!text) return state('skipped', { reason: 'empty_transcript' });

      let result;
      try {
        result = await translate({ text, source, target });
      } catch {
        if (!signal.aborted) error(ws, 'translation_failed');
      }
      if (signal.aborted) return;
      const matched = result?.matched === true && result.provider !== 'none' &&
        Boolean(result.translatedText?.trim()) && text.normalize() !== result.translatedText.trim().normalize();
      const translation = matched ? result.translatedText : '';
      if (result) send(ws, { type: 'translation', text: translation, translatedText: translation,
        source, target, matched, provider: result.provider, model: result.model, fallback: result.fallback });

      // Never let an untranslated phrase reach the voice adapter.
      if (!matched || !speech.status.ttsConfigured) {
        state('skipped', { reason: !matched ? 'unmatched' : 'tts_not_configured' });
      } else {
        try {
          const out = await speech.synthesize(translation, target, signal);
          if (signal.aborted) return;
          if (!out.length || out.length % 2) throw new Error('invalid_pcm');
          state('start', { target, locale: languageInfo(target).locale, audio_params: AUDIO });
          // Pace PCM so that an ESP32 with a small DMA buffer can still handle
          // heartbeat and abort frames without queuing the whole answer in TCP.
          let due = performance.now();
          for (let offset = 0; offset < out.length; offset += FRAME_BYTES) {
            const delay = due - performance.now();
            if (delay > 0) await wait(delay, undefined, { signal });
            due = Math.max(due + AUDIO.frame_duration, performance.now());
            if (signal.aborted) return;
            const frame = Buffer.alloc(FRAME_BYTES);
            out.copy(frame, 0, offset, offset + FRAME_BYTES);
            await ws.binary(frame, signal);
          }
          if (!signal.aborted) state('stop');
        } catch {
          if (!signal.aborted) state('skipped', { reason: 'tts_failed' });
        }
      }
      if (signal.aborted) return;
      const intent = trade.hasTradeIntent(text) ? text :
        textOK(translation) && trade.hasTradeIntent(translation) ? translation : null;
      // The device may press PTT as soon as TTS stops. Slow shadow evaluation
      // must not keep the audio turn busy, or cancel the following recording.
      if (intent) {
        save(ws, intent, true, lifetime.signal, asrMinutes).catch(() => {
          if (!lifetime.signal.aborted) error(ws, 'journal_unavailable', { scope: 'journal', executed: false });
        });
      }
    }

    function run(ws, action, failure) {
      const current = job = new AbortController();
      action(current.signal).catch(() => {
        if (!current.signal.aborted) error(ws, failure);
      }).finally(() => { if (current === job) job = null; });
    }

    function receive(ws, payload) {
      if (Buffer.isBuffer(payload) && frames) {
        if (payload.length !== FRAME_BYTES || frames.length >= seconds * 50) {
          abort();
          return error(ws, payload.length !== FRAME_BYTES ? 'invalid_pcm_frame' : 'audio_too_long');
        }
        // Reserve the turn before the first upstream byte, including for aborted streams.
        if (!frames.length && speech.streaming) {
          if (!reserveTurn(ws)) return;
          stream = speech.startStream(source);
        }
        frames.push(payload);
        stream?.send(payload);
        return;
      }
      const rate = controls.take(deviceId, now());
      if (!rate.allowed) {
        error(ws, 'rate_limited', { status: 429, retryAfter: rate.retryAfterSeconds });
        return ws.close(1008);
      }
      if (Buffer.isBuffer(payload)) return error(ws, 'not_listening');
      let msg;
      try { msg = JSON.parse(payload); } catch { return error(ws, 'invalid_json'); }
      if (typeof msg?.type !== 'string') return error(ws, 'invalid_message');
      if (msg.type === 'ping') return send(ws, { type: 'pong', ts: now() });
      if (msg.type === 'abort') {
        abort();
        return send(ws, { type: 'tts', state: 'stop' });
      }
      if (job) return error(ws, 'busy');
      if (!ready && msg.type !== 'hello') return error(ws, 'hello_required');
      if (msg.type === 'hello' || (msg.type === 'listen' && msg.state === 'start')) {
        if (frames) return error(ws, 'already_listening');
        const from = normalizeLanguage(msg.source ?? source);
        const to = normalizeLanguage(msg.target ?? target);
        if (!from || !to || from === to) return error(ws, 'unsupported_language');
        const ap = msg.audio_params;
        if (ap !== undefined && (!ap || typeof ap !== 'object' || Array.isArray(ap) ||
            Object.keys(ap).some(k => !Object.hasOwn(AUDIO, k) || ap[k] !== AUDIO[k]))) {
          return error(ws, 'invalid_audio_params');
        }
        source = from;
        target = to;
        if (msg.type === 'hello') {
          ready = true;
          return send(ws, { type: 'hello', version: 5, transport: 'websocket', source, target,
            audio_params: AUDIO, max_frames: seconds * 50 });
        }
        frames = [];
        return;
      }
      if (msg.type === 'listen' && msg.state === 'stop') {
        const chunks = frames;
        frames = null;
        if (!chunks?.length) return error(ws, 'empty_audio');
        if (!speech.streaming && !reserveTurn(ws)) return;
        const live = stream;
        stream = null;
        return run(ws, signal => processTurn(ws, Buffer.concat(chunks), signal, live), 'asr_failed');
      }
      if (msg.type === 'journal' && !frames) {
        if (!textOK(msg.text)) return error(ws, 'invalid_journal_text');
        return run(ws, signal => save(ws, msg.text, false, signal), 'journal_unavailable');
      }
      error(ws, 'invalid_message');
    }
    function reserveTurn(ws) {
      if (++turns > maxTurns) {
        frames = null;
        error(ws, 'session_turn_limit', { status: 429 });
        return false;
      }
      const quota = takeTranslation(ip);
      if (quota.allowed) return true;
      frames = null;
      error(ws, 'rate_limited', { status: 429, retryAfter: quota.retryAfterSeconds });
      return false;
    }
    return { receive, onClose() { lifetime.abort(); abort(); }, limit, heartbeatMs };
  }

  function attach(server) {
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy());
      socket.setTimeout(5000, () => socket.destroy());
      if (req.url !== WS_PATH) return reject(socket, 404, 'not_found');
      const ip = clientKey(req);
      const rate = upgrades.take(ip, now());
      if (!rate.allowed || sockets.size >= maxConnections) {
        return reject(socket, 429, 'rate_limited', { 'Retry-After': rate.retryAfterSeconds || 1 });
      }
      if (req.headers.origin && req.headers.origin !== env.WS_ALLOWED_ORIGIN) {
        return reject(socket, 403, 'origin_denied');
      }
      const auth = authenticate(req);
      if (auth.status) return reject(socket, auth.status, auth.code);
      if (upgrade(req, socket, head, session(auth.id, ip))) {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
      }
    });
    const close = server.close.bind(server);
    server.close = callback => {
      for (const socket of sockets) socket.destroy();
      return close(callback);
    };
  }

  return { attach, journalHttp, health: () => ({
    wsPath: WS_PATH, deviceAuthConfigured: tokens.size > 0, journalAuthConfigured: !!(tokens.size || journalKey),
    asrConfigured: speech.status.asrConfigured, ttsConfigured: speech.status.ttsConfigured, ...trade.getStatus()
  }) };
}

module.exports = { createDeviceGateway, WS_PATH };
