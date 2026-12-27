#!/usr/bin/env node
'use strict';

const fs = require('fs');
const { createHash } = require('node:crypto');
const os = require('os');
const path = require('path');
const {
  ES3C28P_EXPECTED_PARTS,
  sha256Hex,
  readFirmwarePart,
  buildEs3c28pManifest,
  verifyFirmwarePackage
} = require('../server/es3c28p-firmware');

function findBootApp0Bin(explicitPath) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  const pioHome = process.env.PLATFORMIO_CORE_DIR || path.join(os.homedir(), '.platformio');
  const pkgRoot = path.join(pioHome, 'packages');
  if (fs.existsSync(pkgRoot)) {
    for (const entry of fs.readdirSync(pkgRoot)) {
      if (!entry.startsWith('framework-arduinoespressif32')) continue;
      const candidate = path.join(pkgRoot, entry, 'tools', 'partitions', 'boot_app0.bin');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function packageEs3c28pFirmware({
  buildDir = path.join(__dirname, '..', 'firmware', '.pio', 'build', 'es3c28p'),
  outDir = path.join(__dirname, '..', 'web', 'firmware', 'es3c28p'),
  bootApp0Path = null,
  version = null,
  generatedAt = null,
  textApp = path.resolve(outDir) === path.join(__dirname, '..', 'web', 'firmware', 'es3c28p')
} = {}) {
  let pkgVersion = version;
  if (!pkgVersion) {
    try {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')
      );
      pkgVersion = pkg.version || '6.0.0';
    } catch (_) {
      pkgVersion = '6.0.0';
    }
  }

  const resolvedBootApp0 = findBootApp0Bin(
    bootApp0Path || path.join(outDir, 'boot_app0.bin')
  );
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
    if (!fs.existsSync(srcPath) && !(key === 'app' && fs.existsSync(srcPath + '.b64'))) {
      throw new Error(`Thiếu tệp build cho ${key}: ${srcPath} (hãy chạy: pio run -d firmware -e es3c28p)`);
    }
  }

  fs.mkdirSync(outDir, { recursive: true });

  const partsMeta = [];
  const sumLines = [];

  for (const spec of ES3C28P_EXPECTED_PARTS) {
    const src = sources[spec.name];
    const dst = path.join(outDir, spec.path);
    const buf = spec.name === 'app' ? readFirmwarePart(buildDir, spec.path) : fs.readFileSync(src);
    if (!buf) throw new Error('Missing firmware image');
    if (spec.name === 'app' && textApp) {
      fs.writeFileSync(dst + '.b64', buf.toString('base64'));
      fs.rmSync(dst, { force: true });
    } else if (path.resolve(src) !== path.resolve(dst) || !fs.existsSync(dst)) {
      fs.writeFileSync(dst, buf);
      if (spec.name === 'app') fs.rmSync(dst + '.b64', { force: true });
    }
    const digest = sha256Hex(buf);
    partsMeta.push({
      name: spec.name,
      path: spec.path,
      offset: spec.offset,
      offsetHex: spec.offsetHex,
      size: buf.length,
      sha256: digest,
      md5: createHash('md5').update(buf).digest('hex'),
      role: spec.role
    });
    sumLines.push(`${digest}  ${spec.path}`);
  }

  const manifest = buildEs3c28pManifest({
    version: pkgVersion,
    partsMeta,
    generatedAt: generatedAt || new Date().toISOString()
  });

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8'
  );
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
  try {
    const result = packageEs3c28pFirmware();
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error('Error:', err.message);
    process.exitCode = 1;
  }
}

module.exports = {
  findBootApp0Bin,
  packageEs3c28pFirmware
};
