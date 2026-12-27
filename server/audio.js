'use strict';

const { setTimeout: wait } = require('node:timers/promises');
const { crc32 } = require('node:zlib');
const { createTurnReplay } = require('./turn-replay');
const { randomUUID } = require('node:crypto');
const {
  AUDIO,
  FRAME_BYTES,
  MAX_TEXT_LENGTH,
  WS_FRAMES_PER_SECOND,
  WS_MAX_CONNECTIONS_DEFAULT,
  WS_MAX_CONNECTIONS_MAX,
  WS_MAX_AUDIO_SECONDS_MIN,
  WS_MAX_AUDIO_SECONDS_DEFAULT,
  WS_MAX_AUDIO_SECONDS_MAX,
  WS_PCM_IDLE_MS_MIN,
  WS_PCM_IDLE_MS_DEFAULT,
  WS_PCM_IDLE_MS_MAX,
  WS_MAX_FRAME_BYTES_DEFAULT,
  WS_MAX_FRAME_BYTES_MAX,
  WS_HEARTBEAT_MS_MIN,
  WS_HEARTBEAT_MS_DEFAULT,
  WS_HEARTBEAT_MS_MAX,
  WS_MAX_TURNS_PER_SESSION_MIN,
  WS_MAX_TURNS_PER_SESSION_DEFAULT,
  WS_MAX_TURNS_PER_SESSION_MAX,
  WS_TURN_TIMEOUT_MS_MIN,
  WS_TURN_TIMEOUT_MS_DEFAULT,
  WS_TURN_TIMEOUT_MS_MAX,
  WS_DRAIN_TIMEOUT_MS_MIN,
  WS_DRAIN_TIMEOUT_MS_DEFAULT,
  WS_DRAIN_TIMEOUT_MS_MAX,
  WS_STRAY_PCM_DROP_MS_MIN,
  WS_STRAY_PCM_DROP_MS_DEFAULT,
  WS_STRAY_PCM_DROP_MS_MAX
} = require('./limits');
const { createSpeech, validateApiKey } = require('./speech');
const { normalizeLanguage, languageInfo } = require('./languages');
const { reject, upgrade } = require('./websocket');
const { createTradeService } = require('./trade');
const { stage } = require('./deadline'); // Devin: race-release stage even if adapter ignores signal

const WS_PATH = '/ws/audio';
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_.-]{1,96}$/.test(id);
const validToken = tok =>
  typeof tok === 'string' &&
  !/[\r\n\t\0-\x1F\x7F]/.test(tok) &&
  !tok.includes(',') && tok.trim() !== 'CHANGE_ME' &&
  /^[\x21-\x7E]{8,256}$/.test(tok.trim());
const textOK = text => typeof text === 'string' && text.trim() && text.length <= MAX_TEXT_LENGTH;

function validAudioParams(ap) {
  return ap === undefined || (ap !== null && typeof ap === 'object' && !Array.isArray(ap) &&
    Object.keys(ap).every(k => Object.hasOwn(AUDIO, k) && ap[k] === AUDIO[k]));
}

function normalizeTurnId(raw) {
  if (raw === undefined || raw === null) return { present: false, invalid: false, value: null };
  const str = typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? String(raw) : raw;
  if (typeof str === 'string' && /^[a-zA-Z0-9_.:-]{1,64}$/.test(str)) {
    return { present: true, invalid: false, value: str };
  }
  return { present: true, invalid: true, value: null };
}

function sequenceOf(id) {
  const n = Number(id);
  return Number.isSafeInteger(n) && n >= 0 && String(n) === id ? n : null;
}

function deviceCredentials(env, injected) {
  const tokens = new Map();
  const values = new Set();
  const conflicts = new Set();
  const reserved = new Set(Object.entries(env)
    .filter(([name]) => /(_ACCESS_TOKEN|_API_KEY)$/.test(name))
    .map(([, value]) => String(value).trim()));
  let invalid = false;
  function add(id, raw) {
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (reserved.has(token)) conflicts.add(token);
    if (!validToken(raw) || !validId(id) || tokens.has(id) || values.has(token)) invalid = true;
    values.add(token);
    tokens.set(id, token);
  }

  const raw = injected ?? env.DEVICE_TOKENS;
  const single = typeof env.DEVICE_TOKEN === 'string' ? env.DEVICE_TOKEN.trim() : '';
  if (single && reserved.has(single)) conflicts.add(single);
  if (!injected && !raw && env.DEVICE_TOKEN) {
    add(String(env.DEVICE_ID ?? '').trim(), env.DEVICE_TOKEN);
  } else if (typeof raw === 'string') {
    for (const pair of raw.split(',')) {
      const i = pair.indexOf(':');
      if (i > 0) add(pair.slice(0, i).trim(), pair.slice(i + 1));
      else if (pair.trim()) invalid = true;
    }
    if (/[\r\n\0]/.test(raw)) invalid = true;
  } else if (raw) {
    for (const [id, token] of raw instanceof Map ? raw : Object.entries(raw)) add(id, token);
  }
  // Reject the whole ambiguous map. Also deny shared values on privileged APIs.
  if (invalid || conflicts.size) tokens.clear();
  return { tokens, conflicts };
}

function secureUpgrade(req, env) {
  if (req.socket.encrypted === true) return true;
  const hops = Number(env.TRUST_PROXY_HOPS ?? 0);
  if (Number.isSafeInteger(hops) && hops > 0 && env.WS_TRUST_TLS_PROXY === '1') {
    return req.headers['x-forwarded-proto'] === 'https';
  }
  return hops === 0 && env.WS_ALLOW_LOOPBACK === '1' && !env.RENDER &&
    String(env.NODE_ENV).trim().toLowerCase() !== 'production' &&
    req.headers['x-forwarded-proto'] === undefined &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
}

function createDeviceGateway(options) {
  const { env, authorize, makeLimiter, clientKey, now, translate, takeTranslation, onSessionRenew } = options;
  const log = typeof options.logger === 'function' ? options.logger : null;
  const replay = createTurnReplay({ now });
  const speech = createSpeech(options);
  const trade = createTradeService(options);
  const { tokens, conflicts } = deviceCredentials(env, options.deviceTokens);
  const journalToken = validateApiKey(env.JOURNAL_ACCESS_TOKEN);
  const journalKey = conflicts.has(journalToken) ? '' : journalToken;
  const upgrades = makeLimiter(env.WS_UPGRADE_RATE_LIMIT_PER_MINUTE || env.WS_RATE_LIMIT_PER_MINUTE);
  const controls = makeLimiter(env.WS_RATE_LIMIT_PER_MINUTE);
  const journal = makeLimiter(env.JOURNAL_RATE_LIMIT_PER_MINUTE);

  const sockets = new Set();
  const sessions = new Set();
  const pendingWrites = new Set();

  const maxConnections = Math.min(WS_MAX_CONNECTIONS_MAX, Math.max(1, Number(env.WS_MAX_CONNECTIONS) || WS_MAX_CONNECTIONS_DEFAULT));
  const seconds = Math.min(WS_MAX_AUDIO_SECONDS_MAX, Math.max(WS_MAX_AUDIO_SECONDS_MIN, Math.floor(Number(env.WS_MAX_AUDIO_SECONDS) || WS_MAX_AUDIO_SECONDS_DEFAULT)));
  const pcmIdleMs = Math.min(WS_PCM_IDLE_MS_MAX, Math.max(WS_PCM_IDLE_MS_MIN, Math.floor(Number(env.WS_PCM_IDLE_MS) || WS_PCM_IDLE_MS_DEFAULT)));
  const limit = Math.min(WS_MAX_FRAME_BYTES_MAX, Math.max(FRAME_BYTES, Math.floor(Number(env.WS_MAX_FRAME_BYTES) || WS_MAX_FRAME_BYTES_DEFAULT)));
  const heartbeatMs = Math.min(WS_HEARTBEAT_MS_MAX, Math.max(WS_HEARTBEAT_MS_MIN, Number(env.WS_HEARTBEAT_MS) || WS_HEARTBEAT_MS_DEFAULT));
  const maxTurns = Math.min(WS_MAX_TURNS_PER_SESSION_MAX, Math.max(WS_MAX_TURNS_PER_SESSION_MIN, Math.floor(Number(env.WS_MAX_TURNS_PER_SESSION) || WS_MAX_TURNS_PER_SESSION_DEFAULT)));
  // Total per-turn processing deadline strictly < 30s (default 25s, hard ceiling 29.5s)
  const turnTimeoutMs = Math.min(WS_TURN_TIMEOUT_MS_MAX, Math.max(WS_TURN_TIMEOUT_MS_MIN, Math.floor(Number(env.WS_TURN_TIMEOUT_MS || env.WS_TURN_DEADLINE_MS) || WS_TURN_TIMEOUT_MS_DEFAULT)));
  const drainTimeoutMs = Math.min(WS_DRAIN_TIMEOUT_MS_MAX, Math.max(WS_DRAIN_TIMEOUT_MS_MIN, Math.floor(Number(env.WS_DRAIN_TIMEOUT_MS) || WS_DRAIN_TIMEOUT_MS_DEFAULT)));
  const asrStageMs = Math.floor(Number(env.ASR_TIMEOUT_MS) || 0);
  const translateStageMs = Math.floor(Number(env.WS_TRANSLATE_MS) || 0);
  const ttsStageMs = Math.floor(Number(env.WS_TTS_MS) || 0);
  const strayDropMs = Math.min(WS_STRAY_PCM_DROP_MS_MAX, Math.max(WS_STRAY_PCM_DROP_MS_MIN, Math.floor(Number(env.WS_STRAY_PCM_DROP_MS) || WS_STRAY_PCM_DROP_MS_DEFAULT)));

  let draining = false;
  let drainPromise = null;
  let turnSeq = 0; // server turn ids unique across sessions (Devin shutdown rows)
  let sessionRenewals = 0;
  let sessionRenewalFailures = 0;

  function trackWrite(promise) {
    const tracked = Promise.resolve(promise).finally(() => pendingWrites.delete(tracked));
    pendingWrites.add(tracked);
    return tracked;
  }

  function authenticate(req, allowJournal = false) {
    const id = req.headers['device-id'] ?? req.headers['x-device-id'];
    if (allowJournal && journalKey && authorize(req, [journalKey])) return { admin: true };
    if (!tokens.size && !(allowJournal && journalKey)) return { status: 503, code: 'auth_not_configured' };
    if (req.headers['x-device-id'] !== undefined && req.headers['x-device-id'] !== id) {
      return { status: 401, code: 'unauthorized' };
    }
    const expected = tokens.get(id);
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

  function session(deviceId, ip) {
    let session_id = randomUUID();
    let ready = false, frames = null, job = null, turns = 0;
    let stream = null;
    let pcmIdleTimer = null;
    const seenClientTurns = new Set();
    let retiredThrough = -1;
    let turnEpoch = 0, activeTurnId = null, turnReserved = false;
    let dropBinaryUntil = 0;
    let wsHandle = null;
    const idleWaiters = new Set();
    const lifetime = new AbortController();
    let source = 'vi', target = 'ko';
    let clientVersion = 0, bootId = '', pcmAck = false, prefixCrc = 0;
    let claim = null, awaitingReceipt = null, stoppedCount = 0;

    function releaseRecording() {
      replay.finish(claim);
      claim = null;
    }

    function appendFrame(ws, payload) {
      watchPcm(ws);
      frames.push(payload);
      if (!pcmAck) return;
      prefixCrc = crc32(payload, prefixCrc);
      if (frames.length % 100 === 0) {
        // The firmware checks this exact representation before advancing.
        ws.json({ type: 'pcm_ack', turn_id: activeTurnId, seq: frames.length, crc32: prefixCrc });
      }
    }

    const send = (ws, message) => ws.json({ session_id, ...message });
    const error = (ws, code, extra) => send(ws, { type: 'error', code, ...extra });

    function notifyIfIdle() {
      if (frames || job || !idleWaiters.size) return;
      for (const fn of Array.from(idleWaiters)) {
        idleWaiters.delete(fn);
        fn();
      }
    }

    function clearPcmIdle() {
      clearTimeout(pcmIdleTimer);
      pcmIdleTimer = null;
    }

    function watchPcm(ws) {
      if (pcmIdleTimer) return pcmIdleTimer.refresh();
      const epoch = turnEpoch;
      pcmIdleTimer = setTimeout(() => {
        if (!frames || turnEpoch !== epoch) return;
        const id = activeTurnId;
        abort(true);
        error(ws, 'pcm_idle_timeout', { turn_id: id });
      }, pcmIdleMs);
      pcmIdleTimer.unref?.();
    }

    function abort(setDropWindow = false) {
      clearPcmIdle();
      if (frames?.length && claim?.owner !== false) countAudio(frames.length, activeTurnId).catch(() => {});
      releaseRecording();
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
        const asrRemaining = Math.floor(deadlineAt - performance.now());
        if (asrRemaining <= 25) {
          const timeoutErr = new Error('turn_timeout');
          timeoutErr.turnTimeout = true;
          throw timeoutErr;
        }
        const effectiveAsrMs = asrStageMs > 0 ? Math.min(asrRemaining, asrStageMs) : asrRemaining;
        const asrClampedToDeadline = asrStageMs > asrRemaining;
        const asrDeadlineAt = performance.now() + effectiveAsrMs;
        const recognizePromise = asrStageMs > 0
          ? stage(signal, effectiveAsrMs, speech.status.asrProvider === 'groq' ? 'groq' : 'asr',
              (child) => speech.recognize(pcm, source, child, live, { deadlineAt, asrDeadlineAt }))
              .catch((err) => {
                if (err?.message === 'groq_timeout' || err?.message === 'asr_timeout') {
                  if (asrClampedToDeadline || performance.now() >= deadlineAt) {
                    err.turnTimeout = true;
                  } else {
                    err.stageCode = err.message;
                  }
                }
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
      if (text.length > MAX_TEXT_LENGTH) return error(ws, 'transcript_too_long', turnMeta);
      send(ws, { type: 'stt', text, source, locale: languageInfo(source).locale, ...turnMeta });
      const state = (st, extra) => send(ws, { type: 'tts', state: st, ...turnMeta, ...extra });
      if (!text) return state('skipped', { reason: 'empty_transcript' });

      const transRemaining = Math.floor(deadlineAt - performance.now());
      if (transRemaining <= 25) {
        const err = new Error('turn_timeout');
        err.turnTimeout = true;
        throw err;
      }

      const transClampedToDeadline = translateStageMs > transRemaining;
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
        if (err?.message === 'translation_timeout' && translateStageMs > 0 && !transClampedToDeadline && performance.now() < deadlineAt) {
          return error(ws, 'translation_timeout', turnMeta);
        }
        if (performance.now() >= deadlineAt) {
          const timeoutErr = new Error('turn_timeout');
          timeoutErr.turnTimeout = true;
          throw timeoutErr;
        }
        if (err?.message === 'translation_timeout' && transClampedToDeadline) {
          const timeoutErr = new Error('turn_timeout');
          timeoutErr.turnTimeout = true;
          throw timeoutErr;
        }
        return error(ws, 'translation_failed', turnMeta);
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
        const ttsRemaining = Math.floor(deadlineAt - performance.now());
        if (ttsRemaining <= 25) {
          const timeoutErr = new Error('turn_timeout');
          timeoutErr.turnTimeout = true;
          throw timeoutErr;
        }
        const ttsClampedToDeadline = ttsStageMs > ttsRemaining;
        try {
          const out = ttsStageMs > 0
            ? await stage(signal, Math.min(ttsRemaining, ttsStageMs), 'tts', (child) => speech.synthesize(translation, target, child, { deadlineAt }))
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
          if (err?.message === 'tts_timeout' && ttsStageMs > 0 && !ttsClampedToDeadline && performance.now() < deadlineAt) {
            onTtsState(false);
            return state('skipped', { reason: 'tts_timeout' });
          }
          if (err?.turnTimeout || (err?.message === 'tts_timeout' && ttsClampedToDeadline) || performance.now() >= deadlineAt) {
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

    function runTurn(ws, pcm, live, turnId, epoch, reservation) {
      const current = (job = new AbortController());
      const deadlineAt = performance.now() + turnTimeoutMs;
      const release = () => {
        replay.finish(reservation);
        try { live?.cancel(); } catch (_) { /* best effort */ }
      };
      current.signal.addEventListener('abort', release, { once: true });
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
          current.signal.removeEventListener('abort', release);
          release();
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
          if (payload.length !== FRAME_BYTES || frames.length >= seconds * WS_FRAMES_PER_SECOND) {
            const badTurn = activeTurnId;
            abort(true);
            return error(
              ws,
              payload.length !== FRAME_BYTES ? 'invalid_pcm_frame' : 'audio_too_long',
              badTurn ? { turn_id: badTurn } : undefined
            );
          }
          // A duplicate collects bounded PCM only for the end-to-end comparison.
          if (claim?.owner === false) return appendFrame(ws, payload);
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
              if (!turnReserved && !reserveTurn(ws)) {
                countAudio(1, activeTurnId).catch(() => {});
                abort(true);
                return;
              }
              turnReserved = true;
              stream = speech.startStream(source, { timeoutMs: turnTimeoutMs, maxReplayBytes: seconds * WS_FRAMES_PER_SECOND * FRAME_BYTES });
            }
          }
          stream?.send(payload);
          appendFrame(ws, payload);
          if (stream?.reason?.() && !speech.canFallback) {
            const id = activeTurnId;
            abort(true);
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
          if (stale.invalid) return error(ws, 'invalid_turn_id');
          if (stale.present && stale.value === activeTurnId && msg.frame_count === stoppedCount) return;
          if (stale.present && stale.value !== activeTurnId) {
            return error(ws, 'stale_turn', { turn_id: stale.value });
          }
        }
        if (msg.type === 'listen' && msg.state === 'stop' && frames) {
          const parsedStopTurn = normalizeTurnId(msg.turn_id ?? msg.turnId);
          if (parsedStopTurn.invalid) return error(ws, 'invalid_turn_id');
          if (clientVersion >= 6 && !parsedStopTurn.present) return error(ws, 'stale_turn');
          if (parsedStopTurn.present && parsedStopTurn.value !== activeTurnId) {
            return error(ws, 'stale_turn', { turn_id: parsedStopTurn.value });
          }
          if ((msg.frame_count !== undefined && (!Number.isInteger(msg.frame_count) || msg.frame_count !== frames.length)) ||
              (clientVersion >= 6 && msg.frame_count === undefined)) {
            abort(true);
            return error(ws, 'frame_count_mismatch', parsedStopTurn.present ? { turn_id: parsedStopTurn.value } : undefined);
          }
        }
        if (msg.type === 'listen' && msg.state === 'start' && activeTurnId && (frames || job)) {
          const repeat = normalizeTurnId(msg.turn_id ?? msg.turnId);
          if (repeat.present && repeat.value === activeTurnId &&
              normalizeLanguage(msg.source ?? source) === source &&
              normalizeLanguage(msg.target ?? target) === target &&
              validAudioParams(msg.audio_params)) return;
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
          if (!validAudioParams(msg.audio_params)) return error(ws, 'invalid_audio_params');
          if (msg.type === 'listen') {
            const parsedTurn = normalizeTurnId(msg.turn_id ?? msg.turnId);
            if (parsedTurn.invalid || (clientVersion >= 6 && !parsedTurn.present)) return error(ws, 'invalid_turn_id');
            if (seenClientTurns.has(parsedTurn.value)) {
              return error(ws, 'duplicate_turn', { turn_id: parsedTurn.value });
            }
            // Only renew at an idle, validated v6 start, before any PCM or quota
            // reservation. Empty and aborted starts also occupy the bounded ID set.
            const renew = clientVersion >= 6 && (turns >= maxTurns || seenClientTurns.size >= maxTurns * 2);
            let nextSession = session_id;
            let nextRetiredThrough = retiredThrough;
            let prunedNumericIds = null;
            let prunedOpaqueIds = null;
            if (renew) {
              nextSession = randomUUID();
              // Compute candidate pruning without mutating live state until the
              // renewal hook and replay reservation both succeed.
              prunedNumericIds = [];
              for (const id of seenClientTurns) {
                const sequence = sequenceOf(id);
                if (sequence === null) continue;
                nextRetiredThrough = Math.max(nextRetiredThrough, sequence);
                prunedNumericIds.push(id);
              }
              const sequence = sequenceOf(parsedTurn.value);
              if (sequence !== null && sequence <= nextRetiredThrough) {
                return error(ws, 'duplicate_turn', { turn_id: parsedTurn.value });
              }
              const remainingCount = seenClientTurns.size - prunedNumericIds.length;
              if (remainingCount >= maxTurns * 2) {
                // Prune oldest opaque (non-numeric) tombstones so >= 2 * maxTurns
                // opaque IDs cannot permanently brick a v6 session.
                prunedOpaqueIds = [];
                const toDrop = remainingCount - Math.max(0, maxTurns - 1);
                for (const id of seenClientTurns) {
                  if (sequenceOf(id) !== null) continue;
                  prunedOpaqueIds.push(id);
                  if (prunedOpaqueIds.length >= toDrop) break;
                }
              }
              if (typeof onSessionRenew === 'function') {
                let hookResult;
                try {
                  hookResult = onSessionRenew({
                    deviceId,
                    previousSessionId: session_id,
                    nextSessionId: nextSession,
                    turns,
                    maxTurns,
                    source: from,
                    target: to
                  });
                } catch (_) {
                  sessionRenewalFailures += 1;
                  log?.(`[ws] session_renew failed device=${deviceId} reason=hook_error`);
                  return error(ws, 'session_renewal_failed', { status: 503, turn_id: parsedTurn.value });
                }
                if (hookResult === false || (hookResult && typeof hookResult === 'object' && hookResult.ok === false)) {
                  sessionRenewalFailures += 1;
                  log?.(`[ws] session_renew failed device=${deviceId} reason=hook_rejected`);
                  return error(ws, 'session_renewal_failed', { status: 503, turn_id: parsedTurn.value });
                }
              }
            } else {
              const sequence = sequenceOf(parsedTurn.value);
              if (sequence !== null && sequence <= retiredThrough) {
                return error(ws, 'duplicate_turn', { turn_id: parsedTurn.value });
              }
              if (parsedTurn.present && seenClientTurns.size >= maxTurns * 2) {
                return error(ws, 'session_turn_limit', { status: 429 });
              }
            }
            if (bootId) {
              claim = replay.reserve(deviceId, bootId, parsedTurn.value, nextSession);
              if (!claim) {
                if (renew) {
                  sessionRenewalFailures += 1;
                  log?.(`[ws] session_renew failed device=${deviceId} reason=turn_capacity`);
                }
                return error(ws, 'turn_capacity', { status: 503, turn_id: parsedTurn.value });
              }
            } else {
              // A legacy board may restart its sequence at 1 on each boot.
              replay.invalidate(deviceId);
            }
            if (claim?.owner !== false) {
              if (renew) {
                retiredThrough = nextRetiredThrough;
                for (const id of prunedNumericIds) seenClientTurns.delete(id);
                if (prunedOpaqueIds) {
                  for (const id of prunedOpaqueIds) seenClientTurns.delete(id);
                }
                session_id = nextSession;
                turns = 0;
                sessionRenewals += 1;
                log?.(`[ws] session_renew ok device=${deviceId} session=${session_id} retired_through=${retiredThrough}`);
              }
              if (parsedTurn.present) seenClientTurns.add(parsedTurn.value);
            }
            prefixCrc = stoppedCount = 0;
            source = from;
            target = to;
            activeTurnId = parsedTurn.present ? parsedTurn.value : 't' + ++turnSeq;
            turnEpoch += 1;
            turnReserved = false;
            dropBinaryUntil = 0;
            frames = [];
            watchPcm(ws);
            return;
          }
          const version = Number(msg.version) || 0;
          if (msg.boot_id !== undefined && (version < 6 || typeof msg.boot_id !== 'string' ||
              !/^[a-f0-9]{32}$/.test(msg.boot_id))) return error(ws, 'invalid_boot_id');
          if (ready && (bootId !== (msg.boot_id || '') || version !== clientVersion)) {
            return error(ws, 'session_mismatch');
          }
          source = from;
          target = to;
          bootId = msg.boot_id || '';
          clientVersion = version;
          pcmAck = version >= 6 && msg.pcm_ack === 1;
          ready = true;
          return send(ws, {
            type: 'hello',
            version: 6,
            transport: 'websocket',
            source,
            target,
            audio_params: AUDIO,
            ...(pcmAck ? { pcm_ack: 1 } : {}),
            max_frames: seconds * WS_FRAMES_PER_SECOND,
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
          clearPcmIdle();
          const chunks = frames;
          const turnId = activeTurnId;
          const epoch = turnEpoch;
          frames = null;
          dropBinaryUntil = now() + strayDropMs;
          if (!chunks?.length) {
            releaseRecording();
            activeTurnId = null;
            turnReserved = false;
            notifyIfIdle();
            return error(ws, 'empty_audio');
          }
          stoppedCount = chunks.length;
          const pcm = Buffer.concat(chunks);
          const fingerprint = claim && replay.fingerprint(source, target, pcm);
          if (claim?.owner === false) {
            const cached = claim.entry;
            claim = null;
            return runSimple(ws, async signal => {
              try {
                const code = await replay.deliver(ws, cached, fingerprint, session_id,
                  AbortSignal.any([signal, AbortSignal.timeout(turnTimeoutMs)]));
                if (code && !signal.aborted) error(ws, code, { turn_id: turnId });
              } catch {
                if (!signal.aborted) error(ws, 'replay_failed', { turn_id: turnId });
              } finally {
                if (turnEpoch === epoch) activeTurnId = null;
              }
            }, 'replay_failed');
          }
          if (!turnReserved && !reserveTurn(ws)) {
            activeTurnId = null;
            notifyIfIdle();
            return;
          }
          turnReserved = false;
          const live = stream;
          stream = null;
          const recording = replay.record(ws, claim, fingerprint, entry => { awaitingReceipt = entry; });
          const reservation = claim;
          claim = null;
          return runTurn(recording, pcm, live, turnId, epoch, reservation);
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
        clearPcmIdle();
        releaseRecording();
        frames = null;
        error(ws, 'session_turn_limit', { status: 429 });
        return false;
      }
      const quota = takeTranslation(ip);
      if (quota.allowed) return true;
      clearPcmIdle();
      releaseRecording();
      frames = null;
      error(ws, 'rate_limited', { status: 429, retryAfter: quota.retryAfterSeconds });
      return false;
    }

    const ctrl = {
      receive,
      onPong(payload) {
        if (replay.confirm(awaitingReceipt, payload)) awaitingReceipt = null;
      },
      limit,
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
        replay.disconnect(awaitingReceipt);
        sessions.delete(ctrl);
        seenClientTurns.clear();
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
      if (!secureUpgrade(req, env)) return reject(socket, 403, 'wss_required');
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
      const sess = session(auth.id, ip);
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
      const waitLimit = Math.max(10, Math.min(WS_DRAIN_TIMEOUT_MS_MAX, Math.floor(Number(timeoutMs) || drainTimeoutMs)));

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
    authorizeApi: (req, candidates) => authorize(req, candidates.filter(value => !conflicts.has(value))),
    health: () => ({
      wsPath: WS_PATH,
      draining,
      deviceAuthConfigured: tokens.size > 0,
      journalAuthConfigured: Boolean(tokens.size || journalKey),
      asrConfigured: speech.status.asrConfigured,
      ttsConfigured: speech.status.ttsConfigured,
      sessionRenewals,
      sessionRenewalFailures,
      ...trade.getStatus()
    })
  };
}

module.exports = { createDeviceGateway, WS_PATH };
