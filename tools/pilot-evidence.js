#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const ladder = Object.freeze([
  ['build', ['compile', 'manifest_sha', 'credential_guard']],
  ['host', ['node', 'cpp', 'c', 'unity']],
  ['bench', ['es3c28p', 'wss_link_loss', 'ota_power_loss', 'ota_downgrade', 'ptt_mute']],
  ['pilot', ['window', 'funnel', 'stop_criteria', 'operator_review']]
]);
const digest = /^[a-f0-9]{64}$/;

// A schema/completeness gate, not hardware attestation. Reviewers still need
// to verify the referenced evidence and that it describes the named image.
function pilotEvidence(report) {
  if (typeof report?.artifactSha256 !== 'string' || !digest.test(report.artifactSha256)) {
    return { level: 'none', missing: ['artifactSha256'] };
  }
  let level = 'none';
  for (const [next, keys] of ladder) {
    const missing = keys.filter(key => {
      const item = Object.hasOwn(report.checks ?? {}, key) && report.checks[key];
      return !item || item.artifactSha256 !== report.artifactSha256 ||
        !Number.isSafeInteger(item.total) || item.total < 1 || item.passed !== item.total ||
        typeof item.ref !== 'string' || !item.ref.trim();
    });
    if (missing.length) return { level, missing };
    level = next;
  }
  return { level, missing: [] };
}

if (require.main === module) {
  const [reportFile] = process.argv.slice(2);
  if (!reportFile) throw new Error('usage: pilot-evidence.js report.json');
  const result = pilotEvidence(JSON.parse(fs.readFileSync(reportFile, 'utf8')));
  console.log(JSON.stringify(result));
  if (result.level !== 'pilot') process.exitCode = 1;
}
module.exports = { pilotEvidence };
