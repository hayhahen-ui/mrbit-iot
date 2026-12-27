#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { inspectEsp32S3Image } = require('../server/es3c28p-firmware');

// Only emits the unsigned metadata. Sign it in the offline release process;
// no signing key is read, generated or stored by this tool.
function createOtaManifest(image) {
  if (!Buffer.isBuffer(image) || image.length < 40 || image.length > 0x640000) throw new Error('ota_image_size');
  const info = inspectEsp32S3Image(image);
  if (!info.ok || image.readUInt32LE(32) !== 0xabcd5432) throw new Error('ota_image_description');
  const version = image.readUInt32LE(36);
  if (version < 1 || version > 32) throw new Error('ota_secure_version');
  const manifest = Buffer.alloc(44);
  manifest.write('MRO1');
  manifest.writeUInt32BE(version, 4);
  manifest.writeUInt32BE(image.length, 8);
  createHash('sha256').update(image).digest().copy(manifest, 12);
  return manifest;
}

if (require.main === module) {
  if (process.argv.length !== 4) throw new Error('usage: create-ota-manifest.js firmware.bin release.manifest');
  const [, , image, output] = process.argv;
  if (fs.statSync(image).size > 0x640000) throw new Error('ota_image_size');
  fs.writeFileSync(output, createOtaManifest(fs.readFileSync(image)), { flag: 'wx' });
}
module.exports = { createOtaManifest };
