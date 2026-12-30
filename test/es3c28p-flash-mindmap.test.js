'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { createServer } = require('../server/gateway');
const {
  ES3C28P_EXPECTED_PARTS,
  ES3C28P_FLASH_SIZE_BYTES,
  sha256Hex,
  inspectEsp32S3Image,
  inspectPartitionTable16MB,
  verifyFirmwarePackage
} = require('../server/es3c28p-firmware');
const { packageEs3c28pFirmware } = require('../tools/package-es3c28p-firmware');

const ROOT_DIR = path.join(__dirname, '..');
const FIRMWARE_DIR = path.join(ROOT_DIR, 'web', 'firmware', 'es3c28p');
const WEB_FLASH = path.join(ROOT_DIR, 'web', 'flash.html');
const WEB_MINDMAP = path.join(ROOT_DIR, 'web', 'mindmap-es3c28p.html');

async function startTestGateway(overrides = {}) {
  const server = createServer({
    env: {
      TRANSLATE_PROVIDER: 'none',
      PROVISION_ACCESS_TOKEN: 'prov-admin-token-998877',
      WIFI_SSID: 'MRBIT_LAB_24G',
      WIFI_PASSWORD: 'ClaimWifiSecretPass!42',
      WIFI_SECURITY: 'WPA2'
    },
    fetchImpl: async () => {
      throw new Error('unexpected upstream fetch');
    },
    ...overrides
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

function httpGetBuffer(port, requestPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (_) { json = null; }
          resolve({ status: res.statusCode, headers: res.headers, buffer, text, json });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function copyFirmwareDirToTemp() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-es3c28p-pkg-'));
  for (const entry of fs.readdirSync(FIRMWARE_DIR)) {
    fs.copyFileSync(path.join(FIRMWARE_DIR, entry), path.join(tmp, entry));
  }
  return tmp;
}

test('ES3C28P package: đủ 4 phân đoạn bootloader/partitions/boot_app0/app đúng offset ESP32-S3 16MB và khớp SHA-256', () => {
  const res = verifyFirmwarePackage(FIRMWARE_DIR);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.verified, true);
  assert.equal(res.chipFamily, 'ESP32-S3');
  assert.equal(res.flashSize, '16MB');
  assert.equal(res.flashSizeBytes, ES3C28P_FLASH_SIZE_BYTES);
  assert.equal(res.parts.length, 4);

  const expectedOffsets = [
    ['bootloader', 'bootloader.bin', 0x0000],
    ['partitions', 'partitions.bin', 0x8000],
    ['boot_app0', 'boot_app0.bin', 0xe000],
    ['app', 'firmware.bin', 0x10000]
  ];
  for (let i = 0; i < expectedOffsets.length; i++) {
    const [name, file, offset] = expectedOffsets[i];
    const part = res.parts[i];
    assert.equal(part.name, name);
    assert.equal(part.path, file);
    assert.equal(part.offset, offset);
    const raw = fs.readFileSync(path.join(FIRMWARE_DIR, file));
    assert.equal(part.size, raw.length);
    assert.equal(part.sha256, sha256Hex(raw));
  }

  assert.equal(res.parts[0].inspection.flashSize, '16MB');
  assert.equal(res.parts[0].inspection.chipId, 9);
  assert.equal(res.parts[0].inspection.embeddedSha256Valid, true);
  assert.equal(res.parts[1].inspection.md5Verified, true);
  assert.equal(res.parts[1].inspection.maxEndHex, '0x1000000');
  assert.equal(res.parts[3].inspection.flashSize, '16MB');
  assert.equal(res.parts[3].inspection.chipId, 9);
  assert.equal(res.parts[3].inspection.embeddedSha256Valid, true);
});

test('ES3C28P package verifier: chặn ảnh sai flashSize 8MB, sai chipId, sai offset 0x1000, hỏng MD5 partition hoặc lệch SHA-256', () => {
  // 1. Lệch 1 bit trong firmware.bin -> part_checksum_mismatch
  const tmp1 = copyFirmwareDirToTemp();
  try {
    const appPath = path.join(tmp1, 'firmware.bin');
    const buf = fs.readFileSync(appPath);
    buf[100] ^= 0xff;
    fs.writeFileSync(appPath, buf);
    const badSha = verifyFirmwarePackage(tmp1);
    assert.equal(badSha.ok, false);
    assert.equal(badSha.code, 'part_checksum_mismatch');
  } finally {
    fs.rmSync(tmp1, { recursive: true, force: true });
  }

  // 2. Sai offset bootloader (4096 kiểu ESP32 cũ thay vì 0 của ESP32-S3) -> part_offset_mismatch
  const tmp2 = copyFirmwareDirToTemp();
  try {
    const manifestPath = path.join(tmp2, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.builds[0].parts[0].offset = 4096;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const badOffset = verifyFirmwarePackage(tmp2);
    assert.equal(badOffset.ok, false);
    assert.equal(badOffset.code, 'part_offset_mismatch');
  } finally {
    fs.rmSync(tmp2, { recursive: true, force: true });
  }

  // 3. Header flash size 8MB (0x30) thay vì 16MB (0x40) -> inspectEsp32S3Image từ chối
  const bootBuf = Buffer.from(fs.readFileSync(path.join(FIRMWARE_DIR, 'bootloader.bin')));
  bootBuf[3] = (bootBuf[3] & 0x0f) | 0x30; // 8MB nibble
  const badSize = inspectEsp32S3Image(bootBuf, 'bootloader.bin');
  assert.equal(badSize.ok, false);
  assert.match(badSize.error, /16MB/);

  // 4. Sai chip_id (0x0000 = ESP32 thường thay vì 0x0009 = ESP32-S3) -> từ chối
  const wrongChip = Buffer.from(fs.readFileSync(path.join(FIRMWARE_DIR, 'bootloader.bin')));
  wrongChip.writeUInt16LE(0x0000, 12);
  const badChip = inspectEsp32S3Image(wrongChip, 'bootloader.bin');
  assert.equal(badChip.ok, false);
  assert.match(badChip.error, /ESP32-S3/);

  // 5. Hỏng bảng phân vùng 16MB -> inspectPartitionTable16MB từ chối
  const partBuf = Buffer.from(fs.readFileSync(path.join(FIRMWARE_DIR, 'partitions.bin')));
  partBuf[20] ^= 0x01; // phá nội dung trước MD5 trailer
  const badPart = inspectPartitionTable16MB(partBuf);
  assert.equal(badPart.ok, false);
  assert.match(badPart.error, /MD5/);

  // 6. packageEs3c28pFirmware chạy lặp lại trên bản đóng gói ra kết quả verified
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-repack-'));
  try {
    const repacked = packageEs3c28pFirmware({
      buildDir: FIRMWARE_DIR,
      outDir: tmpOut,
      bootApp0Path: path.join(FIRMWARE_DIR, 'boot_app0.bin'),
      version: '6.0.0'
    });
    assert.equal(repacked.ok, true);
    assert.equal(repacked.parts.length, ES3C28P_EXPECTED_PARTS.length);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('HTTP routes: /flash, /mindmap-es3c28p, /api/firmware/es3c28p, /firmware/es3c28p/*, /vendor/esp-web-tools/* và fail-closed 503 khi lệch SHA-256', async () => {
  const gw = await startTestGateway();
  try {
    // 1. GET & HEAD /flash, POST -> 405
    const flashRes = await httpGetBuffer(gw.port, '/flash');
    assert.equal(flashRes.status, 200);
    assert.match(flashRes.headers['content-type'], /^text\/html/);
    assert.equal(flashRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(flashRes.headers['x-frame-options'], 'DENY');
    assert.match(flashRes.headers['permissions-policy'], /serial=\(self\)/);
    assert.ok(flashRes.text.includes('<esp-web-install-button'));
    assert.ok(flashRes.text.includes('manifest="/firmware/es3c28p/manifest.json"'));
    assert.ok(flashRes.text.includes('/vendor/esp-web-tools/install-button.js'));
    assert.ok(flashRes.text.includes('ES3C28P'));
    assert.ok(flashRes.text.includes('ES3N28P'));
    assert.ok(flashRes.text.includes('GPIO 35 / 36 / 37'));

    const flashHead = await httpGetBuffer(gw.port, '/flash', 'HEAD');
    assert.equal(flashHead.status, 200);
    assert.equal(flashHead.buffer.length, 0);

    const flashPost = await httpGetBuffer(gw.port, '/flash', 'POST');
    assert.equal(flashPost.status, 405);
    assert.equal(flashPost.headers.allow, 'GET, HEAD');

    // 2. GET /mindmap-es3c28p có đủ 5 nhánh yêu cầu
    const mmRes = await httpGetBuffer(gw.port, '/mindmap-es3c28p');
    assert.equal(mmRes.status, 200);
    assert.match(mmRes.headers['content-type'], /^text\/html/);
    for (const branchId of [
      'id="branch-translate"',
      'id="branch-flash"',
      'id="branch-provision"',
      'id="branch-hwtest"',
      'id="branch-troubleshoot"',
      'ES8311',
      'ILI9341V',
      'FT6336G',
      'FM8002E'
    ]) {
      assert.ok(mmRes.text.includes(branchId), `thiếu mục trên mindmap: ${branchId}`);
    }
    assert.equal((await httpGetBuffer(gw.port, '/mindmap-es3c28p', 'POST')).status, 405);

    // 3. GET /api/firmware/es3c28p + manifest + 4 file .bin khớp SHA-256
    const apiFw = await httpGetBuffer(gw.port, '/api/firmware/es3c28p');
    assert.equal(apiFw.status, 200);
    assert.equal(apiFw.json.verified, true);

    const manifestRes = await httpGetBuffer(gw.port, '/firmware/es3c28p/manifest.json');
    assert.equal(manifestRes.status, 200);
    assert.equal(manifestRes.json.builds[0].chipFamily, 'ESP32-S3');
    assert.equal(sha256Hex(manifestRes.buffer), apiFw.json.manifestSha256);
    assert.equal(manifestRes.headers['x-content-sha256'], apiFw.json.manifestSha256);
    const legacy = await httpGetBuffer(gw.port, '/es3c28p/manifest.json');
    assert.deepEqual(legacy.buffer, manifestRes.buffer);

    for (const part of manifestRes.json.builds[0].parts) {
      const binRes = await httpGetBuffer(gw.port, `/firmware/es3c28p/${part.path}`);
      assert.equal(binRes.status, 200, part.path);
      assert.equal(binRes.headers['content-type'], 'application/octet-stream');
      assert.equal(binRes.headers['x-content-sha256'], part.sha256);
      assert.equal(binRes.headers['x-flash-offset'], part.offsetHex);
      assert.equal(binRes.buffer.length, part.size);
      assert.equal(sha256Hex(binRes.buffer), part.sha256);
    }

    // 4. ESP Web Tools bundle tự phục vụ và mọi dynamic import bên trong đều 200
    const ewtBtn = await httpGetBuffer(gw.port, '/vendor/esp-web-tools/install-button.js');
    assert.equal(ewtBtn.status, 200);
    assert.match(ewtBtn.headers['content-type'], /^text\/javascript/);
    assert.ok(ewtBtn.text.includes('esp-web-install-button'));
    const subChunks = [...ewtBtn.text.matchAll(/import\("\.\/([A-Za-z0-9._-]+\.js)"\)/g)].map((m) => m[1]);
    assert.ok(subChunks.length >= 2);
    for (const chunk of subChunks) {
      const chunkRes = await httpGetBuffer(gw.port, `/vendor/esp-web-tools/${chunk}`);
      assert.equal(chunkRes.status, 200, `thiếu chunk esp-web-tools: ${chunk}`);
    }

    // 5. Chống path traversal
    for (const badPath of [
      '/firmware/es3c28p/..%2findex.html',
      '/firmware/es3c28p/secrets.h',
      '/vendor/esp-web-tools/..%2fpackage.json',
      '/vendor/esp-web-tools/not-a-script.txt'
    ]) {
      const badRes = await httpGetBuffer(gw.port, badPath);
      assert.equal(badRes.status, 404, badPath);
    }
  } finally {
    await gw.close();
  }

  // 6. Fail-closed 503 khi file nhị phân trên đĩa bị thay đổi lệch SHA-256
  const tamperedDir = copyFirmwareDirToTemp();
  const gwTampered = await startTestGateway({ firmwareEs3c28pDir: tamperedDir });
  try {
    const bootPath = path.join(tamperedDir, 'bootloader.bin');
    const buf = fs.readFileSync(bootPath);
    buf[48] ^= 0x55;
    fs.writeFileSync(bootPath, buf);

    const apiTampered = await httpGetBuffer(gwTampered.port, '/api/firmware/es3c28p');
    assert.equal(apiTampered.status, 503);
    assert.equal(apiTampered.json.verified, false);

    const binTampered = await httpGetBuffer(gwTampered.port, '/firmware/es3c28p/bootloader.bin');
    assert.equal(binTampered.status, 503);
  } finally {
    await gwTampered.close();
    fs.rmSync(tamperedDir, { recursive: true, force: true });
  }
});

function createFlashDomHarness({ baseUrl, serialMock }) {
  const elements = new Map();

  function makeClassList() {
    const set = new Set();
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      toggle: (name, force) => {
        const next = force === undefined ? !set.has(name) : Boolean(force);
        if (next) set.add(name);
        else set.delete(name);
        return next;
      },
      contains: (name) => set.has(name)
    };
  }

  function makeEl(tag, id = '') {
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id,
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      className: '',
      textContent: '',
      innerHTML: '',
      scrollTop: 0,
      scrollHeight: 0,
      style: {},
      dataset: {},
      children: [],
      classList: makeClassList(),
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      appendChild(child) { this.children.push(child); return child; },
      addEventListener(type, fn, opts) {
        const key = type;
        if (!listeners.has(key)) listeners.set(key, []);
        listeners.get(key).push({ fn, capture: Boolean(opts) });
      },
      dispatch(type, extra = {}) {
        let prevented = false;
        let stopped = false;
        const ev = {
          type,
          preventDefault() { prevented = true; },
          stopImmediatePropagation() { stopped = true; },
          ...extra
        };
        const list = listeners.get(type) || [];
        for (const item of list) {
          item.fn(ev);
          if (stopped) break;
        }
        return { prevented, stopped };
      }
    };
    return el;
  }

  const ids = [
    'confirm-board-es3c28p',
    'usb-signature-badge',
    'firmware-parts-body',
    'btn-verify-checksum',
    'ewt-install-btn',
    'btn-ewt-activate',
    'flash-stage-text',
    'flash-percent',
    'flash-progressbar',
    'flash-progress-fill',
    'flash-status',
    'prov-form',
    'prov-device-id',
    'prov-protocol-mode',
    'prov-wifi-ssid',
    'prov-wifi-pass',
    'prov-device-token',
    'prov-gw-url',
    'prov-reboot-after',
    'prov-wipe-after-send',
    'btn-prov-send',
    'btn-prov-wipe',
    'session-warning', 'session-countdown', 'session-login',
    'prov-claim-token',
    'btn-prov-claim-fill',
    'prov-status',
    'serial-port-badge',
    'btn-serial-connect',
    'btn-serial-disconnect',
    'btn-serial-handshake',
    'btn-serial-status',
    'btn-serial-reboot',
    'btn-log-clear',
    'serial-log'
  ];
  for (const id of ids) elements.set(id, makeEl('div', id));

  elements.get('btn-ewt-activate').disabled = true;
  elements.get('prov-device-id').value = 'es3c28p-lab-01';
  elements.get('prov-protocol-mode').value = 'json';
  elements.get('prov-gw-url').value = 'wss://mrbit-iot.onrender.com/ws/audio';
  elements.get('prov-reboot-after').checked = true;
  elements.get('prov-wipe-after-send').checked = true;

  const storageWrites = [];
  const forbiddenStorage = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop === 'setItem') {
          return (k, v) => {
            storageWrites.push({ k, v });
            throw new Error('CẤM ghi localStorage/sessionStorage');
          };
        }
        return () => null;
      },
      set(_, prop, val) {
        storageWrites.push({ k: String(prop), v: val });
        throw new Error('CẤM gán trực tiếp localStorage/sessionStorage');
      }
    }
  );

  const consoleLogs = [];
  const safeConsole = {
    log: (...a) => consoleLogs.push(a.map(String).join(' ')),
    warn: (...a) => consoleLogs.push(a.map(String).join(' ')),
    error: (...a) => consoleLogs.push(a.map(String).join(' '))
  };

  const document = {
    body: makeEl('body'),
    getElementById(id) { return elements.get(id) || null; },
    createElement(tag) { return makeEl(tag); },
    addEventListener() {}
  };

  const windowObj = {
    crypto: crypto.webcrypto,
    localStorage: forbiddenStorage,
    sessionStorage: forbiddenStorage,
    location: { href: `${baseUrl}/flash`, origin: baseUrl },
    addEventListener() {}
  };
  windowObj.window = windowObj;

  const fetchImpl = async (url, init = {}) => {
    const fullUrl = String(url).startsWith('http') ? String(url) : `${baseUrl}${url}`;
    return globalThis.fetch(fullUrl, init);
  };

  const sandbox = {
    window: windowObj,
    document,
    navigator: {
      userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
      serial: serialMock
    },
    fetch: fetchImpl,
    console: safeConsole,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    setTimeout: (fn, ms, ...args) => {
      const t = setTimeout(fn, ms, ...args);
      if (t.unref) t.unref();
      return t;
    },
    clearTimeout,
    setInterval: (fn, ms, ...args) => {
      const t = setInterval(fn, ms, ...args);
      if (t.unref) t.unref();
      return t;
    },
    clearInterval
  };

  const html = fs.readFileSync(WEB_FLASH, 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1, 'web/flash.html phải có đúng 1 inline script');
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/session-warning.js'), 'utf8') + '\n' + scripts[0][1], ctx, { filename: 'web-flash-inline.js' });

  return {
    elements,
    storageWrites,
    consoleLogs,
    app: windowObj.__mrbitFlashApp
  };
}

function createFakeSerialPort({ vid = 0x303a, pid = 0x1001, echoRawSecrets = false } = {}) {
  const txLines = [];
  const rxQueue = [];
  let pendingReadResolve = null;
  let closed = false;

  function pushRx(line) {
    const bytes = new TextEncoder().encode(line + '\r\n');
    if (pendingReadResolve) {
      const r = pendingReadResolve;
      pendingReadResolve = null;
      r({ value: bytes, done: false });
    } else {
      rxQueue.push(bytes);
    }
  }

  let lineBuf = '';
  function onWriteBytes(uint8) {
    lineBuf += new TextDecoder().decode(uint8);
    const parts = lineBuf.split('\n');
    lineBuf = parts.pop() || '';
    for (const raw of parts) {
      const line = raw.trim();
      txLines.push(line);
      if (echoRawSecrets) {
        // Giả lập trường hợp xấu nhất: thiết bị/adapter dội ngược nguyên văn dòng lệnh chứa secret về RX!
        pushRx('ECHO_BACK: ' + line);
      }
      if (line === 'MRBIT?') {
        pushRx('MRBIT ES3C28P READY');
      } else if (line.startsWith('{')) {
        const parsed = JSON.parse(line);
        if (parsed.op === 'provision' && parsed.token && parsed.token.length >= 8 && parsed.ssid) {
          pushRx('MRBIT SAVED');
        } else {
          pushRx('MRBIT INVALID');
        }
      } else if (line.startsWith('prov_set ')) {
        const eq = line.indexOf('=');
        const key = line.slice(9, eq);
        const val = line.slice(eq + 1);
        pushRx(`[prov] saved ${key} (len=${val.length})`);
      } else if (line === 'prov_reboot') {
        pushRx('[prov] reboot');
      }
    }
  }

  const port = {
    opened: false,
    getInfo: () => ({ usbVendorId: vid, usbProductId: pid }),
    async open() {
      closed = false;
      this.opened = true;
    },
    async close() {
      closed = true;
      this.opened = false;
      if (pendingReadResolve) {
        const r = pendingReadResolve;
        pendingReadResolve = null;
        r({ value: undefined, done: true });
      }
    },
    readable: {
      getReader() {
        return {
          read() {
            if (rxQueue.length > 0) {
              return Promise.resolve({ value: rxQueue.shift(), done: false });
            }
            if (closed) return Promise.resolve({ value: undefined, done: true });
            return new Promise((resolve) => { pendingReadResolve = resolve; });
          },
          async cancel() {
            if (pendingReadResolve) {
              const r = pendingReadResolve;
              pendingReadResolve = null;
              r({ value: undefined, done: true });
            }
          },
          releaseLock() {}
        };
      }
    },
    writable: {
      getWriter() {
        return {
          async write(bytes) { onWriteBytes(bytes); },
          releaseLock() {}
        };
      }
    }
  };

  return { port, txLines, pushRx };
}

async function waitFor(predicate, label) {
  for (let i = 0; i < 400; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

test('UI /flash & Web Serial Provisioning: khóa xác nhận bo, băm SHA-256 trình duyệt, nạp JSON + prov_set không lộ secret ra log/DOM/localStorage kể cả khi RX echo ngược', async () => {
  const gw = await startTestGateway();
  try {
    const fakeSerial = createFakeSerialPort({ vid: 0x303a, pid: 0x1001, echoRawSecrets: true });
    const ui = createFlashDomHarness({
      baseUrl: gw.baseUrl,
      serialMock: {
        requestPort: async () => fakeSerial.port
      }
    });

    await waitFor(() => ui.app.getStateSummary().packageVerified === true, 'load metadata');

    // 1. Khi chưa tích xác nhận đúng bo ES3C28P: nút nạp bị khóa cứng
    assert.equal(ui.elements.get('btn-ewt-activate').disabled, true);
    const blockedClick = ui.elements.get('ewt-install-btn').dispatch('click');
    assert.equal(blockedClick.prevented, true);
    assert.equal(blockedClick.stopped, true);

    // Tích xác nhận đúng bo ES3C28P -> mở khóa nút nạp
    ui.elements.get('confirm-board-es3c28p').checked = true;
    ui.elements.get('confirm-board-es3c28p').dispatch('change');
    assert.equal(ui.elements.get('btn-ewt-activate').disabled, false);

    // 2. Đối chiếu SHA-256 thật bằng WebCrypto trên trình duyệt cho đủ 4 file .bin
    const verifiedOk = await ui.app.verifyBrowserChecksums();
    assert.equal(verifiedOk, true);
    assert.equal(ui.app.getStateSummary().browserChecksumsVerified, true);

    // 3. Provision chế độ JSON Atomic với secret nhạy cảm + RX echo ngược
    const wifiSecret = 'WifiTopSecret!2026#VN';
    const tokenSecret = 'tok_es3c28p_prod_987654321_secret';

    ui.elements.get('prov-device-id').value = 'es3c28p-unit-01';
    ui.elements.get('prov-wifi-ssid').value = 'MRBIT_24GHZ_OFFICE';
    ui.elements.get('prov-wifi-pass').value = wifiSecret;
    ui.elements.get('prov-wifi-pass').dispatch('input');
    ui.elements.get('prov-device-token').value = tokenSecret;
    ui.elements.get('prov-device-token').dispatch('input');

    const provJsonOk = await ui.app.runProvision();
    assert.equal(provJsonOk, true);

    // Xác minh dữ liệu gửi xuống dây USB Serial là chuẩn xác
    assert.ok(fakeSerial.txLines.includes('MRBIT?'));
    const sentJsonLine = fakeSerial.txLines.find((l) => l.startsWith('{'));
    assert.ok(sentJsonLine, 'phải gửi gói JSON provision');
    const sentPayload = JSON.parse(sentJsonLine);
    assert.equal(sentPayload.op, 'provision');
    assert.equal(sentPayload.deviceId, 'es3c28p-unit-01');
    assert.equal(sentPayload.ssid, 'MRBIT_24GHZ_OFFICE');
    assert.equal(sentPayload.password, wifiSecret);
    assert.equal(sentPayload.token, tokenSecret);
    assert.equal(sentPayload.gwUrl, 'wss://mrbit-iot.onrender.com/ws/audio');
    assert.ok(fakeSerial.txLines.includes('prov_reboot'));

    // Xác minh ô nhập secret đã tự xóa trắng sau khi MRBIT SAVED
    assert.equal(ui.elements.get('prov-wifi-pass').value, '');
    assert.equal(ui.elements.get('prov-device-token').value, '');

    // 4. Provision chế độ từng khóa prov_set (kv) + cảnh báo khi cắm nhầm cầu UART ngoài (CH340 0x1A86)
    await ui.app.disconnectSerial(true);
    const bridgeSerial = createFakeSerialPort({ vid: 0x1a86, pid: 0x7523, echoRawSecrets: true });
    const wifiSecret2 = 'SecondWifiSecret$8899';
    const tokenSecret2 = 'tok_kv_mode_secret_1122334455';
    ui.elements.get('prov-protocol-mode').value = 'kv';
    ui.elements.get('prov-wifi-pass').value = wifiSecret2;
    ui.elements.get('prov-device-token').value = tokenSecret2;

    const provKvOk = await ui.app.runProvision(bridgeSerial.port);
    assert.equal(provKvOk, true);
    assert.ok(bridgeSerial.txLines.includes(`prov_set wifi_pass=${wifiSecret2}`));
    assert.ok(bridgeSerial.txLines.includes(`prov_set device_token=${tokenSecret2}`));
    assert.match(ui.elements.get('serial-log').textContent, /cầu UART ngoài/);

    // 5. KIỂM ĐỊNH ZERO-LEAK TUYỆT ĐỐI trên mọi bề mặt: Serial Log, Banner, Console, State, Storage
    assert.equal(ui.storageWrites.length, 0, 'tuyệt đối không được ghi localStorage/sessionStorage');
    const allPublicSurfaces = [
      ui.elements.get('serial-log').textContent,
      ui.elements.get('prov-status').textContent,
      ui.elements.get('flash-status').textContent,
      ui.elements.get('flash-stage-text').textContent,
      JSON.stringify(ui.app.getStateSummary()),
      ui.consoleLogs.join('\n')
    ].join('\n');

    for (const secret of [wifiSecret, tokenSecret, wifiSecret2, tokenSecret2]) {
      assert.equal(
        allPublicSurfaces.includes(secret),
        false,
        `RÒ RỈ BÍ MẬT "${secret}" ra giao diện hoặc log!`
      );
    }
    assert.match(ui.elements.get('serial-log').textContent, /\[REDACTED/);
    await ui.app.disconnectSerial(true);
  } finally {
    await gw.close();
  }
});

test('UI /mindmap-es3c28p: 5 nhánh tương tác lọc, tìm kiếm, đóng/mở và checklist tiến độ không ghi localStorage', () => {
  const html = fs.readFileSync(WEB_MINDMAP, 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);

  function makeCard(id, text) {
    const classes = new Set();
    const list = { hidden: false };
    const toggleBtn = {
      textContent: 'Thu gọn',
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; }
    };
    const subnode = {
      textContent: text,
      classes: new Set(),
      classList: {
        toggle(c, force) {
          if (force) subnode.classes.add(c);
          else subnode.classes.delete(c);
        },
        contains(c) { return subnode.classes.has(c); }
      }
    };
    const header = {
      handler: null,
      addEventListener(type, fn) { if (type === 'click') this.handler = fn; }
    };
    return {
      id,
      textContent: text,
      getAttribute: () => '#38bdf8',
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, width: 100, height: 80 }),
      classList: {
        toggle(c, force) {
          if (force) classes.add(c);
          else classes.delete(c);
        },
        contains(c) { return classes.has(c); }
      },
      querySelector(sel) {
        if (sel === '.node-list') return list;
        if (sel === '.branch-toggle') return toggleBtn;
        if (sel === '.branch-header') return header;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.subnode') return [subnode];
        return [];
      },
      _list: list,
      _subnode: subnode,
      _header: header
    };
  }

  const cards = [
    makeCard('branch-translate', 'Dịch hội thoại 2 chiều Half-Duplex PCM16'),
    makeCard('branch-flash', 'Nạp Firmware ESP32-S3 16MB 0x10000 SHA-256'),
    makeCard('branch-provision', 'Provision WiFi DEVICE_TOKEN MRBIT SAVED'),
    makeCard('branch-hwtest', 'ES8311 FM8002E ILI9341V FT6336G Mic Loa Màn Cảm ứng'),
    makeCard('branch-troubleshoot', 'Xử lý lỗi BOOT IO0 HTTP 401 WDT')
  ];

  const pills = ['all', ...cards.map((c) => c.id)].map((filterId) => ({
    attrs: { 'data-branch-filter': filterId, 'aria-pressed': filterId === 'all' ? 'true' : 'false' },
    handler: null,
    getAttribute(k) { return this.attrs[k]; },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(type, fn) { if (type === 'click') this.handler = fn; }
  }));

  const checks = [0, 1, 2, 3, 4].map(() => ({
    checked: false,
    handler: null,
    addEventListener(type, fn) { if (type === 'change') this.handler = fn; }
  }));

  const searchInput = {
    value: '',
    handler: null,
    addEventListener(type, fn) { if (type === 'input') this.handler = fn; }
  };
  const btnExpand = { handler: null, addEventListener(t, fn) { if (t === 'click') this.handler = fn; } };
  const btnCollapse = { handler: null, addEventListener(t, fn) { if (t === 'click') this.handler = fn; } };
  const progressEl = { textContent: '' };

  const byId = {
    'mindmap-stage': { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 700 }) },
    'mindmap-svg': { innerHTML: '', setAttribute() {} },
    'mindmap-root': { getBoundingClientRect: () => ({ left: 500, right: 700, top: 250, width: 200, height: 180 }) },
    'mindmap-search': searchInput,
    'btn-expand-all': btnExpand,
    'btn-collapse-all': btnCollapse,
    'checklist-progress': progressEl
  };
  for (const c of cards) byId[c.id] = c;

  const ctx = vm.createContext({
    window: { addEventListener() {} },
    document: {
      getElementById: (id) => byId[id] || null,
      querySelectorAll: (sel) => {
        if (sel === '[data-branch-filter]') return pills;
        if (sel === '.branch-card') return cards;
        if (sel === '.op-check') return checks;
        return [];
      }
    },
    setTimeout: (fn) => { fn(); return 0; }
  });

  vm.runInContext(scripts[0][1], ctx, { filename: 'web-mindmap-inline.js' });

  // Thu gọn tất cả -> tìm kiếm FT6336G tự bung đúng nhánh 4
  btnCollapse.handler();
  assert.equal(cards[3]._list.hidden, true);
  searchInput.value = 'ft6336g';
  searchInput.handler();
  assert.equal(cards[3]._list.hidden, false);
  assert.equal(cards[3]._subnode.classList.contains('search-hit'), true);
  assert.equal(cards[0].classList.contains('dimmed'), true);

  // Lọc nhánh 5 (Xử lý lỗi)
  searchInput.value = '';
  pills[5].handler();
  assert.equal(cards[4].classList.contains('focused'), true);
  assert.equal(cards[1].classList.contains('dimmed'), true);

  // Checklist tiến độ phiên
  checks[0].checked = true;
  checks[2].checked = true;
  checks[0].handler();
  assert.equal(progressEl.textContent, 'Tiến độ phiên: 2/5 mục');
});


test('only one published ES3C28P package and manifest digest covers metadata', t => {
  assert.equal(fs.existsSync(path.resolve(FIRMWARE_DIR, '../../es3c28p/firmware.bin')), false);
  const dir = copyFirmwareDirToTemp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file));
  manifest.version = 'tampered';
  fs.writeFileSync(file, JSON.stringify(manifest));
  assert.equal(verifyFirmwarePackage(dir).code, 'manifest_checksum_mismatch');
  manifest.otaVersion++;
  fs.writeFileSync(file, JSON.stringify(manifest));
  assert.equal(verifyFirmwarePackage(dir).code, 'build_guard');
});

test('repack refuses unguarded apps and preserves the published package on rejection', t => {
  const dir = copyFirmwareDirToTemp();
  const out = copyFirmwareDirToTemp();
  t.after(() => {
    for (const tmp of [dir, out]) fs.rmSync(tmp, { recursive: true, force: true });
  });
  fs.copyFileSync(path.join(dir, 'bootloader.bin'), path.join(dir, 'firmware.bin'));
  assert.throws(() => packageEs3c28pFirmware({ buildDir: dir, outDir: out, bootApp0Path: path.join(dir, 'boot_app0.bin') }), /guarded/);
  assert.equal(verifyFirmwarePackage(out).ok, true);
});

test('reject extra raw or Base64 images before publishing and serving', t => {
  const dir = copyFirmwareDirToTemp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['firmware.bin.b64', 'backup.bin']) {
    const extra = path.join(dir, name);
    fs.writeFileSync(extra, 'unexpected');
    assert.equal(verifyFirmwarePackage(dir).code, 'extra_image');
    assert.throws(() => packageEs3c28pFirmware({ buildDir: FIRMWARE_DIR, outDir: dir, bootApp0Path: path.join(FIRMWARE_DIR, 'boot_app0.bin') }), /Extra firmware/);
    fs.unlinkSync(extra);
    assert.equal(verifyFirmwarePackage(dir).ok, true);
  }
});

test('same release inputs produce identical bytes, manifest and sums regardless of packaging time and output directory', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iot-repro-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const before = process.env.SOURCE_DATE_EPOCH;
  delete process.env.SOURCE_DATE_EPOCH;
  t.after(() => { if (before === undefined) delete process.env.SOURCE_DATE_EPOCH; else process.env.SOURCE_DATE_EPOCH = before; });
  const pack = name => packageEs3c28pFirmware({ buildDir: FIRMWARE_DIR, outDir: path.join(root, name),
    bootApp0Path: path.join(FIRMWARE_DIR, 'boot_app0.bin') });
  assert.equal(pack('first').ok, true);
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(Date.UTC(2030, 0, 1));
  assert.equal(pack('second').ok, true);
  for (const name of ['firmware.bin', 'manifest.json', 'SHA256SUMS', 'bootloader.bin', 'partitions.bin', 'boot_app0.bin']) {
    assert.deepEqual(fs.readFileSync(path.join(root, 'first', name)), fs.readFileSync(path.join(root, 'second', name)));
  }
  process.env.SOURCE_DATE_EPOCH = 'not-an-epoch';
  assert.throws(() => pack('invalid'), /SOURCE_DATE_EPOCH/);
});

test('release marker, manifest epoch and all six published files match the packager', t => {
  const dir = copyFirmwareDirToTemp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { buildDir: FIRMWARE_DIR, outDir: dir, bootApp0Path: path.join(FIRMWARE_DIR, 'boot_app0.bin') };
  const epoch = fs.readFileSync(path.resolve(__dirname, '../firmware/release-epoch.txt'), 'utf8').trim();
  const pkg = packageEs3c28pFirmware(options);
  assert.equal(pkg.board.generatedAt, new Date(Number(epoch) * 1000).toISOString());
  const names = fs.readdirSync(dir);
  assert.equal(names.length, 6);
  for (const name of names) assert.deepEqual(fs.readFileSync(path.join(dir, name)), fs.readFileSync(path.join(FIRMWARE_DIR, name)));
  const file = path.join(dir, 'firmware.bin');
  const app = fs.readFileSync(file);
  const marker = 'MRBIT ES3C28P NVS-ONLY ' + pkg.otaVersion;
  const index = app.indexOf(marker);
  assert.notEqual(index, -1);
  app.write('MRBIT ES3C28P NVS-ONLY ' + (pkg.otaVersion - 1), index);
  fs.writeFileSync(file, app);
  assert.throws(() => packageEs3c28pFirmware({ ...options, buildDir: dir, outDir: path.join(dir, 'out') }), /Stale firmware/);
  assert.throws(() => packageEs3c28pFirmware({ ...options, bootApp0Path: path.join(dir, 'missing') }), /boot_app0/);
});

test('UI /flash claim token UX: strips Bearer prefix, rejects invalid chars, clarifies 401, and redacts error banners', async () => {
  const gw = await startTestGateway();
  try {
    const ui = createFlashDomHarness({
      baseUrl: gw.baseUrl,
      serialMock: { async requestPort() { throw new Error('unexpected serial'); } }
    });
    const claimInput = ui.elements.get('prov-claim-token');
    const claimBtn = ui.elements.get('btn-prov-claim-fill');
    const statusEl = ui.elements.get('prov-status');

    // 1. Invalid token containing whitespace is rejected client-side without leaking token
    const badToken = 'bad token with spaces';
    claimInput.value = badToken;
    claimBtn.dispatch('click');
    await waitFor(() => statusEl.textContent.includes('Token xác thực không hợp lệ'), 'invalid token warning');
    assert.equal(statusEl.textContent.includes(badToken), false);

    // 2. Wrong token with pasted "Bearer " prefix produces clear 401 UX without leaking secret
    const wrongSecret = 'wrong-secret-token-xyz-123';
    claimInput.value = `Bearer ${wrongSecret}`;
    claimBtn.dispatch('click');
    await waitFor(() => statusEl.textContent.includes('không hợp lệ hoặc thiếu'), 'wrong token 401 banner');
    assert.equal(statusEl.textContent.includes(wrongSecret), false);

    // 3. Valid token with pasted "Bearer " prefix succeeds and fills WiFi while clearing claim token
    claimInput.value = 'Bearer prov-admin-token-998877';
    claimBtn.dispatch('click');
    await waitFor(() => ui.elements.get('prov-wifi-ssid').value === 'MRBIT_LAB_24G', 'claim wifi fill');
    assert.equal(claimInput.value, '');
    assert.equal(statusEl.textContent.includes('prov-admin-token-998877'), false);
    assert.equal(ui.elements.get('serial-log').textContent.includes('prov-admin-token-998877'), false);

    // 4. Error banner redacts sensitive token echoed in error message from runProvision
    const echoedSecret = 'tok_echoed_banner_secret_9876';
    ui.elements.get('prov-device-id').value = 'es3c28p-unit-02';
    ui.elements.get('prov-wifi-ssid').value = 'MRBIT_24GHZ';
    ui.elements.get('prov-wifi-pass').value = 'WifiSecret!9876';
    ui.elements.get('prov-device-token').value = echoedSecret;
    const ok = await ui.app.runProvision({
      getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
      async open() { throw new Error('boom ' + echoedSecret); }
    });
    assert.equal(ok, false);
    assert.equal(statusEl.textContent.includes(echoedSecret), false);
    assert.match(statusEl.textContent, /\[REDACTED\]/);
  } finally {
    await gw.close();
  }
});
