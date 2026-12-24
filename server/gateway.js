'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const {
  LANGUAGES,
  LANGUAGE_CODES,
  normalizeLanguage,
  languageInfo
} = require('./languages');
const { createTradeService } = require('./trade');

const SERVICE_NAME = 'mrbit-iot-gateway';
const WS_PATH = '/ws/audio';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_PORT = 8080;
const DEFAULT_TRANSLATE_TIMEOUT_MS = 8000;
const DEFAULT_SPEECH_TIMEOUT_MS = 15000;
const MAX_BODY_BYTES = 16 * 1024; // 16KB
const MAX_TEXT_LENGTH = 2000;
const WS_TTS_CHUNK_BYTES = 16 * 1024; // <= 16KB mỗi binary frame TTS
const DEFAULT_WS_MAX_FRAME_BYTES = 256 * 1024; // 256KB mỗi WS frame
const DEFAULT_WS_MAX_AUDIO_SECONDS = 30;
const DEFAULT_HTTP_RATE_LIMIT = 60;
const DEFAULT_JOURNAL_RATE_LIMIT = 30;
const DEFAULT_WS_RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_BUCKET_KEYS = 10000;

const WS_OPCODES = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa
};

let APP_VERSION = '2.2.0';
try {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')
  );
  if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
    APP_VERSION = pkg.version.trim();
  }
} catch (_) {
  // Giữ mặc định 2.2.0 nếu không đọc được package.json
}

const WEB_INDEX_PATH = path.join(__dirname, '..', 'web', 'index.html');

// PHRASEBOOK đa ngôn ngữ 5 thứ tiếng (vi, ko, en, zh, ru) — 58 cụm giao tiếp thực tế (>= 40 cụm)
const PHRASEBOOK = Object.freeze([
  // Chào hỏi & giao tiếp cơ bản
  { vi: 'xin chào', ko: '안녕하세요', en: 'Hello', zh: '你好', ru: 'Здравствуйте' },
  { vi: 'chào buổi sáng', ko: '좋은 아침입니다', en: 'Good morning', zh: '早上好', ru: 'Доброе утро' },
  { vi: 'chào buổi tối', ko: '좋은 저녁입니다', en: 'Good evening', zh: '晚上好', ru: 'Добрый вечер' },
  { vi: 'tạm biệt', ko: '안녕히 가세요', en: 'Goodbye', zh: '再见', ru: 'До свидания' },
  { vi: 'hẹn gặp lại', ko: '또 만나요', en: 'See you again', zh: '下次见', ru: 'До встречи' },
  { vi: 'cảm ơn', ko: '감사합니다', en: 'Thank you', zh: '谢谢', ru: 'Спасибо' },
  { vi: 'cảm ơn rất nhiều', ko: '정말 감사합니다', en: 'Thank you very much', zh: '非常感谢', ru: 'Большое спасибо' },
  { vi: 'không có gì', ko: '천만에요', en: 'You are welcome', zh: '不客气', ru: 'Не за что' },
  { vi: 'xin lỗi', ko: '죄송합니다', en: 'I am sorry', zh: '对不起', ru: 'Извините' },
  { vi: 'không sao đâu', ko: '괜찮습니다', en: 'It is okay', zh: '没关系', ru: 'Ничего страшного' },
  { vi: 'vâng', ko: '네', en: 'Yes', zh: '是的', ru: 'Да' },
  { vi: 'không', ko: '아니요', en: 'No', zh: '不是', ru: 'Нет' },
  { vi: 'làm ơn', ko: '부탁합니다', en: 'Please', zh: '拜托了', ru: 'Пожалуйста' },
  { vi: 'tôi không hiểu', ko: '이해하지 못했습니다', en: 'I do not understand', zh: '我不明白', ru: 'Я не понимаю' },
  { vi: 'bạn nói lại được không', ko: '다시 말씀해 주시겠어요', en: 'Could you say that again', zh: '请再说一遍好吗', ru: 'Повторите ещё раз' },
  { vi: 'nói chậm lại một chút', ko: '조금 천천히 말해 주세요', en: 'Please speak a little slower', zh: '请说慢一点', ru: 'Говорите немного медленнее' },
  { vi: 'bạn tên là gì', ko: '이름이 무엇입니까', en: 'What is your name', zh: '你叫什么名字', ru: 'Как вас зовут' },
  { vi: 'tôi tên là', ko: '제 이름은', en: 'My name is', zh: '我的名字是', ru: 'Меня зовут' },
  { vi: 'rất vui được gặp bạn', ko: '만나서 반갑습니다', en: 'Nice to meet you', zh: '很高兴认识你', ru: 'Приятно познакомиться' },
  { vi: 'bạn khỏe không', ko: '잘 지내세요', en: 'How are you', zh: '你好吗', ru: 'Как ваши дела' },
  { vi: 'tôi khỏe', ko: '잘 지냅니다', en: 'I am fine', zh: '我很好', ru: 'У меня всё хорошо' },

  // Số đếm cơ bản (1-10)
  { vi: 'một', ko: '하나', en: 'One', zh: '一', ru: 'Один' },
  { vi: 'hai', ko: '둘', en: 'Two', zh: '二', ru: 'Два' },
  { vi: 'ba', ko: '셋', en: 'Three', zh: '三', ru: 'Три' },
  { vi: 'bốn', ko: '넷', en: 'Four', zh: '四', ru: 'Четыре' },
  { vi: 'năm', ko: '다섯', en: 'Five', zh: '五', ru: 'Пять' },
  { vi: 'sáu', ko: '여섯', en: 'Six', zh: '六', ru: 'Шесть' },
  { vi: 'bảy', ko: '일곱', en: 'Seven', zh: '七', ru: 'Семь' },
  { vi: 'tám', ko: '여덟', en: 'Eight', zh: '八', ru: 'Восемь' },
  { vi: 'chín', ko: '아홉', en: 'Nine', zh: '九', ru: 'Девять' },
  { vi: 'mười', ko: '열', en: 'Ten', zh: '十', ru: 'Десять' },

  // Hỏi đường, địa điểm, mua sắm
  { vi: 'nhà vệ sinh ở đâu', ko: '화장실이 어디에 있습니까', en: 'Where is the restroom', zh: '洗手间在哪里', ru: 'Где находится туалет' },
  { vi: 'cái này bao nhiêu tiền', ko: '이것은 얼마입니까', en: 'How much is this', zh: '这个多少钱', ru: 'Сколько это стоит' },
  { vi: 'đắt quá', ko: '너무 비쌉니다', en: 'Too expensive', zh: '太贵了', ru: 'Слишком дорого' },
  { vi: 'giảm giá được không', ko: '깎아 주실 수 있나요', en: 'Can you give me a discount', zh: '可以便宜一点吗', ru: 'Можно сделать скидку' },
  { vi: 'tôi muốn cái này', ko: '이것을 주세요', en: 'I would like this one', zh: '请给我这个', ru: 'Дайте мне это' },
  { vi: 'tính tiền giúp tôi', ko: '계산해 주세요', en: 'Check please', zh: '请结账', ru: 'Принесите счёт' },
  { vi: 'ga tàu ở đâu', ko: '기차역이 어디입니까', en: 'Where is the train station', zh: '火车站在哪里', ru: 'Где вокзал' },
  { vi: 'sân bay ở đâu', ko: '공항이 어디입니까', en: 'Where is the airport', zh: '机场在哪里', ru: 'Где аэропорт' },
  { vi: 'bệnh viện ở đâu', ko: '병원이 어디입니까', en: 'Where is the hospital', zh: '医院在哪里', ru: 'Где больница' },
  { vi: 'khách sạn ở đâu', ko: '호텔이 어디입니까', en: 'Where is the hotel', zh: '酒店在哪里', ru: 'Где гостиница' },
  { vi: 'rẽ trái', ko: '왼쪽으로 도세요', en: 'Turn left', zh: '向左转', ru: 'Поверните налево' },
  { vi: 'rẽ phải', ko: '오른쪽으로 도세요', en: 'Turn right', zh: '向右转', ru: 'Поверните направо' },
  { vi: 'đi thẳng', ko: '직진하세요', en: 'Go straight', zh: '一直往前走', ru: 'Идите прямо' },
  { vi: 'cho tôi xem thực đơn', ko: '메뉴판 좀 보여 주세요', en: 'Please show me the menu', zh: '请给我看菜单', ru: 'Покажите меню' },
  { vi: 'cho tôi nước lọc', ko: '물 좀 주세요', en: 'Water please', zh: '请给我一杯水', ru: 'Принесите воды' },
  { vi: 'ngon quá', ko: '정말 맛있습니다', en: 'Very delicious', zh: '非常好吃', ru: 'Очень вкусно' },
  { vi: 'mật khẩu wifi là gì', ko: '와이파이 비밀번호가 무엇입니까', en: 'What is the wifi password', zh: '无线网络密码是什么', ru: 'Какой пароль от вайфая' },

  // Khẩn cấp & công việc
  { vi: 'cứu tôi với', ko: '도와주세요', en: 'Help me please', zh: '救命啊', ru: 'Помогите мне' },
  { vi: 'giúp tôi với', ko: '도와주실 수 있나요', en: 'Can you help me', zh: '请帮帮我', ru: 'Вы можете мне помочь' },
  { vi: 'gọi cảnh sát', ko: '경찰을 불러 주세요', en: 'Call the police', zh: '请叫警察', ru: 'Вызовите полицию' },
  { vi: 'gọi xe cấp cứu', ko: '구급차를 불러 주세요', en: 'Call an ambulance', zh: '请叫救护车', ru: 'Вызовите скорую помощь' },
  { vi: 'tôi bị lạc đường', ko: '길을 잃었습니다', en: 'I am lost', zh: '我迷路了', ru: 'Я заблудился' },
  { vi: 'tôi bị ốm', ko: '몸이 아픕니다', en: 'I feel sick', zh: '我生病了', ru: 'Мне плохо' },
  { vi: 'nguy hiểm quá', ko: '위험합니다', en: 'It is dangerous', zh: '太危险了', ru: 'Это опасно' },
  { vi: 'kết nối thành công', ko: '연결되었습니다', en: 'Connected successfully', zh: '连接成功', ru: 'Успешно подключено' },
  { vi: 'thiết bị sẵn sàng', ko: '장치가 준비되었습니다', en: 'Device is ready', zh: '设备已就绪', ru: 'Устройство готово' }
]);

function normalizePhraseKey(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[¿¡]+|[.!?。！？,，、~…؟]+$/g, '')
    .trim();
}

// Chỉ mục theo hàng cho từng ngôn ngữ + bảng tương thích dictionary['src->tgt'] cho đủ 20 cặp có hướng
const phraseRowIndex = Object.create(null);
const dictionary = Object.create(null);

for (const code of LANGUAGE_CODES) {
  phraseRowIndex[code] = Object.create(null);
  for (const targetCode of LANGUAGE_CODES) {
    if (code !== targetCode) {
      dictionary[`${code}->${targetCode}`] = Object.create(null);
    }
  }
}

for (const row of PHRASEBOOK) {
  for (const srcCode of LANGUAGE_CODES) {
    const key = normalizePhraseKey(row[srcCode]);
    if (!key) continue;
    if (!phraseRowIndex[srcCode][key]) {
      phraseRowIndex[srcCode][key] = row;
    }
    for (const tgtCode of LANGUAGE_CODES) {
      if (srcCode === tgtCode) continue;
      const pairKey = `${srcCode}->${tgtCode}`;
      if (!dictionary[pairKey][key]) {
        dictionary[pairKey][key] = row[tgtCode];
      }
    }
  }
}

const normalizeLang = normalizeLanguage;

function lookupDictionary(text, source, target) {
  const normSource = normalizeLanguage(source);
  const normTarget = normalizeLanguage(target);
  if (!normSource || !normTarget) return null;
  if (normSource === normTarget) return String(text || '').trim() || null;

  const key = normalizePhraseKey(text);
  if (!key) return null;
  const row = phraseRowIndex[normSource] && phraseRowIndex[normSource][key];
  return row ? row[normTarget] || null : null;
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  const digestA = crypto.createHash('sha256').update(bufA).digest();
  const digestB = crypto.createHash('sha256').update(bufB).digest();
  const digestMatch = crypto.timingSafeEqual(digestA, digestB);
  return digestMatch && bufA.length === bufB.length;
}

function parseDeviceAuthConfig(env = process.env, injectedTokens) {
  const byDevice = new Map();
  let wildcardToken = null;

  function loadPairsFromString(raw) {
    const parts = String(raw || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts) {
      const idx = part.indexOf(':');
      if (idx <= 0) continue;
      const devId = part.slice(0, idx).trim();
      const tok = part.slice(idx + 1).trim();
      if (!devId || !tok) continue;
      if (devId === '*') {
        wildcardToken = tok;
      } else {
        byDevice.set(devId, tok);
      }
    }
  }

  if (typeof injectedTokens === 'string') {
    loadPairsFromString(injectedTokens);
  } else if (injectedTokens instanceof Map) {
    for (const [k, v] of injectedTokens.entries()) {
      const devId = String(k || '').trim();
      const tok = String(v || '').trim();
      if (!devId || !tok) continue;
      if (devId === '*') wildcardToken = tok;
      else byDevice.set(devId, tok);
    }
  } else if (injectedTokens && typeof injectedTokens === 'object') {
    for (const [k, v] of Object.entries(injectedTokens)) {
      const devId = String(k || '').trim();
      const tok = String(v || '').trim();
      if (!devId || !tok) continue;
      if (devId === '*') wildcardToken = tok;
      else byDevice.set(devId, tok);
    }
  } else {
    if (env.DEVICE_TOKENS) {
      loadPairsFromString(env.DEVICE_TOKENS);
    }
    const single = String(env.DEVICE_TOKEN || '').trim();
    if (single) {
      wildcardToken = single;
    }
  }

  const configured = byDevice.size > 0 || Boolean(wildcardToken);

  function verify(deviceIdHeader, authHeader) {
    const deviceId = String(deviceIdHeader || '').trim();
    const rawAuth = String(authHeader || '').trim();
    const match = /^Bearer\s+(.+)$/i.exec(rawAuth);
    const token = match ? match[1].trim() : '';

    if (!deviceId || !token) {
      return false;
    }

    let matched = false;
    if (byDevice.has(deviceId)) {
      if (constantTimeEqual(token, byDevice.get(deviceId))) {
        matched = true;
      }
    }
    if (wildcardToken) {
      if (constantTimeEqual(token, wildcardToken)) {
        matched = true;
      }
    }
    return matched;
  }

  return { configured, verify };
}

function createTokenBucketLimiter({ capacity, windowMs = RATE_WINDOW_MS, getNow }) {
  const safeCap = Math.max(1, Number(capacity) || 1);
  const refillPerMs = safeCap / windowMs;
  const buckets = new Map();

  function consume(key, cost = 1) {
    const now = getNow();
    let bucket = buckets.get(key);

    if (!bucket) {
      if (buckets.size >= MAX_BUCKET_KEYS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
      bucket = { tokens: safeCap, lastRefill: now };
      buckets.set(key, bucket);
    } else {
      const elapsed = Math.max(0, now - bucket.lastRefill);
      if (elapsed > 0) {
        bucket.tokens = Math.min(safeCap, bucket.tokens + elapsed * refillPerMs);
        bucket.lastRefill = now;
      }
    }

    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return {
        allowed: true,
        remaining: Math.floor(bucket.tokens),
        retryAfterSec: 0
      };
    }

    const deficit = cost - bucket.tokens;
    const waitMs = deficit / refillPerMs;
    const retryAfterSec = Math.max(1, Math.ceil(waitMs / 1000));
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec
    };
  }

  return { consume, capacity: safeCap };
}

function getClientIp(req, env = process.env) {
  const trustProxy =
    String(env.TRUST_PROXY || '').trim().toLowerCase() === 'true' ||
    String(env.TRUST_PROXY || '').trim() === '1';
  if (trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').trim();
    if (xff) {
      const first = xff.split(',')[0].trim();
      if (first) return first;
    }
  }
  return (req.socket && req.socket.remoteAddress) || '127.0.0.1';
}

function isJsonContentType(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return false;
  const parts = headerValue.split(';');
  const mediaType = parts[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return false;

  for (let i = 1; i < parts.length; i++) {
    const param = parts[i].trim();
    if (!param) continue;
    const eqIdx = param.indexOf('=');
    if (eqIdx <= 0) return false;
    const key = param.slice(0, eqIdx).trim().toLowerCase();
    const val = param
      .slice(eqIdx + 1)
      .trim()
      .replace(/^"|"$/g, '')
      .toLowerCase();
    if (key === 'charset' && val !== 'utf-8' && val !== 'utf8') {
      return false;
    }
  }
  return true;
}

function getCloudTranslateStatus(env = process.env) {
  const provider = String(env.TRANSLATE_PROVIDER || 'none').trim().toLowerCase();
  if (provider === 'libre') {
    const url = String(env.TRANSLATE_API_URL || '').trim();
    return { provider: 'libre', configured: Boolean(url) };
  }
  if (provider === 'google') {
    const key = String(env.GOOGLE_TRANSLATE_API_KEY || '').trim();
    return { provider: 'google', configured: Boolean(key) };
  }
  return { provider: 'none', configured: false };
}

function getSpeechStatus(env = process.env, { asr, tts } = {}) {
  const asrProvider = String(env.ASR_PROVIDER || 'none').trim().toLowerCase();
  const ttsProvider = String(env.TTS_PROVIDER || 'none').trim().toLowerCase();
  const openAiKey = String(env.OPENAI_API_KEY || '').trim();
  const googleSpeechKey = String(env.GOOGLE_SPEECH_API_KEY || '').trim();
  const googleTtsKey = String(env.GOOGLE_TTS_API_KEY || googleSpeechKey || '').trim();

  const asrConfigured =
    typeof asr === 'function' ||
    (asrProvider === 'openai' && Boolean(openAiKey)) ||
    (asrProvider === 'google' && Boolean(googleSpeechKey));

  const ttsConfigured =
    typeof tts === 'function' ||
    (ttsProvider === 'openai' && Boolean(openAiKey)) ||
    (ttsProvider === 'google' && Boolean(googleTtsKey));

  return {
    asrProvider,
    ttsProvider,
    asrConfigured,
    ttsConfigured
  };
}

function pcm16ToWav(pcmBuffer, sampleRate = 16000, channels = 1) {
  const pcm = Buffer.isBuffer(pcmBuffer) ? pcmBuffer : Buffer.from(pcmBuffer || []);
  const bitsPerSample = 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // Subchunk1Size (PCM)
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

function stripWavHeaderIfPresent(buffer) {
  if (
    Buffer.isBuffer(buffer) &&
    buffer.length >= 44 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return buffer.subarray(44);
  }
  return buffer;
}

function buildMultipartFormData(fields, filePart) {
  const boundary = `----mrbitFormBoundary${crypto.randomBytes(12).toString('hex')}`;
  const chunks = [];

  if (filePart) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${filePart.name}"; filename="${filePart.filename}"\r\n` +
          `Content-Type: ${filePart.contentType}\r\n\r\n`,
        'utf8'
      )
    );
    chunks.push(filePart.data);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }

  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue;
    chunks.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${name}"\r\n\r\n` +
          `${String(value)}\r\n`,
        'utf8'
      )
    );
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks)
  };
}

async function runAsrAdapter(
  { pcmBuffer, sampleRate = 16000, channels = 1, lang = 'vi' },
  { env = process.env, fetchImpl = globalThis.fetch, asr } = {}
) {
  const info = languageInfo(lang);
  if (!info) {
    const err = new Error(`Ngôn ngữ ASR không được hỗ trợ: ${lang}`);
    err.code = 'unsupported_language';
    throw err;
  }

  if (typeof asr === 'function') {
    const out = await asr({
      pcmBuffer,
      sampleRate,
      channels,
      lang: info.code,
      language: info.whisperCode,
      whisperCode: info.whisperCode,
      locale: info.locale,
      env
    });
    const text = typeof out === 'string' ? out : out && typeof out.text === 'string' ? out.text : '';
    return String(text || '').trim();
  }

  const provider = String(env.ASR_PROVIDER || 'none').trim().toLowerCase();
  const rawTimeout = Number(env.SPEECH_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_SPEECH_TIMEOUT_MS;

  if (provider === 'openai') {
    const apiKey = String(env.OPENAI_API_KEY || '').trim();
    if (!apiKey) throw new Error('OPENAI_API_KEY chưa được cấu hình cho ASR');
    const url = String(
      env.OPENAI_ASR_URL || 'https://api.openai.com/v1/audio/transcriptions'
    ).trim();
    const model = String(env.OPENAI_ASR_MODEL || 'whisper-1').trim() || 'whisper-1';
    const wavBuffer = pcm16ToWav(pcmBuffer, sampleRate, channels);
    const multipart = buildMultipartFormData(
      { model, language: info.whisperCode },
      { name: 'file', filename: 'speech.wav', contentType: 'audio/wav', data: wavBuffer }
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': multipart.contentType
        },
        body: multipart.body,
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`OpenAI ASR HTTP ${res.status}`);
      }
      const data = await res.json();
      return String((data && data.text) || '').trim();
    } finally {
      clearTimeout(timer);
    }
  }

  if (provider === 'google') {
    const apiKey = String(env.GOOGLE_SPEECH_API_KEY || '').trim();
    if (!apiKey) throw new Error('GOOGLE_SPEECH_API_KEY chưa được cấu hình cho ASR');
    const url = `https://speech.googleapis.com/v1/speech:recognize?key=${encodeURIComponent(
      apiKey
    )}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          config: {
            encoding: 'LINEAR16',
            sampleRateHertz: sampleRate,
            audioChannelCount: channels,
            languageCode: info.locale
          },
          audio: {
            content: Buffer.from(pcmBuffer).toString('base64')
          }
        }),
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`Google Speech ASR HTTP ${res.status}`);
      }
      const data = await res.json();
      const transcript = Array.isArray(data && data.results)
        ? data.results
            .map(
              (r) =>
                (r &&
                  Array.isArray(r.alternatives) &&
                  r.alternatives[0] &&
                  r.alternatives[0].transcript) ||
                ''
            )
            .join(' ')
            .trim()
        : '';
      return transcript;
    } finally {
      clearTimeout(timer);
    }
  }

  const err = new Error('ASR chưa được cấu hình');
  err.code = 'asr_not_configured';
  throw err;
}

async function runTtsAdapter(
  { text, lang = 'ko', sampleRate = 16000, channels = 1 },
  { env = process.env, fetchImpl = globalThis.fetch, tts } = {}
) {
  const info = languageInfo(lang);
  if (!info) {
    const err = new Error(`Ngôn ngữ TTS không được hỗ trợ: ${lang}`);
    err.code = 'unsupported_language';
    throw err;
  }

  if (typeof tts === 'function') {
    const out = await tts({
      text,
      lang: info.code,
      language: info.code,
      locale: info.locale,
      sampleRate,
      channels,
      env
    });
    if (Buffer.isBuffer(out)) return out;
    if (out instanceof Uint8Array) return Buffer.from(out);
    if (out && Buffer.isBuffer(out.audioBuffer)) return out.audioBuffer;
    return Buffer.alloc(0);
  }

  const provider = String(env.TTS_PROVIDER || 'none').trim().toLowerCase();
  const rawTimeout = Number(env.SPEECH_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_SPEECH_TIMEOUT_MS;

  if (provider === 'openai') {
    const apiKey = String(env.OPENAI_API_KEY || '').trim();
    if (!apiKey) throw new Error('OPENAI_API_KEY chưa được cấu hình cho TTS');
    const url = String(env.OPENAI_TTS_URL || 'https://api.openai.com/v1/audio/speech').trim();
    const model = String(env.OPENAI_TTS_MODEL || 'tts-1').trim() || 'tts-1';
    const voice = String(env.OPENAI_TTS_VOICE || 'alloy').trim() || 'alloy';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
          input: text,
          voice,
          response_format: 'pcm'
        }),
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`OpenAI TTS HTTP ${res.status}`);
      }
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    } finally {
      clearTimeout(timer);
    }
  }

  if (provider === 'google') {
    const apiKey = String(
      env.GOOGLE_TTS_API_KEY || env.GOOGLE_SPEECH_API_KEY || ''
    ).trim();
    if (!apiKey) throw new Error('GOOGLE_TTS_API_KEY chưa được cấu hình cho TTS');
    const url = `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(
      apiKey
    )}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: { text },
          voice: { languageCode: info.locale },
          audioConfig: {
            audioEncoding: 'LINEAR16',
            sampleRateHertz: sampleRate
          }
        }),
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`Google TTS HTTP ${res.status}`);
      }
      const data = await res.json();
      const raw = Buffer.from(String((data && data.audioContent) || ''), 'base64');
      return stripWavHeaderIfPresent(raw);
    } finally {
      clearTimeout(timer);
    }
  }

  return Buffer.alloc(0);
}

async function callLibreTranslate({ text, srcInfo, tgtInfo, env, fetchImpl, timeoutMs }) {
  const apiUrl = String(env.TRANSLATE_API_URL || '').trim();
  if (!apiUrl) {
    throw new Error('TRANSLATE_API_URL chưa được cấu hình');
  }

  const payload = {
    q: text,
    source: srcInfo.libreCode,
    target: tgtInfo.libreCode,
    format: 'text'
  };
  const apiKey = String(env.TRANSLATE_API_KEY || '').trim();
  if (apiKey) {
    payload.api_key = apiKey;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`LibreTranslate HTTP ${response.status}`);
    }
    const data = await response.json();
    const translated =
      data && typeof data.translatedText === 'string' ? data.translatedText.trim() : '';
    if (!translated) {
      throw new Error('LibreTranslate trả về dữ liệu trống');
    }
    return translated;
  } finally {
    clearTimeout(timer);
  }
}

async function callGoogleTranslate({ text, srcInfo, tgtInfo, env, fetchImpl, timeoutMs }) {
  const apiKey = String(env.GOOGLE_TRANSLATE_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GOOGLE_TRANSLATE_API_KEY chưa được cấu hình');
  }

  const url = `https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(
    apiKey
  )}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        q: text,
        source: srcInfo.googleTranslateCode,
        target: tgtInfo.googleTranslateCode,
        format: 'text'
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`Google Translate HTTP ${response.status}`);
    }
    const data = await response.json();
    const translated =
      data &&
      data.data &&
      Array.isArray(data.data.translations) &&
      data.data.translations[0] &&
      typeof data.data.translations[0].translatedText === 'string'
        ? data.data.translations[0].translatedText.trim()
        : '';
    if (!translated) {
      throw new Error('Google Translate trả về dữ liệu trống');
    }
    return translated;
  } finally {
    clearTimeout(timer);
  }
}

async function translateText(
  { text, source, target },
  { env = process.env, fetchImpl = globalThis.fetch } = {}
) {
  const cleanText = String(text || '').trim();
  const srcInfo = languageInfo(source);
  const tgtInfo = languageInfo(target);

  if (!srcInfo || !tgtInfo) {
    const err = new Error('Ngôn ngữ không được hỗ trợ');
    err.code = 'unsupported_language';
    throw err;
  }

  if (srcInfo.code === tgtInfo.code) {
    return {
      translatedText: cleanText,
      source: srcInfo.code,
      target: tgtInfo.code,
      provider: 'identity',
      fallback: false,
      matched: true
    };
  }

  const cloud = getCloudTranslateStatus(env);
  const rawTimeout = Number(env.TRANSLATE_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_TRANSLATE_TIMEOUT_MS;

  let cloudFailed = false;

  if (cloud.provider !== 'none' && cloud.configured && typeof fetchImpl === 'function') {
    try {
      const translatedText =
        cloud.provider === 'libre'
          ? await callLibreTranslate({
              text: cleanText,
              srcInfo,
              tgtInfo,
              env,
              fetchImpl,
              timeoutMs
            })
          : await callGoogleTranslate({
              text: cleanText,
              srcInfo,
              tgtInfo,
              env,
              fetchImpl,
              timeoutMs
            });

      return {
        translatedText,
        source: srcInfo.code,
        target: tgtInfo.code,
        provider: cloud.provider,
        fallback: false,
        matched: true
      };
    } catch (_) {
      cloudFailed = true;
    }
  } else if (cloud.provider !== 'none' && !cloud.configured) {
    cloudFailed = true;
  }

  const dictHit = lookupDictionary(cleanText, srcInfo.code, tgtInfo.code);
  if (dictHit) {
    return {
      translatedText: dictHit,
      source: srcInfo.code,
      target: tgtInfo.code,
      provider: 'dictionary',
      fallback: cloudFailed,
      matched: true
    };
  }

  return {
    translatedText: cleanText,
    source: srcInfo.code,
    target: tgtInfo.code,
    provider: 'none',
    fallback: cloudFailed,
    matched: false
  };
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  setSecurityHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks = [];
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        aborted = true;
        const err = new Error('Payload quá lớn (tối đa 16KB)');
        err.statusCode = 413;
        err.code = 'payload_too_large';
        req.pause();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        const err = new Error('Body JSON không được để trống');
        err.statusCode = 400;
        err.code = 'empty_body';
        reject(err);
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON body phải là một object');
          err.statusCode = 400;
          err.code = 'invalid_json_object';
          reject(err);
          return;
        }
        resolve(parsed);
      } catch (_) {
        const err = new Error('JSON không hợp lệ');
        err.statusCode = 400;
        err.code = 'invalid_json';
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (aborted) return;
      err.statusCode = 400;
      err.code = 'stream_error';
      reject(err);
    });
  });
}

// --- RFC 6455 WebSocket Helpers (Zero-dependency) ---

function computeWsAccept(secWebSocketKey) {
  return crypto
    .createHash('sha1')
    .update(`${secWebSocketKey}${WS_GUID}`, 'utf8')
    .digest('base64');
}

function encodeWsFrame(opcode, payloadBuffer) {
  const payload = Buffer.isBuffer(payloadBuffer)
    ? payloadBuffer
    : Buffer.from(payloadBuffer || '');
  const len = payload.length;

  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

function writeUpgradeError(socket, statusCode, statusText, payload, extraHeaders = {}) {
  try {
    const body = JSON.stringify(payload);
    const lines = [
      `HTTP/1.1 ${statusCode} ${statusText}`,
      'Content-Type: application/json; charset=utf-8',
      'Cache-Control: no-store',
      'Connection: close',
      `Content-Length: ${Buffer.byteLength(body, 'utf8')}`
    ];
    for (const [k, v] of Object.entries(extraHeaders)) {
      lines.push(`${k}: ${v}`);
    }
    lines.push('', body);
    socket.end(lines.join('\r\n'));
  } catch (_) {
    socket.destroy();
  }
}

function createWsConnection(socket, { maxFrameBytes, onMessage, onPing, onClose }) {
  let recvBuffer = Buffer.alloc(0);
  let fragOpcode = null;
  let fragChunks = [];
  let fragBytes = 0;
  let closed = false;

  function safeWrite(frame) {
    if (closed || socket.destroyed || !socket.writable) return false;
    try {
      socket.write(frame);
      return true;
    } catch (_) {
      return false;
    }
  }

  function sendJsonMessage(obj) {
    const data = Buffer.from(JSON.stringify(obj), 'utf8');
    return safeWrite(encodeWsFrame(WS_OPCODES.TEXT, data));
  }

  function sendBinaryMessage(buf) {
    return safeWrite(encodeWsFrame(WS_OPCODES.BINARY, buf));
  }

  function sendPong(buf = Buffer.alloc(0)) {
    const pongPayload = buf.length > 125 ? buf.subarray(0, 125) : buf;
    return safeWrite(encodeWsFrame(WS_OPCODES.PONG, pongPayload));
  }

  function closeConnection(code = 1000, reason = '') {
    if (closed) return;
    closed = true;
    try {
      const reasonBuf = Buffer.from(String(reason || '').slice(0, 120), 'utf8');
      const payload = Buffer.alloc(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      if (!socket.destroyed && socket.writable) {
        socket.end(encodeWsFrame(WS_OPCODES.CLOSE, payload));
      } else {
        socket.destroy();
      }
    } catch (_) {
      socket.destroy();
    }
    if (typeof onClose === 'function') onClose();
  }

  function feedData(chunk) {
    if (closed || !chunk || chunk.length === 0) return;
    recvBuffer = recvBuffer.length === 0 ? chunk : Buffer.concat([recvBuffer, chunk]);

    while (!closed && recvBuffer.length >= 2) {
      const b0 = recvBuffer[0];
      const b1 = recvBuffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0) {
        sendJsonMessage({
          type: 'error',
          code: 'protocol_error',
          message: 'RSV bits không hợp lệ'
        });
        closeConnection(1002, 'Invalid RSV bits');
        return;
      }

      // RFC 6455 mục 5.1: Frame từ client bắt buộc phải mask
      if (!masked) {
        sendJsonMessage({
          type: 'error',
          code: 'protocol_error',
          message: 'Client frame bắt buộc phải được mask theo RFC 6455'
        });
        closeConnection(1002, 'Client frame must be masked');
        return;
      }

      const isControl = (opcode & 0x08) !== 0;
      if (isControl && (!fin || payloadLen > 125)) {
        sendJsonMessage({
          type: 'error',
          code: 'protocol_error',
          message: 'Control frame không hợp lệ'
        });
        closeConnection(1002, 'Invalid control frame');
        return;
      }

      if (payloadLen === 126) {
        if (recvBuffer.length < 4) return;
        payloadLen = recvBuffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (recvBuffer.length < 10) return;
        const bigLen = recvBuffer.readBigUInt64BE(2);
        if (bigLen > BigInt(maxFrameBytes)) {
          sendJsonMessage({
            type: 'error',
            code: 'frame_too_large',
            message: `Kích thước frame vượt quá giới hạn ${maxFrameBytes} bytes`
          });
          closeConnection(1009, 'Frame too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > maxFrameBytes) {
        sendJsonMessage({
          type: 'error',
          code: 'frame_too_large',
          message: `Kích thước frame vượt quá giới hạn ${maxFrameBytes} bytes`
        });
        closeConnection(1009, 'Frame too large');
        return;
      }

      const totalNeeded = offset + 4 + payloadLen;
      if (recvBuffer.length < totalNeeded) {
        return;
      }

      const maskKey = recvBuffer.subarray(offset, offset + 4);
      const maskedPayload = recvBuffer.subarray(offset + 4, totalNeeded);
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = maskedPayload[i] ^ maskKey[i & 3];
      }

      recvBuffer = recvBuffer.subarray(totalNeeded);

      if (opcode === WS_OPCODES.CLOSE) {
        let closeCode = 1000;
        if (payload.length >= 2) {
          const parsedCode = payload.readUInt16BE(0);
          if (parsedCode >= 1000 && parsedCode <= 4999) {
            closeCode = parsedCode;
          }
        }
        closeConnection(closeCode, '');
        return;
      }

      if (opcode === WS_OPCODES.PING) {
        sendPong(payload);
        if (typeof onPing === 'function') onPing(payload);
        continue;
      }

      if (opcode === WS_OPCODES.PONG) {
        continue;
      }

      if (opcode === WS_OPCODES.TEXT || opcode === WS_OPCODES.BINARY) {
        if (fragOpcode !== null) {
          sendJsonMessage({
            type: 'error',
            code: 'protocol_error',
            message: 'Chuỗi fragment chưa hoàn tất'
          });
          closeConnection(1002, 'Incomplete fragmentation');
          return;
        }
        if (fin) {
          onMessage(opcode, payload);
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
          fragBytes = payload.length;
        }
        continue;
      }

      if (opcode === WS_OPCODES.CONTINUATION) {
        if (fragOpcode === null) {
          sendJsonMessage({
            type: 'error',
            code: 'protocol_error',
            message: 'Continuation frame không có frame mở đầu'
          });
          closeConnection(1002, 'Unexpected continuation');
          return;
        }
        fragBytes += payload.length;
        if (fragBytes > maxFrameBytes) {
          sendJsonMessage({
            type: 'error',
            code: 'frame_too_large',
            message: `Tổng fragment vượt giới hạn ${maxFrameBytes} bytes`
          });
          closeConnection(1009, 'Fragmented message too large');
          return;
        }
        fragChunks.push(payload);
        if (fin) {
          const fullPayload = Buffer.concat(fragChunks, fragBytes);
          const completedOpcode = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          fragBytes = 0;
          onMessage(completedOpcode, fullPayload);
        }
        continue;
      }

      sendJsonMessage({
        type: 'error',
        code: 'unsupported_opcode',
        message: `Opcode không được hỗ trợ: ${opcode}`
      });
      closeConnection(1003, 'Unsupported opcode');
      return;
    }
  }

  socket.on('data', feedData);
  socket.on('end', () => {
    closed = true;
    if (!socket.destroyed) {
      socket.destroy();
    }
    if (typeof onClose === 'function') onClose();
  });
  socket.on('error', () => {
    closed = true;
    if (!socket.destroyed) {
      socket.destroy();
    }
    if (typeof onClose === 'function') onClose();
  });
  socket.on('close', () => {
    closed = true;
    if (typeof onClose === 'function') onClose();
  });

  return {
    sendJson: sendJsonMessage,
    sendBinary: sendBinaryMessage,
    sendPong,
    close: closeConnection,
    destroy: () => {
      closed = true;
      if (!socket.destroyed) socket.destroy();
    },
    feedData,
    isClosed: () => closed
  };
}

function resolveClock(clock, now) {
  if (typeof clock === 'function') return clock;
  if (clock && typeof clock.now === 'function') return () => clock.now();
  if (typeof now === 'function') return now;
  return () => Date.now();
}

function createServer({
  env = process.env,
  fetchImpl = globalThis.fetch,
  asr,
  tts,
  llm,
  nnShadow,
  deviceTokens,
  clock,
  now,
  webIndexPath = WEB_INDEX_PATH,
  tradeService
} = {}) {
  const getNow = resolveClock(clock, now);
  const isProduction = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const configuredApiKey = String(env.API_KEY || '').trim();
  const deviceAuth = parseDeviceAuthConfig(env, deviceTokens);

  const rawHttpLimit = Number(env.RATE_LIMIT_PER_MINUTE);
  const httpRateCapacity =
    Number.isFinite(rawHttpLimit) && rawHttpLimit >= 1
      ? Math.floor(rawHttpLimit)
      : DEFAULT_HTTP_RATE_LIMIT;

  const rawJournalLimit = Number(env.JOURNAL_RATE_LIMIT_PER_MINUTE);
  const journalRateCapacity =
    Number.isFinite(rawJournalLimit) && rawJournalLimit >= 1
      ? Math.floor(rawJournalLimit)
      : Math.min(DEFAULT_JOURNAL_RATE_LIMIT, httpRateCapacity);

  const rawWsLimit = Number(env.WS_RATE_LIMIT_PER_MINUTE);
  const wsRateCapacity =
    Number.isFinite(rawWsLimit) && rawWsLimit >= 1
      ? Math.floor(rawWsLimit)
      : DEFAULT_WS_RATE_LIMIT;

  const httpLimiter = createTokenBucketLimiter({
    capacity: httpRateCapacity,
    windowMs: RATE_WINDOW_MS,
    getNow
  });
  const journalLimiter = createTokenBucketLimiter({
    capacity: journalRateCapacity,
    windowMs: RATE_WINDOW_MS,
    getNow
  });
  const wsLimiter = createTokenBucketLimiter({
    capacity: wsRateCapacity,
    windowMs: RATE_WINDOW_MS,
    getNow
  });

  const trade =
    tradeService ||
    createTradeService({
      env,
      fetchImpl,
      llm,
      nnShadow,
      now: getNow
    });

  const rawMaxFrame = Number(env.WS_MAX_FRAME_BYTES);
  const maxFrameBytes =
    Number.isFinite(rawMaxFrame) && rawMaxFrame >= 1024
      ? Math.floor(rawMaxFrame)
      : DEFAULT_WS_MAX_FRAME_BYTES;

  const rawMaxAudioSec = Number(env.WS_MAX_AUDIO_SECONDS);
  const maxAudioSeconds =
    Number.isFinite(rawMaxAudioSec) && rawMaxAudioSec > 0
      ? rawMaxAudioSec
      : DEFAULT_WS_MAX_AUDIO_SECONDS;

  function verifyHttpApiKey(req, res) {
    if (!configuredApiKey) return true;
    const provided = String(req.headers['x-api-key'] || '').trim();
    if (!provided || !constantTimeEqual(provided, configuredApiKey)) {
      sendJson(res, 401, {
        error: 'unauthorized',
        code: 'unauthorized',
        message: 'X-API-Key không hợp lệ hoặc bị thiếu'
      });
      return false;
    }
    return true;
  }

  function verifyJsonContentType(req, res) {
    if (!isJsonContentType(req.headers['content-type'])) {
      sendJson(res, 415, {
        error: 'unsupported_media_type',
        code: 'unsupported_media_type',
        message: 'Content-Type bắt buộc phải là application/json'
      });
      return false;
    }
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();
    const clientIp = getClientIp(req, env);

    // Kiểm tra rate-limit theo IP
    const limiter = pathname === '/journal' ? journalLimiter : httpLimiter;
    const rl = limiter.consume(clientIp, 1);
    if (!rl.allowed) {
      return sendJson(
        res,
        429,
        {
          error: 'rate_limited',
          code: 'rate_limited',
          message: 'Quá giới hạn yêu cầu, vui lòng thử lại sau',
          retryAfter: rl.retryAfterSec
        },
        { 'Retry-After': String(rl.retryAfterSec) }
      );
    }

    if (pathname === '/healthz') {
      if (method !== 'GET') {
        return sendJson(
          res,
          405,
          {
            error: 'method_not_allowed',
            code: 'method_not_allowed',
            message: 'Phương thức không được hỗ trợ'
          },
          { Allow: 'GET' }
        );
      }
      const cloud = getCloudTranslateStatus(env);
      const speech = getSpeechStatus(env, { asr, tts });
      const tradeStatus = trade.getStatus();
      return sendJson(res, 200, {
        ok: true,
        service: SERVICE_NAME,
        version: APP_VERSION,
        wsPath: WS_PATH,
        languages: LANGUAGE_CODES,
        uptimeSeconds: Math.floor(process.uptime()),
        deviceAuthConfigured: deviceAuth.configured,
        httpAuthConfigured: Boolean(configuredApiKey),
        asrConfigured: speech.asrConfigured,
        ttsConfigured: speech.ttsConfigured,
        llmConfigured: tradeStatus.llmConfigured,
        nnShadowConfigured: tradeStatus.nnShadowConfigured,
        cloudConfigured: cloud.configured
      });
    }

    if (pathname === '/languages') {
      if (method !== 'GET') {
        return sendJson(
          res,
          405,
          {
            error: 'method_not_allowed',
            code: 'method_not_allowed',
            message: 'Phương thức không được hỗ trợ'
          },
          { Allow: 'GET' }
        );
      }
      return sendJson(res, 200, {
        ok: true,
        count: LANGUAGES.length,
        codes: LANGUAGE_CODES,
        languages: LANGUAGES
      });
    }

    if (pathname === '/') {
      if (method !== 'GET') {
        return sendJson(
          res,
          405,
          {
            error: 'method_not_allowed',
            code: 'method_not_allowed',
            message: 'Phương thức không được hỗ trợ'
          },
          { Allow: 'GET' }
        );
      }
      try {
        const html = fs.readFileSync(webIndexPath, 'utf8');
        setSecurityHeaders(res);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      } catch (_) {
        return sendJson(res, 404, {
          error: 'not_found',
          code: 'not_found',
          message: 'Không tìm thấy giao diện web'
        });
      }
    }

    if (pathname === WS_PATH) {
      if (isProduction && !deviceAuth.configured) {
        return sendJson(res, 503, {
          error: 'auth_not_configured',
          code: 'auth_not_configured',
          message: 'Chưa cấu hình xác thực token thiết bị trong môi trường production'
        });
      }
      return sendJson(
        res,
        426,
        {
          error: 'upgrade_required',
          code: 'upgrade_required',
          message: 'Hãy kết nối bằng giao thức WebSocket tại /ws/audio'
        },
        { Upgrade: 'websocket' }
      );
    }

    if (pathname === '/translate') {
      if (method !== 'POST') {
        return sendJson(
          res,
          405,
          {
            error: 'method_not_allowed',
            code: 'method_not_allowed',
            message: 'Phương thức không được hỗ trợ, hãy dùng POST'
          },
          { Allow: 'POST' }
        );
      }

      if (!verifyHttpApiKey(req, res)) return;
      if (!verifyJsonContentType(req, res)) return;

      let body;
      try {
        body = await readJsonBody(req, MAX_BODY_BYTES);
      } catch (err) {
        const code = err && err.statusCode === 413 ? 413 : 400;
        const extra = code === 413 ? { Connection: 'close' } : {};
        return sendJson(
          res,
          code,
          {
            error: (err && err.code) || 'bad_request',
            code: (err && err.code) || 'bad_request',
            message: (err && err.message) || 'Dữ liệu không hợp lệ'
          },
          extra
        );
      }

      const rawText = body.text;
      if (typeof rawText !== 'string' || !rawText.trim()) {
        return sendJson(res, 400, {
          error: 'invalid_text',
          code: 'invalid_text',
          message: 'Trường text không được để trống'
        });
      }
      if (rawText.trim().length > MAX_TEXT_LENGTH) {
        return sendJson(res, 400, {
          error: 'text_too_long',
          code: 'text_too_long',
          message: `Trường text vượt quá giới hạn ${MAX_TEXT_LENGTH} ký tự`
        });
      }

      const source = normalizeLanguage(body.source);
      const target = normalizeLanguage(body.target);
      if (!source || !target) {
        return sendJson(res, 400, {
          error: 'unsupported_language',
          code: 'unsupported_language',
          message: `Ngôn ngữ source/target phải thuộc {${LANGUAGE_CODES.join(', ')}} (chấp nhận alias chuẩn)`
        });
      }

      const result = await translateText(
        { text: rawText, source, target },
        { env, fetchImpl }
      );
      return sendJson(res, 200, result);
    }

    if (pathname === '/journal') {
      if (method === 'GET') {
        let limit = 50;
        if (url.searchParams.has('limit')) {
          const parsedLimit = Number(url.searchParams.get('limit'));
          if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
            return sendJson(res, 400, {
              error: 'invalid_limit',
              code: 'invalid_limit',
              message: 'Tham số limit phải là số dương hợp lệ'
            });
          }
          limit = Math.floor(parsedLimit);
        }
        const result = trade.listJournal(limit);
        return sendJson(res, 200, {
          ok: true,
          total: result.total,
          count: result.count,
          entries: result.entries
        });
      }

      if (method !== 'POST') {
        return sendJson(
          res,
          405,
          {
            error: 'method_not_allowed',
            code: 'method_not_allowed',
            message: 'Phương thức không được hỗ trợ, hãy dùng GET hoặc POST'
          },
          { Allow: 'GET, POST' }
        );
      }

      if (!verifyHttpApiKey(req, res)) return;
      if (!verifyJsonContentType(req, res)) return;

      let body;
      try {
        body = await readJsonBody(req, MAX_BODY_BYTES);
      } catch (err) {
        const code = err && err.statusCode === 413 ? 413 : 400;
        const extra = code === 413 ? { Connection: 'close' } : {};
        return sendJson(
          res,
          code,
          {
            error: (err && err.code) || 'bad_request',
            code: (err && err.code) || 'bad_request',
            message: (err && err.message) || 'Dữ liệu không hợp lệ'
          },
          extra
        );
      }

      const rawText = body.text;
      if (typeof rawText !== 'string' || !rawText.trim()) {
        return sendJson(res, 400, {
          error: 'invalid_text',
          code: 'invalid_text',
          message: 'Trường text của journal không được để trống'
        });
      }
      if (rawText.trim().length > MAX_TEXT_LENGTH) {
        return sendJson(res, 400, {
          error: 'text_too_long',
          code: 'text_too_long',
          message: `Trường text vượt quá giới hạn ${MAX_TEXT_LENGTH} ký tự`
        });
      }

      let deviceId = 'http-client';
      if (body.deviceId !== undefined && body.deviceId !== null) {
        if (typeof body.deviceId !== 'string' || body.deviceId.trim().length > 128) {
          return sendJson(res, 400, {
            error: 'invalid_device_id',
            code: 'invalid_device_id',
            message: 'deviceId không hợp lệ'
          });
        }
        if (body.deviceId.trim()) {
          deviceId = body.deviceId.trim();
        }
      }

      const journalOut = await trade.recordJournal({ text: rawText, deviceId });
      return sendJson(res, 200, {
        ok: true,
        entry: journalOut.record,
        shadow: journalOut.shadow,
        llm: journalOut.llm,
        executed: false
      });
    }

    return sendJson(res, 404, {
      error: 'not_found',
      code: 'not_found',
      message: 'Không tìm thấy đường dẫn'
    });
  });

  // Quản lý kết nối WebSocket tại /ws/audio
  const activeWsConnections = new Set();

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});

    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch (_) {
      writeUpgradeError(socket, 400, 'Bad Request', {
        error: 'bad_request',
        code: 'bad_request',
        message: 'URL không hợp lệ'
      });
      return;
    }

    if (pathname !== WS_PATH) {
      writeUpgradeError(socket, 404, 'Not Found', {
        error: 'not_found',
        code: 'not_found',
        message: 'Không tìm thấy kênh WebSocket'
      });
      return;
    }

    // P0 Fail-closed Auth: NODE_ENV=production mà chưa cấu hình token thiết bị -> 503
    if (isProduction && !deviceAuth.configured) {
      writeUpgradeError(socket, 503, 'Service Unavailable', {
        error: 'auth_not_configured',
        code: 'auth_not_configured',
        message: 'Chưa cấu hình token xác thực thiết bị trong production'
      });
      return;
    }

    if (deviceAuth.configured) {
      const ok = deviceAuth.verify(req.headers['device-id'], req.headers.authorization);
      if (!ok) {
        writeUpgradeError(
          socket,
          401,
          'Unauthorized',
          {
            error: 'unauthorized',
            code: 'unauthorized',
            message: 'Token thiết bị hoặc Device-Id không hợp lệ'
          },
          { 'WWW-Authenticate': 'Bearer' }
        );
        return;
      }
    }

    const clientIp = getClientIp(req, env);
    const upgradeHeader = String(req.headers.upgrade || '').trim().toLowerCase();
    const secKey = String(req.headers['sec-websocket-key'] || '').trim();
    const secVersion = String(req.headers['sec-websocket-version'] || '13').trim();

    if (upgradeHeader !== 'websocket' || !secKey || secVersion !== '13') {
      writeUpgradeError(socket, 400, 'Bad Request', {
        error: 'invalid_websocket_handshake',
        code: 'invalid_websocket_handshake',
        message: 'Header nâng cấp WebSocket RFC 6455 không hợp lệ'
      });
      return;
    }

    const acceptKey = computeWsAccept(secKey);
    socket.setNoDelay(true);
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        '',
        ''
      ].join('\r\n')
    );

    const session = {
      id: crypto.randomUUID(),
      deviceId: String(req.headers['device-id'] || '').trim() || 'esp32-dev',
      clientId: String(req.headers['client-id'] || '').trim() || null,
      protocolVersion: Number(req.headers['protocol-version']) || 2,
      source: LANGUAGE_CODES[0], // mặc định 'vi' từ registry
      target: LANGUAGE_CODES[1], // mặc định 'ko' từ registry
      audioParams: {
        format: 'pcm16',
        sample_rate: 16000,
        channels: 1,
        frame_duration: 20
      },
      listening: false,
      audioChunks: [],
      audioBytes: 0,
      audioOverflowed: false
    };

    let messageQueue = Promise.resolve();

    const ws = createWsConnection(socket, {
      maxFrameBytes,
      onClose: () => {
        activeWsConnections.delete(ws);
      },
      onMessage: (opcode, payload) => {
        messageQueue = messageQueue
          .then(() => handleWsFrame(opcode, payload))
          .catch((err) => {
            ws.sendJson({
              type: 'error',
              session_id: session.id,
              code: 'internal_error',
              message: (err && err.message) || 'Lỗi xử lý nội bộ trên gateway'
            });
          });
      }
    });

    activeWsConnections.add(ws);

    function maxAllowedAudioBytes() {
      return Math.floor(
        maxAudioSeconds * session.audioParams.sample_rate * session.audioParams.channels * 2
      );
    }

    async function emitJournalOverWs(text, auto = false) {
      const result = await trade.recordJournal({
        text,
        deviceId: session.deviceId
      });
      const journalMsg = {
        type: 'journal',
        session_id: session.id,
        entry: result.entry
      };
      if (auto) journalMsg.auto = true;
      ws.sendJson(journalMsg);

      ws.sendJson({
        type: 'shadow',
        session_id: session.id,
        entryId: result.entry.id,
        score: result.shadow.score,
        verdict: result.shadow.verdict,
        reasons: result.shadow.reasons,
        shadow: true,
        executed: false
      });
    }

    async function handleListenStop() {
      session.listening = false;
      if (session.audioOverflowed) {
        session.audioChunks = [];
        session.audioBytes = 0;
        session.audioOverflowed = false;
        return;
      }

      const pcmBuffer = Buffer.concat(session.audioChunks, session.audioBytes);
      session.audioChunks = [];
      session.audioBytes = 0;

      if (pcmBuffer.length === 0) {
        ws.sendJson({
          type: 'error',
          session_id: session.id,
          code: 'empty_audio',
          message: 'Không nhận được dữ liệu âm thanh PCM16 trước khi dừng'
        });
        return;
      }

      const speech = getSpeechStatus(env, { asr, tts });
      if (!speech.asrConfigured) {
        ws.sendJson({
          type: 'error',
          session_id: session.id,
          code: 'asr_not_configured',
          message: 'ASR chưa được cấu hình trên gateway'
        });
        return;
      }

      let sttText = '';
      try {
        sttText = await runAsrAdapter(
          {
            pcmBuffer,
            sampleRate: session.audioParams.sample_rate,
            channels: session.audioParams.channels,
            lang: session.source
          },
          { env, fetchImpl, asr }
        );
      } catch (err) {
        ws.sendJson({
          type: 'error',
          session_id: session.id,
          code: (err && err.code) || 'asr_failed',
          message: (err && err.message) || 'Lỗi nhận dạng giọng nói (ASR)'
        });
        return;
      }

      const srcInfo = languageInfo(session.source);
      ws.sendJson({
        type: 'stt',
        session_id: session.id,
        text: sttText,
        source: session.source,
        locale: srcInfo ? srcInfo.locale : undefined
      });

      if (!sttText) {
        ws.sendJson({
          type: 'tts',
          session_id: session.id,
          state: 'skipped',
          reason: 'empty_transcript'
        });
        return;
      }

      const translation = await translateText(
        {
          text: sttText,
          source: session.source,
          target: session.target
        },
        { env, fetchImpl }
      );

      ws.sendJson({
        type: 'translation',
        session_id: session.id,
        text: translation.translatedText,
        translatedText: translation.translatedText,
        source: translation.source,
        target: translation.target,
        provider: translation.provider,
        matched: translation.matched,
        fallback: translation.fallback
      });

      // P0 bắt buộc: matched:false hoặc provider:'none' -> KHÔNG gọi TTS, gửi tts skipped reason unmatched
      if (!translation.matched || translation.provider === 'none') {
        ws.sendJson({
          type: 'tts',
          session_id: session.id,
          state: 'skipped',
          reason: 'unmatched'
        });
      } else if (!speech.ttsConfigured) {
        ws.sendJson({
          type: 'tts',
          session_id: session.id,
          state: 'skipped',
          reason: 'tts_not_configured'
        });
      } else {
        try {
          const ttsPcm = await runTtsAdapter(
            {
              text: translation.translatedText,
              lang: session.target,
              sampleRate: session.audioParams.sample_rate,
              channels: session.audioParams.channels
            },
            { env, fetchImpl, tts }
          );

          if (!ttsPcm || ttsPcm.length === 0) {
            ws.sendJson({
              type: 'tts',
              session_id: session.id,
              state: 'skipped',
              reason: 'empty_tts_audio'
            });
          } else {
            const tgtInfo = languageInfo(session.target);
            ws.sendJson({
              type: 'tts',
              session_id: session.id,
              state: 'start',
              target: session.target,
              locale: tgtInfo ? tgtInfo.locale : undefined,
              audio_params: session.audioParams
            });

            for (let offset = 0; offset < ttsPcm.length; offset += WS_TTS_CHUNK_BYTES) {
              const chunk = ttsPcm.subarray(
                offset,
                Math.min(offset + WS_TTS_CHUNK_BYTES, ttsPcm.length)
              );
              ws.sendBinary(chunk);
            }

            ws.sendJson({
              type: 'tts',
              session_id: session.id,
              state: 'stop'
            });
          }
        } catch (err) {
          ws.sendJson({
            type: 'error',
            session_id: session.id,
            code: 'tts_failed',
            message: (err && err.message) || 'Lỗi tổng hợp giọng nói (TTS)'
          });
          ws.sendJson({
            type: 'tts',
            session_id: session.id,
            state: 'skipped',
            reason: 'tts_failed'
          });
        }
      }

      // Tự tạo journal shadow nếu transcript hoặc bản dịch chứa từ khoá giao dịch (Việt/Anh/Trung/Nga)
      if (trade.hasTradeIntent(sttText)) {
        await emitJournalOverWs(sttText, true);
      } else if (
        translation.translatedText &&
        translation.translatedText !== sttText &&
        trade.hasTradeIntent(translation.translatedText)
      ) {
        await emitJournalOverWs(translation.translatedText, true);
      }
    }

    async function handleWsFrame(opcode, payload) {
      if (ws.isClosed()) return;

      if (opcode === WS_OPCODES.BINARY) {
        if (!session.listening) {
          // Binary ngoài trạng thái listening bị tính vào rate-limit chống spam
          const rl = wsLimiter.consume(clientIp, 1);
          if (!rl.allowed) {
            ws.sendJson({
              type: 'error',
              session_id: session.id,
              code: 'rate_limited',
              message: 'Vượt giới hạn tốc độ gửi gói tin WebSocket',
              retryAfter: rl.retryAfterSec
            });
          }
          return;
        }

        if (session.audioOverflowed) return;

        const nextBytes = session.audioBytes + payload.length;
        if (nextBytes > maxAllowedAudioBytes()) {
          session.audioOverflowed = true;
          session.listening = false;
          session.audioChunks = [];
          session.audioBytes = 0;
          ws.sendJson({
            type: 'error',
            session_id: session.id,
            code: 'audio_too_long',
            message: `Tổng thời lượng âm thanh vượt quá ${maxAudioSeconds} giây`
          });
          return;
        }

        session.audioChunks.push(payload);
        session.audioBytes = nextBytes;
        return;
      }

      // Text JSON control message -> kiểm tra token-bucket WS_RATE_LIMIT_PER_MINUTE
      const rl = wsLimiter.consume(clientIp, 1);
      if (!rl.allowed) {
        ws.sendJson({
          type: 'error',
          session_id: session.id,
          code: 'rate_limited',
          message: 'Vượt giới hạn tốc độ tin nhắn WebSocket',
          retryAfter: rl.retryAfterSec
        });
        return;
      }

      let msg;
      try {
        msg = JSON.parse(payload.toString('utf8'));
      } catch (_) {
        ws.sendJson({
          type: 'error',
          session_id: session.id,
          code: 'invalid_json',
          message: 'Khung văn bản WebSocket phải là JSON hợp lệ'
        });
        return;
      }

      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
        ws.sendJson({
          type: 'error',
          session_id: session.id,
          code: 'invalid_message',
          message: 'Tin nhắn JSON thiếu trường type hợp lệ'
        });
        return;
      }

      const type = msg.type.trim().toLowerCase();

      if (type === 'hello') {
        if (msg.source !== undefined || msg.target !== undefined) {
          const normSrc = normalizeLanguage(msg.source ?? session.source);
          const normTgt = normalizeLanguage(msg.target ?? session.target);
          if (!normSrc || !normTgt) {
            ws.sendJson({
              type: 'error',
              session_id: session.id,
              code: 'unsupported_language',
              message: `Ngôn ngữ source/target phải thuộc {${LANGUAGE_CODES.join(', ')}}`
            });
            return;
          }
          session.source = normSrc;
          session.target = normTgt;
        }

        if (msg.audio_params && typeof msg.audio_params === 'object') {
          const ap = msg.audio_params;
          const fmt = String(ap.format || 'pcm16').trim().toLowerCase();
          if (fmt !== 'pcm16') {
            ws.sendJson({
              type: 'error',
              session_id: session.id,
              code: 'unsupported_audio_format',
              message: 'Gateway v2 chỉ nhận định dạng âm thanh pcm16'
            });
            return;
          }
          const sr = Number(ap.sample_rate) || 16000;
          const ch = Number(ap.channels) || 1;
          const fd = Number(ap.frame_duration) || 20;
          if (sr < 8000 || sr > 48000 || (ch !== 1 && ch !== 2)) {
            ws.sendJson({
              type: 'error',
              session_id: session.id,
              code: 'invalid_audio_params',
              message: 'Thông số sample_rate (8000-48000) hoặc channels (1-2) không hợp lệ'
            });
            return;
          }
          session.audioParams = {
            format: 'pcm16',
            sample_rate: sr,
            channels: ch,
            frame_duration: fd
          };
        }

        ws.sendJson({
          type: 'hello',
          version: 2,
          transport: 'websocket',
          session_id: session.id,
          source: session.source,
          target: session.target,
          audio_params: session.audioParams
        });
        return;
      }

      if (type === 'ping') {
        ws.sendJson({
          type: 'pong',
          session_id: session.id,
          ts: msg.ts !== undefined ? msg.ts : getNow()
        });
        return;
      }

      if (type === 'abort') {
        session.listening = false;
        session.audioChunks = [];
        session.audioBytes = 0;
        session.audioOverflowed = false;
        ws.sendJson({
          type: 'tts',
          session_id: session.id,
          state: 'stop'
        });
        return;
      }

      if (type === 'listen') {
        const state = String(msg.state || '').trim().toLowerCase();
        if (state === 'start') {
          if (msg.source !== undefined || msg.target !== undefined) {
            const normSrc = normalizeLanguage(msg.source ?? session.source);
            const normTgt = normalizeLanguage(msg.target ?? session.target);
            if (!normSrc || !normTgt) {
              ws.sendJson({
                type: 'error',
                session_id: session.id,
                code: 'unsupported_language',
                message: `Ngôn ngữ source/target phải thuộc {${LANGUAGE_CODES.join(', ')}}`
              });
              return;
            }
            session.source = normSrc;
            session.target = normTgt;
          }
          session.listening = true;
          session.audioChunks = [];
          session.audioBytes = 0;
          session.audioOverflowed = false;
          return;
        }

        if (state === 'stop') {
          await handleListenStop();
          return;
        }

        ws.sendJson({
          type: 'error',
          session_id: session.id,
          code: 'invalid_listen_state',
          message: 'Trạng thái listen phải là start hoặc stop'
        });
        return;
      }

      if (type === 'journal') {
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        if (!text || text.length > MAX_TEXT_LENGTH) {
          ws.sendJson({
            type: 'error',
            session_id: session.id,
            code: 'invalid_journal_text',
            message: `Trường text của journal phải từ 1 đến ${MAX_TEXT_LENGTH} ký tự`
          });
          return;
        }
        await emitJournalOverWs(text, false);
        return;
      }

      ws.sendJson({
        type: 'error',
        session_id: session.id,
        code: 'unknown_message_type',
        message: `Không hỗ trợ loại tin nhắn: ${msg.type}`
      });
    }

    if (head && head.length > 0) {
      ws.feedData(head);
    }
  });

  const origClose = server.close.bind(server);
  server.close = function closeGatewayServer(callback) {
    for (const ws of activeWsConnections) {
      ws.destroy();
    }
    activeWsConnections.clear();
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    return origClose(callback);
  };

  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const server = createServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`${SERVICE_NAME} v${APP_VERSION} listening on http://0.0.0.0:${port}`);
  });
}

module.exports = {
  WS_OPCODES,
  WS_PATH,
  WS_TTS_CHUNK_BYTES,
  LANGUAGES,
  LANGUAGE_CODES,
  PHRASEBOOK,
  createServer,
  translateText,
  dictionary,
  normalizeLang,
  normalizeLanguage,
  languageInfo,
  lookupDictionary,
  pcm16ToWav,
  constantTimeEqual,
  createTokenBucketLimiter,
  encodeWsFrame,
  computeWsAccept
};
