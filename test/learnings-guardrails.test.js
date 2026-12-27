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

test('guardrail: expected-count manifest enforces Node file count, C++ suite count, and C per-suite checks', () => {
  const {
    loadManifest,
    checkTestFileDiscovery
  } = require('../tools/check-learnings-guardrails');
  const manifest = loadManifest(path.join(REPO_ROOT, 'tools', 'expected-test-counts.json'));
  const filesOk = checkTestFileDiscovery(REPO_ROOT, manifest);
  assert.equal(filesOk.ok, true, filesOk.errors.join('; '));

  const filesDrift = checkTestFileDiscovery(REPO_ROOT, { node: { testFileCount: manifest.node.testFileCount + 1 } });
  assert.equal(filesDrift.ok, false);
  assert.match(filesDrift.errors[0], /Expected \d+ Node test files/);

  const cppMismatch = reconcileCppHostOutput('test_fsm: OK\nHOST TESTS OK\n', 12);
  assert.equal(cppMismatch.ok, false);
  assert.match(cppMismatch.errors[0], /suiteCount=12, got 1/);

  const realC = [
    'test_ws_proto: 85 checks, 0 failures',
    'test_json_lite: 27 checks, 0 failures',
    'test_app_protocol: 90 checks, 0 failures',
    'test_ui_model: 22 checks, 0 failures',
    'test_board_pins: 46 checks, 0 failures'
  ].join('\n');
  assert.equal(reconcileCHostProtocolOutput(realC, manifest.cHostProtocol).ok, true);

  const c91Mismatch = reconcileCHostProtocolOutput(realC, {
    totalChecks: 270,
    suites: { ...manifest.cHostProtocol.suites, test_app_protocol: 91 }
  });
  assert.equal(c91Mismatch.ok, false);
  assert.match(c91Mismatch.errors[0], /test_app_protocol=91 checks, got 90/);
});

test('guardrail: env sync passes on real repo and fails on missing auth vars, hardcoded secrets, or limit drift', () => {
  const { checkEnvSync } = require('../tools/check-learnings-guardrails');
  const real = checkEnvSync(REPO_ROOT);
  assert.equal(real.ok, true, real.errors.join('; '));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-env-sync-'));
  try {
    fs.mkdirSync(path.join(dir, 'server'));
    const envExample = fs.readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8');
    const renderYaml = fs.readFileSync(path.join(REPO_ROOT, 'render.yaml'), 'utf8');
    fs.writeFileSync(path.join(dir, 'server', 'sample.js'), [
      'AUTH_SESSION_SECRET',
      'AUTH_SESSION_TTL_SECONDS',
      'AUTH_LOGIN_RATE_LIMIT_WINDOW_MS',
      'AUTH_LOGIN_RATE_LIMIT_MAX',
      'AUTH_LOGIN_RATE_LIMIT_GLOBAL_MAX',
      'AUTH_SESSION_STATUS_RATE_LIMIT_MAX',
      'TRANSLATE_ACCESS_TOKEN',
      'PROVISION_ACCESS_TOKEN',
      'TRUST_PROXY_HOPS'
    ].map(k => `void env.${k};`).join('\n'));

    // Missing AUTH_SESSION_SECRET in render.yaml fails
    fs.writeFileSync(path.join(dir, '.env.example'), envExample);
    fs.writeFileSync(path.join(dir, 'render.yaml'), renderYaml.replace(/\s+- key: AUTH_SESSION_SECRET\n\s+generateValue: true\n/, '\n'));
    const missing = checkEnvSync(dir);
    assert.equal(missing.ok, false);
    assert.match(missing.errors.join(' '), /render\.yaml missing required var: AUTH_SESSION_SECRET/);

    // Hardcoded secret value in render.yaml fails
    fs.writeFileSync(path.join(dir, 'render.yaml'), renderYaml.replace('generateValue: true', 'value: "not-allowed"'));
    const hardcoded = checkEnvSync(dir);
    assert.equal(hardcoded.ok, false);
    assert.match(hardcoded.errors.join(' '), /must use sync:false or generateValue:true/);

    // Drifted TTL value in .env.example fails
    fs.writeFileSync(path.join(dir, 'render.yaml'), renderYaml);
    fs.writeFileSync(path.join(dir, '.env.example'), envExample.replace('AUTH_SESSION_TTL_SECONDS=1200', 'AUTH_SESSION_TTL_SECONDS=9999'));
    const drifted = checkEnvSync(dir);
    assert.equal(drifted.ok, false);
    assert.match(drifted.errors.join(' '), /AUTH_SESSION_TTL_SECONDS=9999 drifted from server\/limits\.js default 1200/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('guardrail: tracked-file secret scan passes on repo and flags synthetic secret signatures', () => {
  const { checkTrackedSecrets, scanContentForSecrets } = require('../tools/check-learnings-guardrails');
  const real = checkTrackedSecrets(REPO_ROOT);
  assert.equal(real.ok, true, real.findings.join('; '));
  assert.ok(real.scannedCount >= 40);

  const fakeGh = 'ghp_' + 'A'.repeat(36);
  assert.ok(scanContentForSecrets('sample.js', `const tok = "${fakeGh}";`).length >= 1);
  assert.ok(scanContentForSecrets('sample.env', 'AUTH_SESSION_SECRET=' + 'x'.repeat(24)).length >= 1);
  assert.deepEqual(scanContentForSecrets('test/fixture.js', 'AUTH_SESSION_SECRET=' + 'x'.repeat(24)), []);
});
