'use strict';

const LANGUAGES = Object.freeze([
  Object.freeze({
    code: 'vi',
    name: 'Tiếng Việt',
    englishName: 'Vietnamese',
    nativeName: 'Tiếng Việt',
    locale: 'vi-VN',
    libreCode: 'vi',
    googleTranslateCode: 'vi',
    whisperCode: 'vi'
  }),
  Object.freeze({
    code: 'ko',
    name: 'Tiếng Hàn',
    englishName: 'Korean',
    nativeName: '한국어',
    locale: 'ko-KR',
    libreCode: 'ko',
    googleTranslateCode: 'ko',
    whisperCode: 'ko'
  }),
  Object.freeze({
    code: 'en',
    name: 'Tiếng Anh',
    englishName: 'English',
    nativeName: 'English',
    locale: 'en-US',
    libreCode: 'en',
    googleTranslateCode: 'en',
    whisperCode: 'en'
  }),
  Object.freeze({
    code: 'zh',
    name: 'Tiếng Trung',
    englishName: 'Chinese',
    nativeName: '中文',
    locale: 'zh-CN',
    libreCode: 'zh',
    googleTranslateCode: 'zh-CN',
    whisperCode: 'zh'
  }),
  Object.freeze({
    code: 'ru',
    name: 'Tiếng Nga',
    englishName: 'Russian',
    nativeName: 'Русский',
    locale: 'ru-RU',
    libreCode: 'ru',
    googleTranslateCode: 'ru',
    whisperCode: 'ru'
  })
]);

const LANGUAGE_CODES = Object.freeze(LANGUAGES.map((l) => l.code));

const LANGUAGE_BY_CODE = Object.freeze(
  LANGUAGES.reduce((acc, item) => {
    acc[item.code] = item;
    return acc;
  }, Object.create(null))
);

const ALIAS_GROUPS = {
  vi: [
    'vi',
    'vi-vn',
    'vie',
    'vn',
    'vietnamese',
    'việt',
    'viet',
    'tiếng việt',
    'tieng viet'
  ],
  ko: [
    'ko',
    'ko-kr',
    'kor',
    'kr',
    'korean',
    'hàn',
    'han',
    'tiếng hàn',
    'tieng han',
    'hàn quốc',
    'han quoc',
    '한국어',
    '한국말'
  ],
  en: [
    'en',
    'en-us',
    'en-gb',
    'en-au',
    'en-ca',
    'eng',
    'english',
    'anh',
    'tiếng anh',
    'tieng anh'
  ],
  zh: [
    'zh',
    'zh-cn',
    'zh-tw',
    'zh-hk',
    'zh-sg',
    'zh-hans',
    'zh-hant',
    'zho',
    'chi',
    'cn',
    'chinese',
    'mandarin',
    'trung',
    'tiếng trung',
    'tieng trung',
    'trung quốc',
    'trung quoc',
    '中文',
    '汉语',
    '普通话',
    '华语'
  ],
  ru: [
    'ru',
    'ru-ru',
    'rus',
    'russian',
    'nga',
    'tiếng nga',
    'tieng nga',
    'русский',
    'русский язык'
  ]
};

const ALIAS_TO_CODE = Object.create(null);
for (const [code, aliases] of Object.entries(ALIAS_GROUPS)) {
  for (const alias of aliases) {
    ALIAS_TO_CODE[alias] = code;
  }
}

function normalizeLanguage(input) {
  if (typeof input !== 'string') return null;
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/\s+/g, ' ');
  if (!cleaned) return null;
  return ALIAS_TO_CODE[cleaned] || null;
}

function languageInfo(input) {
  const code = normalizeLanguage(input);
  return code ? LANGUAGE_BY_CODE[code] : null;
}

module.exports = {
  LANGUAGES,
  LANGUAGE_CODES,
  LANGUAGE_BY_CODE,
  normalizeLanguage,
  languageInfo
};
