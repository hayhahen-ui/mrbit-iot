'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createServer } = require('../server/gateway');
const {
  DEFAULT_CLAIM_TTL_MS,
  xmlEscape,
  wifiQrEscape,
  getWifiConfig,
  buildWifiQrPayload,
  buildWifiArtifacts,
  getSimConfig,
  getEsimConfig,
  buildSimArtifacts,
  buildProvisioningProposal,
  buildProfileBundle,
  hashClaimToken,
  createProvisionService,
  redactBundle
} = require('../server/provision');

const execFileAsync = promisify(execFile);
const CLI = path.join(__dirname, '..', 'tools', 'device-provision.js');
const WEB_INDEX = path.join(__dirname, '..', 'web', 'index.html');

const SECRET_WIFI_PASS = 'S3cret-WiFi;pass,"x"';
const SECRET_SIM_PASS = 'SimPass#2024';
const SECRET_ESIM = 'LPA:1$smdp.example.test$MATCH-1234';
const FULL_ENV = {
  WIFI_SSID: 'MRBIT;Lab,"5G"',
  WIFI_PASSWORD: SECRET_WIFI_PASS,
  WIFI_SECURITY: 'WPA2',
  WIFI_HIDDEN: 'true',
  SIM_CARRIER: 'Viettel',
  SIM_APN: 'v-internet',
  SIM_USERNAME: 'user1',
  SIM_PASSWORD: SECRET_SIM_PASS,
  SIM_AUTH: 'PAP',
  SIM_MCC: '452',
  SIM_MNC: '04',
  ESIM_ACTIVATION_CODE: SECRET_ESIM
};

const BASE_ENV = {
  TRANSLATE_PROVIDER: 'none',
  TRANSLATE_TIMEOUT_MS: '8000',
  TRANSLATE_RATE_LIMIT_MAX: '1000',
  TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '10000',
  TRANSLATE_RATE_LIMIT_WINDOW_MS: '60000',
  PROVISION_CLAIM_RATE_LIMIT_MAX: '1000',
  PROVISION_CLAIM_RATE_LIMIT_GLOBAL_MAX: '10000',
  PROVISION_CLAIM_RATE_LIMIT_WINDOW_MS: '60000'
};

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

async function startGateway(env = {}, options = {}) {
  const server = createServer({
    env: { ...BASE_ENV, ...env },
    fetchImpl: async () => { throw new Error('unexpected fetch call'); },
    webIndexPath: WEB_INDEX,
    now: options.now
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    close: async () => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

function rawRequest(port, { method = 'POST', requestPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (_) { json = null; }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function jsonPost(port, requestPath, payload, extraHeaders = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return rawRequest(port, {
    requestPath,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      ...extraHeaders
    },
    body
  });
}

function assertNoSecrets(text, extra = []) {
  for (const secret of [SECRET_WIFI_PASS, SECRET_SIM_PASS, SECRET_ESIM, ...extra]) {
    assert.equal(text.includes(secret), false, 'không được lộ bí mật: ' + secret.slice(0, 4) + '...');
  }
}

test('wifiQrEscape và xmlEscape escape đúng ký tự đặc biệt', () => {
  assert.equal(wifiQrEscape('a\\b;c,d:e"f'), 'a\\\\b\\;c\\,d\\:e\\"f');
  assert.equal(wifiQrEscape('MRBIT Lab'), 'MRBIT Lab');
  assert.equal(xmlEscape('<a & "b">'), '&lt;a &amp; &quot;b&quot;&gt;');
});

test('getWifiConfig: thiếu env -> not_configured, nopass chỉ cần SSID, security sai -> invalid_config', () => {
  const missing = getWifiConfig({});
  assert.equal(missing.status, 'not_configured');
  assert.equal(missing.configured, false);
  assert.deepEqual(missing.missing, ['WIFI_SSID', 'WIFI_PASSWORD']);

  const open = getWifiConfig({ WIFI_SSID: 'OpenNet', WIFI_SECURITY: 'nopass' });
  assert.equal(open.status, 'ready');
  assert.equal(open.security, 'nopass');
  assert.equal(open.password, '');

  const bad = getWifiConfig({ WIFI_SSID: 'X', WIFI_PASSWORD: 'y', WIFI_SECURITY: 'WEP' });
  assert.equal(bad.status, 'invalid_config');
  assert.equal(bad.error, 'invalid_WIFI_SECURITY');
  assert.deepEqual(bad.invalid, ['WIFI_SECURITY']);
});

test('buildWifiQrPayload sinh đúng chuẩn WIFI:T:...;S:...;P:...;H:...;; cho WPA2/WPA3/nopass và hidden', () => {
  const wpa2 = buildWifiQrPayload({
    ssid: 'MRBIT;Lab,"5G"',
    password: 'S3cret-WiFi;pass,"x"',
    security: 'WPA2',
    hidden: true
  });
  assert.equal(
    wpa2,
    'WIFI:T:WPA;S:MRBIT\\;Lab\\,\\"5G\\";P:S3cret-WiFi\\;pass\\,\\"x\\";H:true;;'
  );

  const wpa3 = buildWifiQrPayload({ ssid: 'Net', password: 'pw', security: 'WPA3', hidden: false });
  assert.equal(wpa3, 'WIFI:T:WPA;S:Net;P:pw;H:false;;');

  const open = buildWifiQrPayload({ ssid: 'Cafe', password: '', security: 'nopass', hidden: false });
  assert.equal(open, 'WIFI:T:nopass;S:Cafe;P:;H:false;;');
});

test('buildWifiArtifacts sinh mobileconfig plist hợp lệ, Windows WLANProfile XML, Android intent và IoT JSON', () => {
  const artifacts = buildWifiArtifacts({
    ssid: 'MRBIT Lab',
    password: SECRET_WIFI_PASS,
    security: 'WPA3',
    hidden: true
  });
  assert.match(artifacts.appleMobileConfig, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(artifacts.appleMobileConfig, /<plist version="1\.0">/);
  assert.match(artifacts.appleMobileConfig, /<\/plist>\s*$/);
  assert.match(artifacts.appleMobileConfig, /com\.apple\.wifi\.managed/);
  assert.match(artifacts.appleMobileConfig, /<key>SSID_STR<\/key><string>MRBIT Lab<\/string>/);
  assert.match(artifacts.appleMobileConfig, /<key>EncryptionType<\/key><string>WPA3<\/string>/);
  assert.match(artifacts.appleMobileConfig, /<key>HIDDEN_NETWORK<\/key><true\/>/);

  assert.match(artifacts.windowsXml, /<WLANProfile xmlns="http:\/\/www\.microsoft\.com\/networking\/WLAN\/profile\/v1">/);
  assert.match(artifacts.windowsXml, /<name>MRBIT Lab<\/name>/);
  assert.match(artifacts.windowsXml, /WPA3SAE/);
  assert.match(artifacts.windowsXml, /<nonBroadcast>true<\/nonBroadcast>/);

  assert.equal(artifacts.android.settingsIntent, 'android.settings.WIFI_SETTINGS');
  assert.equal(artifacts.android.qrPayload, artifacts.qrPayload);
  assert.ok(artifacts.android.steps.length > 0);
  assert.deepEqual(artifacts.iotJson, {
    type: 'wifi',
    ssid: 'MRBIT Lab',
    password: SECRET_WIFI_PASS,
    security: 'WPA3',
    hidden: true
  });
});

test('getSimConfig: thiếu env -> not_configured kèm biến thiếu; auth sai -> invalid_config; đủ -> ready', () => {
  const missing = getSimConfig({});
  assert.equal(missing.status, 'not_configured');
  assert.deepEqual(missing.missing, ['SIM_CARRIER', 'SIM_APN']);
  assert.deepEqual(missing.optionalMissing, ['SIM_USERNAME', 'SIM_PASSWORD', 'SIM_AUTH', 'SIM_MCC', 'SIM_MNC']);

  const bad = getSimConfig({ SIM_CARRIER: 'X', SIM_APN: 'apn', SIM_AUTH: 'WEP' });
  assert.equal(bad.status, 'invalid_config');
  assert.equal(bad.error, 'invalid_SIM_AUTH');

  const ready = getSimConfig({
    SIM_CARRIER: 'Viettel',
    SIM_APN: 'v-internet',
    SIM_USERNAME: 'u',
    SIM_PASSWORD: 'p',
    SIM_AUTH: 'chap',
    SIM_MCC: '452',
    SIM_MNC: '04'
  });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.auth, 'CHAP');
  assert.equal(ready.apn, 'v-internet');
});

test('getEsimConfig: thiếu -> not_configured, sai định dạng -> invalid_config không echo mã, LPA hợp lệ -> ready', () => {
  assert.deepEqual(getEsimConfig({}), {
    status: 'not_configured',
    configured: false,
    missing: ['ESIM_ACTIVATION_CODE']
  });

  const bad = getEsimConfig({ ESIM_ACTIVATION_CODE: 'NOT-LPA-SECRET-XYZ' });
  assert.equal(bad.status, 'invalid_config');
  assert.equal(bad.error, 'invalid_ESIM_ACTIVATION_CODE');
  assert.equal(JSON.stringify(bad).includes('NOT-LPA-SECRET-XYZ'), false);

  const ok = getEsimConfig({ ESIM_ACTIVATION_CODE: SECRET_ESIM });
  assert.equal(ok.status, 'ready');
  assert.equal(ok.qrPayload, SECRET_ESIM);
  assert.equal(ok.activationCode, SECRET_ESIM);
});

test('buildProfileBundle: đủ env trả WiFi/SIM/eSIM + hồ sơ; thiếu env trả not_configured và không bịa dữ liệu', () => {
  const device = { classification: 'phone', os: { name: 'Android', version: '14' } };
  const full = buildProfileBundle(device, FULL_ENV);
  assert.equal(full.platform, 'android');
  assert.equal(full.wifi.status, 'ready');
  assert.equal(full.wifi.ssid, FULL_ENV.WIFI_SSID);
  assert.equal(full.wifi.ssid, FULL_ENV.WIFI_SSID);
  assert.equal(full.wifi.hidden, true);
  assert.match(full.wifi.qrPayload, /^WIFI:T:WPA;S:/);
  assert.match(full.wifi.appleMobileConfig, /com\.apple\.wifi\.managed/);
  assert.match(full.wifi.windowsXml, /WLANProfile/);
  assert.equal(full.sim.status, 'ready');
  assert.equal(full.sim.carrier, 'Viettel');
  assert.equal(full.sim.apn, 'v-internet');
  assert.match(full.sim.profiles.appleMobileConfig, /com\.apple\.cellular/);
  assert.match(full.sim.profiles.appleMobileConfig, /<key>AccessPointName<\/key><string>v-internet<\/string>/);
  assert.match(full.sim.profiles.appleMobileConfig, /<key>AuthenticationType<\/key><string>PAP<\/string>/);
  assert.match(full.sim.profiles.windowsXml, /<apn-profile xmlns="https:\/\/mrbit\.iot\/schemas\/apn-profile\/v1">/);
  assert.equal(full.sim.profiles.androidJson.settingsIntent, 'android.settings.APN_SETTINGS');
  assert.equal(full.sim.profiles.iotJson.type, 'sim_apn');
  assert.equal(full.sim.esim.status, 'ready');
  assert.equal(full.sim.esim.qrPayload, SECRET_ESIM);
  assert.ok(Array.isArray(full.limits) && full.limits.length >= 2);

  const empty = buildProfileBundle(device, {});
  assert.equal(empty.wifi.status, 'not_configured');
  assert.deepEqual(empty.wifi.missing, ['WIFI_SSID', 'WIFI_PASSWORD']);
  assert.equal('ssid' in empty.wifi, false);
  assert.equal('password' in empty.wifi, false);
  assert.equal(empty.sim.status, 'not_configured');
  assert.deepEqual(empty.sim.missing, ['SIM_CARRIER', 'SIM_APN']);
  assert.equal(empty.sim.profiles, null);
  assert.equal(empty.sim.apnConfigured, false);
  assert.equal(empty.sim.esim.status, 'not_configured');
  assert.deepEqual(empty.sim.esim.missing, ['ESIM_ACTIVATION_CODE']);

  const esimOnly = buildProfileBundle(device, { ESIM_ACTIVATION_CODE: SECRET_ESIM });
  assert.equal(esimOnly.sim.status, 'not_configured');
  assert.equal(esimOnly.sim.esim.status, 'ready');
  assert.equal(esimOnly.sim.esim.qrPayload, SECRET_ESIM);
});

test('buildProvisioningProposal chỉ trả trạng thái/định dạng, không chứa bí mật', () => {
  const device = { classification: 'phone', os: { name: 'iOS', version: '17.5' } };
  const proposal = buildProvisioningProposal(device, FULL_ENV);
  assert.equal(proposal.platform, 'ios');
  assert.equal(proposal.wifi.status, 'ready');
  assert.equal(proposal.sim.apn.status, 'ready');
  assert.equal(proposal.sim.esim.status, 'ready');
  assert.ok(proposal.wifi.recommendedFormats.includes('apple-mobileconfig'));
  assert.equal(proposal.claim.ttlSeconds, 600);
  const serialized = JSON.stringify(proposal);
  assertNoSecrets(serialized);
  assert.equal(serialized.includes(FULL_ENV.WIFI_SSID), false);
});

test('buildSimArtifacts: APN Apple/Android/Windows/IoT và trạng thái eSIM', () => {
  const sim = getSimConfig(FULL_ENV);
  const esim = getEsimConfig({});
  const artifacts = buildSimArtifacts(sim, esim);
  assert.match(artifacts.apn.appleMobileConfig, /com\.apple\.cellular/);
  assert.equal(artifacts.apn.androidJson.apn, 'v-internet');
  assert.match(artifacts.apn.windowsXml, /<mcc>452<\/mcc>/);
  assert.equal(artifacts.esim.status, 'not_configured');
  assert.deepEqual(artifacts.esim.missing, ['ESIM_ACTIVATION_CODE']);
});

test('createProvisionService: lưu hash không lưu token gốc, claim một lần, sai/hết hạn/dùng lại', () => {
  let currentNow = 1000000;
  const service = createProvisionService({
    env: { PROVISION_CLAIM_TTL_MS: '600000' },
    now: () => currentNow
  });
  assert.equal(service.ttlMs, DEFAULT_CLAIM_TTL_MS);

  const claim = service.createClaim({ classification: 'iot' });
  assert.ok(claim.claimCode.length >= 40);
  assert.equal(claim.ttlSeconds, 600);
  const hashes = service.getStoredHashes();
  assert.equal(hashes.length, 1);
  assert.equal(hashes[0], hashClaimToken(claim.claimCode));
  assert.equal(hashes[0].includes(claim.claimCode), false);
  assert.equal(hashes[0].length, 64);

  const wrong = service.redeemClaim('not-a-real-claim-code');
  assert.equal(wrong.ok, false);
  assert.equal(wrong.status, 401);
  assert.equal(wrong.code, 'claim_invalid');

  const empty = service.redeemClaim('');
  assert.equal(empty.ok, false);
  assert.equal(empty.status, 401);

  const redeemed = service.redeemClaim(claim.claimCode);
  assert.equal(redeemed.ok, true);
  assert.equal(redeemed.device.classification, 'iot');

  const reused = service.redeemClaim(claim.claimCode);
  assert.equal(reused.ok, false);
  assert.equal(reused.status, 410);
  assert.equal(reused.code, 'claim_used');

  const second = service.createClaim({ classification: 'phone' });
  currentNow += 600001;
  const expired = service.redeemClaim(second.claimCode);
  assert.equal(expired.ok, false);
  assert.equal(expired.status, 410);
  assert.equal(expired.code, 'claim_expired');
});

test('redactBundle che mật khẩu và activation code trong mọi chuỗi', () => {
  const bundle = {
    wifi: { password: SECRET_WIFI_PASS, qrPayload: 'WIFI:T:WPA;S:X;P:' + SECRET_WIFI_PASS + ';H:false;;' },
    sim: { password: SECRET_SIM_PASS, esim: { activationCode: SECRET_ESIM, qrPayload: SECRET_ESIM } }
  };
  const redacted = redactBundle(bundle, [FULL_ENV.WIFI_SSID]);
  const text = JSON.stringify(redacted);
  assertNoSecrets(text);
  assert.equal(text.includes(FULL_ENV.WIFI_SSID), false);
  assert.equal(redacted.wifi.password, '[REDACTED]');
  assert.equal(redacted.sim.esim.qrPayload, '[REDACTED]');
  assert.equal(bundle.wifi.password, SECRET_WIFI_PASS, 'không sửa object gốc');
});

test('API /api/device/detect: 200 không lộ bí mật, no-store, 415 Content-Type, 401 khi bật token, 405 GET', async () => {
  const gateway = await startGateway({ ...FULL_ENV, TRANSLATE_ACCESS_TOKEN: 'tok-detect' });
  try {
    const ok = await jsonPost(
      gateway.port,
      '/api/device/detect',
      { userAgent: ANDROID_UA, signals: { maxTouchPoints: 5 } },
      { Authorization: 'Bearer tok-detect' }
    );
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['cache-control'], 'no-store');
    assert.equal(ok.json.device.classification, 'phone');
    assert.equal(ok.json.device.os.name, 'Android');
    assert.equal(ok.json.provisioning.platform, 'android');
    assert.equal(ok.json.provisioning.wifi.status, 'ready');
    assert.equal(ok.json.claimRequired, true);
    assertNoSecrets(ok.text);
    assert.ok(ok.headers['ratelimit-limit']);

    const noAuth = await jsonPost(gateway.port, '/api/device/detect', {});
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.json.code, 'auth_required');
    assert.equal(noAuth.headers['www-authenticate'], 'Bearer');

    const wrongAuth = await jsonPost(gateway.port, '/api/device/detect', {}, { Authorization: 'Bearer nope' });
    assert.equal(wrongAuth.status, 401);

    const wrongType = await rawRequest(gateway.port, {
      requestPath: '/api/device/detect',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': 2, Authorization: 'Bearer tok-detect' },
      body: '{}'
    });
    assert.equal(wrongType.status, 415);

    const noType = await rawRequest(gateway.port, {
      requestPath: '/api/device/detect',
      headers: { 'Content-Length': 2, Authorization: 'Bearer tok-detect' },
      body: '{}'
    });
    assert.equal(noType.status, 415);

    const wrongMethod = await rawRequest(gateway.port, { method: 'GET', requestPath: '/api/device/detect' });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.allow, 'POST');
  } finally {
    await gateway.close();
  }
});

test('API detect đọc Client Hints từ header Sec-CH-UA-*', async () => {
  const gateway = await startGateway({});
  try {
    const res = await rawRequest(gateway.port, {
      requestPath: '/api/device/detect',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': 2,
        'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
        'Sec-CH-UA-Platform': '"Android"',
        'Sec-CH-UA-Mobile': '?1',
        'Sec-CH-UA-Model': '"Pixel 7"'
      },
      body: '{}'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.device.classification, 'phone');
    assert.equal(res.json.device.model, 'Pixel 7');
  } finally {
    await gateway.close();
  }
});

test('API claim/profile: cấp mã 201, profile 200 no-store, dùng lại 410, sai 401', async () => {
  const gateway = await startGateway({ ...FULL_ENV, PROVISION_ACCESS_TOKEN: 'prov-token' });
  try {
    const claim = await jsonPost(
      gateway.port,
      '/api/provision/claim',
      { userAgent: ANDROID_UA },
      { Authorization: 'Bearer prov-token' }
    );
    assert.equal(claim.status, 201);
    assert.equal(claim.json.status, 'claim_issued');
    assert.ok(claim.json.claimCode.length >= 40);
    assert.equal(claim.headers['cache-control'], 'no-store');
    assert.equal(claim.headers['pragma'], 'no-cache');
    assert.equal(claim.json.ttlSeconds, 600);
    assertNoSecrets(claim.text);

    const wrong = await rawRequest(gateway.port, {
      method: 'GET',
      requestPath: '/api/provision/profile?claim=wrong-claim',
      headers: { Authorization: 'Bearer prov-token' }
    });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.code, 'claim_invalid');
    assertNoSecrets(wrong.text);

    const profile = await rawRequest(gateway.port, {
      method: 'GET',
      requestPath: '/api/provision/profile?claim=' + encodeURIComponent(claim.json.claimCode),
      headers: { Authorization: 'Bearer prov-token' }
    });
    assert.equal(profile.status, 200);
    assert.equal(profile.headers['cache-control'], 'no-store');
    assert.equal(profile.json.status, 'claimed');
    assert.equal(profile.json.platform, 'android');
    assert.equal(profile.json.wifi.status, 'ready');
    assert.equal(profile.json.wifi.ssid, FULL_ENV.WIFI_SSID);
    assert.match(profile.json.wifi.qrPayload, /^WIFI:T:WPA;/);
    assert.match(profile.json.wifi.appleMobileConfig, /com\.apple\.wifi\.managed/);
    assert.equal(profile.json.sim.status, 'ready');
    assert.equal(profile.json.sim.profiles.androidJson.apn, 'v-internet');
    assert.equal(profile.json.sim.esim.qrPayload, SECRET_ESIM);
    assert.equal(profile.json.wifi.password, SECRET_WIFI_PASS);
    assert.equal(profile.json.wifi.iotJson.password, SECRET_WIFI_PASS);
    assert.ok(profile.json.wifi.qrPayload.includes('P:S3cret-WiFi\\;pass\\,\\"x\\";'));
    assert.ok(profile.headers['ratelimit-limit']);

    const reused = await rawRequest(gateway.port, {
      method: 'GET',
      requestPath: '/api/provision/profile?claim=' + encodeURIComponent(claim.json.claimCode),
      headers: { Authorization: 'Bearer prov-token' }
    });
    assert.equal(reused.status, 410);
    assert.equal(reused.json.code, 'claim_used');

    const claim2 = await jsonPost(
      gateway.port,
      '/api/provision/claim',
      { userAgent: 'MRBIT-IoT/1.0 (ESP32)' },
      { Authorization: 'Bearer prov-token' }
    );
    assert.equal(claim2.status, 201);
    assert.equal(claim2.json.device.classification, 'iot');
    const profilePost = await jsonPost(
      gateway.port,
      '/api/provision/profile',
      { claim: claim2.json.claimCode },
      { Authorization: 'Bearer prov-token' }
    );
    assert.equal(profilePost.status, 200);
    assert.equal(profilePost.json.platform, 'iot');
    assert.equal(profilePost.json.sim.profiles.iotJson.type, 'sim_apn');

    const claim3 = await jsonPost(
      gateway.port,
      '/api/provision/claim',
      {},
      { Authorization: 'Bearer prov-token' }
    );
    const viaHeader = await rawRequest(gateway.port, {
      method: 'GET',
      requestPath: '/api/provision/profile',
      headers: { Authorization: 'Bearer prov-token', 'X-Claim-Token': claim3.json.claimCode }
    });
    assert.equal(viaHeader.status, 200);
    assert.equal(viaHeader.json.status, 'claimed');
  } finally {
    await gateway.close();
  }
});

test('API claim/profile: mã hết hạn -> 410 claim_expired (đồng hồ tiêm)', async () => {
  let nowMs = 5000000;
  const gateway = await startGateway(
    { ...FULL_ENV, PROVISION_ACCESS_TOKEN: 'tok', PROVISION_CLAIM_TTL_MS: '60000' },
    { now: () => nowMs }
  );
  try {
    const claim = await jsonPost(gateway.port, '/api/provision/claim', {}, { Authorization: 'Bearer tok' });
    assert.equal(claim.status, 201);
    assert.equal(claim.json.ttlSeconds, 60);
    nowMs += 60001;
    const profile = await rawRequest(gateway.port, {
      method: 'GET',
      requestPath: '/api/provision/profile?claim=' + encodeURIComponent(claim.json.claimCode),
      headers: { Authorization: 'Bearer tok' }
    });
    assert.equal(profile.status, 410);
    assert.equal(profile.json.code, 'claim_expired');
    assertNoSecrets(profile.text);
  } finally {
    await gateway.close();
  }
});

test('API claim/profile: chưa cấu hình token -> 401 auth_not_configured và không trả bí mật', async () => {
  const gateway = await startGateway({ ...FULL_ENV });
  try {
    const claim = await jsonPost(gateway.port, '/api/provision/claim', {});
    assert.equal(claim.status, 401);
    assert.equal(claim.json.code, 'auth_not_configured');
    assert.equal('claimCode' in claim.json, false);
    assert.equal(claim.headers['cache-control'], 'no-store');
    assertNoSecrets(claim.text);

    const profile = await rawRequest(gateway.port, {
      method: 'GET',
      requestPath: '/api/provision/profile?claim=anything'
    });
    assert.equal(profile.status, 401);
    assert.equal(profile.json.code, 'auth_not_configured');
    assertNoSecrets(profile.text);
    assert.equal(profile.text.includes(FULL_ENV.WIFI_SSID), false);
  } finally {
    await gateway.close();
  }
});

test('API claim/profile: thiếu/sai bearer, Content-Type sai -> 401/415, method sai -> 405', async () => {
  const gateway = await startGateway({ ...FULL_ENV, PROVISION_ACCESS_TOKEN: 'prov-token' });
  try {
    const noAuth = await jsonPost(gateway.port, '/api/provision/claim', {});
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.json.code, 'auth_required');

    const wrongType = await rawRequest(gateway.port, {
      requestPath: '/api/provision/claim',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': 2, Authorization: 'Bearer prov-token' },
      body: '{}'
    });
    assert.equal(wrongType.status, 415);

    const postProfileWrongType = await rawRequest(gateway.port, {
      requestPath: '/api/provision/profile',
      headers: { 'Content-Type': 'application/json; charset=iso-8859-1', 'Content-Length': 2, Authorization: 'Bearer prov-token' },
      body: '{}'
    });
    assert.equal(postProfileWrongType.status, 415);

    const deleteProfile = await rawRequest(gateway.port, {
      method: 'DELETE',
      requestPath: '/api/provision/profile',
      headers: { Authorization: 'Bearer prov-token' }
    });
    assert.equal(deleteProfile.status, 405);
    assert.equal(deleteProfile.headers.allow, 'GET, POST');

    const noTokenProfile = await rawRequest(gateway.port, {
      method: 'GET',
      requestPath: '/api/provision/profile?claim=x'
    });
    assert.equal(noTokenProfile.status, 401);
    assert.equal(noTokenProfile.json.code, 'auth_required');
  } finally {
    await gateway.close();
  }
});

test('Rate limit riêng cho claim: 429 + Retry-After, XFF chỉ tin khi TRUST_PROXY_HOPS', async () => {
  const gateway = await startGateway({
    PROVISION_ACCESS_TOKEN: 'tok',
    PROVISION_CLAIM_RATE_LIMIT_WINDOW_MS: '60000',
    PROVISION_CLAIM_RATE_LIMIT_MAX: '1',
    PROVISION_CLAIM_RATE_LIMIT_GLOBAL_MAX: '100',
    TRANSLATE_RATE_LIMIT_MAX: '100'
  });
  try {
    const first = await jsonPost(gateway.port, '/api/provision/claim', {}, { Authorization: 'Bearer tok' });
    assert.equal(first.status, 201);
    const second = await jsonPost(gateway.port, '/api/provision/claim', {}, { Authorization: 'Bearer tok' });
    assert.equal(second.status, 429);
    assert.ok(Number(second.headers['retry-after']) >= 1);
    assert.ok(second.headers['ratelimit-limit']);
    assert.equal(second.headers['cache-control'], 'no-store');
    assertNoSecrets(second.text);

    const translate = await jsonPost(gateway.port, '/translate', { text: 'xin chào', source: 'vi', target: 'en' });
    assert.equal(translate.status, 200, 'rate limit claim không chặn /translate');
  } finally {
    await gateway.close();
  }

  const proxied = await startGateway({
    PROVISION_ACCESS_TOKEN: 'tok',
    TRUST_PROXY_HOPS: '1',
    PROVISION_CLAIM_RATE_LIMIT_WINDOW_MS: '60000',
    PROVISION_CLAIM_RATE_LIMIT_MAX: '1',
    PROVISION_CLAIM_RATE_LIMIT_GLOBAL_MAX: '100'
  });
  try {
    const a = await jsonPost(proxied.port, '/api/provision/claim', {}, {
      Authorization: 'Bearer tok',
      'X-Forwarded-For': '203.0.113.10'
    });
    const b = await jsonPost(proxied.port, '/api/provision/claim', {}, {
      Authorization: 'Bearer tok',
      'X-Forwarded-For': '203.0.113.11'
    });
    const aAgain = await jsonPost(proxied.port, '/api/provision/claim', {}, {
      Authorization: 'Bearer tok',
      'X-Forwarded-For': '203.0.113.10'
    });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201, 'IP khác trong XFF có bucket riêng khi tin 1 hop');
    assert.equal(aAgain.status, 429);
  } finally {
    await proxied.close();
  }

  const untrusted = await startGateway({
    PROVISION_ACCESS_TOKEN: 'tok',
    TRUST_PROXY_HOPS: '0',
    PROVISION_CLAIM_RATE_LIMIT_WINDOW_MS: '60000',
    PROVISION_CLAIM_RATE_LIMIT_MAX: '1',
    PROVISION_CLAIM_RATE_LIMIT_GLOBAL_MAX: '100'
  });
  try {
    const a = await jsonPost(untrusted.port, '/api/provision/claim', {}, {
      Authorization: 'Bearer tok',
      'X-Forwarded-For': '203.0.113.10'
    });
    const b = await jsonPost(untrusted.port, '/api/provision/claim', {}, {
      Authorization: 'Bearer tok',
      'X-Forwarded-For': '203.0.113.11'
    });
    assert.equal(a.status, 201);
    assert.equal(b.status, 429, 'không tin XFF khi TRUST_PROXY_HOPS=0');
  } finally {
    await untrusted.close();
  }
});

test('CLI detect / wifi-qr / sim-profile: JSON đúng, mặc định che bí mật, --show-secrets mới in', async () => {
  const detect = await execFileAsync('node', [CLI, 'detect', '--ua', ANDROID_UA, '--json']);
  const device = JSON.parse(detect.stdout);
  assert.equal(device.classification, 'phone');
  assert.equal(device.os.name, 'Android');
  assert.equal(device.model, 'Pixel 8');

  const macDetect = await execFileAsync('node', [CLI, 'detect', '--mac', '02:11:22:33:44:55', '--json']);
  const macDevice = JSON.parse(macDetect.stdout);
  assert.equal(macDevice.mac.vendor, null);
  assert.equal(macDevice.mac.locallyAdministered, true);

  const missingEnv = { PATH: process.env.PATH };
  const notConfigured = await execFileAsync('node', [CLI, 'wifi-qr', '--json'], { env: missingEnv });
  const nc = JSON.parse(notConfigured.stdout);
  assert.equal(nc.status, 'not_configured');
  assert.deepEqual(nc.missing, ['WIFI_SSID', 'WIFI_PASSWORD']);

  const cliEnv = {
    PATH: process.env.PATH,
    WIFI_SSID: FULL_ENV.WIFI_SSID,
    WIFI_PASSWORD: FULL_ENV.WIFI_PASSWORD,
    WIFI_SECURITY: 'WPA2',
    WIFI_HIDDEN: 'true',
    SIM_CARRIER: FULL_ENV.SIM_CARRIER,
    SIM_APN: FULL_ENV.SIM_APN,
    SIM_USERNAME: FULL_ENV.SIM_USERNAME,
    SIM_PASSWORD: FULL_ENV.SIM_PASSWORD,
    SIM_AUTH: FULL_ENV.SIM_AUTH,
    ESIM_ACTIVATION_CODE: FULL_ENV.ESIM_ACTIVATION_CODE
  };
  const maskedWifi = await execFileAsync('node', [CLI, 'wifi-qr', '--json'], { env: cliEnv });
  assertNoSecrets(maskedWifi.stdout);
  const maskedJson = JSON.parse(maskedWifi.stdout);
  assert.equal(maskedJson.status, 'ready');
  assert.equal(maskedJson.ssid, FULL_ENV.WIFI_SSID);

  const shownWifi = await execFileAsync('node', [CLI, 'wifi-qr', '--json', '--show-secrets'], { env: cliEnv });
  assert.ok(shownWifi.stdout.includes(JSON.stringify(FULL_ENV.WIFI_PASSWORD).slice(1, -1)));
  assert.match(shownWifi.stdout, /WIFI:T:WPA;/);

  const maskedSim = await execFileAsync('node', [CLI, 'sim-profile', '--json'], { env: cliEnv });
  assertNoSecrets(maskedSim.stdout);
  const maskedSimJson = JSON.parse(maskedSim.stdout);
  assert.equal(maskedSimJson.status, 'ready');

  const shownSim = await execFileAsync('node', [CLI, 'sim-profile', '--json', '--show-secrets'], { env: cliEnv });
  assert.ok(shownSim.stdout.includes(SECRET_SIM_PASS));
  assert.ok(shownSim.stdout.includes(SECRET_ESIM));
  assert.match(shownSim.stdout, /com\.apple\.cellular/);

  const badSecurity = await execFileAsync('node', [CLI, 'wifi-qr', '--json'], {
    env: { PATH: process.env.PATH, WIFI_SSID: 'X', WIFI_PASSWORD: 'y', WIFI_SECURITY: 'WEP' }
  });
  assert.equal(JSON.parse(badSecurity.stdout).status, 'invalid_config');
});

test('CLI claim gọi server thật: nhận gói nạp, mặc định không in bí mật', async () => {
  const gateway = await startGateway({ ...FULL_ENV, PROVISION_ACCESS_TOKEN: 'cli-token' });
  try {
    const baseEnv = {
      PATH: process.env.PATH,
      MRBIT_GATEWAY_URL: 'http://127.0.0.1:' + gateway.port,
      PROVISION_ACCESS_TOKEN: 'cli-token'
    };
    const masked = await execFileAsync('node', [CLI, 'claim', '--ua', ANDROID_UA, '--json'], { env: baseEnv });
    assertNoSecrets(masked.stdout);
    const parsed = JSON.parse(masked.stdout);
    assert.equal(parsed.status, 'claimed');
    assert.equal(parsed.platform, 'android');
    assert.equal(parsed.wifi.status, 'ready');
    assert.equal(parsed.sim.esim.status, 'ready');

    const shown = await execFileAsync('node', [CLI, 'claim', '--ua', ANDROID_UA, '--json', '--show-secrets'], { env: baseEnv });
    assert.ok(shown.stdout.includes(JSON.stringify(FULL_ENV.WIFI_PASSWORD).slice(1, -1)));
    assert.ok(shown.stdout.includes(SECRET_ESIM));

    await assert.rejects(
      execFileAsync('node', [CLI, 'claim', '--json'], {
        env: { PATH: process.env.PATH, MRBIT_GATEWAY_URL: baseEnv.MRBIT_GATEWAY_URL, PROVISION_ACCESS_TOKEN: 'wrong' }
      }),
      (err) => err.code === 1 && /Yêu cầu xác thực/.test(String(err.stdout) + String(err.stderr))
    );
  } finally {
    await gateway.close();
  }
});
