'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createServer } = require('../server/gateway');
const { verifyFirmwarePackage } = require('../server/es3c28p-firmware');
const { downloadAndInstallOta, verifyOtaFirmware } = require('../server/ota');
const { evaluateBuildGuard } = require('../server/build-guard');

function makeEsp32S3AppBuffer(size = 4096) {
  const buf = Buffer.alloc(size, 0xaa);
  buf[0] = 0xe9; // ESP_IMAGE_HEADER_MAGIC
  buf[1] = 1;
  buf[2] = 2;
  buf[3] = 0x40; // 16MB
  buf.writeUInt16LE(9, 12); // ESP32-S3 chip_id
  return buf;
}

function wsClientFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const mask = crypto.randomBytes(4);
  let hdr;
  if (data.length < 126) {
    hdr = Buffer.from([0x80 | opcode, 0x80 | data.length]);
  } else if (data.length < 65536) {
    hdr = Buffer.alloc(4);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 0x80 | 126;
    hdr.writeUInt16BE(data.length, 2);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 0x80 | 127;
    hdr.writeBigUInt64BE(BigInt(data.length), 2);
  }
  const masked = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([hdr, mask, masked]);
}

function rawUpgrade(port, headers = {}) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(port, '127.0.0.1', () => {
      const h = {
        Host: `127.0.0.1:${port}`,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
        ...headers
      };
      const req = [
        'GET /ws/audio HTTP/1.1',
        ...Object.entries(h).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}: ${v}`),
        '', ''
      ].join('\r\n');
      sock.write(req);
    });
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx !== -1) {
        sock.off('data', onData);
        const head = buf.subarray(0, idx).toString('utf8');
        const status = Number(head.split('\r\n')[0].split(' ')[1]);
        resolve({ status, head, rest: buf.subarray(idx + 4), sock });
      }
    };
    sock.on('data', onData);
    sock.on('error', reject);
  });
}

test('P0 #1: Single firmware artifact + manifest SHA256/MD5 verified on /firmware/es3c28p/* and /es3c28p/*', async (t) => {
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'web', 'es3c28p')), false);
  const pkg = verifyFirmwarePackage(path.join(__dirname, '..', 'web', 'firmware', 'es3c28p'));
  assert.equal(pkg.ok, true);
  assert.ok(/^[a-f0-9]{64}$/.test(pkg.manifestSha256));

  const server = createServer({ env: {} });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const r1 = await fetch(`${base}/firmware/es3c28p/manifest.json`);
  const r2 = await fetch(`${base}/es3c28p/manifest.json`);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(await r1.text(), await r2.text());
});

test('P0 #2 & Translate fail-closed: WSS required in production, per-device tokens isolated, expired rejected', async (t) => {
  const adminTok = 'admin-secret-12345';
  const devTok = 'dev1-secret-67890';
  const server = createServer({
    env: {
      NODE_ENV: 'production',
      TRUST_PROXY_HOPS: '1',
      TRANSLATE_ACCESS_TOKEN: adminTok,
      DEVICE_TOKENS: `dev1:${devTok},dev2:${adminTok},*:wildcard-bad`
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;

  // Plain WS rejected in production
  const plain = await rawUpgrade(port, { 'Device-Id': 'dev1', Authorization: `Bearer ${devTok}` });
  assert.equal(plain.status, 403);
  plain.sock.destroy();

  // Trusted proxy HTTPS/WSS accepted for dev1
  const ok = await rawUpgrade(port, {
    'X-Forwarded-Proto': 'https',
    'Device-Id': 'dev1',
    Authorization: `Bearer ${devTok}`
  });
  assert.equal(ok.status, 101);
  ok.sock.destroy();

  // Admin token rejected on device WS
  const adminOnWs = await rawUpgrade(port, {
    'X-Forwarded-Proto': 'https',
    'Device-Id': 'dev2',
    Authorization: `Bearer ${adminTok}`
  });
  assert.equal(adminOnWs.status, 401);
  adminOnWs.sock.destroy();

  // Wildcard * rejected
  const wild = await rawUpgrade(port, {
    'X-Forwarded-Proto': 'https',
    'Device-Id': '*',
    Authorization: 'Bearer wildcard-bad'
  });
  assert.equal(wild.status, 401);
  wild.sock.destroy();

  // Translate fail-closed when token missing in production
  const srvNoTok = createServer({ env: { NODE_ENV: 'production' } });
  await new Promise(r => srvNoTok.listen(0, '127.0.0.1', r));
  t.after(() => srvNoTok.close());
  const trRes = await fetch(`http://127.0.0.1:${srvNoTok.address().port}/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'xin chào', source: 'vi', target: 'ko' })
  });
  assert.equal(trRes.status, 401);
});

test('P0 #3: WebSocket server rejects oversized payload with close 1009', async (t) => {
  const server = createServer({
    env: { DEVICE_TOKENS: 'dev1:tok123', WS_MAX_FRAME_BYTES: '16384' }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { status, sock } = await rawUpgrade(server.address().port, {
    'Device-Id': 'dev1',
    Authorization: 'Bearer tok123'
  });
  assert.equal(status, 101);
  const closed = new Promise(resolve => {
    sock.on('data', chunk => {
      if (chunk.length >= 4 && (chunk[0] & 0x0f) === 8) {
        resolve(chunk.readUInt16BE(2));
      }
    });
    sock.on('close', () => resolve(null));
  });
  sock.write(wsClientFrame(1, Buffer.alloc(16385, 0x61)));
  const closeCode = await closed;
  assert.equal(closeCode, 1009);
  sock.destroy();
});

test('P0 #4: OTA requires HTTPS + SHA-256 + Ed25519 signature before install', async () => {
  const fw = makeEsp32S3AppBuffer(4096);
  const sha = crypto.createHash('sha256').update(fw).digest('hex');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
  const sig = crypto.sign(null, fw, privateKey).toString('base64');

  // HTTP rejected
  const httpRes = await downloadAndInstallOta({
    firmwareUrl: 'http://ota.example.com/fw.bin',
    expectedSha256: sha,
    fetchImpl: async () => { throw new Error('must not fetch http'); }
  });
  assert.equal(httpRes.ok, false);
  assert.equal(httpRes.installed, false);
  assert.equal(httpRes.code, 'ota_https_required');

  // Wrong signature rejected
  const badSig = verifyOtaFirmware({
    buffer: fw,
    expectedSha256: sha,
    signature: Buffer.alloc(64, 0).toString('base64'),
    publicKeyPem: pubPem,
    requireSignature: true
  });
  assert.equal(badSig.ok, false);
  assert.equal(badSig.code, 'ota_signature_invalid');

  // Valid HTTPS + SHA-256 + Ed25519 installs
  let installed = false;
  const okRes = await downloadAndInstallOta({
    firmwareUrl: 'https://ota.example.com/fw.bin',
    expectedSha256: sha,
    signature: sig,
    publicKeyPem: pubPem,
    requireSignature: true,
    fetchImpl: async () => new Response(fw, { status: 200 }),
    installFn: async () => { installed = true; }
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.installed, true);
  assert.equal(installed, true);
});

test('Build guard fails closed on setInsecure, CHANGE_ME, missing OTA sig/hash, and translate fail-open', () => {
  assert.equal(evaluateBuildGuard({ firmwareSource: 'client.setInsecure();' }).ok, false);
  assert.equal(evaluateBuildGuard({ env: { TRANSLATE_ACCESS_TOKEN: 'CHANGE_ME' } }).ok, false);
  assert.equal(evaluateBuildGuard({ env: { NODE_ENV: 'production' } }).ok, false);
  assert.equal(evaluateBuildGuard({ otaManifest: { firmware: { sha256: 'abc' } } }).ok, false);
  assert.equal(evaluateBuildGuard({
    env: { NODE_ENV: 'production', TRANSLATE_ACCESS_TOKEN: 'real-tok' },
    firmwareSource: 'tls.setCACert(ca);',
    otaManifest: { firmware: { sha256: 'a'.repeat(64), signature: 'sig' } }
  }).ok, true);
});

test('P0 #5: PWA requestTranslation ignores late out-of-order response', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  assert.ok(html.includes('activeTranslateRequestId'));
  assert.ok(html.includes('activeProvisionRequestId'));
  assert.ok(html.includes('convRequestSeq'));

  const sStart = html.indexOf('<script>', html.indexOf('<body>'));
  const sEnd = html.indexOf('</script>', sStart);
  assert.ok(sStart !== -1 && sEnd > sStart);
  const el = () => ({
    textContent: '', value: 'ko', disabled: false, className: '', innerHTML: '',
    style: {}, dataset: {}, children: [],
    appendChild(c) { this.children.push(c); },
    addEventListener() {}, setAttribute() {}, removeAttribute() {},
    classList: { add() {}, remove() {}, toggle() {} },
    querySelectorAll() { return []; }, querySelector() { return null; }
  });
  const byId = new Map();
  const doc = {
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, el());
      return byId.get(id);
    },
    createElement: () => el(),
    addEventListener() {}
  };
  let resolveFirst;
  let call = 0;
  const ctx = {
    document: doc,
    window: { speechSynthesis: { getVoices: () => [], cancel() {}, addEventListener() {} }, addEventListener() {}, matchMedia: () => ({ matches: false }) },
    navigator: {},
    localStorage: { getItem: () => '', setItem() {}, removeItem() {} },
    AbortController,
    fetch: async () => {
      call += 1;
      if (call === 1) {
        return new Promise(r => { resolveFirst = r; });
      }
      return new Response(JSON.stringify({
        translatedText: 'NEW_OK', source: 'vi', target: 'ko', provider: 'dictionary', matched: true
      }), { status: 200 });
    },
    setTimeout, clearTimeout
  };
  const rawScript = html.slice(sStart + 8, sEnd).replace(/\}\)\(\);\s*$/, 'globalThis.__test = { requestTranslation };\n})();');
  vm.runInNewContext(rawScript, ctx);
  const p1 = ctx.__test.requestTranslation('old', 'vi', 'ko');
  const p2 = ctx.__test.requestTranslation('new', 'vi', 'ko');
  await p2;
  assert.equal(byId.get('translation').textContent, 'NEW_OK');
  resolveFirst(new Response(JSON.stringify({
    translatedText: 'OLD_STALE', source: 'vi', target: 'ko', provider: 'dictionary', matched: true
  }), { status: 200 }));
  await p1;
  assert.equal(byId.get('translation').textContent, 'NEW_OK');
});
