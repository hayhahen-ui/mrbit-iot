'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const WebSocket = require('ws');
const { once } = require('node:events');
const { setImmediate: flush } = require('node:timers/promises');
const { createServer } = require('../server/gateway');
const { createSessionToken, SESSION_COOKIE_NAME } = require('../server/auth-session');

const TEST_SECRET = 's'.repeat(40);
const TRANSLATE_TOK = 'tok-translate-fixture-12345';
const PROVISION_TOK = 'tok-provision-fixture-67890';
const DEVICE_ID = 'esp32-auth-test';
const DEVICE_TOK = 'tok-device-fixture-abcde';
const JOURNAL_TOK = 'tok-journal-fixture-fghij';

function baseEnv(extra = {}) {
  return {
    NODE_ENV: 'test',
    AUTH_SESSION_SECRET: TEST_SECRET,
    TRANSLATE_ACCESS_TOKEN: TRANSLATE_TOK,
    PROVISION_ACCESS_TOKEN: PROVISION_TOK,
    JOURNAL_ACCESS_TOKEN: JOURNAL_TOK,
    DEVICE_TOKENS: `${DEVICE_ID}:${DEVICE_TOK}`,
    TRANSLATE_PROVIDER: 'none',
    ASR_PROVIDER: 'none',
    TTS_PROVIDER: 'none',
    WIFI_SSID: 'LAB_24G',
    WIFI_PASSWORD: 'lab-password-1234',
    ...extra
  };
}

async function startGateway(t, envOverrides = {}, serverOpts = {}) {
  let clock = serverOpts.clockStart ?? Date.now();
  const env = baseEnv(envOverrides);
  const server = createServer({
    env,
    now: () => clock,
    asr: () => 'xin chào',
    ...serverOpts
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise(resolve => server.close(resolve)));

  function req(method, reqPath, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
      const h = { ...headers };
      if (payload !== null && h['Content-Type'] === undefined) h['Content-Type'] = 'application/json';
      if (payload !== null && h['Content-Length'] === undefined) h['Content-Length'] = String(Buffer.byteLength(payload));
      const r = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* non-json */ }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      });
      r.on('error', reject);
      if (payload !== null) r.write(payload);
      r.end();
    });
  }

  function wsUpgrade(headers = {}) {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const r = http.request({
        host: '127.0.0.1',
        port,
        path: '/ws/audio',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': key,
          ...headers
        }
      });
      r.on('upgrade', (res, socket, head) => {
        socket.destroy();
        resolve({ status: res.statusCode, headers: res.headers, upgraded: true, headLen: head.length });
      });
      r.on('response', res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, upgraded: false, text: Buffer.concat(chunks).toString('utf8') });
        });
      });
      r.on('error', reject);
      r.end();
    });
  }

  return {
    port,
    env,
    req,
    wsUpgrade,
    advanceMs: ms => { clock += ms; },
    getNow: () => clock
  };
}

function cookiePair(setCookieHeader) {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  assert.ok(raw, 'expected Set-Cookie header');
  return raw.split(';')[0];
}

test('login sets HttpOnly, SameSite=Strict, Path=/, 24h Max-Age, and Secure in production/HTTPS', async t => {
  const prod = await startGateway(t, {
    NODE_ENV: 'production',
    TRUST_PROXY_HOPS: '1',
    AUTH_SESSION_TTL_SECONDS: '99999' // clamped to 86400
  });
  const loginRes = await prod.req('POST', '/api/auth/login', {
    headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.10' },
    body: { token: TRANSLATE_TOK }
  });
  assert.equal(loginRes.status, 200);
  const setCookie = String(loginRes.headers['set-cookie'][0]);
  assert.match(setCookie, new RegExp(`^${SESSION_COOKIE_NAME}=`));
  assert.match(setCookie, /;\s*HttpOnly\b/i);
  assert.match(setCookie, /;\s*SameSite=Strict\b/i);
  assert.match(setCookie, /;\s*Path=\//i);
  assert.match(setCookie, /;\s*Max-Age=86400\b/i);
  assert.match(setCookie, /;\s*Secure\b/i);
  assert.equal(loginRes.json.authenticated, true);
  assert.equal(loginRes.json.scope, 'translate');
  assert.equal(loginRes.json.expiresInSeconds, 86400);
  assert.doesNotMatch(setCookie, /;\s*(Domain|Expires)=/i);
  assert.ok(loginRes.json.expiresAt);
  assert.equal(loginRes.text.includes(TRANSLATE_TOK), false);
  assert.equal(loginRes.text.includes(TEST_SECRET), false);
  assert.equal(setCookie.includes(TRANSLATE_TOK), false);
  assert.equal(setCookie.includes(TEST_SECRET), false);

  // Default TTL is 86400s (24 h) and HTTPS behind single proxy hop sets Secure even outside NODE_ENV=production.
  const proxy = await startGateway(t, { TRUST_PROXY_HOPS: '1' });
  const r2 = await proxy.req('POST', '/api/auth/login', {
    headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.11' },
    body: { token: `Bearer ${PROVISION_TOK}`, scope: 'provision' }
  });
  assert.equal(r2.status, 200);
  const sc2 = String(r2.headers['set-cookie'][0]);
  assert.match(sc2, /;\s*Max-Age=86400\b/i);
  assert.match(sc2, /;\s*Secure\b/i);
  assert.equal(r2.json.scope, 'provision');
});

test('wrong token and wrong scope fail with identical 401 auth_failed and no cookie', async t => {
  const gw = await startGateway(t);
  const wrong = await gw.req('POST', '/api/auth/login', { body: { token: 'wrong-token-123' } });
  const wrongScope = await gw.req('POST', '/api/auth/login', { body: { token: PROVISION_TOK, scope: 'translate' } });
  const badDev = await gw.req('POST', '/api/auth/login', { body: { token: 'bad', scope: 'device', deviceId: DEVICE_ID } });
  const unknownDev = await gw.req('POST', '/api/auth/login', { body: { token: DEVICE_TOK, scope: 'device', deviceId: 'other-id' } });
  for (const res of [wrong, wrongScope, badDev, unknownDev]) {
    assert.equal(res.status, 401);
    assert.equal(res.headers['set-cookie'], undefined);
    assert.deepEqual(res.json, wrong.json);
    assert.equal(res.json.code, 'auth_failed');
  }
});

test('tampered, expired, and wrong-scope cookies are rejected; logout clears cookie; session-status never leaks secrets', async t => {
  const gw = await startGateway(t, { AUTH_SESSION_TTL_SECONDS: '120' });
  const login = await gw.req('POST', '/api/auth/login', { body: { token: TRANSLATE_TOK } });
  assert.equal(login.status, 200);
  const validPair = cookiePair(login.headers['set-cookie']);

  // Tampered signature
  const tamperedSig = validPair.slice(0, -1) + (validPair.endsWith('a') ? 'b' : 'a');
  const rTamper = await gw.req('POST', '/translate', {
    headers: { Cookie: tamperedSig, 'X-Requested-With': 'mrbit-web' },
    body: { text: 'xin chào', source: 'vi', target: 'en' }
  });
  assert.equal(rTamper.status, 401);
  assert.equal(rTamper.json.code, 'auth_required');

  // Tampered payload
  const val = validPair.split('=')[1];
  const [, sig] = val.split('.');
  const fakePayload = Buffer.from(JSON.stringify({ v: 1, sid: 'a'.repeat(22), scope: 'translate', sub: null, iat: Math.floor(gw.getNow() / 1000), exp: Math.floor(gw.getNow() / 1000) + 120 })).toString('base64url');
  const rFake = await gw.req('POST', '/translate', {
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${fakePayload}.${sig}`, 'X-Requested-With': 'mrbit-web' },
    body: { text: 'xin chào', source: 'vi', target: 'en' }
  });
  assert.equal(rFake.status, 401);

  // Tampered cookie does not claim expired=true
  const sTamper = await gw.req('GET', '/api/auth/session', { headers: { Cookie: tamperedSig } });
  assert.equal(sTamper.status, 200);
  assert.equal(sTamper.json.authenticated, false);
  assert.equal(sTamper.json.expired, false);

  // Valid session status returns metadata only (no token/secret)
  const sOk = await gw.req('GET', '/api/auth/session', { headers: { Cookie: validPair } });
  assert.equal(sOk.status, 200);
  assert.equal(sOk.json.authenticated, true);
  assert.equal(sOk.json.scope, 'translate');
  assert.ok(sOk.json.expiresAt);
  assert.equal(sOk.text.includes(TRANSLATE_TOK), false);
  assert.equal(sOk.text.includes(TEST_SECRET), false);

  // Wrong scope: provision cookie cannot call /translate
  const provLogin = await gw.req('POST', '/api/auth/login', { body: { token: PROVISION_TOK, scope: 'provision' } });
  const provPair = cookiePair(provLogin.headers['set-cookie']);
  const rWrongScope = await gw.req('POST', '/translate', {
    headers: { Cookie: provPair, 'X-Requested-With': 'mrbit-web' },
    body: { text: 'xin chào', source: 'vi', target: 'en' }
  });
  assert.equal(rWrongScope.status, 403);
  assert.equal(rWrongScope.json.code, 'insufficient_scope');

  // Expired cookie rejected with session_expired and status reports expired=true
  gw.advanceMs(121 * 1000);
  const rExpired = await gw.req('POST', '/translate', {
    headers: { Cookie: validPair, 'X-Requested-With': 'mrbit-web' },
    body: { text: 'xin chào', source: 'vi', target: 'en' }
  });
  assert.equal(rExpired.status, 401);
  assert.equal(rExpired.json.code, 'session_expired');

  const sExpired = await gw.req('GET', '/api/auth/session', { headers: { Cookie: validPair } });
  assert.equal(sExpired.status, 200);
  assert.equal(sExpired.json.authenticated, false);
  assert.equal(sExpired.json.expired, true);

  // Logout clears cookie
  const logout = await gw.req('POST', '/api/auth/logout', {
    headers: { Cookie: validPair, 'X-Requested-With': 'mrbit-web' }
  });
  assert.equal(logout.status, 200);
  assert.equal(logout.json.authenticated, false);
  assert.match(String(logout.headers['set-cookie'][0]), new RegExp(`^${SESSION_COOKIE_NAME}=;.*Max-Age=0`, 'i'));
});

test('cookie auth works for translate, conversation, provision, and WS upgrade; Bearer header auth stays compatible', async t => {
  const gw = await startGateway(t, {
    TRUST_PROXY_HOPS: '1',
    WS_TRUST_TLS_PROXY: '1',
    WS_ALLOWED_ORIGIN: 'https://mrbit.example'
  });

  // 1. Translate cookie works on /translate, /api/conversation/turn, and /api/provision/claim
  const trLogin = await gw.req('POST', '/api/auth/login', {
    headers: { Origin: 'https://mrbit.example', 'X-Forwarded-Proto': 'https' },
    body: { token: TRANSLATE_TOK }
  });
  const trCookie = cookiePair(trLogin.headers['set-cookie']);
  gw.advanceMs(23 * 60 * 60 * 1000);
  const status = await gw.req('GET', '/api/auth/session', { headers: { Cookie: trCookie } });
  assert.equal(status.json.expiresInSeconds, 3600);
  assert.equal(status.json.expiresAt, trLogin.json.expiresAt);
  assert.equal(status.headers['set-cookie'], undefined);

  const tr = await gw.req('POST', '/translate', {
    headers: { Cookie: trCookie, Origin: 'https://mrbit.example', 'X-Forwarded-Proto': 'https' },
    body: { text: 'xin chào', source: 'vi', target: 'ko' }
  });
  assert.equal(tr.status, 200);
  assert.equal(tr.json.translatedText, '안녕하세요');

  const conv = await gw.req('POST', '/api/conversation/turn', {
    headers: { Cookie: trCookie, Origin: 'https://mrbit.example', 'X-Forwarded-Proto': 'https' },
    body: { text: 'xin chào', partnerLang: 'ko' }
  });
  assert.equal(conv.status, 200);
  assert.equal(conv.json.translatedText, '안녕하세요');

  const claim = await gw.req('POST', '/api/provision/claim', {
    headers: { Cookie: trCookie, Origin: 'https://mrbit.example', 'X-Forwarded-Proto': 'https' },
    body: { deviceClass: 'iot', iot: { model: 'ES3C28P' } }
  });
  assert.equal(claim.status, 201);
  assert.ok(claim.json.claimCode);

  const prof = await gw.req('POST', '/api/provision/profile', {
    headers: { Cookie: trCookie, Origin: 'https://mrbit.example', 'X-Forwarded-Proto': 'https', 'X-Claim-Token': claim.json.claimCode },
    body: { claim: claim.json.claimCode }
  });
  assert.equal(prof.status, 200);
  assert.equal(prof.json.wifi.ssid, 'LAB_24G');

  // 2. Bearer header auth still works on /translate and /ws/audio
  const bearerTr = await gw.req('POST', '/translate', {
    headers: { Authorization: `Bearer ${TRANSLATE_TOK}`, 'X-Forwarded-Proto': 'https' },
    body: { text: 'xin chào', source: 'vi', target: 'en' }
  });
  assert.equal(bearerTr.status, 200);

  // Wrong Bearer does NOT fall back to ambient valid cookie
  const badBearer = await gw.req('POST', '/translate', {
    headers: { Authorization: 'Bearer wrong-tok', Cookie: trCookie, Origin: 'https://mrbit.example', 'X-Forwarded-Proto': 'https' },
    body: { text: 'xin chào', source: 'vi', target: 'en' }
  });
  assert.equal(badBearer.status, 401);

  const wsBearer = await gw.wsUpgrade({
    'X-Forwarded-Proto': 'https',
    'Device-Id': DEVICE_ID,
    Authorization: `Bearer ${DEVICE_TOK}`
  });
  assert.equal(wsBearer.status, 101);
  assert.equal(wsBearer.upgraded, true);

  // 3. Device session cookie works on /ws/audio upgrade without Authorization header
  const devLogin = await gw.req('POST', '/api/auth/login', {
    headers: { Origin: 'https://mrbit.example', 'X-Forwarded-Proto': 'https' },
    body: { token: DEVICE_TOK, scope: 'device', deviceId: DEVICE_ID }
  });
  assert.equal(devLogin.status, 200);
  const devCookie = cookiePair(devLogin.headers['set-cookie']);

  const wsCookie = await gw.wsUpgrade({
    'X-Forwarded-Proto': 'https',
    Origin: 'https://mrbit.example',
    Cookie: devCookie
  });
  assert.equal(wsCookie.status, 101);
  assert.equal(wsCookie.upgraded, true);

  // Cross-origin cookie WS upgrade is denied
  const wsEvil = await gw.wsUpgrade({
    'X-Forwarded-Proto': 'https',
    Origin: 'https://evil.example',
    Cookie: devCookie
  });
  assert.equal(wsEvil.status, 403);
  assert.equal(wsEvil.upgraded, false);

  // Device cookie cannot call /translate
  const devOnTr = await gw.req('POST', '/translate', {
    headers: { Cookie: devCookie, Origin: 'https://mrbit.example', 'X-Forwarded-Proto': 'https' },
    body: { text: 'xin chào', source: 'vi', target: 'en' }
  });
  assert.equal(devOnTr.status, 403);
  assert.equal(devOnTr.json.code, 'insufficient_scope');

  gw.advanceMs(3600000);
  for (const route of ['/translate', '/api/provision/claim', '/api/provision/profile']) {
    const expired = await gw.req('POST', route, {
      headers: { Cookie: trCookie, 'X-Requested-With': 'mrbit-web' }, body: {}
    });
    assert.equal(expired.status, 401, route);
    assert.equal(expired.json.code, 'session_expired');
  }
});

test('flash login via translate credential keeps provision-only scope on refresh', async t => {
  const gw = await startGateway(t, { PROVISION_ACCESS_TOKEN: '' });
  const result = await gw.req('POST', '/api/auth/login', {
    body: { token: TRANSLATE_TOK, scope: 'provision' }
  });
  const headers = { Cookie: cookiePair(result.headers['set-cookie']), 'X-Requested-With': 'mrbit-web' };
  const status = await gw.req('GET', '/api/auth/session', { headers });
  assert.equal(status.json.scope, 'provision');
  assert.equal(status.json.expiresInSeconds, 86400);
  const claim = await gw.req('POST', '/api/provision/claim', { headers, body: { deviceClass: 'iot' } });
  assert.equal(claim.status, 201);
  assert.equal((await gw.req('POST', '/translate', { headers, body: {} })).status, 403);
});

test('session credential fingerprint is keyed, per SID, and rejects missing, wrong or edited values', async t => {
  const gw = await startGateway(t);
  const login = await gw.req('POST', '/api/auth/login', { body: { token: TRANSLATE_TOK } });
  const cookie = cookiePair(login.headers['set-cookie']);
  const [encoded, sig] = cookie.slice(SESSION_COOKIE_NAME.length + 1).split('.');
  const clear = Buffer.from(encoded, 'base64url').toString('utf8');
  const payload = JSON.parse(clear);
  const signedFingerprint = crypto.createHmac('sha256', TEST_SECRET)
    .update('mrbit-session-token-v1.' + payload.sid + '.' + TRANSLATE_TOK)
    .digest('base64url');
  assert.equal(payload.tfp === signedFingerprint, true);
  assert.equal(clear.includes(TRANSLATE_TOK) || clear.includes(TEST_SECRET), false);
  assert.equal(login.text.includes('tfp'), false);
  const other = createSessionToken({ scope: 'translate', credential: TRANSLATE_TOK, env: gw.env });
  assert.equal(payload.tfp === other.payload.tfp, false);

  const edited = { ...payload, tfp: Buffer.alloc(32, 9).toString('base64url') };
  const legacy = { ...payload };
  delete legacy.tfp;
  function fixtureCookie(fields, signature) {
    const data = Buffer.from(JSON.stringify(fields)).toString('base64url');
    const mac = signature ?? crypto.createHmac('sha256', TEST_SECRET).update('mrbit-session-v1.' + data).digest('base64url');
    return SESSION_COOKIE_NAME + '=' + data + '.' + mac;
  }

  for (const [label, Cookie] of [
    ['valid', cookie],
    ['edited without re-signing', fixtureCookie(edited, sig)],
    ['signed but wrong fingerprint', fixtureCookie(edited)],
    ['signed legacy cookie', fixtureCookie(legacy)]
  ]) {
    const headers = { Cookie, 'X-Requested-With': 'mrbit-web' };
    const status = await gw.req('GET', '/api/auth/session', { headers });
    assert.equal(status.json.authenticated, label === 'valid', label);
    assert.equal(status.text.includes('tfp'), false);
    const translate = await gw.req('POST', '/translate', {
      headers, body: { text: 'xin chào', source: 'vi', target: 'ko' }
    });
    assert.equal(translate.status, label === 'valid' ? 200 : 401, label);
  }
});

test('rotating a token invalidates only its sessions, and rotating the signing secret invalidates all old cookies', async t => {
  const options = { WS_ALLOW_LOOPBACK: '1' };
  const gw = await startGateway(t, options);
  const clock = { clockStart: gw.getNow() };
  const signIn = async (gateway, body) => {
    const login = await gateway.req('POST', '/api/auth/login', { body });
    assert.equal(login.status, 200);
    return { Cookie: cookiePair(login.headers['set-cookie']), 'X-Requested-With': 'mrbit-web' };
  };
  const translate = await signIn(gw, { token: TRANSLATE_TOK, scope: 'translate' });
  const delegatedProvision = await signIn(gw, { token: TRANSLATE_TOK, scope: 'provision' });
  const directProvision = await signIn(gw, { token: PROVISION_TOK, scope: 'provision' });
  const device = await signIn(gw, { token: DEVICE_TOK, scope: 'device', deviceId: DEVICE_ID });
  const rotatedTranslate = await startGateway(t, { ...options, TRANSLATE_ACCESS_TOKEN: 'rotated-translate-fixture' }, clock);
  const rotatedProvision = await startGateway(t, { ...options, PROVISION_ACCESS_TOKEN: 'rotated-provision-fixture' }, clock);
  const newDeviceToken = 'rotated-device-fixture';
  const rotatedDevice = await startGateway(t, { ...options, DEVICE_TOKENS: DEVICE_ID + ':' + newDeviceToken }, clock);
  const rotatedSecret = await startGateway(t, { ...options, AUTH_SESSION_SECRET: 'r'.repeat(40) }, clock);
  const status = async (gateway, headers) => (await gateway.req('GET', '/api/auth/session', { headers })).json.authenticated;
  const assertClaim = async (gateway, headers, code) => {
    const result = await gateway.req('POST', '/api/provision/claim', { headers, body: { deviceClass: 'iot' } });
    assert.equal(result.status, code);
  };
  const assertDevice = async (gateway, headers, valid) => {
    assert.equal(await status(gateway, headers), valid);
    assert.equal((await gateway.req('GET', '/journal', { headers })).status, valid ? 200 : 401);
    assert.equal((await gateway.wsUpgrade(headers)).status, valid ? 101 : 401);
  };

  assert.equal(await status(rotatedTranslate, translate), false);
  assert.equal((await rotatedTranslate.req('POST', '/translate', { headers: translate, body: {} })).status, 401);
  await assertClaim(rotatedTranslate, delegatedProvision, 401);
  await assertClaim(rotatedTranslate, directProvision, 201);
  await assertClaim(rotatedProvision, directProvision, 401);
  await assertClaim(rotatedProvision, delegatedProvision, 201);
  await assertDevice(gw, device, true);
  await assertDevice(rotatedDevice, device, false);
  await assertDevice(rotatedDevice, await signIn(rotatedDevice, {
    token: newDeviceToken, scope: 'device', deviceId: DEVICE_ID
  }), true);

  for (const headers of [translate, delegatedProvision, directProvision]) {
    assert.equal(await status(rotatedSecret, headers), false);
  }
  await assertClaim(rotatedSecret, directProvision, 401);
  await assertDevice(rotatedSecret, device, false);
  assert.equal(await status(rotatedSecret, await signIn(rotatedSecret, { token: TRANSLATE_TOK })), true);
});

test('device journal and live WS enforce absolute expiry, re-login rotation and logout', { timeout: 5000 }, async t => {
  const gw = await startGateway(t, { WS_ALLOW_LOOPBACK: '1' });
  const login = async (headers = {}) => {
    const result = await gw.req('POST', '/api/auth/login', {
      headers, body: { token: DEVICE_TOK, scope: 'device', deviceId: DEVICE_ID }
    });
    assert.equal(result.status, 200);
    return { Cookie: cookiePair(result.headers['set-cookie']) };
  };
  const connect = async headers => {
    const ws = new WebSocket('ws://127.0.0.1:' + gw.port + '/ws/audio', { headers });
    await once(ws, 'open');
    return ws;
  };
  const rejected = async headers => {
    assert.equal((await gw.req('GET', '/journal', { headers })).status, 401);
    assert.equal((await gw.wsUpgrade(headers)).status, 401);
  };
  const first = await login();
  gw.advanceMs(86399000);
  assert.equal((await gw.req('GET', '/journal', { headers: first })).status, 200);
  const ws = await connect(first);
  const closed = once(ws, 'close');
  gw.advanceMs(1000);
  ws.send('{}');
  assert.equal((await closed)[0], 4401);
  await rejected(first);

  const second = await login(first);
  const rotated = once(await connect(second), 'close');
  const third = await login(second);
  assert.equal((await rotated)[0], 4401);
  await rejected(second);
  const ended = once(await connect(third), 'close');
  assert.equal((await gw.req('POST', '/api/auth/logout', { headers: third })).status, 200);
  assert.equal((await ended)[0], 4401);
  await rejected(third);
});

test('an idle cookie WS closes at the original short session deadline', { timeout: 5000 }, async t => {
  const gw = await startGateway(t, { WS_ALLOW_LOOPBACK: '1' }, { clockStart: 1700000000000 });
  const old = createSessionToken({
    scope: 'device', sub: DEVICE_ID, credential: DEVICE_TOK, nowMs: gw.getNow() - 1199000,
    env: { ...gw.env, AUTH_SESSION_TTL_SECONDS: '1200' }
  });
  const headers = { Cookie: SESSION_COOKIE_NAME + '=' + old.token };
  const ws = new WebSocket('ws://127.0.0.1:' + gw.port + '/ws/audio', { headers });
  await once(ws, 'open');
  gw.advanceMs(1000);
  assert.equal((await once(ws, 'close'))[0], 4401);
});

test('CSRF blocks cross-origin cookie POSTs, missing CSRF proof, cross-site login/logout, and cross-origin cookie journal POST', async t => {
  const gw = await startGateway(t);
  const trLogin = await gw.req('POST', '/api/auth/login', { body: { token: TRANSLATE_TOK } });
  const trCookie = cookiePair(trLogin.headers['set-cookie']);
  const devLogin = await gw.req('POST', '/api/auth/login', { body: { token: DEVICE_TOK, scope: 'device', deviceId: DEVICE_ID } });
  const devCookie = cookiePair(devLogin.headers['set-cookie']);

  // Cross-origin Origin blocked even when X-Requested-With is set
  const evilOrigin = await gw.req('POST', '/translate', {
    headers: { Cookie: trCookie, Origin: 'https://evil.example', 'X-Requested-With': 'mrbit-web' },
    body: { text: 'xin chào', source: 'vi', target: 'en' }
  });
  assert.equal(evilOrigin.status, 403);
  assert.equal(evilOrigin.json.code, 'csrf_denied');

  // Missing Origin/Referer/Sec-Fetch-Site/X-Requested-With on cookie-authenticated POST is blocked
  const noProof = await gw.req('POST', '/translate', {
    headers: { Cookie: trCookie },
    body: { text: 'xin chào', source: 'vi', target: 'en' }
  });
  assert.equal(noProof.status, 403);
  assert.equal(noProof.json.code, 'csrf_denied');

  // Cross-site login and logout blocked
  const evilLogin = await gw.req('POST', '/api/auth/login', {
    headers: { Origin: 'https://evil.example' },
    body: { token: TRANSLATE_TOK }
  });
  assert.equal(evilLogin.status, 403);
  assert.equal(evilLogin.json.code, 'csrf_denied');

  const evilLogout = await gw.req('POST', '/api/auth/logout', {
    headers: { Cookie: trCookie, 'Sec-Fetch-Site': 'cross-site' }
  });
  assert.equal(evilLogout.status, 403);
  assert.equal(evilLogout.json.code, 'csrf_denied');

  // Cross-origin journal POST blocked with device cookie
  const evilJournal = await gw.req('POST', '/journal', {
    headers: { Cookie: devCookie, Origin: 'https://evil.example' },
    body: { text: 'mua XAUUSD' }
  });
  assert.equal(evilJournal.status, 403);
  assert.equal(evilJournal.json.code, 'csrf_denied');
});

test('login rate limit returns 429 with Retry-After after limit and respects TRUST_PROXY_HOPS=1', async t => {
  const gw = await startGateway(t, {
    TRUST_PROXY_HOPS: '1',
    AUTH_LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
    AUTH_LOGIN_RATE_LIMIT_MAX: '3',
    AUTH_LOGIN_RATE_LIMIT_GLOBAL_MAX: '20'
  });
  const ipA = { 'X-Forwarded-For': '198.51.100.10' };
  const ipB = { 'X-Forwarded-For': '198.51.100.20' };

  for (let i = 0; i < 3; i++) {
    const r = await gw.req('POST', '/api/auth/login', { headers: ipA, body: { token: `bad-${i}` } });
    assert.equal(r.status, 401);
  }
  const limited = await gw.req('POST', '/api/auth/login', { headers: ipA, body: { token: TRANSLATE_TOK } });
  assert.equal(limited.status, 429);
  assert.equal(limited.json.code, 'rate_limited');
  assert.ok(Number(limited.headers['retry-after']) >= 1);

  // Different IP is unaffected
  const otherIp = await gw.req('POST', '/api/auth/login', { headers: ipB, body: { token: TRANSLATE_TOK } });
  assert.equal(otherIp.status, 200);
});

test('missing or short AUTH_SESSION_SECRET fails closed for session login while /healthz stays 200', async t => {
  for (const badSecret of ['', 'too-short-secret', 'CHANGE_ME']) {
    const gw = await startGateway(t, {
      NODE_ENV: 'production',
      AUTH_SESSION_SECRET: badSecret
    });
    const health = await gw.req('GET', '/healthz');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.authSessionConfigured, false);

    const login = await gw.req('POST', '/api/auth/login', {
      headers: { 'X-Forwarded-Proto': 'https' },
      body: { token: TRANSLATE_TOK }
    });
    assert.equal(login.status, 503);
    assert.equal(login.json.code, 'session_not_configured');
    assert.equal(login.headers['set-cookie'], undefined);
  }
});

test('web/index.html login clears token from DOM, works via cookie only, never uses web storage, and prompts on expiry', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  assert.match(html, /id="provision-token"\s+type="password"\s+autocomplete="off"/);
  assert.equal(html.includes('localStorage.'), false);
  assert.equal(html.includes('sessionStorage.'), false);
  assert.equal(html.includes('document.cookie'), false);

  const flashHtml = fs.readFileSync(path.join(__dirname, '..', 'web', 'flash.html'), 'utf8');
  assert.match(flashHtml, /id="prov-claim-token"\s+type="password"\s+autocomplete="off"/);
  assert.equal(flashHtml.includes('localStorage.'), false);
  assert.equal(flashHtml.includes('sessionStorage.'), false);
  assert.equal(flashHtml.includes('document.cookie'), false);

  const script = new vm.Script(fs.readFileSync(path.join(__dirname, '../web/session-warning.js'), 'utf8') + '\n' + html.match(/<script>([\s\S]+?)<\/script>/)[1], { filename: 'web/index.html' });
  class Element {
    constructor() { this.value = ''; this.children = []; this.style = {}; this.hidden = false; this.classList = { add() {}, remove() {}, toggle() {} }; }
    set textContent(s) { this.text = s; this.children = []; }
    get textContent() { return this.text || ''; }
    setAttribute(name, value) { this[name] = value; }
    appendChild(child) { this.children.push(child); }
    addEventListener(type, fn) { this['on' + type] = fn; }
    click() { if (this.onclick) this.onclick(); }
  }
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const el = id => elements.get(id);
  el('source-lang').value = 'vi';
  el('target-lang').value = 'en';
  el('partner-lang').value = 'en';

  const calls = [];
  const timers = [];
  let unauthorized = false;
  let elapsed = 0;
  let expiresInSeconds = 1801;
  const expiresAt = new Date(0).toISOString(); // Deliberate wall clock skew
  const context = {
    performance: { now: () => elapsed },
    AbortController,
    document: { getElementById: el, createElement: () => new Element(), addEventListener() {} },
    navigator: { language: 'vi', userAgent: 'test' },
    setTimeout(fn, ms) { timers.push({ fn, ms }); return fn; },
    clearTimeout() {},
    addEventListener() {},
    async fetch(url, options = {}) {
      calls.push({ url, options });
      if (url === '/api/auth/session') return { ok: true, status: 200, json: async () => ({ authenticated: false, sessionConfigured: true }) };
      if (url === '/api/auth/login') return { ok: true, status: 200, json: async () => ({ authenticated: true, scope: 'translate', expiresAt, expiresInSeconds }) };
      if (url === '/api/auth/logout') return { ok: true, status: 200, json: async () => ({ authenticated: false }) };
      if (url === '/api/device/detect') return { ok: true, status: 200, json: async () => ({}) };
      if (url === '/translate' && unauthorized) {
        return { ok: false, status: 401, json: async () => ({ code: 'auth_required' }) };
      }
      if (url === '/translate') return { ok: true, status: 200, json: async () => ({ translatedText: 'hello', source: 'vi', target: 'en', provider: 'dictionary', matched: true }) };
      throw new Error('unexpected ' + url);
    }
  };
  context.window = context;
  script.runInNewContext(context);
  await flush();

  el('provision-token').value = TRANSLATE_TOK;
  el('btn-auth-login').click();
  await flush();

  assert.equal(el('provision-token').value, '', 'token must be wiped from DOM after login');
  assert.equal(el('btn-auth-logout').hidden, false);
  assert.match(el('auth-session-status').textContent, /Đã đăng nhập phiên/);

  // Translate works via cookie only (credentials: same-origin, NO Authorization header)
  el('manual-text').value = 'xin chào';
  el('btn-manual').click();
  await flush();
  const trCall = calls.find(c => c.url === '/translate');
  assert.ok(trCall);
  assert.equal(trCall.options.credentials, 'same-origin');
  assert.equal(trCall.options.headers.Authorization, undefined);
  assert.equal(trCall.options.headers['X-Requested-With'], 'mrbit-web');

  const banner = el('session-warning');
  assert.equal(banner.hidden, true);
  elapsed = 1000;
  timers.find(item => item.ms === 1000).fn();
  assert.equal(banner.hidden, false);
  assert.match(el('session-countdown').textContent, /30 phút/);
  elapsed += 60000;
  timers.at(-1).fn();
  assert.match(el('session-countdown').textContent, /29 phút/);
  elapsed = 1801000;
  timers.at(-1).fn();
  await flush();
  assert.match(el('session-countdown').textContent, /hết hạn/);
  assert.equal(el('btn-auth-logout').hidden, true);
  assert.match(el('auth-session-status').textContent, /hết hạn/);
  expiresInSeconds = 86400;
  el('provision-token').value = TRANSLATE_TOK;
  el('btn-auth-login').click();
  await flush();
  assert.equal(banner.hidden, true);
  assert.equal(el('btn-auth-logout').hidden, false);
  assert.equal(el('manual-text').value, 'xin chào');
  assert.equal(el('provision-token').value, '');

  // A browser can drop an expired cookie and receive a generic 401.
  unauthorized = true;
  el('btn-manual').click();
  await flush();
  assert.equal(banner.hidden, false);
  assert.match(el('session-countdown').textContent, /hết hạn/);
  assert.equal(el('manual-text').value, 'xin chào');
});

test('blocked or missing BroadcastChannel leaves login, logout, expiry and visibility refresh working', async t => {
  const script = new vm.Script(fs.readFileSync(path.join(__dirname, '../web/session-warning.js'), 'utf8'));
  for (const failure of ['missing', 'constructor', 'handler', 'post', 'close']) {
    await t.test(failure, async () => {
      let elapsed = 0;
      let timer;
      let refreshes = 0;
      let changes;
      let visibilityChange;
      let posts = 0;
      let closes = 0;
      const banner = {};
      const countdown = {};
      const active = { authenticated: true, expiresInSeconds: 60 };
      const anonymous = { authenticated: false };
      let serverState = anonymous;
      const context = {
        document: {
          getElementById: id => id === 'session-warning' ? banner : countdown,
          addEventListener(event, listener) { if (event === 'visibilitychange') visibilityChange = listener; }
        },
        performance: { now: () => elapsed },
        addEventListener() {},
        setTimeout(fn) { timer = fn; },
        clearTimeout() { timer = undefined; },
        async fetch() {
          refreshes++;
          return { ok: true, json: async () => ({ ...serverState }) };
        }
      };
      if (failure !== 'missing') {
        context.BroadcastChannel = class {
          constructor() {
            if (failure === 'constructor') throw new Error('blocked');
          }
          set onmessage(handler) {
            if (failure === 'handler') throw new Error('blocked');
          }
          postMessage() {
            posts++;
            throw new Error('blocked');
          }
          close() {
            closes++;
            if (failure === 'close') throw new Error('blocked');
          }
        };
      }
      context.window = context;
      script.runInNewContext(context);
      const watcher = context.watchSession(info => { changes = info; });
      await flush();
      assert.equal(changes.authenticated, false);

      watcher.changed(active);
      assert.equal(changes.authenticated, true);
      assert.equal(banner.hidden, false);
      assert.match(countdown.textContent, /60 giây/);
      elapsed += 60000;
      timer();
      await flush();
      assert.equal(changes.expired, true);
      assert.match(countdown.textContent, /hết hạn/);

      serverState = active;
      visibilityChange();
      await flush();
      assert.equal(refreshes, 3);
      assert.equal(changes.authenticated, true);
      watcher.changed(anonymous);
      assert.equal(changes.authenticated, false);
      assert.equal(banner.hidden, true);
      assert.equal(posts, ['post', 'close'].includes(failure) ? 1 : 0);
      assert.equal(closes, ['handler', 'post', 'close'].includes(failure) ? 1 : 0);
    });
  }
});
