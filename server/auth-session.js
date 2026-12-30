'use strict';

const crypto = require('node:crypto');
const {
  AUTH_SESSION_SECRET_MIN_LENGTH,
  MIN_AUTH_SESSION_TTL_SECONDS,
  DEFAULT_AUTH_SESSION_TTL_SECONDS,
  MAX_AUTH_SESSION_TTL_SECONDS
} = require('./limits');

const SESSION_COOKIE_NAME = 'mrbit_session';
const SESSION_SIGNATURE_PREFIX = 'mrbit-session-v1.';
const TOKEN_FINGERPRINT_PREFIX = 'mrbit-session-token-v1.';
const SESSION_SCOPES = new Set(['translate', 'provision', 'device']);
const MAX_CLOCK_SKEW_SECONDS = 30;
const MAX_COOKIE_HEADER_BYTES = 4096;

function constantTimeTokenMatch(provided, candidates) {
  if (typeof provided !== 'string') return false;
  const cleanProvided = provided.trim();
  if (!cleanProvided) return false;
  const list = (candidates || []).filter(t => typeof t === 'string' && t.length > 0 && t !== 'CHANGE_ME');
  if (!list.length) return false;
  const providedDigest = crypto.createHash('sha256').update(cleanProvided, 'utf8').digest();
  let matched = false;
  for (const expected of list) {
    const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
    if (crypto.timingSafeEqual(providedDigest, expectedDigest)) matched = true;
  }
  return matched;
}

function getSessionSecret(env = {}) {
  const raw = env.AUTH_SESSION_SECRET;
  if (typeof raw !== 'string') return null;
  if (/[\r\n\t\0-\x1F\x7F]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'CHANGE_ME') return null;
  if (trimmed.length < AUTH_SESSION_SECRET_MIN_LENGTH || trimmed.length > 512) return null;
  if (!/^[\x21-\x7E]+$/.test(trimmed)) return null;
  return trimmed;
}

function getSessionTtlSeconds(env = {}) {
  const n = Number(env.AUTH_SESSION_TTL_SECONDS);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_AUTH_SESSION_TTL_SECONDS;
  return Math.min(MAX_AUTH_SESSION_TTL_SECONDS, Math.max(MIN_AUTH_SESSION_TTL_SECONDS, Math.floor(n)));
}

function isProductionEnv(env = {}) {
  return String(env.NODE_ENV || '').trim().toLowerCase() === 'production' || Boolean(env.RENDER);
}

function isSecureRequest(req, env = {}) {
  if (isProductionEnv(env)) return true;
  if (req && req.socket && req.socket.encrypted === true) return true;
  const hops = Math.max(0, Math.floor(Number(env.TRUST_PROXY_HOPS) || 0));
  if (hops > 0 && req && req.headers) {
    const raw = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (raw === 'https') return true;
  }
  return false;
}

function parseCookies(cookieHeader) {
  const map = new Map();
  if (typeof cookieHeader !== 'string' || !cookieHeader || cookieHeader.length > MAX_COOKIE_HEADER_BYTES) {
    return map;
  }
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!name || !val || map.has(name)) continue;
    map.set(name, val);
  }
  return map;
}

function getSessionCookieValue(req) {
  const cookies = parseCookies(req && req.headers ? req.headers.cookie : '');
  return cookies.get(SESSION_COOKIE_NAME) || '';
}

function hasSessionCookie(req) {
  return Boolean(getSessionCookieValue(req));
}

function signPayload(secret, payloadB64) {
  return crypto
    .createHmac('sha256', secret)
    .update(SESSION_SIGNATURE_PREFIX + payloadB64, 'utf8')
    .digest('base64url');
}

function tokenFingerprint(secret, sid, credential) {
  return crypto.createHmac('sha256', secret)
    .update(TOKEN_FINGERPRINT_PREFIX + sid + '.' + credential, 'utf8')
    .digest('base64url');
}

function createSessionToken({ scope, sub = null, viaTranslate = false, credential, env = {}, nowMs = Date.now() }) {
  const secret = getSessionSecret(env);
  if (!secret) return { ok: false, code: 'session_not_configured' };
  if (!SESSION_SCOPES.has(scope)) return { ok: false, code: 'invalid_scope' };
  if (!credential) return { ok: false, code: 'missing_credential' };
  const ttlSeconds = getSessionTtlSeconds(env);
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ttlSeconds;
  const sid = crypto.randomBytes(16).toString('base64url');
  const payload = {
    v: 1,
    sid,
    scope,
    ...(viaTranslate ? { viaTranslate: true } : {}),
    sub: scope === 'device' ? String(sub || '') : null,
    tfp: tokenFingerprint(secret, sid, credential),
    iat,
    exp
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = signPayload(secret, payloadB64);
  return {
    ok: true,
    token: `${payloadB64}.${sigB64}`,
    payload,
    ttlSeconds,
    expiresAt: new Date(exp * 1000).toISOString()
  };
}

function verifySessionToken(rawToken, env, nowMs, resolveCredential) {
  if (typeof rawToken !== 'string' || !rawToken) return { ok: false, reason: 'missing' };
  const secret = getSessionSecret(env);
  if (!secret) return { ok: false, reason: 'not_configured' };
  const parts = rawToken.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'malformed' };
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64 || !/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]+$/.test(sigB64)) {
    return { ok: false, reason: 'malformed' };
  }
  const expectedSig = signPayload(secret, payloadB64);
  const providedBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, reason: 'invalid_signature' };
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_payload' };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  if (payload.v !== 1 || !SESSION_SCOPES.has(payload.scope)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  if (typeof payload.sid !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(payload.sid)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  if (payload.viaTranslate !== undefined && (payload.scope !== 'provision' || payload.viaTranslate !== true)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  // Unbound v1 cookies cannot prove which credential originally issued them.
  if (typeof payload.tfp !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(payload.tfp)) {
    return { ok: false, reason: 'invalid_fingerprint' };
  }
  if (!Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) || payload.exp <= payload.iat) {
    return { ok: false, reason: 'invalid_payload' };
  }
  if (payload.exp - payload.iat > MAX_AUTH_SESSION_TTL_SECONDS) {
    return { ok: false, reason: 'invalid_ttl' };
  }
  if (payload.scope === 'device') {
    if (typeof payload.sub !== 'string' || !payload.sub) return { ok: false, reason: 'invalid_payload' };
  } else if (payload.sub !== null) {
    return { ok: false, reason: 'invalid_payload' };
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (payload.iat > nowSec + MAX_CLOCK_SKEW_SECONDS) return { ok: false, reason: 'not_yet_valid' };
  if (payload.exp <= nowSec) return { ok: false, reason: 'expired' };
  const credential = resolveCredential(payload);
  if (!credential || !crypto.timingSafeEqual(
    Buffer.from(payload.tfp),
    Buffer.from(tokenFingerprint(secret, payload.sid, credential))
  )) {
    return { ok: false, reason: 'credential_changed' };
  }
  return {
    ok: true,
    payload,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
    expiresInSeconds: Math.max(0, payload.exp - nowSec)
  };
}

function verifySessionRequest(req, env, nowMs, resolveCredential) {
  const raw = getSessionCookieValue(req);
  if (!raw) return { ok: false, reason: 'missing' };
  return verifySessionToken(raw, env, nowMs, resolveCredential);
}

function buildSessionCookieHeader(token, { ttlSeconds, secure }) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(ttlSeconds))}`
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function buildClearSessionCookieHeader({ secure }) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT'
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function requestOrigin(req, env = {}) {
  const host = req && req.headers ? String(req.headers.host || '').trim() : '';
  if (!host || /[\s/\\@?#]/.test(host)) return null;
  const proto = isSecureRequest(req, env) ? 'https' : 'http';
  return `${proto}://${host.toLowerCase()}`;
}

function normalizeOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function checkCsrf(req, env = {}, { requireProof = false } = {}) {
  const h = (req && req.headers) || {};
  const fetchSite = typeof h['sec-fetch-site'] === 'string' ? h['sec-fetch-site'].trim().toLowerCase() : '';
  if (fetchSite && fetchSite === 'cross-site') {
    return { ok: false, reason: 'cross_site' };
  }
  const allowed = new Set();
  const selfOrigin = requestOrigin(req, env);
  if (selfOrigin) allowed.add(selfOrigin);
  // Behind a TLS proxy where Host might stay internal or differ from WS_ALLOWED_ORIGIN.
  const configuredOrigin = normalizeOrigin(env.WS_ALLOWED_ORIGIN);
  if (configuredOrigin) allowed.add(configuredOrigin);
  if (typeof h.host === 'string' && h.host.trim() && !/[\s/\\@?#]/.test(h.host.trim())) {
    const cleanHost = h.host.trim().toLowerCase();
    allowed.add(`https://${cleanHost}`);
    if (!isProductionEnv(env)) allowed.add(`http://${cleanHost}`);
  }

  let sawProof = false;
  if (h.origin !== undefined) {
    const origin = normalizeOrigin(String(h.origin));
    if (!origin || !allowed.has(origin)) return { ok: false, reason: 'origin_mismatch' };
    sawProof = true;
  } else if (h.referer !== undefined) {
    const refererOrigin = normalizeOrigin(String(h.referer));
    if (!refererOrigin || !allowed.has(refererOrigin)) return { ok: false, reason: 'referer_mismatch' };
    sawProof = true;
  }

  if (fetchSite === 'same-origin') sawProof = true;
  const xrw = typeof h['x-requested-with'] === 'string' ? h['x-requested-with'].trim() : '';
  if (xrw) sawProof = true;

  if (requireProof && !sawProof) return { ok: false, reason: 'missing_csrf_proof' };
  return { ok: true };
}

function scopeAllows(sessionScope, requiredScopes) {
  if (!SESSION_SCOPES.has(sessionScope)) return false;
  const allowed = Array.isArray(requiredScopes) ? requiredScopes : [requiredScopes];
  if (allowed.includes(sessionScope)) return true;
  // Preserve existing semantics: TRANSLATE_ACCESS_TOKEN also authorizes provision endpoints.
  if (sessionScope === 'translate' && allowed.includes('provision')) return true;
  return false;
}

module.exports = {
  SESSION_COOKIE_NAME,
  SESSION_SCOPES,
  constantTimeTokenMatch,
  getSessionSecret,
  getSessionTtlSeconds,
  isProductionEnv,
  isSecureRequest,
  parseCookies,
  getSessionCookieValue,
  hasSessionCookie,
  createSessionToken,
  verifySessionToken,
  verifySessionRequest,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  normalizeOrigin,
  checkCsrf,
  scopeAllows
};
