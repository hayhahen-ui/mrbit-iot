'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyFirmwarePackage } = require('../server/es3c28p-firmware');

test('OTA parser preserves the P-256 signed bytes and binds version, size and app SHA-256', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-ota-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const parser = path.join(dir, 'parse');
  // Capture exactly the message and raw r||s passed to PSA by the firmware.
  const build = spawnSync(process.env.CXX || 'g++', [
    '-std=c++17', '-x', 'c++', '-I', path.resolve(__dirname, '../firmware/include'), '-', '-o', parser
  ], { encoding: 'utf8', input: `
    #include "ota_policy.h"
    #include <iostream>
    int main() {
      std::string input;
      ota::Release release;
      if (!std::getline(std::cin, input) || !ota::parse(input, release)) return 1;
      std::cout.write(reinterpret_cast<const char*>(release.signature), sizeof(release.signature));
      std::cout << release.message;
    }
  ` });
  assert.equal(build.status, 0, build.stderr);

  const pkg = verifyFirmwarePackage(path.resolve(__dirname, '../web/firmware/es3c28p'));
  assert.ok(pkg.ok);
  const app = pkg.parts.find(part => part.path === 'firmware.bin');
  const fields = [pkg.otaVersion, app.size, app.sha256];
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signature = crypto.sign('sha256', Buffer.from('MRBIT ES3C28P ' + fields.join(' ')),
    { key: privateKey, dsaEncoding: 'ieee-p1363' });

  function verify(values) {
    const result = spawnSync(parser, { input: values.join(' ') + ' ' + signature.toString('hex') });
    assert.equal(result.status, 0);
    return crypto.verify('sha256', result.stdout.subarray(64),
      { key: publicKey, dsaEncoding: 'ieee-p1363' }, result.stdout.subarray(0, 64));
  }
  assert.ok(verify(fields));
  assert.ok(!verify([pkg.otaVersion + 1, app.size, app.sha256]));
  assert.ok(!verify([pkg.otaVersion, app.size - 1, app.sha256]));
  assert.ok(!verify([pkg.otaVersion, app.size, '0'.repeat(64)]));
  signature[0] ^= 1;
  assert.ok(!verify(fields));
});
