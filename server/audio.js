'use strict';

const { setTimeout: wait } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { AUDIO, FRAME_BYTES, createSpeech, validateApiKey } = require('./speech');
const { normalizeLanguage, languageInfo } = require('./languages');
const { reject, upgrade } = require('./websocket');
const { createTradeService } = require('./trade');
const { stage } = require('./deadline'); // Devin: race-release stage even if adapter ignores signal

const WS_PATH = '/ws/audio';
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_.-]{1,96}$/.test(id);
const validToken = tok =>
  typeof tok === 'string' &&
  !/[\r\n\t\0-\x1F\x7F]/.test(tok) &&
  tok.trim() !== 'CHANGE_ME' &&
  /^[\x21-\x7E]{1,512}$/.test(tok.trim());
const textOK = text => typeof text === 'string' && text.trim() && text.length <= 2000;

function normalizeTurnId(raw) {
  if (raw === undefined || raw === null) return { present: false, invalid: false, value: null };
  const str = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? String(raw) : raw;
  if (typeof str === 'string' && /^[a-zA-Z0-9_.:-]{1,64}$/.test(str)) {
    return { present: true, invalid: false, value: str };
  }
  return { present: true, invalid: true, value: null };
}

function parseExpiryMs(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, expiresAt: null };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return { ok: false, expiresAt: null };
    return { ok: true, expiresAt: raw < 1e12 ? raw * 1000 : raw };
  }
  const s = String(raw).trim();
  if (!s) return { ok: true, expiresAt: null };
  if (/^\d{10}$/.test(s)) return { ok: true, expiresAt: Number(s) * 1000 };
  if (/^\d{13}$/.test(s)) return { ok: true, expiresAt: Number(s) };
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(s)) {
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return { ok: true, expiresAt: ms };
  }
  return { ok: false, expiresAt: null };
}

function deviceTokens(env, injected) {
  const tokens = new Map();
  const seenTokens = new Set();
  const adminTokens = new Set(
    [env.TRANSLATE_ACCESS_TOKEN, env.PROVISION_ACCESS_TOKEN, env.JOURNAL_ACCESS_TOKEN]
      .filter(t => typeof t === 'string' && t.trim())
      .map(t => t.trim())
  );

  function addEntry(id, rawTok, rawExp) {
    if (!validId(id) || id === '*') return;
    if (!validToken(rawTok)) return;
    const tok = rawTok.trim();
    if (adminTokens.has(tok) || seenTokens.has(tok)) return;
    const exp = parseExpiryMs(rawExp);
    if (!exp.ok) return;
    seenTokens.add(tok);
    tokens.set(id, { token: tok, expiresAt: exp.expiresAt });
  }

  const raw = injected ?? env.DEVICE_TOKENS;
  if (typeof raw === 'string') {
    if (!/[\r\n\0]/.test(raw)) {
      const trimmed = raw.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v === 'string') addEntry(k, v, null);
              else if (v && typeof v === 'object') addEntry(k, v.token, v.expiresAt ?? v.exp);
            }
          }
        } catch (_) {
          // ignore malformed JSON
        }
      } else {
        for (const pair of raw.split(',')) {
          const i = pair.indexOf(':');
          if (i > 0) {
            const id = pair.slice(0, i).trim();
            const rest = pair.slice(i + 1).trim();
            const at = rest.lastIndexOf('@');
            if (at > 0) {
              addEntry(id, rest.slice(0, at), rest.slice(at + 1));
            } else {
              addEntry(id, rest, null);
            }
          }
        }
      }
    }
  } else if (raw) {
    for (const [k, v] of raw instanceof Map ? raw : Object.entries(raw)) {
      if (typeof v === 'string') addEntry(k, v, null);
      else if (v && typeof v === 'object') addEntry(k, v.token, v.expiresAt ?? v.exp);
    }
  }
  if (!injected && !raw && validToken(env.DEVICE_TOKEN)) {
    const devId = typeof env.DEVICE_ID === 'string' ? env.DEVICE_ID.trim() : '';
    addEntry(devId, env.DEVICE_TOKEN, env.DEVICE_TOKEN_EXPIRES_AT);
  }
  return tokens;
}

function isTruthyFlag(val) {
  return /^(1|true|yes|on)$/i.test(String(val || '').trim());
}

function isEncryptedWsRequest(req, trustProxyHops = 0) {
  if (req.socket && req.socket.encrypted === true) return true;
  if (trustProxyHops > 0) {
    const raw = req.headers['x-forwarded-proto'];
    if (typeof raw === 'string' && raw.trim()) {
      const chain = raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const idx = chain.length - trustProxyHops;
      if (idx >= 0 && (chain[idx] === 'https' || chain[idx] === 'wss')) return true;
    }
  }
  return false;
}

function createDeviceGateway(options) {
  const { env, authorize, makeLimiter, clientKey, now, translate, takeTranslation } = options;
  const trustProxyHops = Math.max(0, Math.floor(Number(options.trustProxyHops ?? env.TRUST_PROXY_HOPS) || 0));
  const requireWss = String(env.NODE_ENV || '').trim().toLowerCase() === 'production' || isTruthyFlag(env.WS_REQUIRE_WSS);
  const speech = createSpeech(options);
  const trade = createTradeService(options);
  const tokens = deviceTokens(env, options.deviceTokens);
  const journalKey = validateApiKey(env.JOURNAL_ACCESS_TOKEN) || '';
  const upgrades = makeLimiter(env.WS_UPGRADE_RATE_LIMIT_PER_MINUTE || env.WS_RATE_LIMIT_PER_MINUTE);
  const controls = makeLimiter(env.WS_RATE_LIMIT_PER_MINUTE);
  const journal = makeLimiter(env.JOURNAL_RATE_LIMIT_PER_MINUTE);

  const sockets = new Set();
  const sessions = new Set();
  const pendingWrites = new Set();

  const maxConnections = Math.min(128, Math.max(1, Number(env.WS_MAX_CONNECTIONS) || 16));
  const seconds = Math.min(60, Math.max(1, Math.floor(Number(env.WS_MAX_AUDIO_SECONDS) || 55)));
  const limit = Math.min(65536, Math.max(FRAME_BYTES, Number(env.WS_MAX_FRAME_BYTES) || 16384));
  const textLimit = Math.min(limit, 16384);
  const heartbeatMs = Math.min(120000, Math.max(50, Number(env.WS_HEARTBEAT_MS) || 30000));
  const maxTurns = Math.min(1000, Math.max(1, Math.floor(Number(env.WS_MAX_TURNS_PER_SESSION) || 100)));
  // Total per-turn processing deadline strictly < 30s (default 25s, hard ceiling 29.5s)
  const turnTimeoutMs = Math.min(29500, Math.max(50, Math.floor(Number(env.WS_TURN_TIMEOUT_MS || env.WS_TURN_DEADLINE_MS) || 25000)));
  const drainTimeoutMs = Math.min(29500, Math.max(20, Math.floor(Number(env.WS_DRAIN_TIMEOUT_MS) || 5000)));
  const asrStageMs = Math.floor(Number(env.ASR_TIMEOUT_MS) || 0);
  const translateStageMs = Math.floor(Number(env.WS_TRANSLATE_MS) || 0);
  const ttsStageMs = Math.floor(Number(env.WS_TTS_MS) || 0);
  const strayDropMs = Math.min(10000, Math.max(50, Math.floor(Number(env.WS_STRAY_PCM_DROP_MS) || 2000)));

  let draining = false;
  let drainPromise = null;
  let turnSeq = 0; // server turn ids unique across sessions (Devin shutdown rows)

  function trackWrite(promise) {
    const tracked = Promise.resolve(promise).finally(() => pendingWrites.delete(tracked));
    pendingWrites.add(tracked);
    return tracked;
  }

  function authenticate(req, allowJournal = false) {
    const hDev = req.headers['device-id'];
    const hXDev = req.headers['x-device-id'];
    if (hDev !== undefined && hXDev !== undefined && String(hDev) !== String(hXDev)) {
      return { status: 401, code: 'unauthorized' };
    }
    const id = hDev ?? hXDev;
    if (allowJournal && journalKey && authorize(req, [journalKey])) return { admin: true };
    if (!tokens.size && !(allowJournal && journalKey)) return { status: 503, code: 'auth_not_configured' };
    const entry = tokens.get(id);
    if (!validId(id) || !entry || !authorize(req, [entry.token])) return { status: 401, code: 'unauthorized' };
    if (entry.expiresAt !== null && now() >= entry.expiresAt) return { status: 401, code: 'token_expired' };
    return { id, expiresAt: entry.expiresAt };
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
      if (draining) return send(503, { code: 'server_draining', executed: false }, { 'Retry-After': 5 });
      const body = await read();
      const deviceId = body.deviceId ?? auth.id ?? 'http-client';
      if (!validId(deviceId) || (!auth.admin && deviceId !== auth.id) || !textOK(body.text)) {
        return send(400, { code: 'invalid_journal' });
      }
      const { record, shadow, llm } = await trackWrite(trade.recordJournal({ text: body.text, deviceId }));
      return send(200, { ok: true, entry: record, shadow, llm, executed: false });
    } catch (err) {
      if ([400, 413, 415].includes(err.statusCode)) {
        return send(err.statusCode, { code: 'bad_request' }, err.statusCode === 413 ? { Connection: 'close' } : {});
      }
      return send(503, { code: 'journal_unavailable', executed: false });
    }
  }

  function session(deviceId, ip, expiresAt = null) {
    const session_id = randomUUID();
    let ready = false, frames = null, job = null, turns = 0;
    let stream = null;
    let turnEpoch = 0, activeTurnId = null, turnReserved = false;
    let dropBinaryUntil = 0;
    let wsHandle = null;
    const idleWaiters = new Set();
    const lifetime = new AbortController();
    let source = 'vi', target = 'ko';
    let clientVersion = 0;

    const send = (ws, message) => ws.json({ session_id, ...message });
    const error = (ws, code, extra) => send(ws, { type: 'error', code, ...extra });

    function notifyIfIdle() {
      if (frames || job || !idleWaiters.size) return;
      for (const fn of Array.from(idleWaiters)) {
        idleWaiters.delete(fn);
        fn();
      }
    }

    function abort(setDropWindow = false) {
      if (frames && frames.length) countAudio(frames.length, activeTurnId).catch(() => {});
      try { stream?.cancel(); } catch (_) { /* ignore */ }
      stream = null;
      frames = null;
      turnReserved = false;
      activeTurnId = null;
      turnEpoch += 1;
      if (setDropWindow) dropBinaryUntil = now() + strayDropMs;
      const prevJob = job;
      job = null;
      prevJob?.abort();
      notifyIfIdle();
    }

    function countAudio(frameCount, turnId) {
      if (!frameCount || frameCount <= 0) return Promise.resolve();
      // Usage is independent of trade detection, translation success and fallback attempts.
      // Exactly once per received recording, incl. abort/quota/shutdown (Devin graft).
      return trackWrite(trade.recordAsr(deviceId, frameCount * AUDIO.frame_duration, turnId));
    }

    async function save(ws, text, auto, signal, asrMinutes, turnId) {
      const rate = journal.take(ip, now());
      if (!rate.allowed) {
        return error(ws, 'rate_limited', {
          scope: 'journal',
          status: 429,
          retryAfter: rate.retryAfterSeconds,
          ...(turnId ? { turn_id: turnId } : {})
        });
      }
      const { entry, shadow } = await trackWrite(trade.recordJournal({ text, deviceId, asrMinutes }));
      if (signal.aborted) return;
      const meta = turnId ? { turn_id: turnId } : {};
      send(ws, { type: 'journal', entry, auto, executed: false, ...meta });
      send(ws, { type: 'shadow', entryId: entry.id, ...shadow, shadow: true, executed: false, ...meta });
    }

    async function processTurn(ws, pcm, signal, live, turnId, epoch, deadlineAt, onTtsState) {
      const isCurrent = () => !signal.aborted && turnEpoch === epoch && activeTurnId === turnId;
      const turnMeta = turnId ? { turn_id: turnId } : {};

      if (!speech.status.asrConfigured) {
        try { live?.cancel(); } catch (_) { /* ignore */ }
        if (isCurrent()) error(ws, 'asr_not_configured', turnMeta);
        return;
      }

      const syncQuota = trade.checkAsrQuotaCached(deviceId);
      const quotaCheck = syncQuota.ready ? syncQuota : await trade.checkAsrQuota(deviceId);
      if (!isCurrent()) {
        try { live?.cancel(); } catch (_) { /* ignore */ }
        return;
      }
      if (!quotaCheck.allowed) {
        try { live?.cancel(); } catch (_) { /* ignore */ }
        error(ws, 'asr_quota_exceeded', {
          status: 429,
          scope: quotaCheck.scope,
          asrMinutes: quotaCheck.asrMinutes,
          quotaMinutes: quotaCheck.quotaMinutes,
          ...turnMeta
        });
        return;
      }

      const frameCount = pcm.length / FRAME_BYTES;
      const asrMinutes = (frameCount * AUDIO.frame_duration) / 60000;
      const usage = countAudio(frameCount, turnId);
      let text;
      try {
        const recognizePromise = asrStageMs > 0
          ? stage(signal, asrStageMs, speech.status.asrProvider === 'groq' ? 'groq' : 'asr',
              (child) => speech.recognize(pcm, source, child, live, { deadlineAt }))
              .catch((err) => {
                if (err?.message === 'groq_timeout' || err?.message === 'asr_timeout') err.stageCode = err.message;
                throw err;
              })
          : speech.recognize(pcm, source, signal, live, { deadlineAt });
        recognizePromise.catch(() => {});
        text = await Promise.race([recognizePromise, usage.then(() => new Promise(() => {}))]);
        await usage;
      } catch (err) {
        if (err && err.code === 'journal_unavailable') throw err;
        // usage write failure must be visible, not silently uncounted
        try { await usage; } catch (_) { const e = new Error('journal_unavailable'); e.code = 'journal_unavailable'; throw e; }
        throw err;
      }
      if (!isCurrent()) return;
      if (text.length > 2000) return error(ws, 'transcript_too_long', turnMeta);
      send(ws, { type: 'stt', text, source, locale: languageInfo(source).locale, ...turnMeta });
      const state = (st, extra) => send(ws, { type: 'tts', state: st, ...turnMeta, ...extra });
      if (!text) return state('skipped', { reason: 'empty_transcript' });

      const transRemaining = Math.floor(deadlineAt - performance.now());
      if (transRemaining <= 25) {
        const err = new Error('turn_timeout');
        err.turnTimeout = true;
        throw err;
      }

      let result;
      try {
        result = await stage(signal, translateStageMs > 0 ? Math.min(transRemaining, translateStageMs) : transRemaining, 'translation', (child) => translate({
          text,
          source,
          target,
          signal: child,
          totalTimeoutMs: transRemaining
        }));
      } catch (err) {
        if (!isCurrent()) return;
        if (err?.message === 'translation_timeout' && translateStageMs > 0 && performance.now() < deadlineAt) {
          return error(ws, 'translation_timeout', turnMeta);
        }
        if (performance.now() >= deadlineAt) {
          const timeoutErr = new Error('turn_timeout');
          timeoutErr.turnTimeout = true;
          throw timeoutErr;
        }
        error(ws, 'translation_failed', turnMeta);
      }
      if (!isCurrent()) return;

      const matched =
        result?.matched === true &&
        result.provider !== 'none' &&
        Boolean(result.translatedText?.trim()) &&
        text.normalize() !== result.translatedText.trim().normalize();
      const translation = matched ? result.translatedText : '';
      if (result) {
        send(ws, {
          type: 'translation',
          text: translation,
          translatedText: translation,
          source,
          target,
          matched,
          provider: result.provider,
          model: result.model,
          fallback: result.fallback,
          ...turnMeta
        });
      }

      // Never let an untranslated phrase reach the voice adapter.
      if (!matched || !speech.status.ttsConfigured) {
        state('skipped', { reason: !matched ? 'unmatched' : 'tts_not_configured' });
      } else {
        try {
          const out = ttsStageMs > 0
            ? await stage(signal, ttsStageMs, 'tts', (child) => speech.synthesize(translation, target, child, { deadlineAt }))
            : await speech.synthesize(translation, target, signal, { deadlineAt });
          if (!isCurrent()) return;
          if (!out.length || out.length % 2) throw new Error('invalid_pcm');
          onTtsState(true);
          state('start', { target, locale: languageInfo(target).locale, audio_params: AUDIO });
          // Pace PCM so that an ESP32 with a small DMA buffer can still handle
          // heartbeat and abort frames without queuing the whole answer in TCP.
          let due = performance.now();
          for (let offset = 0; offset < out.length; offset += FRAME_BYTES) {
            if (performance.now() >= deadlineAt) {
              const timeoutErr = new Error('turn_timeout');
              timeoutErr.turnTimeout = true;
              throw timeoutErr;
            }
            const delay = due - performance.now();
            if (delay > 0) await wait(delay, undefined, { signal });
            due = Math.max(due + AUDIO.frame_duration, performance.now());
            if (!isCurrent()) return;
            const frame = Buffer.alloc(FRAME_BYTES);
            out.copy(frame, 0, offset, offset + FRAME_BYTES);
            await ws.binary(frame, signal);
          }
          if (isCurrent()) {
            onTtsState(false);
            state('stop');
          }
        } catch (err) {
          if (!isCurrent()) return;
          if (err?.message === 'tts_timeout' && ttsStageMs > 0 && performance.now() < deadlineAt) {
            onTtsState(false);
            return state('skipped', { reason: 'tts_timeout' });
          }
          if (err?.turnTimeout || performance.now() >= deadlineAt) {
            const timeoutErr = new Error('turn_timeout');
            timeoutErr.turnTimeout = true;
            throw timeoutErr;
          }
          onTtsState(false);
          state('skipped', { reason: 'tts_failed' });
        }
      }

      if (!isCurrent()) return;
      const intent = trade.hasTradeIntent(text)
        ? text
        : textOK(translation) && trade.hasTradeIntent(translation)
          ? translation
          : null;
      // The device may press PTT as soon as TTS stops. Slow shadow evaluation
      // must not keep the audio turn busy, or cancel the following recording.
      if (intent) {
        save(ws, intent, true, lifetime.signal, asrMinutes, turnId).catch(() => {
          if (!lifetime.signal.aborted) {
            error(ws, 'journal_unavailable', { scope: 'journal', executed: false, ...turnMeta });
          }
        });
      }
    }

    function runTurn(ws, pcm, live, turnId, epoch) {
      const current = (job = new AbortController());
      const deadlineAt = performance.now() + turnTimeoutMs;
      let timedOut = false;
      let timeoutHandled = false;
      let settled = false;
      let ttsStarted = false;

      const emitTimeout = () => {
        if (timeoutHandled || lifetime.signal.aborted) return;
        timeoutHandled = true;
        if (ttsStarted) {
          ttsStarted = false;
          send(ws, { type: 'tts', state: 'stop', aborted: true, ...(turnId ? { turn_id: turnId } : {}) });
        }
        error(ws, 'turn_timeout', turnId ? { turn_id: turnId } : undefined);
      };

      const deadlineTimer = setTimeout(() => {
        if (settled || timeoutHandled || lifetime.signal.aborted || turnEpoch !== epoch || activeTurnId !== turnId) {
          return;
        }
        timedOut = true;
        try { live?.cancel(); } catch (_) { /* ignore */ }
        turnEpoch += 1;
        dropBinaryUntil = now() + strayDropMs;
        if (current === job) job = null;
        if (activeTurnId === turnId && !frames) activeTurnId = null;
        current.abort(new Error('turn_timeout'));
        emitTimeout();
        notifyIfIdle();
      }, turnTimeoutMs);
      deadlineTimer.unref?.();

      processTurn(ws, pcm, current.signal, live, turnId, epoch, deadlineAt, (active) => {
        ttsStarted = active;
      })
        .catch((err) => {
          if (timeoutHandled) return;
          const sameTurn = turnEpoch === epoch && activeTurnId === turnId && !lifetime.signal.aborted;
          if (!sameTurn) return;
          if (timedOut || err?.turnTimeout || err?.message === 'turn_timeout') {
            emitTimeout();
            return;
          }
          if (!current.signal.aborted) {
            error(ws, err?.code === 'journal_unavailable' ? 'journal_unavailable' : (err?.stageCode || 'asr_failed'),
              turnId ? { turn_id: turnId } : undefined);
          }
        })
        .finally(() => {
          settled = true;
          clearTimeout(deadlineTimer);
          if (current === job) {
            job = null;
            if (activeTurnId === turnId && !frames) activeTurnId = null;
            notifyIfIdle();
          }
        });
    }

    function runSimple(ws, action, failure) {
      const current = (job = new AbortController());
      action(current.signal)
        .catch(() => {
          if (!current.signal.aborted) error(ws, failure);
        })
        .finally(() => {
          if (current === job) {
            job = null;
            notifyIfIdle();
          }
        });
    }

    function receive(ws, payload) {
      wsHandle = ws;
      try {
        if (Buffer.isBuffer(payload) && frames) {
          if (payload.length !== FRAME_BYTES || frames.length >= seconds * 50) {
            const badTurn = activeTurnId;
            abort(true);
            return error(
              ws,
              payload.length !== FRAME_BYTES ? 'invalid_pcm_frame' : 'audio_too_long',
              badTurn ? { turn_id: badTurn } : undefined
            );
          }
          // Reserve the turn before the first upstream byte, including for aborted streams.
          if (!frames.length) {
            const fastQuota = trade.checkAsrQuotaCached(deviceId);
            if (!fastQuota.allowed) {
              const qTurn = activeTurnId;
              countAudio(1, qTurn).catch(() => {});
              abort(true);
              return error(ws, 'asr_quota_exceeded', {
                status: 429,
                scope: fastQuota.scope,
                asrMinutes: fastQuota.asrMinutes,
                quotaMinutes: fastQuota.quotaMinutes,
                ...(qTurn ? { turn_id: qTurn } : {})
              });
            }
            if (speech.streaming) {
              if (!turnReserved && !reserveTurn(ws)) { countAudio(1, activeTurnId).catch(() => {}); return; }
              turnReserved = true;
              stream = speech.startStream(source, { timeoutMs: turnTimeoutMs });
            }
          }
          frames.push(payload);
          stream?.send(payload);
          if (stream?.reason?.() && !speech.canFallback) {
            const id = activeTurnId;
            abort(false);
            return error(ws, 'asr_failed', id ? { turn_id: id } : undefined);
          }
          return;
        }

        // Silently discard trailing in-flight PCM frames right after abort/stop/cancel
        // so stray frames neither burn control rate-limit tokens nor trigger 1008 disconnects.
        if (Buffer.isBuffer(payload) && ready && payload.length === FRAME_BYTES && now() <= dropBinaryUntil) {
          return;
        }

        const rate = controls.take(deviceId, now());
        if (!rate.allowed) {
          error(ws, 'rate_limited', { status: 429, retryAfter: rate.retryAfterSeconds });
          return ws.close(1008);
        }
        if (expiresAt !== null && now() >= expiresAt) {
          abort(true);
          error(ws, 'token_expired');
          return ws.close(1008);
        }
        if (Buffer.isBuffer(payload)) return error(ws, 'not_listening');

        let msg;
        try {
          msg = JSON.parse(payload);
        } catch {
          return error(ws, 'invalid_json');
        }
        if (typeof msg?.type !== 'string') return error(ws, 'invalid_message');
        if (msg.type === 'ping') return send(ws, { type: 'pong', ts: now(), ...(activeTurnId ? { turn_id: activeTurnId } : {}) });

        if (msg.type === 'abort') {
          const parsedTurn = normalizeTurnId(msg.turn_id ?? msg.turnId);
          if (parsedTurn.invalid) return error(ws, 'invalid_turn_id');
          if (parsedTurn.present && parsedTurn.value !== activeTurnId) {
            // Stale abort must never kill a newer turn: silent while a job runs
            // (Anti), stale_turn error while recording/idle (Devin v6 semantics).
            if (job && !frames) return;
            if (frames || clientVersion >= 6) return error(ws, 'stale_turn', { turn_id: parsedTurn.value });
            dropBinaryUntil = now() + strayDropMs;
            return send(ws, { type: 'tts', state: 'stop', turn_id: parsedTurn.value, aborted: true });
          }
          if (!parsedTurn.present && clientVersion >= 6 && (frames || job)) {
            return error(ws, 'stale_turn');
          }
          const endedId = activeTurnId;
          abort(true);
          return send(ws, { type: 'tts', state: 'stop', ...(endedId ? { turn_id: endedId } : {}) });
        }

        if (!ready && msg.type !== 'hello') return error(ws, 'hello_required');
        if (msg.type === 'listen' && msg.state === 'stop' && !frames && job) {
          const stale = normalizeTurnId(msg.turn_id ?? msg.turnId);
          if (stale.present && stale.value !== activeTurnId) {
            return error(ws, 'stale_turn', { turn_id: stale.value });
          }
        }
        if (msg.type === 'listen' && msg.state === 'stop' && frames) {
          const parsedStopTurn = normalizeTurnId(msg.turn_id ?? msg.turnId);
          if (parsedStopTurn.invalid) return error(ws, 'invalid_turn_id');
          if (clientVersion >= 6 && !parsedStopTurn.present) return error(ws, 'stale_turn');
          if ((msg.frame_count !== undefined && (!Number.isInteger(msg.frame_count) || msg.frame_count !== frames.length)) ||
              (clientVersion >= 6 && msg.frame_count === undefined)) {
            const n = frames.length, id = activeTurnId;
            frames = null; activeTurnId = null; turnReserved = false; turnEpoch += 1;
            try { stream?.cancel(); } catch (_) {}
            stream = null;
            countAudio(n, id).catch(() => {});
            notifyIfIdle();
            return error(ws, 'frame_count_mismatch', parsedStopTurn.present ? { turn_id: parsedStopTurn.value } : undefined);
          }
          if (parsedStopTurn.present && parsedStopTurn.value !== activeTurnId) {
            return error(ws, 'stale_turn', { turn_id: parsedStopTurn.value });
          }
        }
        if (job) return error(ws, 'busy');

        if (msg.type === 'hello' || (msg.type === 'listen' && msg.state === 'start')) {
          if (draining) {
            error(ws, 'server_draining', { status: 503 });
            return ws.close(1001);
          }
          if (frames) {
            if (msg.type === 'listen') {
              const dup = normalizeTurnId(msg.turn_id ?? msg.turnId);
              if (dup.invalid || (clientVersion >= 6 && !dup.present) || dup.value !== activeTurnId) {
                return error(ws, 'invalid_turn_id');
              }
            }
            return error(ws, 'already_listening');
          }
          const from = normalizeLanguage(msg.source ?? source);
          const to = normalizeLanguage(msg.target ?? target);
          if (!from || !to || from === to) return error(ws, 'unsupported_language');
          const ap = msg.audio_params;
          if (
            ap !== undefined &&
            (!ap ||
              typeof ap !== 'object' ||
              Array.isArray(ap) ||
              Object.keys(ap).some((k) => !Object.hasOwn(AUDIO, k) || ap[k] !== AUDIO[k]))
          ) {
            return error(ws, 'invalid_audio_params');
          }
          if (msg.type === 'listen') {
            const parsedTurn = normalizeTurnId(msg.turn_id ?? msg.turnId);
            if (parsedTurn.invalid || (clientVersion >= 6 && !parsedTurn.present)) return error(ws, 'invalid_turn_id');
            source = from;
            target = to;
            activeTurnId = parsedTurn.present ? parsedTurn.value : 't' + ++turnSeq;
            turnEpoch += 1;
            turnReserved = false;
            dropBinaryUntil = 0;
            frames = [];
            return;
          }
          source = from;
          target = to;
          clientVersion = Number(msg.version) || 0;
          ready = true;
          return send(ws, {
            type: 'hello',
            version: 6,
            transport: 'websocket',
            source,
            target,
            audio_params: AUDIO,
            max_frames: seconds * 50,
            turn_timeout_ms: turnTimeoutMs,
            heartbeat_ms: heartbeatMs
          });
        }

        if (msg.type === 'listen' && msg.state === 'stop') {
          const parsedTurn = normalizeTurnId(msg.turn_id ?? msg.turnId);
          if (parsedTurn.invalid) return error(ws, 'invalid_turn_id');
          if (parsedTurn.present && (!frames || parsedTurn.value !== activeTurnId)) {
            return error(ws, 'stale_turn', { turn_id: parsedTurn.value });
          }
          const chunks = frames;
          const turnId = activeTurnId;
          const epoch = turnEpoch;
          frames = null;
          dropBinaryUntil = now() + strayDropMs;
          if (!chunks?.length) {
            activeTurnId = null;
            turnReserved = false;
            notifyIfIdle();
            return error(ws, 'empty_audio');
          }
          if (!turnReserved && !reserveTurn(ws)) {
            activeTurnId = null;
            notifyIfIdle();
            return;
          }
          turnReserved = false;
          const live = stream;
          stream = null;
          return runTurn(ws, Buffer.concat(chunks), live, turnId, epoch);
        }

        if (msg.type === 'journal' && !frames) {
          if (draining) {
            error(ws, 'server_draining', { status: 503 });
            return ws.close(1001);
          }
          if (!textOK(msg.text)) return error(ws, 'invalid_journal_text');
          return runSimple(ws, (signal) => save(ws, msg.text, false, signal), 'journal_unavailable');
        }

        error(ws, 'invalid_message');
      } catch (_) {
        abort(true);
        try {
          error(ws, 'internal_error');
        } catch (__) {
          // ignore secondary socket error
        }
      }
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

    const ctrl = {
      receive,
      limit,
      textLimit,
      heartbeatMs,
      setWs(ws) {
        wsHandle = ws;
      },
      isBusy() {
        return Boolean(frames || job);
      },
      waitForIdle() {
        if (!frames && !job) return Promise.resolve();
        return new Promise((resolve) => idleWaiters.add(resolve));
      },
      gracefulClose(code = 1001) {
        try {
          wsHandle?.close(code);
        } catch (_) {
          // ignore close errors
        }
      },
      closeSession() {
        lifetime.abort();
        abort(false);
      },
      onClose() {
        sessions.delete(ctrl);
        lifetime.abort();
        abort(false);
        for (const fn of Array.from(idleWaiters)) {
          idleWaiters.delete(fn);
          fn();
        }
      }
    };

    sessions.add(ctrl);
    return ctrl;
  }

  function attach(server) {
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy());
      socket.setTimeout(5000, () => socket.destroy());
      if (draining) return reject(socket, 503, 'server_draining', { 'Retry-After': 5 });
      if (req.url !== WS_PATH) return reject(socket, 404, 'not_found');
      if (requireWss && !isEncryptedWsRequest(req, trustProxyHops)) {
        return reject(socket, 403, 'wss_required');
      }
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
      const sess = session(auth.id, ip, auth.expiresAt ?? null);
      const ws = upgrade(req, socket, head, sess);
      if (ws) {
        sess.setWs(ws);
        sockets.add(socket);
        socket.on('close', () => {
          sockets.delete(socket);
          sessions.delete(sess);
        });
      } else {
        sessions.delete(sess);
      }
    });

    const rawClose = server.close.bind(server);

    async function flushAll() {
      if (pendingWrites.size > 0) {
        await Promise.allSettled(Array.from(pendingWrites));
      }
      await Promise.allSettled([trade.flush(), speech.close()]);
    }

    async function drain({ timeoutMs = drainTimeoutMs } = {}) {
      if (drainPromise) return drainPromise;
      draining = true;
      const waitLimit = Math.max(10, Math.min(29500, Math.floor(Number(timeoutMs) || drainTimeoutMs)));

      drainPromise = (async () => {
        const busyWaiters = [];
        for (const sess of Array.from(sessions)) {
          if (!sess.isBusy()) {
            sess.gracefulClose(1001);
          } else {
            busyWaiters.push(
              sess.waitForIdle().then(() => {
                sess.gracefulClose(1001);
              })
            );
          }
        }

        if (busyWaiters.length > 0) {
          let timer;
          await Promise.race([
            Promise.allSettled(busyWaiters),
            new Promise((resolve) => {
              timer = setTimeout(resolve, waitLimit);
              timer.unref?.();
            })
          ]);
          clearTimeout(timer);
        }

        for (const sess of Array.from(sessions)) {
          sess.gracefulClose(1001);
        }

        // Allow microtask queue to register any trailing auto-journal write spawned at turn end
        await Promise.resolve();
        await flushAll();

        await new Promise((resolve) => {
          for (const socket of sockets) {
            if (!socket.destroyed) socket.destroy();
          }
          if (!server.listening) return resolve();
          rawClose(() => resolve());
        });
      })();

      return drainPromise;
    }

    server.drain = drain;
    server.close = (callback) => {
      draining = true;
      for (const sess of Array.from(sessions)) {
        sess.closeSession();
        sess.gracefulClose(1001);
      }
      for (const socket of sockets) {
        socket.destroy();
      }
      return rawClose((err) => {
        flushAll().finally(() => {
          if (typeof callback === 'function') callback(err);
        });
      });
    };
  }

  return {
    attach,
    journalHttp,
    health: () => ({
      wsPath: WS_PATH,
      draining,
      deviceAuthConfigured: tokens.size > 0,
      journalAuthConfigured: Boolean(tokens.size || journalKey),
      asrConfigured: speech.status.asrConfigured,
      ttsConfigured: speech.status.ttsConfigured,
      ...trade.getStatus()
    })
  };
}

module.exports = { createDeviceGateway, WS_PATH };
