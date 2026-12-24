'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SUPPORTED_LANGUAGES,
  CONFIRM_THRESHOLD,
  detectLanguage
} = require('../server/langdetect');

const SAMPLES = {
  vi: 'Xin chào, hôm nay bạn khỏe không?',
  en: 'Hello, how are you today?',
  ko: '\uC548\uB155\uD558\uC138\uC694, \uC624\uB298 \uAE30\uBD84\uC774 \uC5B4\uB54C\uC694?',
  zh: '\u4F60\u597D\uFF0C\u4ECA\u5929\u5929\u6C14\u600E\u4E48\u6837\uFF1F',
  ru: '\u041F\u0440\u0438\u0432\u0435\u0442, \u043A\u0430\u043A \u0434\u0435\u043B\u0430 \u0441\u0435\u0433\u043E\u0434\u043D\u044F?'
};

function assertShape(result) {
  assert.equal(typeof result, 'object');
  for (const key of ['language', 'confidence', 'alternatives', 'reason', 'needsConfirmation']) {
    assert.ok(key in result, 'thiếu khóa ' + key);
  }
  assert.ok(Array.isArray(result.alternatives));
  assert.equal(typeof result.needsConfirmation, 'boolean');
}

test('detector nhận diện đúng 5 ngôn ngữ vi/en/ko/zh/ru với độ tin cậy cao', () => {
  assert.deepEqual(SUPPORTED_LANGUAGES, ['vi', 'ko', 'en', 'zh', 'ru']);
  const expectedReason = {
    vi: 'vietnamese_diacritics',
    en: 'english_stopwords',
    ko: 'hangul_script',
    zh: 'han_script',
    ru: 'cyrillic_script'
  };
  for (const lang of SUPPORTED_LANGUAGES) {
    const result = detectLanguage(SAMPLES[lang]);
    assertShape(result);
    assert.equal(result.language, lang, SAMPLES[lang]);
    assert.ok(result.confidence >= CONFIRM_THRESHOLD, `${lang} confidence=${result.confidence}`);
    assert.equal(result.needsConfirmation, false, `${lang} không cần xác nhận`);
    assert.equal(result.reason, expectedReason[lang]);
    assert.equal(result.alternatives[0].language, lang);
  }
});

test('câu ngắn có dấu hiệu rõ vẫn nhận diện được (tiếng Việt có dấu, script đặc trưng)', () => {
  const viShort = detectLanguage('Cảm ơn bạn');
  assert.equal(viShort.language, 'vi');
  assert.equal(viShort.needsConfirmation, false);

  const koShort = detectLanguage('\uC548\uB155');
  assert.equal(koShort.language, 'ko');
  assert.equal(koShort.needsConfirmation, false);

  const zhShort = detectLanguage('\u8C22\u8C22');
  assert.equal(zhShort.language, 'zh');
  assert.equal(zhShort.needsConfirmation, false);

  const ruShort = detectLanguage('\u041F\u0440\u0438\u0432\u0435\u0442');
  assert.equal(ruShort.language, 'ru');
  assert.equal(ruShort.needsConfirmation, false);
});

test('câu ngắn/mơ hồ ("ok", tên riêng) -> confidence thấp, needsConfirmation kèm ứng viên', () => {
  const ok = detectLanguage('ok');
  assertShape(ok);
  assert.equal(ok.needsConfirmation, true);
  assert.ok(ok.confidence <= 0.45);
  const codes = ok.alternatives.map((a) => a.language);
  assert.ok(codes.includes('en'));
  assert.ok(codes.includes('vi'));
  assert.equal(ok.reason, 'single_short_latin');

  const name = detectLanguage('Kimi');
  assert.equal(name.needsConfirmation, true);
  assert.ok(name.confidence < CONFIRM_THRESHOLD);
  const nameCodes = name.alternatives.map((a) => a.language);
  assert.ok(nameCodes.includes('vi') && nameCodes.includes('en'));

  const hello = detectLanguage('hello');
  assert.equal(hello.needsConfirmation, true, 'một từ Latin đơn lẻ không đủ chắc');
});

test('chỉ số/dấu câu -> language null, needsConfirmation, không đoán bừa', () => {
  for (const text of ['12345', '2026-12-24', '...', '!!! 100%']) {
    const result = detectLanguage(text);
    assertShape(result);
    assert.equal(result.language, null, text);
    assert.equal(result.confidence, 0);
    assert.equal(result.needsConfirmation, true);
    assert.deepEqual(result.alternatives, []);
    assert.equal(result.reason, 'no_language_signal');
  }
  const empty = detectLanguage('   ');
  assert.equal(empty.language, null);
  assert.equal(empty.needsConfirmation, true);
  assert.equal(empty.reason, 'empty_text');
  assert.equal(detectLanguage(null).reason, 'empty_text');
});

test('câu trộn ngôn ngữ -> confidence thấp và needsConfirmation với các ứng viên', () => {
  const mixedLatin = detectLanguage('hello bạn');
  assert.equal(mixedLatin.needsConfirmation, true);
  assert.ok(mixedLatin.confidence < CONFIRM_THRESHOLD);
  const codes = mixedLatin.alternatives.map((a) => a.language);
  assert.ok(codes.includes('vi') && codes.includes('en'));
  assert.equal(mixedLatin.reason, 'mixed_languages');

  const mixedScripts = detectLanguage('\u4F60\u597D hello');
  assert.equal(mixedScripts.needsConfirmation, true);
  assert.equal(mixedScripts.reason, 'mixed_scripts');
  const scriptCodes = mixedScripts.alternatives.map((a) => a.language);
  assert.ok(scriptCodes.includes('zh') && scriptCodes.includes('en'));
});

test('tên riêng/số nằm trong câu tiếng Việt hoặc tiếng Anh không làm lệch kết quả', () => {
  const viWithName = detectLanguage('Tôi tên là Nam, năm nay 25 tuổi');
  assert.equal(viWithName.language, 'vi');
  assert.equal(viWithName.needsConfirmation, false);

  const enWithName = detectLanguage('My name is Kimi and I am 30 years old');
  assert.equal(enWithName.language, 'en');
  assert.equal(enWithName.needsConfirmation, false);

  const viNoDiacritics = detectLanguage('toi khong hieu cau nay');
  assert.equal(viNoDiacritics.language, 'vi');
  assert.equal(viNoDiacritics.needsConfirmation, false);
});

test('câu Hàn có xen chữ Hán nhỏ vẫn nhận là Hàn, câu Nga/Trung phân biệt bằng hệ chữ', () => {
  const koMixedHanja = detectLanguage('\uC548\uB155\uD558\uC138\uC694 \u4E2D\u56FD \uC0AC\uB78C\uB4E4');
  assert.equal(koMixedHanja.language, 'ko');
  assert.equal(koMixedHanja.needsConfirmation, false);

  const ruLong = detectLanguage('\u0417\u0434\u0440\u0430\u0432\u0441\u0442\u0432\u0443\u0439\u0442\u0435, \u0433\u0434\u0435 \u043D\u0430\u0445\u043E\u0434\u0438\u0442\u0441\u044F \u0432\u043E\u043A\u0437\u0430\u043B?');
  assert.equal(ruLong.language, 'ru');
  assert.equal(ruLong.needsConfirmation, false);
});
