'use strict';

const { releaseTimestamp } = require('../tools/release-epoch');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ES3C28P_CHIP_FAMILY = 'ESP32-S3';
const ES3C28P_CHIP_ID = 0x0009; // ESP32-S3 extended header chip_id
const ESP_IMAGE_MAGIC = 0xe9;
const ESP_PARTITION_MAGIC_0 = 0xaa;
const ESP_PARTITION_MAGIC_1 = 0x50;
const ESP_PARTITION_MD5_0 = 0xeb;
const ESP_PARTITION_MD5_1 = 0xeb;
const ES3C28P_FLASH_SIZE_BYTES = 16 * 1024 * 1024; // 16MB = 0x1000000

const FLASH_SIZE_BY_NIBBLE = {
  0x0: '1MB',
  0x1: '2MB',
  0x2: '4MB',
  0x3: '8MB',
  0x4: '16MB',
  0x5: '32MB',
  0x6: '64MB',
  0x7: '128MB'
};

const FLASH_MODE_BY_BYTE = {
  0x0: 'QIO',
  0x1: 'QOUT',
  0x2: 'DIO',
  0x3: 'DOUT'
};

const ES3C28P_EXPECTED_PARTS = Object.freeze([
  Object.freeze({
    name: 'bootloader',
    path: 'bootloader.bin',
    offset: 0x0000,
    offsetHex: '0x0000',
    maxBytes: 0x8000,
    role: 'Second-stage bootloader ESP32-S3 (ROM nhảy vào 0x0000)'
  }),
  Object.freeze({
    name: 'partitions',
    path: 'partitions.bin',
    offset: 0x8000,
    offsetHex: '0x8000',
    maxBytes: 0x1000,
    role: 'Bảng phân vùng 16MB (default_16MB.csv: nvs, otadata, app0, app1, spiffs, coredump)'
  }),
  Object.freeze({
    name: 'boot_app0',
    path: 'boot_app0.bin',
    offset: 0xe000,
    offsetHex: '0xE000',
    maxBytes: 0x2000,
    role: 'Khởi tạo phân vùng otadata trỏ vào app0 (ota_0 @ 0x10000)'
  }),
  Object.freeze({
    name: 'app',
    path: 'firmware.bin',
    offset: 0x10000,
    offsetHex: '0x10000',
    maxBytes: 0x640000,
    role: 'Ứng dụng MRBIT ES3C28P (ES8311 + ILI9341V + FT6336G + WSS TLS CA)'
  })
]);

const ALLOWED_FIRMWARE_FILES = new Map([
  ['manifest.json', 'application/json; charset=utf-8'],
  ['SHA256SUMS', 'text/plain; charset=utf-8'],
  ['bootloader.bin', 'application/octet-stream'],
  ['partitions.bin', 'application/octet-stream'],
  ['boot_app0.bin', 'application/octet-stream'],
  ['firmware.bin', 'application/octet-stream']
]);

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function formatHexOffset(offset) {
  const n = Number(offset);
  if (!Number.isInteger(n) || n < 0) return '0x0';
  return '0x' + n.toString(16).toUpperCase().padStart(4, '0');
}

function inspectEsp32S3Image(buffer, label = 'image') {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) {
    return { ok: false, error: `${label}: kích thước ảnh quá nhỏ (< 32 byte)` };
  }
  if (buffer[0] !== ESP_IMAGE_MAGIC) {
    return {
      ok: false,
      error: `${label}: sai magic byte ESP (nhận 0x${buffer[0].toString(16)}, cần 0xE9)`
    };
  }
  const segments = buffer[1];
  if (segments < 1 || segments > 16) {
    return { ok: false, error: `${label}: số segment không hợp lệ (${segments})` };
  }
  const flashMode = FLASH_MODE_BY_BYTE[buffer[2]] || `0x${buffer[2].toString(16)}`;
  const sizeNibble = (buffer[3] >> 4) & 0x0f;
  const flashSize = FLASH_SIZE_BY_NIBBLE[sizeNibble] || `unknown(0x${sizeNibble.toString(16)})`;
  if (flashSize !== '16MB') {
    return {
      ok: false,
      error: `${label}: header flash size là ${flashSize}, bắt buộc phải là 16MB cho ES3C28P (ESP32-S3-N16R8)`
    };
  }
  const entryPoint = buffer.readUInt32LE(4);
  const chipId = buffer.readUInt16LE(12);
  if (chipId !== ES3C28P_CHIP_ID) {
    return {
      ok: false,
      error: `${label}: sai chip_id (nhận 0x${chipId.toString(16)}, cần 0x0009 = ESP32-S3)`
    };
  }
  const hashAppended = buffer[23] === 1;
  let embeddedSha256Valid = null;
  if (hashAppended) {
    if (buffer.length <= 32) {
      return { ok: false, error: `${label}: thiếu footer SHA-256 32 byte` };
    }
    const body = buffer.subarray(0, buffer.length - 32);
    const footer = buffer.subarray(buffer.length - 32).toString('hex');
    const actual = sha256Hex(body);
    embeddedSha256Valid = actual === footer;
    if (!embeddedSha256Valid) {
      return {
        ok: false,
        error: `${label}: SHA-256 nội tại cuối ảnh ESP32-S3 không khớp (ảnh hỏng hoặc bị cắt)`
      };
    }
  }
  return {
    ok: true,
    segments,
    flashMode,
    flashSize,
    entryPoint: '0x' + entryPoint.toString(16),
    chipId,
    chipFamily: ES3C28P_CHIP_FAMILY,
    hashAppended,
    embeddedSha256Valid
  };
}

function inspectPartitionTable16MB(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 64 || buffer.length > 0x1000) {
    return { ok: false, error: 'partitions.bin: kích thước bảng phân vùng không hợp lệ' };
  }
  const entries = [];
  let md5Verified = null;

  for (let off = 0; off + 32 <= buffer.length; off += 32) {
    const m0 = buffer[off];
    const m1 = buffer[off + 1];
    if (m0 === 0xff && m1 === 0xff) break;
    if (m0 === ESP_PARTITION_MD5_0 && m1 === ESP_PARTITION_MD5_1) {
      const expectedMd5 = buffer.subarray(off + 16, off + 32).toString('hex');
      const actualMd5 = crypto.createHash('md5').update(buffer.subarray(0, off)).digest('hex');
      md5Verified = expectedMd5 === actualMd5;
      if (!md5Verified) {
        return { ok: false, error: 'partitions.bin: MD5 bảng phân vùng không khớp' };
      }
      break;
    }
    if (m0 !== ESP_PARTITION_MAGIC_0 || m1 !== ESP_PARTITION_MAGIC_1) {
      return {
        ok: false,
        error: `partitions.bin: sai magic phân vùng tại byte ${off} (0x${m0.toString(16)}${m1.toString(16)})`
      };
    }
    const type = buffer[off + 2];
    const subtype = buffer[off + 3];
    const partOffset = buffer.readUInt32LE(off + 4);
    const partSize = buffer.readUInt32LE(off + 8);
    const rawLabel = buffer.subarray(off + 12, off + 28);
    const nul = rawLabel.indexOf(0);
    const name = rawLabel.subarray(0, nul === -1 ? rawLabel.length : nul).toString('utf8');
    entries.push({
      name,
      type,
      subtype,
      offset: partOffset,
      size: partSize,
      end: partOffset + partSize
    });
  }

  if (entries.length < 4) {
    return { ok: false, error: 'partitions.bin: thiếu các phân vùng cơ bản (nvs/otadata/app0)' };
  }

  const sorted = [...entries].sort((a, b) => a.offset - b.offset);
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (cur.offset < 0x9000) {
      return { ok: false, error: `partitions.bin: phân vùng ${cur.name} đè lên vùng bảng phân vùng (< 0x9000)` };
    }
    if (cur.end > ES3C28P_FLASH_SIZE_BYTES) {
      return { ok: false, error: `partitions.bin: phân vùng ${cur.name} vượt quá 16MB` };
    }
    if (i > 0 && cur.offset < sorted[i - 1].end) {
      return {
        ok: false,
        error: `partitions.bin: phân vùng ${cur.name} chồng lấn với ${sorted[i - 1].name}`
      };
    }
  }

  const nvs = entries.find((e) => e.type === 0x01 && e.subtype === 0x02);
  const otadata = entries.find((e) => e.type === 0x01 && e.subtype === 0x00);
  const app0 = entries.find((e) => e.type === 0x00 && e.subtype === 0x10);
  if (!nvs || nvs.offset !== 0x9000) {
    return { ok: false, error: 'partitions.bin: thiếu phân vùng nvs tại 0x9000' };
  }
  if (!otadata || otadata.offset !== 0xe000 || otadata.size !== 0x2000) {
    return { ok: false, error: 'partitions.bin: thiếu phân vùng otadata tại 0xE000 (0x2000 byte)' };
  }
  if (!app0 || app0.offset !== 0x10000) {
    return { ok: false, error: 'partitions.bin: thiếu phân vùng app0 (ota_0) tại 0x10000' };
  }

  const maxEnd = sorted[sorted.length - 1].end;
  if (maxEnd <= 8 * 1024 * 1024) {
    return {
      ok: false,
      error: `partitions.bin: tổng phân vùng kết thúc ở 0x${maxEnd.toString(16)} (<= 8MB, không phải layout 16MB)`
    };
  }

  return {
    ok: true,
    md5Verified,
    maxEnd,
    app0Size: app0.size,
    entries
  };
}

function parseSha256Sums(text) {
  const map = new Map();
  const lines = String(text || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([a-f0-9]{64})\s+\*?([A-Za-z0-9._-]+)$/i.exec(line);
    if (!match) {
      return { ok: false, error: `SHA256SUMS: dòng sai định dạng: ${line}` };
    }
    if (map.has(match[2])) return { ok: false, error: 'SHA256SUMS duplicate' };
    map.set(match[2], match[1].toLowerCase());
  }
  return { ok: true, map };
}

function buildEs3c28pManifest({ version, otaVersion, partsMeta, generatedAt } = {}) {
  return {
    name: 'MRBIT IoT — ES3C28P Voice Translator',
    version: String(version || '6.0.0'),
    otaVersion,
    new_install_prompt_erase: true,
    new_install_improv_wait_time: 0,
    board: {
      model: 'ES3C28P',
      displayVariantNote: 'Chỉ dành cho LCDWIKI/QDtech ES3C28P 2.8" cảm ứng FT6336G (ES3N28P không có cảm ứng)',
      mcu: 'ESP32-S3R8 (ESP32-S3-N16R8)',
      flashSize: '16MB',
      flashSizeBytes: ES3C28P_FLASH_SIZE_BYTES,
      memoryType: 'qio_opi (Flash QIO 80MHz + Octal PSRAM 8MB)',
      partitions: 'default_16MB.csv',
      usb: {
        connector: 'USB-C Native (GPIO19 D- / GPIO20 D+)',
        vid: '0x303A',
        pid: '0x1001',
        mode: 'Hardware USB Serial/JTAG (ARDUINO_USB_MODE=1, ARDUINO_USB_CDC_ON_BOOT=1)'
      },
      peripherals: {
        codec: 'ES8311 (I2C 0x18, MCLK=4, BCLK=5, DIN=6, WS=7, DOUT=8)',
        amp: 'FM8002E PA_EN GPIO1 (Active LOW: LOW=bật, HIGH=tắt fail-safe)',
        display: 'ILI9341V 240x320 IPS SPI (CS=10, MOSI=11, SCK=12, MISO=13, DC=46, BL=45)',
        touch: 'FT6336G (I2C 0x38, SDA=16, SCL=15, INT=17, RST=18)',
        pttExternal: 'GPIO14 (VI->Ngoại) / GPIO21 (Ngoại->VI), INPUT_PULLUP'
      },
      forbiddenGpios: [35, 36, 37],
      hardwareVerified: false,
      generatedAt: generatedAt ?? releaseTimestamp()
    },
    builds: [
      {
        chipFamily: ES3C28P_CHIP_FAMILY,
        parts: partsMeta.map((p) => ({
          name: p.name,
          path: p.path,
          offset: p.offset,
          offsetHex: p.offsetHex,
          size: p.size,
          sha256: p.sha256,
          md5: p.md5,
          role: p.role
        }))
      }
    ]
  };
}

function hasExtraImage(dir) {
  return fs.readdirSync(dir).some(name =>
    /\.bin(?:\.b64)?$/i.test(name) && !ES3C28P_EXPECTED_PARTS.some(part => part.path === name));
}

function verifyFirmwarePackage(firmwareDir, requested) {
  try {
    return readPackage(firmwareDir, requested);
  } catch {
    return { ok: false, code: 'package_read_failed', error: 'Không đọc được gói firmware' };
  }
}

function readPackage(firmwareDir, requested) {
  let file;
  const dir = path.resolve(String(firmwareDir || ''));
  const manifestPath = path.join(dir, 'manifest.json');
  const sumsPath = path.join(dir, 'SHA256SUMS');

  if (!fs.existsSync(manifestPath)) {
    return { ok: false, code: 'manifest_missing', error: 'Chưa có gói firmware ES3C28P (manifest.json)' };
  }
  if (hasExtraImage(dir)) {
    return { ok: false, code: 'extra_image', error: 'Gói ES3C28P chứa ảnh ngoài manifest' };
  }
  let manifest, manifestSha256;
  try {
    const bytes = fs.readFileSync(manifestPath);
    manifestSha256 = sha256Hex(bytes);
    manifest = JSON.parse(bytes.toString('utf8'));
    if (requested === 'manifest.json') file = bytes;
  } catch (_) {
    return { ok: false, code: 'manifest_invalid_json', error: 'manifest.json không phải JSON hợp lệ' };
  }

  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.builds) || manifest.builds.length !== 1 ||
      manifest.board?.model !== 'ES3C28P' || manifest.board.flashSize !== '16MB' ||
      !Number.isSafeInteger(manifest.otaVersion) || manifest.otaVersion <= 0 || manifest.otaVersion > 0xffffffff) {
    return { ok: false, code: 'manifest_invalid_builds', error: 'manifest.json thiếu mảng builds' };
  }
  const build = manifest.builds.find((b) => b && b.chipFamily === ES3C28P_CHIP_FAMILY);
  if (!build || !Array.isArray(build.parts)) {
    return { ok: false, code: 'manifest_chip_mismatch', error: 'manifest.json thiếu build cho ESP32-S3' };
  }
  if (build.parts.length !== ES3C28P_EXPECTED_PARTS.length) {
    return {
      ok: false,
      code: 'manifest_parts_count',
      error: `manifest.json cần đủ ${ES3C28P_EXPECTED_PARTS.length} phần (bootloader, partitions, boot_app0, app)`
    };
  }

  let sumsMap = null;
  if (fs.existsSync(sumsPath)) {
    const sums = fs.readFileSync(sumsPath);
    if (requested === 'SHA256SUMS') file = sums;
    const parsedSums = parseSha256Sums(sums);
    if (!parsedSums.ok) {
      return { ok: false, code: 'sha256sums_invalid', error: parsedSums.error };
    }
    sumsMap = parsedSums.map;
    if (sumsMap.size !== ES3C28P_EXPECTED_PARTS.length + 1) {
      return { ok: false, code: 'sha256sums_invalid', error: 'SHA256SUMS sai số phần' };
    }
  } else {
    return { ok: false, code: 'sha256sums_missing', error: 'Thiếu tệp SHA256SUMS đối chiếu checksum' };
  }

  const verifiedParts = [];
  let partitionInfo = null;

  for (let i = 0; i < ES3C28P_EXPECTED_PARTS.length; i++) {
    const expected = ES3C28P_EXPECTED_PARTS[i];
    const part = build.parts[i];
    if (!part || typeof part !== 'object') {
      return { ok: false, code: 'part_invalid', error: `Phần thứ ${i + 1} trong manifest không hợp lệ` };
    }
    const cleanPath = part.path;
    if (cleanPath !== expected.path) {
      return {
        ok: false,
        code: 'part_path_mismatch',
        error: `Phần ${expected.name} phải trỏ tới ${expected.path} (nhận ${cleanPath})`
      };
    }
    if (part.offset !== expected.offset) {
      return {
        ok: false,
        code: 'part_offset_mismatch',
        error: `Sai offset cho ${expected.path}: nhận ${part.offset}, cần ${expected.offset} (${expected.offsetHex})`
      };
    }
    if (typeof part.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(part.sha256)) {
      return { ok: false, code: 'part_checksum_missing', error: `Thiếu sha256 hợp lệ cho ${expected.path}` };
    }

    const binPath = path.join(dir, expected.path);
    if (!fs.existsSync(binPath)) {
      return { ok: false, code: 'part_file_missing', error: `Thiếu tệp nhị phân ${expected.path}` };
    }
    const buf = fs.readFileSync(binPath);
    if (buf.length === 0 || buf.length > expected.maxBytes) {
      return {
        ok: false,
        code: 'part_size_bounds',
        error: `Kích thước ${expected.path} (${buf.length} byte) vượt giới hạn vùng nhớ (${expected.maxBytes} byte)`
      };
    }
    if (part.size !== buf.length) {
      return {
        ok: false,
        code: 'part_size_mismatch',
        error: `Kích thước ${expected.path} (${buf.length}) khác manifest (${part.size})`
      };
    }

    const actualSha = sha256Hex(buf);
    if (actualSha !== part.sha256.toLowerCase()) {
      return {
        ok: false,
        code: 'part_checksum_mismatch',
        error: `SHA-256 của ${expected.path} không khớp manifest`
      };
    }
    if (sumsMap.get(expected.path) !== actualSha) {
      return {
        ok: false,
        code: 'sha256sums_mismatch',
        error: `SHA-256 của ${expected.path} không khớp tệp SHA256SUMS`
      };
    }

    if (part.md5 !== crypto.createHash('md5').update(buf).digest('hex')) {
      return { ok: false, code: 'flash_readback_invalid', error: 'MD5 đọc lại không khớp' };
    }
    if (expected.name === 'app' && !buf.includes('MRBIT ES3C28P NVS-ONLY ' + manifest.otaVersion + '\0')) {
      return { ok: false, code: 'build_guard', error: 'Ứng dụng thiếu dấu phiên bản NVS' };
    }
    if (requested === expected.path) file = buf;
    let inspection = null;
    if (expected.name === 'bootloader' || expected.name === 'app') {
      inspection = inspectEsp32S3Image(buf, expected.path);
      if (!inspection.ok) {
        return { ok: false, code: 'esp_image_invalid', error: inspection.error };
      }
    } else if (expected.name === 'partitions') {
      partitionInfo = inspectPartitionTable16MB(buf);
      if (!partitionInfo.ok) {
        return { ok: false, code: 'partition_table_invalid', error: partitionInfo.error };
      }
      inspection = {
        ok: true,
        md5Verified: partitionInfo.md5Verified,
        app0Size: partitionInfo.app0Size,
        maxEndHex: formatHexOffset(partitionInfo.maxEnd),
        partitionCount: partitionInfo.entries.length
      };
    }

    verifiedParts.push({
      name: expected.name,
      path: expected.path,
      offset: expected.offset,
      offsetHex: expected.offsetHex,
      size: buf.length,
      endOffset: expected.offset + buf.length,
      endOffsetHex: formatHexOffset(expected.offset + buf.length),
      sha256: actualSha,
      role: expected.role,
      inspection
    });
  }

  for (let i = 1; i < verifiedParts.length; i++) {
    if (verifiedParts[i - 1].endOffset > verifiedParts[i].offset) {
      return {
        ok: false,
        code: 'parts_overlap',
        error: `Vùng flash chồng lấn giữa ${verifiedParts[i - 1].path} và ${verifiedParts[i].path}`
      };
    }
  }

  const appPart = verifiedParts.find((p) => p.name === 'app');
  if (partitionInfo && appPart && appPart.size > partitionInfo.app0Size) {
    return {
      ok: false,
      code: 'app_exceeds_app0',
      error: `firmware.bin (${appPart.size} byte) lớn hơn phân vùng app0 (${partitionInfo.app0Size} byte)`
    };
  }
  if (sumsMap.get('manifest.json') !== manifestSha256) {
    return { ok: false, code: 'manifest_checksum_mismatch', error: 'SHA-256 manifest không khớp' };
  }
  const lastPart = verifiedParts[verifiedParts.length - 1];
  if (lastPart.endOffset > ES3C28P_FLASH_SIZE_BYTES) {
    return { ok: false, code: 'flash_overflow', error: 'Tổng dữ liệu vượt quá 16MB flash' };
  }

  return {
    ok: true,
    verified: true,
    ...(requested ? { file } : {}),
    manifestSha256,
    otaVersion: manifest.otaVersion,
    name: manifest.name,
    version: manifest.version,
    chipFamily: ES3C28P_CHIP_FAMILY,
    flashSize: '16MB',
    flashSizeBytes: ES3C28P_FLASH_SIZE_BYTES,
    totalImageBytes: verifiedParts.reduce((sum, p) => sum + p.size, 0),
    board: manifest.board || null,
    parts: verifiedParts
  };
}

module.exports = {
  hasExtraImage,
  ES3C28P_CHIP_FAMILY,
  ES3C28P_CHIP_ID,
  ESP_IMAGE_MAGIC,
  ES3C28P_FLASH_SIZE_BYTES,
  ES3C28P_EXPECTED_PARTS,
  ALLOWED_FIRMWARE_FILES,
  sha256Hex,
  formatHexOffset,
  inspectEsp32S3Image,
  inspectPartitionTable16MB,
  parseSha256Sums,
  buildEs3c28pManifest,
  verifyFirmwarePackage
};
