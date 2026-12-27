'use strict';

function evaluateBuildGuard({ env = process.env, firmwareSource = '', otaManifest = null } = {}) {
  const errors = [];

  if (/setInsecure\s*\(|MRBIT_ALLOW_INSECURE/.test(firmwareSource)) {
    errors.push({ code: 'tls_verify_disabled', message: 'Firmware chứa setInsecure() hoặc MRBIT_ALLOW_INSECURE' });
  }
  if (String(env.NODE_TLS_REJECT_UNAUTHORIZED || '').trim() === '0') {
    errors.push({ code: 'tls_verify_disabled', message: 'NODE_TLS_REJECT_UNAUTHORIZED=0 bị cấm' });
  }

  const secretKeys = ['TRANSLATE_ACCESS_TOKEN', 'DEVICE_TOKEN', 'DEVICE_TOKENS', 'PROVISION_ACCESS_TOKEN', 'JOURNAL_ACCESS_TOKEN'];
  for (const k of secretKeys) {
    const v = String(env[k] || '').trim();
    if (v === 'CHANGE_ME' || v.includes('CHANGE_ME')) {
      errors.push({ code: 'sample_secret_detected', message: `${k} vẫn dùng giá trị mẫu CHANGE_ME` });
    }
  }

  if (String(env.NODE_ENV || '').trim().toLowerCase() === 'production') {
    const tok = String(env.TRANSLATE_ACCESS_TOKEN || '').trim();
    if (!tok) {
      errors.push({ code: 'translate_fail_open', message: 'NODE_ENV=production nhưng thiếu TRANSLATE_ACCESS_TOKEN' });
    }
  }

  if (otaManifest !== null && otaManifest !== undefined) {
    const fw = otaManifest.firmware || otaManifest;
    const sha = typeof fw?.sha256 === 'string' ? fw.sha256.trim() : '';
    const sig = typeof fw?.signature === 'string' ? fw.signature.trim() : '';
    if (!/^[a-f0-9]{64}$/i.test(sha) || !sig) {
      errors.push({ code: 'ota_missing_signature_or_hash', message: 'OTA manifest thiếu SHA-256 hoặc chữ ký số' });
    }
  }

  return { ok: errors.length === 0, errors };
}

module.exports = { evaluateBuildGuard };
