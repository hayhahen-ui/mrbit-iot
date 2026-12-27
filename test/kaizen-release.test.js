'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createOtaManifest } = require('../tools/create-ota-manifest');
const { pilotEvidence } = require('../tools/pilot-evidence');

test('OTA manifest uses a bounded S3 app, image secure version, length and SHA-256', () => {
  const fixture = Buffer.alloc(256);
  fixture[0] = 0xe9;
  fixture[1] = 1;
  fixture[3] = 0x40;
  fixture.writeUInt16LE(9, 12);
  fixture.writeUInt32LE(0xabcd5432, 32);
  assert.throws(() => createOtaManifest(fixture), /secure_version/);
  fixture.writeUInt32LE(5, 36);
  const manifest = createOtaManifest(fixture);
  assert.equal(manifest.length, 44);
  assert.equal(manifest.subarray(0, 4).toString(), 'MRO1');
  assert.equal(manifest.readUInt32BE(4), 5);
  assert.equal(manifest.readUInt32BE(8), 256);
  assert.deepEqual(manifest.subarray(12), createHash('sha256').update(fixture).digest());
  fixture[3] = 0x30;
  assert.throws(() => createOtaManifest(fixture), /image_description/);
});

test('pilot evidence does not promote across tiers, artifacts or failed tests', () => {
  const sha = 'a'.repeat(64);
  const pass = { artifactSha256: sha, total: 1, passed: 1, ref: 'fixture:logs' };
  const report = { artifactSha256: sha, checks: { compile: pass, manifest_sha: pass, credential_guard: pass,
    node: pass, cpp: pass, c: pass, unity: { ...pass, artifactSha256: 'b'.repeat(64) }, operator_review: pass } };
  assert.deepEqual(pilotEvidence(report), { level: 'build', missing: ['unity'] });
  report.checks.unity = { ...pass, passed: 0 };
  assert.deepEqual(pilotEvidence(report), { level: 'build', missing: ['unity'] });
  report.checks.unity = pass;
  assert.equal(pilotEvidence(report).level, 'host');
  assert.ok(pilotEvidence(report).missing.includes('ota_power_loss'));
});
