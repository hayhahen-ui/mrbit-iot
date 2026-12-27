'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkBlock } = require('../tools/check-block');

const tap = `# tests 136
# suites 0
# pass 136
# fail 0
# cancelled 0
# skipped 0
# todo 0
`;
const host = `test_app_protocol: 90 checks, 0 failures
test_ui_model: 22 checks, 0 failures
test_board_pins: 46 checks, 0 failures
`;

test('BLOCK compares each external figure against the measured suite by name', () => {
  const measured = checkBlock(tap, host);
  assert.deepEqual(measured, { node: 136, test_board_pins: 46, test_app_protocol: 90 });
  const claims = { node: 134, test_board_pins: 50, test_app_protocol: 91 };
  for (const [name, value] of Object.entries(claims)) {
    assert.throws(() => checkBlock(tap, host, { ...measured, [name]: value }), { code: 'ERR_ASSERTION' });
  }
});

test('BLOCK rejects incomplete, duplicate, failed and inconsistent runs', () => {
  assert.throws(() => checkBlock(tap.replace('tests 136', 'tests 134').replace('pass 136', 'pass 132'), host));
  assert.throws(() => checkBlock(tap.replace('# todo 0', ''), host));
  assert.throws(() => checkBlock(tap + tap, host));
  assert.throws(() => checkBlock(tap.replace('pass 136', 'pass 135').replace('skipped 0', 'skipped 1'), host));
  assert.throws(() => checkBlock(tap, host.replace('0 failures', '1 failures')));
  assert.throws(() => checkBlock(tap, host + host));
  assert.throws(() => checkBlock(tap, host.replace('test_app_protocol', 'test_other')));
});
