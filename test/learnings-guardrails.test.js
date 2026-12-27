'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  checkJsRequireCycles,
  checkCIncludeCycles,
  reconcileTapOutput,
  reconcileCppHostOutput,
  reconcileCHostProtocolOutput,
  checkLearningsDocs
} = require('../tools/check-learnings-guardrails');

const REPO_ROOT = path.resolve(__dirname, '..');

test('guardrail: server/ has zero JS require cycles', () => {
  const res = checkJsRequireCycles(path.join(REPO_ROOT, 'server'), REPO_ROOT);
  assert.ok(res.fileCount >= 15, `expected server/ JS files, got ${res.fileCount}`);
  assert.equal(res.ok, true, `unexpected JS cycles: ${JSON.stringify(res.cycles)}`);
  assert.deepEqual(res.cycles, []);
});

test('guardrail: firmware/host-protocol and firmware/{include,src} have zero C/C++ include cycles', () => {
  const hostProto = checkCIncludeCycles([
    path.join(REPO_ROOT, 'firmware', 'host-protocol', 'include'),
    path.join(REPO_ROOT, 'firmware', 'host-protocol', 'src')
  ], REPO_ROOT);
  assert.ok(hostProto.fileCount >= 8, `expected host-protocol files, got ${hostProto.fileCount}`);
  assert.equal(hostProto.ok, true, `unexpected host-protocol cycles: ${JSON.stringify(hostProto.cycles)}`);
  assert.deepEqual(hostProto.cycles, []);

  const fw = checkCIncludeCycles([
    path.join(REPO_ROOT, 'firmware', 'include'),
    path.join(REPO_ROOT, 'firmware', 'src')
  ], REPO_ROOT);
  assert.ok(fw.fileCount >= 20, `expected firmware files, got ${fw.fileCount}`);
  assert.equal(fw.ok, true, `unexpected firmware cycles: ${JSON.stringify(fw.cycles)}`);
  assert.deepEqual(fw.cycles, []);
});

test('guardrail: JS cycle detector catches direct and indirect cycles and ignores commented requires', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-js-cycle-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.js'), "const url = 'https://example.com'; const b = require('./b'); module.exports = { url, b };\n");
    fs.writeFileSync(path.join(dir, 'b.js'), "const c = require('./c'); module.exports = c;\n");
    fs.writeFileSync(path.join(dir, 'c.js'), "const a = require('./a'); module.exports = a;\n");
    const bad = checkJsRequireCycles(dir, dir);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.cycles, [['a.js', 'b.js', 'c.js', 'a.js']]);

    fs.writeFileSync(path.join(dir, 'c.js'), "// const a = require('./a');\nmodule.exports = { ok: true };\n");
    const good = checkJsRequireCycles(dir, dir);
    assert.equal(good.ok, true);
    assert.deepEqual(good.cycles, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('guardrail: C/C++ cycle detector catches header include cycles and ignores commented includes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-c-cycle-'));
  try {
    fs.writeFileSync(path.join(dir, 'alpha.h'), '#pragma once\n#include "beta.h"\n');
    fs.writeFileSync(path.join(dir, 'beta.h'), '#pragma once\n#include "alpha.h"\n');
    const bad = checkCIncludeCycles([dir], dir);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.cycles, [['alpha.h', 'beta.h', 'alpha.h']]);

    fs.writeFileSync(path.join(dir, 'beta.h'), '#pragma once\n/* #include "alpha.h" */\n');
    const good = checkCIncludeCycles([dir], dir);
    assert.equal(good.ok, true);
    assert.deepEqual(good.cycles, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('guardrail: TAP count reconciliation passes matching totals and catches 132!=134 mismatches', () => {
  const validTap = [
    'TAP version 13',
    '# tests 134',
    '# suites 0',
    '# pass 134',
    '# fail 0',
    '# cancelled 0',
    '# skipped 0',
    '# todo 0'
  ].join('\n');
  const ok = reconcileTapOutput(validTap, 134);
  assert.equal(ok.ok, true);
  assert.equal(ok.counts.tests, 134);

  const wrongExpected = reconcileTapOutput(validTap, 132);
  assert.equal(wrongExpected.ok, false);
  assert.match(wrongExpected.errors[0], /Expected total tests=132, got tests=134/);

  const badSum = reconcileTapOutput(validTap.replace('# pass 134', '# pass 132'));
  assert.equal(badSum.ok, false);
  assert.match(badSum.errors[0], /tests=134 != sum=132/);

  const hasFail = reconcileTapOutput(validTap.replace('# pass 134\n# fail 0', '# pass 133\n# fail 1'));
  assert.equal(hasFail.ok, false);
  assert.match(hasFail.errors.join(' '), /fail=1/);
});

test('guardrail: host test output reconciliation verifies C++ and C summaries', () => {
  const cppOk = reconcileCppHostOutput('test_fsm: OK\ntest_protocol: OK\nHOST TESTS OK\n');
  assert.equal(cppOk.ok, true);
  assert.equal(cppOk.suiteCount, 2);
  assert.equal(reconcileCppHostOutput('test_fsm: OK\n').ok, false);

  const cOk = reconcileCHostProtocolOutput('test_ws_proto: 85 checks, 0 failures\ntest_json_lite: 27 checks, 0 failures\n');
  assert.equal(cOk.ok, true);
  assert.equal(cOk.totalChecks, 112);
  assert.equal(cOk.totalFailures, 0);
  assert.equal(reconcileCHostProtocolOutput('test_ws_proto: 85 checks, 1 failures\n').ok, false);
});

test('guardrail: learnings doc and PR template contain required SHAs and review checklist items', () => {
  const res = checkLearningsDocs(REPO_ROOT);
  assert.equal(res.ok, true, res.errors.join('; '));
});
