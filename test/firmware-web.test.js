'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { inflateSync } = require('node:zlib');
const vm = require('node:vm');
const { createServer } = require('../server/gateway');

const script = readFileSync(require.resolve('../web/firmware.js'), 'utf8');
function page(port, overrides = {}) {
  const nodes = {};
  function select(key) {
    return nodes[key] ??= { textContent: '', value: '', disabled: false };
  }
  select('fieldset').querySelectorAll = () => ['#deviceId', '#ssid', '#password', '#token'].map(select);
  vm.runInNewContext(script.replace(/^import .*;/, ''), {
    document: { querySelector: select },
    window: { isSecureContext: true, addEventListener() {} },
    navigator: { serial: { requestPort: async () => port } },
    crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, ...overrides
  });
  return select;
}

test('gateway serves verified S3 package, rejects wrong chip or capacity before flash', async t => {
  const server = createServer({ env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const get = path => fetch('http://127.0.0.1:' + server.address().port + path);
  assert.match(await (await get('/')).text(), /href="\/firmware"/);
  assert.match((await get('/firmware')).headers.get('content-security-policy'), /form-action 'none'/);
  assert.match(await (await get('/guide')).text(), /<details/);
  assert.equal((await get('/es3c28p/secrets.h')).status, 404);
  const bundle = await (await get('/esptool.js')).text();
  const { ESPLoader, Transport } = await import('data:text/javascript;base64,' + Buffer.from(bundle).toString('base64'));
  const writes = new Map();
  let chip = 'ESP32';
  let capacity = 16384;
  // Exercise real compression, file order and MD5 verification with a simulated flash chip.
  class Loader extends ESPLoader {
    info() {}
    async main() {
      this.chip = { CHIP_NAME: chip, BOOTLOADER_FLASH_OFFSET: 0 };
      this.FLASH_WRITE_SIZE = 16384;
    }
    async getFlashSize() { return capacity; }
    async flashDeflBegin(size, compressed, address) {
      this.blocks = [];
      writes.set(address, this.blocks);
      return Math.ceil(compressed / this.FLASH_WRITE_SIZE);
    }
    async flashDeflBlock(block) { this.blocks.push(block); }
    async flashMd5sum(address) {
      return createHash('md5').update(inflateSync(Buffer.concat(writes.get(address)))).digest('hex');
    }
    async after() {}
  }
  const port = { getInfo: () => ({}), close: async () => {} };
  const ui = page(port, { ESPLoader: Loader, Transport, fetch: get });
  async function flash() {
    ui('#confirm').checked = true;
    ui('#confirm').onchange();
    await ui('#flash').onclick();
  }
  await flash();
  assert.equal(writes.size, 0);
  chip = 'ESP32-S3';
  capacity = 8192;
  await flash();
  assert.equal(writes.size, 0);
  capacity = 16384;
  await flash();
  assert.equal(ui('progress').value, 100, ui('#status').textContent);
  assert.deepEqual([...writes.keys()], [0, 0x8000, 0xe000, 0x10000]);
  const image = address => inflateSync(Buffer.concat(writes.get(address)));
  assert.equal(image(0).readUInt16LE(12), 9);
  assert.equal(image(0)[3] >> 4, 4);
  assert.equal(image(0x8000).readUInt32LE(68), 0x10000);
  assert.ok(image(0x10000).includes('MRBIT ES3C28P WEB READY'));
});

test('serial-only provision filters echoes, clears fields and reboots only after NVS ACK', async () => {
  let input;
  let saved = false;
  let rebooted = false;
  let payload;
  const requests = [];
  const port = {
    open: async () => {},
    close: async () => {},
    readable: new ReadableStream({ start(controller) { input = controller; } }),
    writable: new WritableStream({
      write(bytes) {
        const line = new TextDecoder().decode(bytes).trim();
        if (line === 'prov_reboot') {
          rebooted = true;
        } else if (line === 'MRBIT WEB?') {
          input.enqueue(Buffer.from('MRBIT ES3C28P '));
          input.enqueue(Buffer.from('WEB READY\r\n'));
        } else {
          payload = JSON.parse(line);
          input.enqueue(bytes);
          input.enqueue(Buffer.from(saved ? 'MRBIT SAVED\n' : 'MRBIT INVALID\n'));
        }
      }
    })
  };
  const ui = page(port, { fetch: (...args) => requests.push(args) });
  assert.equal(ui('fieldset').disabled, true);
  await ui('#connect').onclick();
  assert.equal(ui('fieldset').disabled, false);
  const token = randomBytes(20).toString('hex');
  const password = randomBytes(10).toString('hex');
  for (saved of [false, true]) {
    ui('#deviceId').value = 'demo-123';
    ui('#ssid').value = 'Thử "WiFi"';
    ui('#password').value = password;
    ui('#token').value = token;
    await ui('#save').onclick();
    assert.equal(rebooted, saved);
    assert.equal(payload.token, token);
    assert.equal(payload.password, password);
    assert.equal(payload.ssid, 'Thử "WiFi"');
    for (const field of ['#token', '#password', '#ssid']) assert.equal(ui(field).value, '');
    for (const secret of [token, password, payload.ssid]) assert.ok(!ui('#log').textContent.includes(secret));
  }
  assert.deepEqual(requests, []);
  await ui('#connect').onclick();
});
