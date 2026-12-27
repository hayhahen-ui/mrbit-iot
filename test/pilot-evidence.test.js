'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pilotLevel } = require('../tools/pilot-evidence');
const { verifyFirmwarePackage } = require('../server/es3c28p-firmware');

test('pilot requires contiguous evidence bound to the same manifest and app', () => {
  const firmware = verifyFirmwarePackage(path.resolve(__dirname, '../web/firmware/es3c28p'));
  const suite = { passed: 1, total: 1 };
  const report = { manifestSha256: firmware.manifestSha256, node: suite, cpp: suite, c: suite, unity: suite };
  assert.equal(pilotLevel(report, firmware), 1);
  report.board = {
    readbackSha256: firmware.parts.find(p => p.name === 'app').sha256,
    bootVersion: firmware.otaVersion, audioLoopback: true
  };
  assert.equal(pilotLevel(report, firmware), 2);
  report.wss = {
    attempts: 3, tls: 3, upgraded: 2, hello: 2, ready: 2, stable: 2,
    deadLinkRecovered: true, invalidTokenRejected: true
  };
  assert.equal(pilotLevel(report, firmware), 3);
  report.ota = {
    installedVersion: firmware.otaVersion, floorReadback: firmware.otaVersion,
    badSignatureRejected: true, downgradeRejected: true, powerLossSafe: true
  };
  report.voiceTurns = suite;
  assert.equal(pilotLevel(report, firmware), 4);
  report.ota.floorReadback--;
  assert.equal(pilotLevel(report, firmware), 3);
  report.wss.stable = 4;
  assert.equal(pilotLevel(report, firmware), 2);
  delete report.board;
  assert.equal(pilotLevel(report, firmware), 1);
  assert.equal(pilotLevel({ ...report, cpp: { total: 0, passed: 0 } }, firmware), 0);
  assert.equal(pilotLevel({ ...report, manifestSha256: 'old' }, firmware), 0);
});
