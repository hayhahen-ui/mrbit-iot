'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  OUI_TABLE,
  SUPPORTED_DEVICE_TYPES,
  normalizeMac,
  detectDevice,
  targetPlatformFromDevice
} = require('../server/device');

const UA = {
  androidPhone:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  ipad:
    'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
  macDesktopMode:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  windows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
  macos:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  linux:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  chromeos:
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  iot:
    'MRBIT-IoT/1.0 (ESP32; FreeRTOS)'
};

test('SUPPORTED_DEVICE_TYPES gồm đủ loại và OUI table nhỏ có các hãng phổ biến', () => {
  for (const t of ['phone', 'tablet', 'desktop', 'laptop', 'iot', 'unknown']) {
    assert.ok(SUPPORTED_DEVICE_TYPES.includes(t));
  }
  assert.ok(Object.keys(OUI_TABLE).length >= 10);
  assert.equal(OUI_TABLE['24:0A:C4'], 'Espressif');
  assert.equal(OUI_TABLE['B8:27:EB'], 'Raspberry Pi Foundation');
});

test('nhận diện Android phone kèm model, OS, browser, capabilities', () => {
  const d = detectDevice({
    userAgent: UA.androidPhone,
    signals: {
      platform: 'Linux armv8l',
      maxTouchPoints: 5,
      screen: { width: 412, height: 915, dpr: 2.6 },
      languages: ['vi-VN', 'en'],
      connectionEffectiveType: '4g',
      speechRecognition: true,
      speechSynthesis: true,
      webusb: true,
      webbluetooth: true,
      webnfc: true
    }
  });
  assert.equal(d.classification, 'phone');
  assert.equal(d.os.name, 'Android');
  assert.equal(d.os.version, '14');
  assert.equal(d.model, 'Pixel 8');
  assert.equal(d.manufacturer, 'Google');
  assert.equal(d.browser.name, 'Chrome');
  assert.equal(d.browser.version, '126');
  assert.ok(d.confidence >= 0.8);
  assert.ok(d.reasons.length > 0);
  assert.equal(d.capabilities.touch, true);
  assert.equal(d.capabilities.maxTouchPoints, 5);
  assert.equal(d.capabilities.connectionEffectiveType, '4g');
  assert.equal(d.capabilities.speechRecognition, true);
  assert.equal(d.capabilities.speechSynthesis, true);
  assert.equal(d.capabilities.webusb, true);
  assert.equal(d.capabilities.webbluetooth, true);
  assert.equal(d.capabilities.webnfc, true);
  assert.deepEqual(d.capabilities.languages, ['vi-VN', 'en']);
  assert.equal(d.privacy.stored, false);
  assert.equal(d.privacy.persistentIdentifier, false);
  assert.equal(targetPlatformFromDevice(d), 'android');
});

test('nhận diện Android tablet khi không có Mobile hoặc hints.mobile=false', () => {
  const d = detectDevice({ userAgent: UA.androidTablet });
  assert.equal(d.classification, 'tablet');
  assert.equal(d.os.name, 'Android');
  assert.equal(d.model, 'SM-X700');
  assert.equal(d.manufacturer, 'Samsung');
});

test('nhận diện iPhone (phone) và iPad (tablet), Safari', () => {
  const iphone = detectDevice({ userAgent: UA.iphone, signals: { maxTouchPoints: 5 } });
  assert.equal(iphone.classification, 'phone');
  assert.equal(iphone.os.name, 'iOS');
  assert.equal(iphone.os.version, '17.5');
  assert.equal(iphone.manufacturer, 'Apple');
  assert.equal(iphone.model, 'iPhone');
  assert.equal(iphone.browser.name, 'Safari');
  assert.equal(targetPlatformFromDevice(iphone), 'ios');

  const ipad = detectDevice({ userAgent: UA.ipad, signals: { maxTouchPoints: 5 } });
  assert.equal(ipad.classification, 'tablet');
  assert.equal(ipad.os.name, 'iPadOS');
  assert.equal(ipad.model, 'iPad');
  assert.equal(targetPlatformFromDevice(ipad), 'ios');
});

test('iPad chế độ desktop (Macintosh + maxTouchPoints>1) nhận là tablet iPadOS', () => {
  const d = detectDevice({ userAgent: UA.macDesktopMode, signals: { maxTouchPoints: 5 } });
  assert.equal(d.classification, 'tablet');
  assert.equal(d.os.name, 'iPadOS');
  assert.equal(d.model, 'iPad');
  assert.ok(d.reasons.some((r) => /maxTouchPoints > 1/.test(r)));
});

test('nhận diện Windows desktop, Edge và version Windows NT 10.0', () => {
  const d = detectDevice({ userAgent: UA.windows, signals: { maxTouchPoints: 0 } });
  assert.equal(d.classification, 'desktop');
  assert.equal(d.os.name, 'Windows');
  assert.equal(d.os.version, '10/11');
  assert.equal(d.browser.name, 'Microsoft Edge');
  assert.equal(targetPlatformFromDevice(d), 'windows');
});

test('nhận diện macOS desktop (Apple) và Linux desktop', () => {
  const mac = detectDevice({ userAgent: UA.macos, signals: { maxTouchPoints: 0 } });
  assert.equal(mac.classification, 'desktop');
  assert.equal(mac.os.name, 'macOS');
  assert.equal(mac.os.version, '10.15.7');
  assert.equal(mac.manufacturer, 'Apple');
  assert.equal(mac.browser.name, 'Safari');
  assert.equal(targetPlatformFromDevice(mac), 'macos');

  const linux = detectDevice({ userAgent: UA.linux });
  assert.equal(linux.classification, 'desktop');
  assert.equal(linux.os.name, 'Linux');
  assert.equal(linux.browser.name, 'Chrome');
  assert.equal(targetPlatformFromDevice(linux), 'linux');
});

test('nhận diện ChromeOS là laptop', () => {
  const d = detectDevice({ userAgent: UA.chromeos });
  assert.equal(d.classification, 'laptop');
  assert.equal(d.os.name, 'ChromeOS');
  assert.equal(targetPlatformFromDevice(d), 'linux');
});

test('nhận diện thiết bị IoT từ UA và từ MAC tự khai báo', () => {
  const fromUa = detectDevice({ userAgent: UA.iot, iot: { mac: '24:0A:C4:11:22:33' }, iotModel: 'ESP32-S3' });
  assert.equal(fromUa.classification, 'iot');
  assert.equal(fromUa.os.name, 'ESP32 firmware');
  assert.equal(fromUa.model, 'ESP32');
  assert.equal(fromUa.mac.vendor, 'Espressif');
  assert.equal(fromUa.manufacturer, 'Espressif');
  assert.equal(targetPlatformFromDevice(fromUa), 'iot');

  const fromMac = detectDevice({ mac: 'B8:27:EB:01:02:03' });
  assert.equal(fromMac.classification, 'iot');
  assert.equal(fromMac.manufacturer, 'Raspberry Pi Foundation');
  assert.equal(fromMac.mac.valid, true);
});

test('normalizeMac: định dạng hợp lệ, sai định dạng, OUI, MAC locally-administered/ngẫu nhiên', () => {
  const ok = normalizeMac('24-0a-c4-11-22-33');
  assert.equal(ok.valid, true);
  assert.equal(ok.normalized, '24:0A:C4:11:22:33');
  assert.equal(ok.oui, '24:0A:C4');
  assert.equal(ok.vendor, 'Espressif');
  assert.equal(ok.locallyAdministered, false);

  const random = normalizeMac('02:11:22:33:44:55');
  assert.equal(random.valid, true);
  assert.equal(random.locallyAdministered, true);
  assert.equal(random.vendor, null);
  assert.match(random.lookupNote, /không tra được hãng/);

  const unknownOui = normalizeMac('FC:FB:FB:00:00:01');
  assert.equal(unknownOui.valid, true);
  assert.equal(unknownOui.vendor, null);
  assert.match(unknownOui.lookupNote, /không có trong bảng/);

  for (const bad of ['', 'not-a-mac', 'AA:BB:CC:DD:EE', 'AA:BB:CC:DD:EE:FF:00', 'ZZ:BB:CC:DD:EE:FF', null]) {
    const r = normalizeMac(bad);
    assert.equal(r.valid, false, 'phải từ chối ' + String(bad));
    assert.equal(r.error, 'invalid_mac_format');
  }

  const d = detectDevice({ mac: '02:11:22:33:44:55' });
  assert.equal(d.mac.vendor, null);
  assert.equal(d.manufacturer, null);
  assert.ok(d.reasons.some((r) => /locally-administered/.test(r)));
});

test('Client Hints bổ sung OS/platform/model khi UA thiếu; formFactor tùy chọn đổi desktop->laptop', () => {
  const hinted = detectDevice({
    userAgent: '',
    clientHints: { platform: 'Android', mobile: true, model: 'SM-S918B' }
  });
  assert.equal(hinted.classification, 'phone');
  assert.equal(hinted.os.name, 'Android');
  assert.equal(hinted.model, 'SM-S918B');
  assert.equal(hinted.manufacturer, 'Samsung');

  const laptop = detectDevice({
    userAgent: UA.windows,
    clientHints: { platform: 'Windows', mobile: false },
    signals: { formFactor: 'laptop' }
  });
  assert.equal(laptop.classification, 'laptop');
  assert.ok(laptop.reasons.some((r) => /formFactor=laptop/.test(r)));
});

test('UA lạ hoặc rỗng trả unknown với confidence thấp, không bịa hãng', () => {
  const odd = detectDevice({ userAgent: 'SomeCustomAgent/9.9' });
  assert.equal(odd.classification, 'unknown');
  assert.equal(odd.manufacturer, null);
  assert.equal(odd.model, null);
  assert.ok(odd.confidence <= 0.35);

  const empty = detectDevice({});
  assert.equal(empty.classification, 'unknown');
  assert.equal(empty.os.name, null);
  assert.equal(empty.browser.name, null);
  assert.equal(empty.mac, null);
  assert.equal(targetPlatformFromDevice(empty), 'unknown');
});

test('detectDevice xử lý input không phải object an toàn', () => {
  for (const input of [null, undefined, 'abc', 42, []]) {
    const d = detectDevice(input);
    assert.equal(d.classification, 'unknown');
    assert.equal(d.privacy.stored, false);
  }
});
