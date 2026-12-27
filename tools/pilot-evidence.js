'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { verifyFirmwarePackage } = require('../server/es3c28p-firmware');

function passed(suite) {
  return Number.isSafeInteger(suite?.total) && suite.total > 0 && suite.total === suite.passed;
}

// Evaluate a single run against the actual package. Never infer a hardware
// result from a successful build or let later evidence fill a missing step.
function pilotLevel(report, firmware) {
  if (!firmware?.verified || !/^[a-f0-9]{64}$/.test(firmware.manifestSha256) ||
      report?.manifestSha256 !== firmware.manifestSha256) return 0;
  if (![report.node, report.cpp, report.c, report.unity].every(passed)) return 0;
  const board = report.board;
  const app = firmware.parts.find(part => part.name === 'app');
  if (!app || board?.readbackSha256 !== app.sha256 || board.bootVersion !== firmware.otaVersion ||
      board.audioLoopback !== true) return 1;
  const link = report.wss;
  const funnel = ['attempts', 'tls', 'upgraded', 'hello', 'ready', 'stable'].map(k => link?.[k]);
  if (!funnel.every((n, i) => Number.isSafeInteger(n) && n > 0 && (!i || n <= funnel[i - 1])) ||
      link.deadLinkRecovered !== true || link.invalidTokenRejected !== true) return 2;
  const ota = report.ota;
  if (ota?.installedVersion !== firmware.otaVersion || ota.floorReadback !== firmware.otaVersion ||
      ota.badSignatureRejected !== true || ota.downgradeRejected !== true ||
      ota.powerLossSafe !== true || !passed(report.voiceTurns)) return 3;
  return 4;
}

if (require.main === module) {
  const firmware = verifyFirmwarePackage(path.join(__dirname, '../web/firmware/es3c28p'));
  const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const level = pilotLevel(report, firmware);
  console.log(JSON.stringify({ level, manifestSha256: firmware.manifestSha256 }));
  if (level < 4) process.exitCode = 1;
}

module.exports = { pilotLevel };
