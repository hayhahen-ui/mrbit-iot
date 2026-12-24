'use strict';

const crypto = require('crypto');
const { targetPlatformFromDevice } = require('./device');

const DEFAULT_CLAIM_TTL_MS = 10 * 60 * 1000;
const WIFI_SECURITY_VALUES = ['WPA2', 'WPA3', 'nopass'];
const SIM_AUTH_VALUES = ['PAP', 'CHAP', 'PAP_OR_CHAP', 'NONE'];

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function xmlEscape(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wifiQrEscape(value) {
  return String(value === null || value === undefined ? '' : value).replace(
    /[\\;,:"]/g,
    (ch) => '\\' + ch
  );
}

function parseBoolEnv(value) {
  const s = String(value === undefined || value === null ? '' : value)
    .trim()
    .toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

function getWifiConfig(env = process.env) {
  const ssidRaw = env.WIFI_SSID === undefined || env.WIFI_SSID === null ? '' : String(env.WIFI_SSID);
  const password =
    env.WIFI_PASSWORD === undefined || env.WIFI_PASSWORD === null ? '' : String(env.WIFI_PASSWORD);
  const securityRaw = String(env.WIFI_SECURITY || 'WPA2').trim();
  const security = securityRaw.toLowerCase() === 'nopass' ? 'nopass' : securityRaw.toUpperCase();
  const hidden = parseBoolEnv(env.WIFI_HIDDEN);

  if (!WIFI_SECURITY_VALUES.includes(security)) {
    return {
      status: 'invalid_config',
      configured: false,
      error: 'invalid_WIFI_SECURITY',
      invalid: ['WIFI_SECURITY'],
      missing: [],
      hidden
    };
  }

  const missing = [];
  if (!ssidRaw.trim()) missing.push('WIFI_SSID');
  if (security !== 'nopass' && !password) missing.push('WIFI_PASSWORD');
  if (missing.length) {
    return {
      status: 'not_configured',
      configured: false,
      missing,
      security,
      hidden
    };
  }

  return {
    status: 'ready',
    configured: true,
    ssid: ssidRaw,
    password: security === 'nopass' ? '' : password,
    security,
    hidden
  };
}

function buildWifiQrPayload(wifi) {
  const qrType = wifi.security === 'nopass' ? 'nopass' : 'WPA';
  return (
    'WIFI:T:' +
    qrType +
    ';S:' +
    wifiQrEscape(wifi.ssid) +
    ';P:' +
    wifiQrEscape(wifi.password || '') +
    ';H:' +
    (wifi.hidden ? 'true' : 'false') +
    ';;'
  );
}

function buildApplePlist({ payloadType, payloadIdentifier, uuid, displayName, description, innerXml, outerType }) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>PayloadContent</key>',
    '  <array>',
    '    <dict>',
    '      <key>PayloadType</key><string>' + xmlEscape(payloadType) + '</string>',
    '      <key>PayloadVersion</key><integer>1</integer>',
    '      <key>PayloadIdentifier</key><string>' + xmlEscape(payloadIdentifier + '.payload') + '</string>',
    '      <key>PayloadUUID</key><string>' + xmlEscape(uuid) + '</string>',
    '      <key>PayloadDisplayName</key><string>' + xmlEscape(displayName) + '</string>',
    innerXml,
    '    </dict>',
    '  </array>',
    '  <key>PayloadType</key><string>' + xmlEscape(outerType || 'Configuration') + '</string>',
    '  <key>PayloadVersion</key><integer>1</integer>',
    '  <key>PayloadIdentifier</key><string>' + xmlEscape(payloadIdentifier) + '</string>',
    '  <key>PayloadUUID</key><string>' + xmlEscape(uuid) + '</string>',
    '  <key>PayloadDisplayName</key><string>' + xmlEscape(displayName) + '</string>',
    '  <key>PayloadDescription</key><string>' + xmlEscape(description || displayName) + '</string>',
    '  <key>PayloadRemovalDisallowed</key><false/>',
    '</dict>',
    '</plist>'
  ].join('\n');
}

function buildWifiAppleMobileConfig(wifi) {
  const uuid = crypto.randomUUID();
  const encryptionType =
    wifi.security === 'WPA3' ? 'WPA3' : wifi.security === 'nopass' ? 'None' : 'WPA2';
  const lines = [
    '      <key>SSID_STR</key><string>' + xmlEscape(wifi.ssid) + '</string>',
    '      <key>HIDDEN_NETWORK</key>' + (wifi.hidden ? '<true/>' : '<false/>'),
    '      <key>AutoJoin</key><true/>',
    '      <key>EncryptionType</key><string>' + xmlEscape(encryptionType) + '</string>'
  ];
  if (wifi.security !== 'nopass') {
    lines.push('      <key>Password</key><string>' + xmlEscape(wifi.password) + '</string>');
  }
  return buildApplePlist({
    payloadType: 'com.apple.wifi.managed',
    payloadIdentifier: 'com.mrbit.iot.wifi.' + uuid,
    uuid,
    displayName: 'MRBIT WiFi - ' + wifi.ssid,
    description: 'Cấu hình WiFi MRBIT IoT (xác nhận cài đặt trên thiết bị Apple)',
    innerXml: lines.join('\n')
  });
}

function buildWindowsWifiXml(wifi) {
  const auth =
    wifi.security === 'WPA3' ? 'WPA3SAE' : wifi.security === 'nopass' ? 'open' : 'WPA2PSK';
  const encryption = wifi.security === 'nopass' ? 'none' : 'AES';
  const securityLines = [
    '        <authEncryption>',
    '          <authentication>' + auth + '</authentication>',
    '          <encryption>' + encryption + '</encryption>',
    '          <useOneX>false</useOneX>',
    '        </authEncryption>'
  ];
  if (wifi.security !== 'nopass') {
    securityLines.push(
      '        <sharedKey>',
      '          <keyType>passPhrase</keyType>',
      '          <protected>false</protected>',
      '          <keyMaterial>' + xmlEscape(wifi.password) + '</keyMaterial>',
      '        </sharedKey>'
    );
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">',
    '  <name>' + xmlEscape(wifi.ssid) + '</name>',
    '  <SSIDConfig>',
    '    <SSID>',
    '      <name>' + xmlEscape(wifi.ssid) + '</name>',
    '    </SSID>',
    '    <nonBroadcast>' + (wifi.hidden ? 'true' : 'false') + '</nonBroadcast>',
    '  </SSIDConfig>',
    '  <connectionType>ESS</connectionType>',
    '  <connectionMode>auto</connectionMode>',
    '  <MSM>',
    '    <security>',
    securityLines.join('\n'),
    '    </security>',
    '  </MSM>',
    '</WLANProfile>'
  ].join('\n');
}

function buildWifiArtifacts(wifi) {
  const qrPayload = buildWifiQrPayload(wifi);
  const android = {
    settingsIntent: 'android.settings.WIFI_SETTINGS',
    qrPayload,
    steps: [
      'Mở Cài đặt WiFi trên Android hoặc quét QR bằng ứng dụng Camera/WiFi',
      'Xác nhận kết nối mạng WiFi vừa quét',
      'Android 10+ không cho web ghi cấu hình WiFi trực tiếp; cần người dùng xác nhận'
    ]
  };
  const iotJson = {
    type: 'wifi',
    ssid: wifi.ssid,
    password: wifi.password,
    security: wifi.security,
    hidden: wifi.hidden
  };
  return {
    qrPayload,
    appleMobileConfig: buildWifiAppleMobileConfig(wifi),
    android,
    windowsXml: buildWindowsWifiXml(wifi),
    iotJson
  };
}

function getSimConfig(env = process.env) {
  const carrier =
    env.SIM_CARRIER === undefined || env.SIM_CARRIER === null ? '' : String(env.SIM_CARRIER).trim();
  const apn = env.SIM_APN === undefined || env.SIM_APN === null ? '' : String(env.SIM_APN).trim();
  const username =
    env.SIM_USERNAME === undefined || env.SIM_USERNAME === null ? '' : String(env.SIM_USERNAME);
  const password =
    env.SIM_PASSWORD === undefined || env.SIM_PASSWORD === null ? '' : String(env.SIM_PASSWORD);
  const authRaw = String(env.SIM_AUTH || '').trim().toUpperCase();
  const mcc = String(env.SIM_MCC || '').trim();
  const mnc = String(env.SIM_MNC || '').trim();

  const requiredMissing = [];
  if (!carrier) requiredMissing.push('SIM_CARRIER');
  if (!apn) requiredMissing.push('SIM_APN');
  const optionalMissing = [];
  if (!username) optionalMissing.push('SIM_USERNAME');
  if (!password) optionalMissing.push('SIM_PASSWORD');
  if (!authRaw) optionalMissing.push('SIM_AUTH');
  if (!mcc) optionalMissing.push('SIM_MCC');
  if (!mnc) optionalMissing.push('SIM_MNC');

  if (authRaw && !SIM_AUTH_VALUES.includes(authRaw)) {
    return {
      status: 'invalid_config',
      configured: false,
      error: 'invalid_SIM_AUTH',
      invalid: ['SIM_AUTH'],
      missing: requiredMissing,
      optionalMissing
    };
  }
  if (requiredMissing.length) {
    return {
      status: 'not_configured',
      configured: false,
      missing: requiredMissing,
      optionalMissing
    };
  }

  return {
    status: 'ready',
    configured: true,
    carrier,
    apn,
    username: username || null,
    password: password || null,
    auth: authRaw || null,
    mcc: mcc || null,
    mnc: mnc || null,
    optionalMissing
  };
}

function getEsimConfig(env = process.env) {
  const raw = String(env.ESIM_ACTIVATION_CODE || '').trim();
  if (!raw) {
    return { status: 'not_configured', configured: false, missing: ['ESIM_ACTIVATION_CODE'] };
  }
  if (!/^LPA:1\$[^$\s]+(?:\$[^$]*)+$/.test(raw)) {
    return {
      status: 'invalid_config',
      configured: false,
      error: 'invalid_ESIM_ACTIVATION_CODE',
      missing: []
    };
  }
  return { status: 'ready', configured: true, activationCode: raw, qrPayload: raw };
}

function buildSimAppleMobileConfig(sim) {
  const uuid = crypto.randomUUID();
  const apnLines = [
    '        <key>Name</key><string>' + xmlEscape(sim.carrier) + '</string>',
    '        <key>AccessPointName</key><string>' + xmlEscape(sim.apn) + '</string>',
    '        <key>IsDefault</key><true/>'
  ];
  if (sim.username) {
    apnLines.push('        <key>Username</key><string>' + xmlEscape(sim.username) + '</string>');
  }
  if (sim.password) {
    apnLines.push('        <key>Password</key><string>' + xmlEscape(sim.password) + '</string>');
  }
  if (sim.auth) {
    const authType = sim.auth === 'PAP' ? 'PAP' : sim.auth === 'CHAP' ? 'CHAP' : 'CHAP';
    apnLines.push('        <key>AuthenticationType</key><string>' + authType + '</string>');
  }
  const innerXml = [
    '      <key>APNs</key>',
    '      <array>',
    '      <dict>',
    apnLines.join('\n'),
    '      </dict>',
    '      </array>'
  ].join('\n');
  return buildApplePlist({
    payloadType: 'com.apple.cellular',
    payloadIdentifier: 'com.mrbit.iot.sim.' + uuid,
    uuid,
    displayName: 'MRBIT SIM/APN - ' + sim.carrier,
    description: 'Hồ sơ APN MRBIT IoT (thiết bị Apple có thể yêu cầu cấu hình/supervised để cài đặt)',
    innerXml
  });
}

function buildGenericApnXml(sim) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<apn-profile xmlns="https://mrbit.iot/schemas/apn-profile/v1">',
    '  <carrier>' + xmlEscape(sim.carrier) + '</carrier>',
    '  <apn>' + xmlEscape(sim.apn) + '</apn>',
    sim.username ? '  <username>' + xmlEscape(sim.username) + '</username>' : null,
    sim.password ? '  <password>' + xmlEscape(sim.password) + '</password>' : null,
    sim.auth ? '  <auth>' + xmlEscape(sim.auth) + '</auth>' : null,
    sim.mcc ? '  <mcc>' + xmlEscape(sim.mcc) + '</mcc>' : null,
    sim.mnc ? '  <mnc>' + xmlEscape(sim.mnc) + '</mnc>' : null,
    '</apn-profile>'
  ]
    .filter(Boolean)
    .join('\n');
}

function buildSimArtifacts(sim, esim) {
  const androidJson = {
    type: 'sim_apn',
    carrier: sim.carrier,
    apn: sim.apn,
    username: sim.username,
    password: sim.password,
    auth: sim.auth,
    mcc: sim.mcc,
    mnc: sim.mnc,
    settingsIntent: 'android.settings.APN_SETTINGS',
    note: 'Android không cho web ghi APN trực tiếp; mở Cài đặt APN và nhập/xác nhận thủ công.',
    steps: [
      'Mở Cài đặt > Mạng di động > Điểm truy cập (APN)',
      'Tạo APN mới với thông số bên cạnh rồi Lưu và chọn APN đó',
      'Bật dữ liệu di động để kiểm tra kết nối'
    ]
  };
  return {
    apn: {
      status: 'ready',
      appleMobileConfig: buildSimAppleMobileConfig(sim),
      androidJson,
      windowsXml: buildGenericApnXml(sim),
      iotJson: { type: 'sim_apn', ...androidJson }
    },
    esim: esim.configured
      ? {
          status: 'ready',
          activationCode: esim.activationCode,
          qrPayload: esim.qrPayload,
          note: 'Quét QR eSIM trong Cài đặt di động; web không thể tự kích hoạt eSIM thay hệ điều hành.'
        }
      : {
          status: esim.status,
          configured: false,
          missing: esim.missing || [],
          ...(esim.error ? { error: esim.error } : {})
        }
  };
}

const PLATFORM_FORMATS = {
  ios: { wifi: ['apple-mobileconfig', 'qr'], sim: ['apple-mobileconfig', 'esim-qr'] },
  macos: { wifi: ['apple-mobileconfig', 'qr'], sim: ['esim-qr'] },
  android: { wifi: ['qr', 'android-instructions'], sim: ['android-json', 'esim-qr'] },
  windows: { wifi: ['windows-xml', 'qr'], sim: ['windows-xml', 'esim-qr'] },
  linux: { wifi: ['qr', 'iot-json'], sim: ['android-json', 'esim-qr'] },
  iot: { wifi: ['qr', 'iot-json'], sim: ['iot-json', 'android-json', 'esim-qr'] },
  unknown: {
    wifi: ['qr', 'apple-mobileconfig', 'windows-xml', 'iot-json'],
    sim: ['apple-mobileconfig', 'android-json', 'windows-xml', 'iot-json', 'esim-qr']
  }
};

function buildProvisioningProposal(device, env = process.env) {
  const platform = targetPlatformFromDevice(device);
  const formats = PLATFORM_FORMATS[platform] || PLATFORM_FORMATS.unknown;
  const wifi = getWifiConfig(env);
  const sim = getSimConfig(env);
  const esim = getEsimConfig(env);
  const claimTtlMs = positiveInt(env.PROVISION_CLAIM_TTL_MS, DEFAULT_CLAIM_TTL_MS);

  return {
    platform,
    wifi: {
      status: wifi.status,
      configured: wifi.configured,
      missing: wifi.missing || [],
      ...(wifi.invalid ? { invalid: wifi.invalid } : {}),
      recommendedFormats: formats.wifi
    },
    sim: {
      apn: {
        status: sim.status,
        configured: sim.configured,
        missing: sim.missing || [],
        ...(sim.optionalMissing ? { optionalMissing: sim.optionalMissing } : {}),
        ...(sim.invalid ? { invalid: sim.invalid } : {})
      },
      esim: {
        status: esim.status,
        configured: esim.configured,
        missing: esim.missing || [],
        ...(esim.error ? { error: esim.error } : {})
      },
      recommendedFormats: formats.sim
    },
    claim: {
      required: true,
      endpoint: '/api/provision/claim',
      profileEndpoint: '/api/provision/profile',
      ttlSeconds: Math.ceil(claimTtlMs / 1000)
    },
    secretsNote:
      'Chỉ trả bí mật WiFi/APN/eSIM sau khi xác thực và claim hợp lệ; web không tự ghi WiFi/SIM/eSIM nếu hệ điều hành không cho phép.'
  };
}

function buildProfileBundle(device, env = process.env) {
  const platform = targetPlatformFromDevice(device);
  const formats = PLATFORM_FORMATS[platform] || PLATFORM_FORMATS.unknown;
  const wifi = getWifiConfig(env);
  const sim = getSimConfig(env);
  const esim = getEsimConfig(env);

  const wifiBundle = wifi.configured
    ? {
        status: 'ready',
        ssid: wifi.ssid,
        security: wifi.security,
        hidden: wifi.hidden,
        password: wifi.password,
        ...buildWifiArtifacts(wifi),
        recommendedFormats: formats.wifi
      }
    : {
        status: wifi.status,
        configured: false,
        missing: wifi.missing || [],
        ...(wifi.invalid ? { invalid: wifi.invalid } : {}),
        recommendedFormats: formats.wifi
      };

  const esimBundle = esim.configured
    ? {
        status: 'ready',
        configured: true,
        activationCode: esim.activationCode,
        qrPayload: esim.qrPayload,
        note: 'Quét QR eSIM trong Cài đặt di động; web không thể tự kích hoạt eSIM thay hệ điều hành.'
      }
    : {
        status: esim.status,
        configured: false,
        missing: esim.missing || [],
        ...(esim.error ? { error: esim.error } : {})
      };

  let simBundle;
  if (sim.configured) {
    const artifacts = buildSimArtifacts(sim, esim);
    simBundle = {
      status: 'ready',
      configured: true,
      carrier: sim.carrier,
      apn: sim.apn,
      username: sim.username,
      password: sim.password,
      auth: sim.auth,
      mcc: sim.mcc,
      mnc: sim.mnc,
      optionalMissing: sim.optionalMissing,
      profiles: artifacts.apn,
      esim: esimBundle,
      recommendedFormats: formats.sim
    };
  } else {
    simBundle = {
      status: sim.status,
      configured: false,
      apnConfigured: false,
      missing: sim.missing || [],
      optionalMissing: sim.optionalMissing || [],
      ...(sim.invalid ? { invalid: sim.invalid } : {}),
      profiles: null,
      esim: esimBundle,
      recommendedFormats: formats.sim
    };
  }

  return {
    platform,
    wifi: wifiBundle,
    sim: simBundle,
    limits: [
      'Web không thể tự ghi cấu hình WiFi nếu trình duyệt/hệ điều hành không cho phép; người dùng cần xác nhận cài đặt',
      'Web không thể tự ghi APN hoặc kích hoạt eSIM thay hệ điều hành; cần xác nhận một chạm/thủ công',
      'Thiết bị IoT có thể gọi claim qua API rồi tự áp JSON trả về'
    ]
  };
}

function hashClaimToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

function createProvisionService({ env = process.env, now = () => Date.now() } = {}) {
  const claims = new Map();
  const ttlMs = positiveInt(env.PROVISION_CLAIM_TTL_MS, DEFAULT_CLAIM_TTL_MS);

  function cleanup() {
    const threshold = now() - Math.max(ttlMs, 60 * 60 * 1000);
    for (const [hash, record] of claims) {
      if (record.expiresAt < threshold) claims.delete(hash);
    }
  }

  function createClaim(device) {
    cleanup();
    const claimCode = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashClaimToken(claimCode);
    const createdAt = now();
    const expiresAt = createdAt + ttlMs;
    claims.set(tokenHash, {
      tokenHash,
      device,
      createdAt,
      expiresAt,
      used: false
    });
    return {
      claimCode,
      expiresAt: new Date(expiresAt).toISOString(),
      ttlSeconds: Math.ceil(ttlMs / 1000)
    };
  }

  function redeemClaim(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken.trim()) {
      return { ok: false, status: 401, code: 'claim_invalid', message: 'Mã claim không hợp lệ' };
    }
    const token = rawToken.trim();
    const providedHash = hashClaimToken(token);
    const record = claims.get(providedHash);
    if (!record) {
      return { ok: false, status: 401, code: 'claim_invalid', message: 'Mã claim không hợp lệ' };
    }
    const a = Buffer.from(providedHash, 'hex');
    const b = Buffer.from(record.tokenHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, status: 401, code: 'claim_invalid', message: 'Mã claim không hợp lệ' };
    }
    if (now() >= record.expiresAt) {
      return { ok: false, status: 410, code: 'claim_expired', message: 'Mã claim đã hết hạn' };
    }
    if (record.used) {
      return { ok: false, status: 410, code: 'claim_used', message: 'Mã claim đã được sử dụng' };
    }
    record.used = true;
    return {
      ok: true,
      device: record.device,
      createdAt: new Date(record.createdAt).toISOString(),
      expiresAt: new Date(record.expiresAt).toISOString()
    };
  }

  return {
    ttlMs,
    createClaim,
    redeemClaim,
    pendingCount() {
      return claims.size;
    },
    getStoredHashes() {
      return Array.from(claims.keys());
    }
  };
}

function collectSecretsFromEnv(env = process.env) {
  const secrets = [];
  for (const name of ['WIFI_PASSWORD', 'SIM_PASSWORD', 'ESIM_ACTIVATION_CODE']) {
    const value = env[name];
    if (typeof value === 'string' && value.length > 0) secrets.push(value);
  }
  return secrets;
}

function redactBundle(value, extraSecrets = []) {
  const secrets = new Set(extraSecrets.filter((s) => typeof s === 'string' && s.length > 0));
  function collectKeys(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) collectKeys(item);
      return;
    }
    for (const [key, val] of Object.entries(obj)) {
      if ((key === 'password' || key === 'activationCode') && typeof val === 'string' && val) {
        secrets.add(val);
      }
      collectKeys(val);
    }
  }
  collectKeys(value);
  const secretList = Array.from(secrets).sort((a, b) => b.length - a.length);

  function clean(obj) {
    if (typeof obj === 'string') {
      let out = obj;
      for (const secret of secretList) {
        if (out.includes(secret)) out = out.split(secret).join('[REDACTED]');
      }
      return out;
    }
    if (Array.isArray(obj)) return obj.map(clean);
    if (obj && typeof obj === 'object') {
      const out = {};
      for (const [key, val] of Object.entries(obj)) {
        if ((key === 'password' || key === 'activationCode') && typeof val === 'string' && val) {
          out[key] = '[REDACTED]';
        } else {
          out[key] = clean(val);
        }
      }
      return out;
    }
    return obj;
  }

  return clean(value);
}

module.exports = {
  DEFAULT_CLAIM_TTL_MS,
  WIFI_SECURITY_VALUES,
  SIM_AUTH_VALUES,
  xmlEscape,
  wifiQrEscape,
  getWifiConfig,
  buildWifiQrPayload,
  buildWifiArtifacts,
  getSimConfig,
  getEsimConfig,
  buildSimArtifacts,
  buildProvisioningProposal,
  buildProfileBundle,
  hashClaimToken,
  createProvisionService,
  collectSecretsFromEnv,
  redactBundle
};
