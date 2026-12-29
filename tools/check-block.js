'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// River/GPT BLOCK comparisons from b36e13e. The external figures 134/50/91
// have no authoritative suite mapping. Pin only counts reproduced at dcf5a05.
const files = [
  'conversation', 'conversation-replay', 'device', 'gateway',
  'langdetect', 'models', 'provision', 'quality'
].map(name => `test/${name}.test.js`);
const baseline = { node: 136, test_board_pins: 46, test_app_protocol: 90 };

function checkBlock(tap, host, expected = baseline) {
  const counts = {};
  for (const [, key, value] of tap.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\r?$/gm)) {
    assert.ok(!Object.hasOwn(counts, key), `Duplicate TAP field: ${key}`);
    counts[key] = Number(value);
  }
  const { tests, pass, fail, cancelled, skipped, todo } = counts;
  assert.equal(tests, pass + fail + cancelled + skipped + todo, 'Incomplete or inconsistent TAP totals');
  assert.equal(pass, tests, 'Some Node tests did not pass');

  const actual = { node: tests };
  for (const [, name, checks, failures] of host.matchAll(/^(test_\w+): (\d+) checks, (\d+) failures\r?$/gm)) {
    assert.equal(Number(failures), 0, `${name} failed`);
    if (!Object.hasOwn(baseline, name)) continue;
    assert.ok(!Object.hasOwn(actual, name), `Duplicate host suite: ${name}`);
    actual[name] = Number(checks);
  }
  assert.deepEqual(actual, expected);
  return actual;
}

if (require.main === module) {
  const tap = execFileSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { encoding: 'utf8' });
  // Build fresh binaries without overwriting a developer's local firmware builds.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-block-'));
  try {
    fs.cpSync('firmware/host-protocol', dir, { recursive: true });
    const host = execFileSync('make', ['-B', '-C', path.join(dir, 'host_test'), 'test'], { encoding: 'utf8' });
    console.log('BLOCK', checkBlock(tap, host));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { checkBlock };
