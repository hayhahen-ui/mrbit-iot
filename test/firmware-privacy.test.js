'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('firmware serial diagnostics never interpolate transcript or translation text', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../firmware/src/main.cpp'), 'utf8');
  assert.doesNotMatch(source, /Serial\.printf\("\[stt\].*m\.transcript/);
  assert.doesNotMatch(source, /Serial\.printf\("\[translation\].*m\.translated/);
  assert.match(source, /received turn=%s/);
});

test('firmware serial provisioning rejects non-string gwUrl and enforces strict wss/charset rules', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../firmware/src/main.cpp'), 'utf8');
  assert.match(source, /proto::jsonHasKey\(raw, "gwUrl"\)/);
  assert.match(source, /wsproto::parseWssUrl\(s, parsed\)/);
  assert.match(source, /isValidDeviceIdStr\(dev\.c_str\(\), dev\.size\(\)\)/);
  assert.match(source, /isValidTokenStr\(tok\.c_str\(\), tok\.size\(\)\)/);
  assert.match(source, /hasNoControlChars\(ssid\.c_str\(\), ssid\.size\(\)\)/);
});
