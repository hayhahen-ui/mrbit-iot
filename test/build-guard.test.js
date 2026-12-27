'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('firmware preprocessor rejects credential overlays and insecure or cellular flags', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function preprocess(flags = []) {
    return spawnSync(process.env.CXX || 'g++', [
      '-std=c++17', '-E', '-x', 'c++', '-I', path.resolve(__dirname, '../firmware/include'),
      '-I', dir, ...flags, '-'
    ], { input: '#include "config.h"\n', encoding: 'utf8' });
  }
  assert.equal(preprocess().status, 0);
  for (const flag of ['DEVICE_TOKEN', 'WIFI_PASSWORD', 'MRBIT_ALLOW_INSECURE',
    'MRBIT_ENABLE_TX', 'MRBIT_ENABLE_LTE', 'MRBIT_ENABLE_5G']) {
    const result = preprocess(['-D' + flag]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Only runtime provisioning/);
  }
  for (const header of ['secrets.h', 'gateway_ca_local.h']) {
    const file = path.join(dir, header);
    fs.writeFileSync(file, '');
    const result = preprocess();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Remove local credential headers/);
    fs.unlinkSync(file);
  }
});
