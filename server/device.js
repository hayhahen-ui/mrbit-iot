'use strict';

// Bảng OUI nội bộ rất nhỏ, chỉ nhận diện một số hãng phổ biến.
// Không đầy đủ: OUI ngoài bảng trả vendor = null kèm ghi chú.
const OUI_TABLE = {
  '00:03:93': 'Apple',
  '00:0A:27': 'Apple',
  '00:1B:63': 'Apple',
  '00:17:88': 'Philips Lighting',
  '00:1A:11': 'Google',
  '00:E0:FC': 'Huawei',
  '24:0A:C4': 'Espressif',
  '28:6C:07': 'Xiaomi',
  '30:AE:A4': 'Espressif',
  '84:CC:A8': 'Espressif',
  '8C:77:12': 'Samsung',
  'B8:27:EB': 'Raspberry Pi Foundation',
  'DC:A6:32': 'Raspberry Pi Trading',
  'E4:5F:01': 'Raspberry Pi Trading'
};

const VALID_DEVICE_TYPES = ['phone', 'tablet', 'desktop', 'laptop', 'iot', 'unknown'];
const FORM_FACTORS = ['phone', 'tablet', 'desktop', 'laptop', 'iot'];

function normalizeMac(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!/^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/.test(raw)) {
    return { valid: false, error: 'invalid_mac_format', expected: 'AA:BB:CC:DD:EE:FF' };
  }
  const normalized = raw.replace(/-/g, ':').toUpperCase();
  const firstOctet = parseInt(normalized.slice(0, 2), 16);
  const locallyAdministered = Boolean(firstOctet & 0x02);
  const multicast = Boolean(firstOctet & 0x01);
  const oui = normalized.slice(0, 8);

  if (locallyAdministered) {
    return {
      valid: true,
      normalized,
      oui,
      locallyAdministered: true,
      multicast,
      vendor: null,
      lookupNote: 'MAC locally-administered/ngẫu nhiên: không tra được hãng từ OUI'
    };
  }
  if (multicast) {
    return {
      valid: true,
      normalized,
      oui,
      locallyAdministered: false,
      multicast: true,
      vendor: null,
      lookupNote: 'MAC multicast: không tra được hãng từ OUI'
    };
  }
  const vendor = OUI_TABLE[oui] || null;
  return {
    valid: true,
    normalized,
    oui,
    locallyAdministered: false,
    multicast: false,
    vendor,
    lookupNote: vendor
      ? `OUI ${oui} khớp bảng nội bộ (bảng nhỏ, không đầy đủ)`
      : `OUI ${oui} không có trong bảng nội bộ (bảng nhỏ, không đầy đủ)`
  };
}

function vendorFromModel(model) {
  if (typeof model !== 'string' || !model.trim()) return null;
  const m = model.trim();
  const rules = [
    [/^iPhone|^iPad|^iPod/i, 'Apple'],
    [/^SM[- ]/i, 'Samsung'],
    [/^Pixel/i, 'Google'],
    [/^Redmi|^POCO|^Mi\b|^Xiaomi/i, 'Xiaomi'],
    [/^CPH/i, 'OPPO'],
    [/^OnePlus/i, 'OnePlus'],
    [/^HUAWEI/i, 'Huawei'],
    [/^HONOR/i, 'Honor']
  ];
  for (const [re, vendor] of rules) {
    if (re.test(m)) return vendor;
  }
  return null;
}

function parseVersion(value) {
  if (!value) return null;
  const cleaned = String(value).trim().replace(/_/g, '.');
  return cleaned || null;
}

function parseUaModel(ua) {
  if (!/Android/i.test(ua)) return null;
  const parts = ua.split(';').map((p) => p.trim());
  const androidIndex = parts.findIndex((p) => /^Android\s/i.test(p));
  if (androidIndex === -1) return null;
  for (let i = androidIndex + 1; i < parts.length; i++) {
    let token = parts[i].split(')')[0].replace(/\)+$/g, '').trim();
    if (!token || /^wv$/i.test(token) || /^[a-z]{2}[-_][a-z]{2}$/i.test(token)) continue;
    if (/^(U|K|Build\/)/i.test(token)) continue;
    token = token.split(/\s+Build\//i)[0].trim();
    if (!token || /AppleWebKit|Chrome|Mobile|Safari|Version/i.test(token)) continue;
    return token.length <= 80 ? token : token.slice(0, 80);
  }
  return null;
}

function parseBrowser(ua) {
  const rules = [
    { name: 'Microsoft Edge', re: /(?:Edg|EdgA|EdgiOS)\/([\d.]+)/ },
    { name: 'Opera', re: /OPR\/([\d.]+)/ },
    { name: 'Samsung Internet', re: /SamsungBrowser\/([\d.]+)/ },
    { name: 'Chrome', re: /(?:Chrome|CriOS)\/([\d.]+)/ },
    { name: 'Firefox', re: /(?:Firefox|FxiOS)\/([\d.]+)/ },
    { name: 'Safari', re: /Version\/([\d.]+).*Safari/ },
    { name: 'curl', re: /curl\/([\d.]+)/ }
  ];
  for (const rule of rules) {
    const match = rule.re.exec(ua);
    if (match) {
      return { name: rule.name, version: match[1].split('.')[0] || match[1] };
    }
  }
  if (/Safari\//i.test(ua) && !/Chrome|Chromium|Android/i.test(ua)) {
    return { name: 'Safari', version: null };
  }
  return { name: null, version: null };
}

function parsePlatformOs(name) {
  const value = String(name || '').trim().toLowerCase();
  if (!value) return null;
  if (value.includes('android')) return { name: 'Android', version: null };
  if (value.includes('ios') || value.includes('ipados')) return { name: 'iOS', version: null };
  if (value.includes('windows')) return { name: 'Windows', version: null };
  if (value.includes('mac')) return { name: 'macOS', version: null };
  if (value.includes('chrome os') || value.includes('chromeos')) return { name: 'ChromeOS', version: null };
  if (value.includes('linux')) return { name: 'Linux', version: null };
  return null;
}

function mapWindowsVersion(nt) {
  if (nt === '10.0') return '10/11';
  if (nt === '6.3') return '8.1';
  if (nt === '6.2') return '8';
  if (nt === '6.1') return '7';
  return nt;
}

function boolSignal(value) {
  return value === true;
}

function detectDevice(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const ua = String(source.userAgent || source.ua || '').trim();
  const hints =
    source.clientHints && typeof source.clientHints === 'object' ? source.clientHints : {};
  const signals =
    source.signals && typeof source.signals === 'object' ? source.signals : {};
  const iot =
    source.iot && typeof source.iot === 'object' ? source.iot : {};
  const macInput =
    source.mac ||
    source.iotMac ||
    (typeof source.macAddress === 'string' ? source.macAddress : null) ||
    (typeof iot.mac === 'string' ? iot.mac : null);

  const reasons = [];
  let type = 'unknown';
  let os = { name: null, version: null };
  let model = null;
  let manufacturer = null;
  let confidence = 0.1;

  const isIoTMarker =
    /Espressif|ESP32|ESP8266|Arduino|MicroPython|FreeRTOS|MRBIT[\s_-]?IoT|Zephyr|Contiki|Mongoose|OpenWrt/i.test(
      ua
    ) || source.iot === true || (source.deviceClass || '').toLowerCase() === 'iot';

  if (/iPhone|iPod/i.test(ua)) {
    const v = /OS (\d+(?:_\d+)*)/.exec(ua);
    type = 'phone';
    os = { name: 'iOS', version: parseVersion(v && v[1]) };
    manufacturer = 'Apple';
    model = /iPhone/.test(ua) ? 'iPhone' : 'iPod';
    confidence = 0.9;
    reasons.push('UA chứa iPhone/iPod và phiên bản OS');
  } else if (/iPad/i.test(ua)) {
    const v = /OS (\d+(?:_\d+)*)/.exec(ua);
    type = 'tablet';
    os = { name: 'iPadOS', version: parseVersion(v && v[1]) };
    manufacturer = 'Apple';
    model = 'iPad';
    confidence = 0.9;
    reasons.push('UA chứa iPad và phiên bản OS');
  } else if (/Macintosh/i.test(ua) && Number(signals.maxTouchPoints) > 1) {
    const v = /Mac OS X (\d+(?:[._]\d+)*)/.exec(ua);
    type = 'tablet';
    os = { name: 'iPadOS', version: parseVersion(v && v[1]) };
    manufacturer = 'Apple';
    model = 'iPad';
    confidence = 0.8;
    reasons.push('UA Macintosh nhưng maxTouchPoints > 1: iPad dùng chế độ desktop');
  } else if (/Windows Phone/i.test(ua)) {
    type = 'phone';
    os = { name: 'Windows Phone', version: null };
    confidence = 0.8;
    reasons.push('UA chứa Windows Phone');
  } else if (/Android/i.test(ua)) {
    const v = /Android\s+([\d.]+)/i.exec(ua);
    const mobileHint = hints.mobile;
    const isPhone = mobileHint === true || (mobileHint !== false && /Mobile/i.test(ua));
    type = isPhone ? 'phone' : 'tablet';
    os = { name: 'Android', version: parseVersion(v && v[1]) };
    model = parseUaModel(ua);
    confidence = 0.88;
    reasons.push(
      isPhone
        ? 'UA chứa Android + tín hiệu Mobile/Client Hints mobile'
        : 'UA chứa Android không có Mobile: phân loại tablet'
    );
  } else if (/Windows NT ([\d.]+)/i.test(ua)) {
    const v = /Windows NT ([\d.]+)/i.exec(ua);
    type = 'desktop';
    os = { name: 'Windows', version: mapWindowsVersion(v && v[1]) };
    confidence = 0.85;
    reasons.push('UA chứa Windows NT ' + (v ? v[1] : ''));
  } else if (/CrOS/i.test(ua)) {
    type = 'laptop';
    os = { name: 'ChromeOS', version: null };
    confidence = 0.85;
    reasons.push('UA chứa CrOS (Chromebook/laptop)');
  } else if (/Mac OS X/i.test(ua)) {
    const v = /Mac OS X (\d+(?:[._]\d+)*)/.exec(ua);
    type = 'desktop';
    os = { name: 'macOS', version: parseVersion(v && v[1]) };
    manufacturer = 'Apple';
    confidence = 0.85;
    reasons.push('UA chứa Mac OS X; laptop/desktop chỉ phân biệt khi client gửi formFactor');
  } else if (isIoTMarker) {
    type = 'iot';
    os = { name: 'RTOS/Firmware', version: null };
    const micro = /MicroPython\s*([\d.]+)?/i.exec(ua);
    if (micro) {
      os = { name: 'MicroPython', version: parseVersion(micro[1]) || null };
    } else if (/ESP32/i.test(ua)) {
      os = { name: 'ESP32 firmware', version: null };
    } else if (/OpenWrt/i.test(ua)) {
      os = { name: 'OpenWrt', version: null };
    } else if (/FreeRTOS/i.test(ua)) {
      os = { name: 'FreeRTOS', version: null };
    }
    const chipMatch = /(ESP32[^; )]*|ESP8266|Arduino[^; )]*|Raspberry Pi[^; )]*)/i.exec(ua);
    const brandMatch = /(MRBIT[^; )]*)/i.exec(ua);
    if (chipMatch) model = chipMatch[1];
    else if (brandMatch) model = brandMatch[1];
    confidence = 0.8;
    reasons.push('UA/tín hiệu khai báo thiết bị IoT hoặc firmware nhúng');
  } else if (/Linux/i.test(ua)) {
    type = 'desktop';
    os = { name: 'Linux', version: null };
    confidence = 0.8;
    reasons.push('UA chứa Linux (desktop)');
  } else if (ua) {
    type = 'unknown';
    confidence = 0.3;
    reasons.push('UA không khớp mẫu hệ điều hành quen thuộc');
  } else {
    confidence = 0.1;
  }

  if (hints.platform && !os.name) {
    const hintedOs = parsePlatformOs(hints.platform);
    if (hintedOs) {
      os = hintedOs;
      type = /Android/i.test(hintedOs.name)
        ? hints.mobile === true
          ? 'phone'
          : 'tablet'
        : /\b(Windows|macOS|Linux)\b/.test(hintedOs.name)
          ? 'desktop'
          : 'unknown';
      confidence = Math.max(confidence, 0.6);
      reasons.push('Hệ điều hành lấy từ Client Hints platform=' + String(hints.platform));
    }
  }

  if (hints.platform && os.name) {
    const hintedOs = parsePlatformOs(hints.platform);
    if (hintedOs && hintedOs.name.toLowerCase().split(' ')[0] === os.name.toLowerCase()) {
      confidence = Math.min(0.95, confidence + 0.03);
    }
  }

  if (typeof hints.model === 'string' && hints.model.trim()) {
    model = hints.model.trim().slice(0, 80);
    reasons.push('Model lấy từ Client Hints Sec-CH-UA-Model');
  }
  if (typeof iot.model === 'string' && iot.model.trim() && !model) {
    model = iot.model.trim().slice(0, 80);
    reasons.push('Model do thiết bị IoT tự khai báo');
  }

  if (type === 'desktop' && typeof signals.formFactor === 'string') {
    const ff = signals.formFactor.trim().toLowerCase();
    if (FORM_FACTORS.includes(ff)) {
      type = ff;
      confidence = Math.min(0.95, confidence + 0.05);
      reasons.push('Client gửi formFactor=' + ff);
    }
  }

  const mac = macInput !== null && macInput !== undefined ? normalizeMac(String(macInput)) : null;
  if (mac && mac.valid) {
    if (mac.vendor && !manufacturer) {
      manufacturer = mac.vendor;
      reasons.push('Hãng suy từ OUI MAC (' + mac.oui + ')');
      confidence = Math.min(0.95, confidence + 0.05);
    }
    if (mac.locallyAdministered || mac.multicast) {
      reasons.push(mac.lookupNote);
    }
    if (type === 'unknown' && !ua) {
      type = 'iot';
      confidence = Math.max(confidence, 0.45);
      reasons.push('Không có UA nhưng có MAC tự khai báo: phân loại IoT');
    }
  }

  if (isIoTMarker) {
    type = 'iot';
  }

  if (!VALID_DEVICE_TYPES.includes(type)) type = 'unknown';

  if (!manufacturer && model) {
    manufacturer = vendorFromModel(model);
    if (manufacturer) reasons.push('Hãng suy từ tiền tố model');
  }

  const browser = parseBrowser(ua);
  if (browser.name) {
    confidence = Math.min(0.95, confidence + 0.03);
    reasons.push('Trình duyệt nhận từ UA: ' + browser.name);
  }

  const maxTouchPoints = Number.isFinite(Number(signals.maxTouchPoints))
    ? Math.max(0, Math.floor(Number(signals.maxTouchPoints)))
    : 0;
  const screen =
    signals.screen && typeof signals.screen === 'object'
      ? {
          width: Number.isFinite(Number(signals.screen.width)) ? Number(signals.screen.width) : null,
          height: Number.isFinite(Number(signals.screen.height))
            ? Number(signals.screen.height)
            : null,
          dpr: Number.isFinite(Number(signals.screen.dpr || signals.screen.devicePixelRatio))
            ? Number(signals.screen.dpr || signals.screen.devicePixelRatio)
            : null
        }
      : null;

  const languages = Array.isArray(signals.languages)
    ? signals.languages.filter((x) => typeof x === 'string').slice(0, 10)
    : typeof signals.language === 'string'
      ? [signals.language]
      : [];

  const capabilities = {
    touch: maxTouchPoints > 0,
    maxTouchPoints,
    screen,
    languages,
    connectionEffectiveType:
      typeof signals.connectionEffectiveType === 'string'
        ? signals.connectionEffectiveType
        : typeof signals.effectiveType === 'string'
          ? signals.effectiveType
          : null,
    speechRecognition: boolSignal(signals.speechRecognition),
    speechSynthesis: boolSignal(signals.speechSynthesis),
    webusb: boolSignal(signals.webusb),
    webbluetooth: boolSignal(signals.webbluetooth),
    webnfc: boolSignal(signals.webnfc)
  };

  if (type === 'unknown' && !reasons.length) {
    reasons.push('Không đủ tín hiệu UA/Client Hints/MAC để phân loại');
  }

  return {
    classification: type,
    os,
    browser: { name: browser.name, version: browser.version },
    manufacturer: manufacturer || null,
    model: model || null,
    confidence: Math.round(confidence * 100) / 100,
    reasons,
    mac,
    capabilities,
    privacy: {
      stored: false,
      persistentIdentifier: false,
      note: 'Phân tích trong request; không lưu hồ sơ/định danh bền vững'
    }
  };
}

function targetPlatformFromDevice(device) {
  if (!device || typeof device !== 'object') return 'unknown';
  if (device.classification === 'iot') return 'iot';
  const osName = String((device.os && device.os.name) || '').toLowerCase();
  if (osName === 'ios' || osName === 'ipados') return 'ios';
  if (osName === 'android') return 'android';
  if (osName === 'windows') return 'windows';
  if (osName === 'macos') return 'macos';
  if (osName === 'chromeos' || osName === 'linux') return 'linux';
  return 'unknown';
}

module.exports = {
  OUI_TABLE,
  SUPPORTED_DEVICE_TYPES: VALID_DEVICE_TYPES,
  normalizeMac,
  detectDevice,
  targetPlatformFromDevice
};
