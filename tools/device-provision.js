#!/usr/bin/env node
'use strict';

const { detectDevice } = require('../server/device');
const {
  getWifiConfig,
  getSimConfig,
  getEsimConfig,
  buildWifiArtifacts,
  buildProfileBundle,
  collectSecretsFromEnv,
  redactBundle
} = require('../server/provision');

const USAGE = `Usage:
  node tools/device-provision.js detect [--ua "<UA>"] [--mac AA:BB:CC:DD:EE:FF] [--json]
  node tools/device-provision.js wifi-qr [--json] [--show-secrets]
  node tools/device-provision.js sim-profile [--json] [--show-secrets]
  node tools/device-provision.js claim [--ua "<UA>"] [--mac AA:BB:CC:DD:EE:FF] [--json] [--show-secrets]
Environment:
  Gateway: MRBIT_GATEWAY_URL (default http://127.0.0.1:8080), PROVISION_ACCESS_TOKEN or TRANSLATE_ACCESS_TOKEN
  WiFi: WIFI_SSID, WIFI_PASSWORD, WIFI_SECURITY, WIFI_HIDDEN
  SIM/eSIM: SIM_CARRIER, SIM_APN, SIM_USERNAME, SIM_PASSWORD, SIM_AUTH, SIM_MCC, SIM_MNC, ESIM_ACTIVATION_CODE`;

function parseArgs(argv) {
  const command = argv[0] || '';
  const opts = { _: [], json: false, showSecrets: false, text: false, help: false };
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--show-secrets') opts.showSecrets = true;
    else if (arg === '--text') opts.text = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = (eq === -1 ? arg.slice(2) : arg.slice(2, eq)).replace(/-/g, '_');
      let value;
      if (eq !== -1) value = arg.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) value = argv[++i];
      else value = true;
      opts[name] = value;
    } else {
      opts._.push(arg);
    }
  }
  return { command, opts };
}

function print(value, opts, textFormatter) {
  if (opts.json || !textFormatter) {
    console.log(JSON.stringify(value, null, 2));
  } else {
    console.log(textFormatter(value));
  }
}

function formatDetect(device) {
  const lines = [
    'Classification: ' + device.classification,
    'OS: ' + ((device.os && device.os.name) || 'unknown') + (device.os && device.os.version ? ' ' + device.os.version : ''),
    'Browser: ' + ((device.browser && device.browser.name) || 'unknown') + (device.browser && device.browser.version ? ' ' + device.browser.version : ''),
    'Manufacturer: ' + (device.manufacturer || 'unknown'),
    'Model: ' + (device.model || 'unknown'),
    'Confidence: ' + device.confidence,
    'Reasons: ' + device.reasons.join(' | ')
  ];
  if (device.mac) {
    lines.push(
      'MAC: ' +
        (device.mac.valid
          ? device.mac.normalized + ' (OUI ' + device.mac.oui + ', vendor ' + (device.mac.vendor || 'unknown') + ')'
          : 'invalid (' + device.mac.error + ')')
    );
  }
  lines.push(
    'Capabilities: touch=' + device.capabilities.touch +
      ', speechRecognition=' + device.capabilities.speechRecognition +
      ', speechSynthesis=' + device.capabilities.speechSynthesis +
      ', webusb=' + device.capabilities.webusb +
      ', webbluetooth=' + device.capabilities.webbluetooth +
      ', webnfc=' + device.capabilities.webnfc
  );
  return lines.join('\n');
}

function formatWifi(result) {
  if (result.status !== 'ready') {
    return [
      'WiFi: ' + result.status,
      result.missing && result.missing.length ? 'Missing env: ' + result.missing.join(', ') : '',
      result.invalid && result.invalid.length ? 'Invalid env: ' + result.invalid.join(', ') : ''
    ]
      .filter(Boolean)
      .join('\n');
  }
  return [
    'WiFi: ready (' + result.security + ', hidden=' + result.hidden + ', ssid=' + result.ssid + ')',
    'QR payload: ' + result.qrPayload,
    'Apple .mobileconfig: available (--json)',
    'Android intent: ' + result.android.settingsIntent,
    'Windows XML / IoT JSON: available (--json)'
  ].join('\n');
}

function formatSim(sim, esim) {
  const lines = ['SIM/APN: ' + sim.status];
  if (sim.status !== 'ready') {
    if (sim.missing && sim.missing.length) lines.push('Missing env: ' + sim.missing.join(', '));
    if (sim.optionalMissing && sim.optionalMissing.length) {
      lines.push('Optional env not set: ' + sim.optionalMissing.join(', '));
    }
    if (sim.invalid && sim.invalid.length) lines.push('Invalid env: ' + sim.invalid.join(', '));
  } else {
    lines.push('Carrier: ' + sim.carrier);
    lines.push('APN: ' + sim.apn);
    lines.push('Auth: ' + (sim.auth || 'not set'));
    lines.push('Apple .mobileconfig / Android JSON / Windows-IoT XML: available (--json)');
  }
  if (esim && esim.status === 'ready') {
    lines.push('eSIM QR payload: ' + esim.qrPayload);
  } else if (esim) {
    lines.push(
      'eSIM: ' + esim.status +
        (esim.missing && esim.missing.length ? ' (missing: ' + esim.missing.join(', ') + ')' : '')
    );
  }
  return lines.join('\n');
}

async function runClaim(opts, env) {
  const baseUrl = String(env.MRBIT_GATEWAY_URL || env.GATEWAY_URL || 'http://127.0.0.1:8080')
    .trim()
    .replace(/\/+$/, '');
  const token = String(env.PROVISION_ACCESS_TOKEN || env.TRANSLATE_ACCESS_TOKEN || '').trim();
  if (!token) {
    throw new Error('Thiếu PROVISION_ACCESS_TOKEN hoặc TRANSLATE_ACCESS_TOKEN trong env');
  }
  const ua = typeof opts.ua === 'string' ? opts.ua : String(env.DEVICE_USER_AGENT || 'MRBIT-IoT-Device/1.0');
  const mac = typeof opts.mac === 'string' ? opts.mac : env.DEVICE_MAC;
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + token
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const claimRes = await fetch(baseUrl + '/api/provision/claim', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ userAgent: ua, ...(mac ? { mac } : {}) }),
      signal: controller.signal
    });
    const claimData = await claimRes.json().catch(() => ({}));
    if (!claimRes.ok) {
      const err = new Error(claimData.error || 'Claim HTTP ' + claimRes.status);
      err.code = claimData.code || 'claim_failed';
      throw err;
    }
    if (!claimData.claimCode) throw new Error('Máy chủ không trả claimCode');

    const profileRes = await fetch(baseUrl + '/api/provision/profile', {
      method: 'POST',
      headers: { ...authHeaders, 'X-Claim-Token': claimData.claimCode },
      body: JSON.stringify({ claim: claimData.claimCode }),
      signal: controller.signal
    });
    const profileData = await profileRes.json().catch(() => ({}));
    if (!profileRes.ok) {
      const err = new Error(profileData.error || 'Profile HTTP ' + profileRes.status);
      err.code = profileData.code || 'profile_failed';
      throw err;
    }
    return {
      status: 'claimed',
      expiresAt: profileData.expiresAt || claimData.expiresAt,
      device: profileData.device,
      platform: profileData.platform,
      wifi: profileData.wifi,
      sim: profileData.sim,
      limits: profileData.limits
    };
  } finally {
    clearTimeout(timer);
  }
}

function formatClaim(result) {
  const lines = [
    'Claim: ' + result.status,
    'Device: ' + (result.device && result.device.classification) +
      ' / OS ' + (result.device && result.device.os && result.device.os.name),
    'WiFi: ' + (result.wifi && result.wifi.status)
  ];
  if (result.wifi && result.wifi.status === 'ready') lines.push('WiFi QR payload: ' + result.wifi.qrPayload);
  else if (result.wifi && result.wifi.missing && result.wifi.missing.length) {
    lines.push('WiFi missing env: ' + result.wifi.missing.join(', '));
  }
  lines.push('SIM/APN: ' + (result.sim && result.sim.status));
  if (result.sim && result.sim.esim && result.sim.esim.status === 'ready') {
    lines.push('eSIM QR payload: ' + result.sim.esim.qrPayload);
  }
  return lines.join('\n');
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  const env = process.env;
  if (!command || command === 'help' || opts.help) {
    console.log(USAGE);
    process.exitCode = command ? 0 : 2;
    return;
  }

  if (command === 'detect') {
    const input = {
      userAgent: typeof opts.ua === 'string' ? opts.ua : '',
      mac: typeof opts.mac === 'string' ? opts.mac : undefined
    };
    if (typeof opts.platform === 'string' || typeof opts.model === 'string') {
      input.clientHints = {
        ...(typeof opts.platform === 'string' ? { platform: opts.platform } : {}),
        ...(typeof opts.model === 'string' ? { model: opts.model } : {})
      };
    }
    const device = detectDevice(input);
    print(device, opts, formatDetect);
    return;
  }

  if (command === 'wifi-qr') {
    const wifi = getWifiConfig(env);
    let result;
    if (wifi.configured) {
      result = {
        status: 'ready',
        configured: true,
        ssid: wifi.ssid,
        security: wifi.security,
        hidden: wifi.hidden,
        ...buildWifiArtifacts(wifi)
      };
    } else {
      result = {
        status: wifi.status,
        configured: false,
        missing: wifi.missing || [],
        ...(wifi.invalid ? { invalid: wifi.invalid } : {})
      };
    }
    if (!opts.showSecrets) {
      result = redactBundle(result, collectSecretsFromEnv(env));
    }
    print(result, opts, formatWifi);
    return;
  }

  if (command === 'sim-profile') {
    const sim = getSimConfig(env);
    const esim = getEsimConfig(env);
    let bundle = buildProfileBundle({ classification: 'iot', os: { name: 'IoT' } }, env).sim;
    let result = {
      status: sim.configured ? bundle.status : sim.status,
      configured: sim.configured,
      sim: bundle
    };
    if (!opts.showSecrets) {
      result = redactBundle(result, collectSecretsFromEnv(env));
    }
    print(result, opts, (r) => formatSim(r.sim, r.sim.esim));
    return;
  }

  if (command === 'claim') {
    try {
      let result = await runClaim(opts, env);
      if (!opts.showSecrets) result = redactBundle(result, collectSecretsFromEnv(env));
      print(result, opts, formatClaim);
    } catch (err) {
      const payload = { status: 'error', error: err.message, code: err.code || 'error' };
      print(payload, opts, (p) => 'Claim error: ' + p.error);
      process.exitCode = 1;
    }
    return;
  }

  console.error('Unknown command: ' + command + '\n' + USAGE);
  process.exitCode = 2;
}

main().catch((err) => {
  console.error('Error: ' + err.message);
  process.exitCode = 1;
});
