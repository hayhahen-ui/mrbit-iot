#!/usr/bin/env node
'use strict';

const fs = require('fs');
const crypto = require('node:crypto');
const os = require('os');
const { releaseTimestamp } = require('./release-epoch');
const path = require('path');
const {
  ES3C28P_EXPECTED_PARTS,
  hasExtraImage,
  sha256Hex,
  buildEs3c28pManifest,
  verifyFirmwarePackage
} = require('../server/es3c28p-firmware');

function findBootApp0Bin(explicitPath) {
  if (explicitPath) return fs.existsSync(explicitPath) ? explicitPath : null;
  const pioHome = process.env.PLATFORMIO_CORE_DIR || path.join(os.homedir(), '.platformio');
  const candidate = path.join(pioHome, 'packages', 'framework-arduinoespressif32', 'tools', 'partitions', 'boot_app0.bin');
  return fs.existsSync(candidate) ? candidate : null;
}

function packageEs3c28pFirmware(options = {}) {
  const outDir = path.resolve(options.outDir || path.join(__dirname, '..', 'web', 'firmware', 'es3c28p'));
  const parent = path.dirname(outDir);
  fs.mkdirSync(parent, { recursive: true });
  const temp = fs.mkdtempSync(path.join(parent, '.package-'));
  const stage = path.join(temp, 'verified');
  try {
    const verified = assemble({ ...options, outDir: stage });
    // Validate before publishing. Replace each file atomically, manifest last.
    // During a mixed generation the gateway's SHA checks reject the package.
    fs.mkdirSync(outDir, { recursive: true });
    if (hasExtraImage(outDir)) throw new Error('Extra firmware image in output directory');
    const files = [...verified.parts.map(part => part.path), 'SHA256SUMS', 'manifest.json'];
    for (const file of files) {
      fs.renameSync(path.join(stage, file), path.join(outDir, file));
    }
    return verified;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function assemble({
  buildDir = path.join(__dirname, '..', 'firmware', '.pio', 'build', 'es3c28p'),
  outDir,
  bootApp0Path = null,
  version = null
} = {}) {
  const generatedAt = releaseTimestamp();
  const policy = fs.readFileSync(path.join(__dirname, '../firmware/include/ota_policy.h'), 'utf8');
  const release = Number(/^#define MRBIT_RELEASE_NUMBER (\d+)$/m.exec(policy)?.[1]);
  const pkgVersion = version || require('../package.json').version;
  if (!pkgVersion) throw new Error('Missing package version');

  const resolvedBootApp0 = findBootApp0Bin(bootApp0Path);
  if (!resolvedBootApp0) {
    throw new Error('Không tìm thấy boot_app0.bin trong PlatformIO framework-arduinoespressif32');
  }

  const sources = {
    bootloader: path.join(buildDir, 'bootloader.bin'),
    partitions: path.join(buildDir, 'partitions.bin'),
    boot_app0: resolvedBootApp0,
    app: path.join(buildDir, 'firmware.bin')
  };

  for (const [key, srcPath] of Object.entries(sources)) {
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Thiếu tệp build cho ${key}: ${srcPath} (hãy chạy: pio run -d firmware -e es3c28p)`);
    }
  }

  fs.mkdirSync(outDir, { recursive: true });

  let otaVersion;
  const partsMeta = [];
  const sumLines = [];

  for (const spec of ES3C28P_EXPECTED_PARTS) {
    const src = sources[spec.name];
    const dst = path.join(outDir, spec.path);
    const buf = fs.readFileSync(src);
    if (spec.name === 'app') {
      const match = /MRBIT ES3C28P NVS-ONLY ([1-9][0-9]{0,9})\x00/.exec(buf.toString('latin1'));
      if (!match || Number(match[1]) > 0xffffffff) throw new Error('Missing guarded ES3C28P build');
      otaVersion = Number(match[1]);
      if (otaVersion !== release) throw new Error('Stale firmware: OTA release does not match ota_policy.h');
    }
    if (path.resolve(src) !== path.resolve(dst)) {
      fs.writeFileSync(dst, buf);
    }
    const digest = sha256Hex(buf);
    partsMeta.push({
      name: spec.name,
      path: spec.path,
      offset: spec.offset,
      offsetHex: spec.offsetHex,
      size: buf.length,
      sha256: digest,
      md5: crypto.createHash('md5').update(buf).digest('hex'),
      role: spec.role
    });
    sumLines.push(`${digest}  ${spec.path}`);
  }

  const manifest = buildEs3c28pManifest({
    version: pkgVersion,
    otaVersion,
    partsMeta,
    generatedAt
  });

  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, 'manifest.json'), manifestText, 'utf8');
  sumLines.push(`${sha256Hex(manifestText)}  manifest.json`);
  fs.writeFileSync(
    path.join(outDir, 'SHA256SUMS'),
    sumLines.join('\n') + '\n',
    'utf8'
  );

  const verification = verifyFirmwarePackage(outDir);
  if (!verification.ok) {
    throw new Error(`Kiểm định gói firmware thất bại: ${verification.error}`);
  }
  return verification;
}

if (require.main === module) {
  // The CLI must not publish leftover .pio files with a fresh manifest.
  const { execFileSync } = require('node:child_process');
  execFileSync('bash', [path.join(__dirname, 'build-es3c28p-release.sh'),
    path.join(__dirname, '../web/firmware/es3c28p')], { stdio: 'inherit' });
}

module.exports = {
  findBootApp0Bin,
  packageEs3c28pFirmware
};
