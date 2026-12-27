'use strict';

const crypto = require('node:crypto');
const {
  sha256Hex,
  inspectEsp32S3Image,
  verifyFirmwarePackage
} = require('./es3c28p-firmware');

const OTA_MAX_FIRMWARE_BYTES = 0x640000; // 6.25 MiB (ota_0 / ota_1 in default_16MB.csv)
const DEFAULT_OTA_TIMEOUT_MS = 15000;

function validateOtaHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { ok: false, code: 'ota_invalid_url', error: 'URL OTA không hợp lệ' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u0020\u007F]/.test(trimmed)) {
    return { ok: false, code: 'ota_invalid_url', error: 'URL OTA trống hoặc chứa ký tự điều khiển' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    return { ok: false, code: 'ota_invalid_url', error: 'URL OTA sai cú pháp' };
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      code: 'ota_https_required',
      error: 'OTA bắt buộc tải qua HTTPS (từ chối giao thức không phải https://)'
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'ota_url_userinfo_not_allowed',
      error: 'URL OTA không được chứa thông tin xác thực nhúng'
    };
  }
  if (parsed.hash) {
    return {
      ok: false,
      code: 'ota_url_fragment_not_allowed',
      error: 'URL OTA không được chứa fragment (#)'
    };
  }
  if (!parsed.hostname) {
    return { ok: false, code: 'ota_invalid_url', error: 'URL OTA thiếu hostname' };
  }
  return {
    ok: true,
    url: parsed.toString(),
    origin: parsed.origin,
    hostname: parsed.hostname,
    pathname: parsed.pathname
  };
}

function decodeSignatureBytes(signature) {
  if (Buffer.isBuffer(signature)) return signature.length ? signature : null;
  if (typeof signature !== 'string') return null;
  const trimmed = signature.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  if (/^[a-f0-9]+$/i.test(trimmed) && trimmed.length % 2 === 0 && trimmed.length >= 128) {
    return Buffer.from(trimmed, 'hex');
  }
  if (/^[A-Za-z0-9+/_=-]+$/.test(trimmed)) {
    const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const buf = Buffer.from(normalized, 'base64');
    return buf.length >= 32 ? buf : null;
  }
  return null;
}

function verifyOtaSignature({ buffer, signature, publicKeyPem, signatureAlgorithm = '' }) {
  const sigBuf = decodeSignatureBytes(signature);
  if (!sigBuf) {
    return { ok: false, code: 'ota_signature_invalid', error: 'Định dạng chữ ký OTA không hợp lệ' };
  }
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.includes('BEGIN PUBLIC KEY')) {
    return { ok: false, code: 'ota_public_key_invalid', error: 'Khóa công khai OTA không hợp lệ' };
  }
  let keyObj;
  try {
    keyObj = crypto.createPublicKey(publicKeyPem);
  } catch (_) {
    return { ok: false, code: 'ota_public_key_invalid', error: 'Không đọc được khóa công khai OTA' };
  }

  const keyType = keyObj.asymmetricKeyType;
  const alg = String(signatureAlgorithm || '').trim().toLowerCase();
  try {
    let valid = false;
    if (keyType === 'ed25519') {
      valid = crypto.verify(null, buffer, keyObj, sigBuf);
    } else if (keyType === 'ec') {
      valid = crypto.verify('sha256', buffer, keyObj, sigBuf);
    } else if (keyType === 'rsa' || keyType === 'rsa-pss') {
      if (keyType === 'rsa-pss' || alg === 'rsa-pss-sha256') {
        valid = crypto.verify(
          'sha256',
          buffer,
          { key: keyObj, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
          sigBuf
        );
      } else {
        valid = crypto.verify('sha256', buffer, keyObj, sigBuf);
      }
    } else {
      return { ok: false, code: 'ota_public_key_unsupported', error: 'Thuật toán khóa OTA không được hỗ trợ' };
    }
    if (!valid) {
      return { ok: false, code: 'ota_signature_invalid', error: 'Chữ ký số firmware OTA không khớp' };
    }
    return { ok: true, keyType };
  } catch (_) {
    return { ok: false, code: 'ota_signature_invalid', error: 'Kiểm chứng chữ ký OTA thất bại' };
  }
}

function verifyOtaFirmware({
  buffer,
  expectedSha256,
  signature = null,
  publicKeyPem = null,
  requireSignature = false,
  signatureAlgorithm = '',
  maxBytes = OTA_MAX_FIRMWARE_BYTES
} = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) {
    return { ok: false, code: 'ota_size_invalid', error: 'Ảnh firmware OTA trống hoặc quá nhỏ' };
  }
  const ceiling = Math.min(OTA_MAX_FIRMWARE_BYTES, Math.max(32, Math.floor(Number(maxBytes) || OTA_MAX_FIRMWARE_BYTES)));
  if (buffer.length > ceiling) {
    return {
      ok: false,
      code: 'ota_size_exceeded',
      error: `Ảnh firmware OTA (${buffer.length} byte) vượt trần phân vùng (${ceiling} byte)`
    };
  }
  if (typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedSha256.trim())) {
    return { ok: false, code: 'ota_hash_missing', error: 'Thiếu mã băm SHA-256 hợp lệ để kiểm chứng OTA' };
  }

  const expectedDigest = Buffer.from(expectedSha256.trim().toLowerCase(), 'hex');
  const actualHex = sha256Hex(buffer);
  const actualDigest = Buffer.from(actualHex, 'hex');
  if (actualDigest.length !== expectedDigest.length || !crypto.timingSafeEqual(actualDigest, expectedDigest)) {
    return {
      ok: false,
      code: 'ota_hash_mismatch',
      error: 'SHA-256 của firmware OTA không khớp giá trị mong đợi'
    };
  }

  const hasSig = signature !== null && signature !== undefined && String(signature).trim() !== '';
  const hasKey = typeof publicKeyPem === 'string' && publicKeyPem.trim() !== '';
  if ((requireSignature || hasKey) && !hasSig) {
    return { ok: false, code: 'ota_signature_missing', error: 'Bắt buộc có chữ ký số cho gói OTA' };
  }
  if (hasSig && !hasKey) {
    return { ok: false, code: 'ota_public_key_missing', error: 'Thiếu khóa công khai để xác thực chữ ký OTA' };
  }
  let signatureVerified = false;
  if (hasSig && hasKey) {
    const sigCheck = verifyOtaSignature({
      buffer,
      signature,
      publicKeyPem,
      signatureAlgorithm
    });
    if (!sigCheck.ok) return sigCheck;
    signatureVerified = true;
  }

  const imageCheck = inspectEsp32S3Image(buffer, 'firmware.bin');
  if (!imageCheck.ok) {
    return { ok: false, code: 'ota_image_invalid', error: imageCheck.error };
  }

  return {
    ok: true,
    size: buffer.length,
    sha256: actualHex,
    signatureVerified,
    chipFamily: imageCheck.chipFamily,
    flashSize: imageCheck.flashSize
  };
}

async function readBoundedResponse(response, maxBytes, signal) {
  const declaredLen = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return { ok: false, code: 'ota_size_exceeded', error: 'Content-Length OTA vượt quá giới hạn cho phép' };
  }
  if (!response.body && typeof response.arrayBuffer === 'function') {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      return { ok: false, code: 'ota_size_exceeded', error: 'Dữ liệu OTA vượt quá giới hạn cho phép' };
    }
    return { ok: true, buffer: Buffer.from(ab) };
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body || []) {
    signal?.throwIfAborted?.();
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      return { ok: false, code: 'ota_size_exceeded', error: 'Luồng tải OTA vượt quá giới hạn phân vùng' };
    }
    chunks.push(buf);
  }
  return { ok: true, buffer: Buffer.concat(chunks, total) };
}

async function downloadAndInstallOta({
  manifestUrl = null,
  firmwareUrl = null,
  expectedSha256 = null,
  signature = null,
  publicKeyPem = null,
  requireSignature = false,
  signatureAlgorithm = '',
  timeoutMs = DEFAULT_OTA_TIMEOUT_MS,
  maxBytes = OTA_MAX_FIRMWARE_BYTES,
  fetchImpl = globalThis.fetch,
  installFn = null,
  signal = null
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, code: 'ota_fetch_unavailable', installed: false, error: 'Thiếu HTTP client cho OTA' };
  }

  const ceiling = Math.min(OTA_MAX_FIRMWARE_BYTES, Math.max(32, Math.floor(Number(maxBytes) || OTA_MAX_FIRMWARE_BYTES)));
  const waitMs = Math.max(100, Math.min(120000, Math.floor(Number(timeoutMs) || DEFAULT_OTA_TIMEOUT_MS)));
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  else signal?.addEventListener?.('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('ota_timeout')), waitMs);
  timer.unref?.();

  try {
    let resolvedUrl = firmwareUrl;
    let resolvedSha = expectedSha256;
    let resolvedSig = signature;
    let resolvedAlg = signatureAlgorithm;
    let resolvedVersion = null;

    if (manifestUrl !== null && manifestUrl !== undefined) {
      const checkedManifestUrl = validateOtaHttpsUrl(manifestUrl);
      if (!checkedManifestUrl.ok) {
        return { ...checkedManifestUrl, installed: false };
      }
      let manifestRes;
      try {
        manifestRes = await fetchImpl(checkedManifestUrl.url, {
          method: 'GET',
          redirect: 'error',
          headers: { Accept: 'application/json' },
          signal: controller.signal
        });
      } catch (_) {
        return {
          ok: false,
          code: controller.signal.aborted ? 'ota_timeout' : 'ota_download_failed',
          installed: false,
          error: 'Không tải được manifest OTA qua HTTPS (hoặc bị redirect không an toàn)'
        };
      }
      if (!manifestRes || !manifestRes.ok || (manifestRes.status >= 300 && manifestRes.status < 400)) {
        return {
          ok: false,
          code: 'ota_manifest_http_error',
          installed: false,
          error: `Tải manifest OTA thất bại (HTTP ${manifestRes ? manifestRes.status : 0})`
        };
      }
      const rawManifest = await readBoundedResponse(manifestRes, 64 * 1024, controller.signal);
      if (!rawManifest.ok) return { ...rawManifest, installed: false };
      let manifest;
      try {
        manifest = JSON.parse(rawManifest.buffer.toString('utf8'));
      } catch (_) {
        return { ok: false, code: 'ota_manifest_invalid', installed: false, error: 'Manifest OTA không phải JSON hợp lệ' };
      }
      const fw = manifest && typeof manifest.firmware === 'object' && manifest.firmware ? manifest.firmware : manifest;
      resolvedVersion = typeof manifest?.version === 'string' ? manifest.version : null;
      if (!resolvedUrl && typeof fw?.url === 'string') resolvedUrl = fw.url;
      if (!resolvedSha && typeof fw?.sha256 === 'string') resolvedSha = fw.sha256;
      if (!resolvedSig && typeof fw?.signature === 'string') resolvedSig = fw.signature;
      if (!resolvedAlg && typeof fw?.signatureAlgorithm === 'string') resolvedAlg = fw.signatureAlgorithm;
    }

    const checkedFwUrl = validateOtaHttpsUrl(resolvedUrl);
    if (!checkedFwUrl.ok) {
      return { ...checkedFwUrl, installed: false };
    }

    let fwRes;
    try {
      fwRes = await fetchImpl(checkedFwUrl.url, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal
      });
    } catch (_) {
      return {
        ok: false,
        code: controller.signal.aborted ? 'ota_timeout' : 'ota_download_failed',
        installed: false,
        error: 'Không tải được firmware OTA qua HTTPS (hoặc bị redirect không an toàn)'
      };
    }

    if (!fwRes || !fwRes.ok || (fwRes.status >= 300 && fwRes.status < 400)) {
      return {
        ok: false,
        code: 'ota_http_error',
        installed: false,
        error: `Tải firmware OTA thất bại (HTTP ${fwRes ? fwRes.status : 0})`
      };
    }
    if (fwRes.redirected) {
      return {
        ok: false,
        code: 'ota_redirect_denied',
        installed: false,
        error: 'Từ chối redirect khi tải firmware OTA'
      };
    }

    const downloaded = await readBoundedResponse(fwRes, ceiling, controller.signal);
    if (!downloaded.ok) return { ...downloaded, installed: false };

    const verified = verifyOtaFirmware({
      buffer: downloaded.buffer,
      expectedSha256: resolvedSha,
      signature: resolvedSig,
      publicKeyPem,
      requireSignature,
      signatureAlgorithm: resolvedAlg,
      maxBytes: ceiling
    });
    if (!verified.ok) {
      return { ...verified, installed: false };
    }

    if (typeof installFn === 'function') {
      await installFn(downloaded.buffer, {
        url: checkedFwUrl.url,
        version: resolvedVersion,
        ...verified
      });
    }

    return {
      ok: true,
      installed: typeof installFn === 'function',
      url: checkedFwUrl.url,
      version: resolvedVersion,
      ...verified
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

function buildOtaReleaseManifest({ firmwareDir, publicBaseUrl, env = process.env } = {}) {
  const pkg = verifyFirmwarePackage(firmwareDir);
  if (!pkg.ok) {
    return { ok: false, status: 503, code: pkg.code, error: pkg.error };
  }
  const rawBase = String(publicBaseUrl ?? env.OTA_PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  if (!rawBase) {
    return {
      ok: false,
      status: 400,
      code: 'ota_https_required',
      error: 'Cần cấu hình OTA_PUBLIC_BASE_URL bắt đầu bằng https:// để phát hành URL OTA'
    };
  }
  const checkedUrl = validateOtaHttpsUrl(`${rawBase}/firmware/es3c28p/firmware.bin`);
  if (!checkedUrl.ok) {
    return { ok: false, status: 400, code: checkedUrl.code, error: checkedUrl.error };
  }
  const appPart = pkg.parts.find((p) => p.name === 'app');
  if (!appPart) {
    return { ok: false, status: 503, code: 'part_file_missing', error: 'Không tìm thấy phần app firmware.bin' };
  }

  const signature = typeof env.OTA_FIRMWARE_SIGNATURE === 'string' && env.OTA_FIRMWARE_SIGNATURE.trim()
    ? env.OTA_FIRMWARE_SIGNATURE.trim()
    : null;
  const signatureAlgorithm = typeof env.OTA_SIGNATURE_ALGORITHM === 'string' && env.OTA_SIGNATURE_ALGORITHM.trim()
    ? env.OTA_SIGNATURE_ALGORITHM.trim()
    : null;
  const publicKeyPem = typeof env.OTA_SIGNING_PUBLIC_KEY_PEM === 'string' && env.OTA_SIGNING_PUBLIC_KEY_PEM.trim()
    ? env.OTA_SIGNING_PUBLIC_KEY_PEM.trim()
    : null;

  if ((signature || publicKeyPem) && (!signature || !publicKeyPem)) {
    return {
      ok: false,
      status: 503,
      code: 'ota_signature_config_incomplete',
      error: 'Cấu hình chữ ký OTA cần đủ cả OTA_FIRMWARE_SIGNATURE và OTA_SIGNING_PUBLIC_KEY_PEM'
    };
  }

  if (signature && publicKeyPem) {
    const fs = require('node:fs');
    const path = require('node:path');
    const appBuf = fs.readFileSync(path.join(path.resolve(firmwareDir), appPart.path));
    const verified = verifyOtaFirmware({
      buffer: appBuf,
      expectedSha256: appPart.sha256,
      signature,
      publicKeyPem,
      requireSignature: true,
      signatureAlgorithm
    });
    if (!verified.ok) {
      return { ok: false, status: 503, code: verified.code, error: verified.error };
    }
  }

  return {
    ok: true,
    verified: true,
    name: pkg.name,
    version: pkg.version,
    chipFamily: pkg.chipFamily,
    flashSize: pkg.flashSize,
    manifestSha256: pkg.manifestSha256,
    firmware: {
      url: checkedUrl.url,
      size: appPart.size,
      offsetHex: appPart.offsetHex,
      sha256: appPart.sha256,
      md5: appPart.md5,
      signatureVerified: Boolean(signature && publicKeyPem),
      ...(signature ? { signature, signatureAlgorithm: signatureAlgorithm || 'ecdsa-p256-sha256' } : {})
    }
  };
}

module.exports = {
  OTA_MAX_FIRMWARE_BYTES,
  validateOtaHttpsUrl,
  verifyOtaSignature,
  verifyOtaFirmware,
  downloadAndInstallOta,
  buildOtaReleaseManifest
};
