'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const SERVICE_NAME = 'mrbit-iot-gateway';
const DEFAULT_PORT = 8080;
const DEFAULT_TIMEOUT_MS = 8000;
const MAX_BODY_BYTES = 16 * 1024; // ~16KB
const MAX_TEXT_LENGTH = 2000;

let APP_VERSION = '1.0.0';
try {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')
  );
  if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
    APP_VERSION = pkg.version.trim();
  }
} catch (_) {
  // Fallback to default version if package.json is unreadable
}

const WEB_INDEX_PATH = path.join(__dirname, '..', 'web', 'index.html');

// Từ điển song ngữ Việt <-> Hàn tối thiểu 40 cụm thông dụng
const PHRASE_PAIRS = [
  // Chào hỏi & giao tiếp cơ bản
  ['xin chào', '안녕하세요'],
  ['chào buổi sáng', '좋은 아침입니다'],
  ['chào buổi tối', '안녕하세요'],
  ['tạm biệt', '안녕히 가세요'],
  ['hẹn gặp lại', '또 만나요'],
  ['cảm ơn', '감사합니다'],
  ['cảm ơn rất nhiều', '정말 감사합니다'],
  ['không có gì', '천만에요'],
  ['xin lỗi', '죄송합니다'],
  ['không sao đâu', '괜찮습니다'],
  ['vâng', '네'],
  ['không', '아니요'],
  ['làm ơn', '부탁합니다'],
  ['tôi không hiểu', '이해하지 못했습니다'],
  ['bạn nói lại được không', '다시 말씀해 주시겠어요'],
  ['nói chậm lại một chút', '조금 천천히 말해 주세요'],
  ['bạn tên là gì', '이름이 무엇입니까'],
  ['tôi tên là', '제 이름은'],
  ['rất vui được gặp bạn', '만나서 반갑습니다'],
  ['bạn khỏe không', '잘 지내세요'],
  ['tôi khỏe', '잘 지냅니다'],

  // Số đếm cơ bản (1-10)
  ['một', '하나'],
  ['hai', '둘'],
  ['ba', '셋'],
  ['bốn', '넷'],
  ['năm', '다섯'],
  ['sáu', '여섯'],
  ['bảy', '일곱'],
  ['tám', '여덟'],
  ['chín', '아홉'],
  ['mười', '열'],

  // Hỏi đường, địa điểm, mua sắm
  ['nhà vệ sinh ở đâu', '화장실이 어디에 있습니까'],
  ['cái này bao nhiêu tiền', '이것은 얼마입니까'],
  ['đắt quá', '너무 비쌉니다'],
  ['giảm giá được không', '깎아 주실 수 있나요'],
  ['tôi muốn cái này', '이것을 주세요'],
  ['tính tiền giúp tôi', '계산해 주세요'],
  ['ga tàu ở đâu', '기차역이 어디입니까'],
  ['sân bay ở đâu', '공항이 어디입니까'],
  ['bệnh viện ở đâu', '병원이 어디입니까'],
  ['khách sạn ở đâu', '호텔이 어디입니까'],
  ['rẽ trái', '왼쪽으로 도세요'],
  ['rẽ phải', '오른쪽으로 도세요'],
  ['đi thẳng', '직진하세요'],
  ['cho tôi xem thực đơn', '메뉴판 좀 보여 주세요'],
  ['cho tôi nước lọc', '물 좀 주세요'],
  ['ngon quá', '정말 맛있습니다'],
  ['mật khẩu wifi là gì', '와이파이 비밀번호가 무엇입니까'],

  // Khẩn cấp
  ['cứu tôi với', '도와주세요'],
  ['giúp tôi với', '도와주세요'],
  ['gọi cảnh sát', '경찰을 불러 주세요'],
  ['gọi xe cấp cứu', '구급차를 불러 주세요'],
  ['tôi bị lạc đường', '길을 잃었습니다'],
  ['tôi bị ốm', '몸이 아픕니다'],
  ['nguy hiểm quá', '위험합니다']
];

function normalizePhraseKey(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?。！？,，~…]+$/g, '')
    .trim();
}

const dictionary = {
  'vi->ko': Object.create(null),
  'ko->vi': Object.create(null)
};

for (const [vi, ko] of PHRASE_PAIRS) {
  const viKey = normalizePhraseKey(vi);
  const koKey = normalizePhraseKey(ko);
  if (viKey && !dictionary['vi->ko'][viKey]) {
    dictionary['vi->ko'][viKey] = ko;
  }
  if (koKey && !dictionary['ko->vi'][koKey]) {
    dictionary['ko->vi'][koKey] = vi;
  }
}

function normalizeLang(lang) {
  if (typeof lang !== 'string') return null;
  const cleaned = lang.trim().toLowerCase().replace('_', '-');
  if (cleaned === 'vi' || cleaned === 'vi-vn') return 'vi';
  if (cleaned === 'ko' || cleaned === 'ko-kr') return 'ko';
  return null;
}

function lookupDictionary(text, source, target) {
  const pairKey = `${source}->${target}`;
  const table = dictionary[pairKey];
  if (!table) return null;
  const key = normalizePhraseKey(text);
  if (!key) return null;
  return table[key] || null;
}

function getCloudStatus(env = process.env) {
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

async function callLibreTranslate({ text, source, target, env, fetchImpl, timeoutMs }) {
  const apiUrl = String(env.TRANSLATE_API_URL || '').trim();
  if (!apiUrl) {
    throw new Error('TRANSLATE_API_URL chưa được cấu hình');
  }

  const payload = {
    q: text,
    source,
    target,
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

async function callGoogleTranslate({ text, source, target, env, fetchImpl, timeoutMs }) {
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
        source,
        target,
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
  const normSource = normalizeLang(source);
  const normTarget = normalizeLang(target);

  if (!normSource || !normTarget) {
    throw new Error('Ngôn ngữ không hợp lệ');
  }

  const cloud = getCloudStatus(env);
  const rawTimeout = Number(env.TRANSLATE_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_TIMEOUT_MS;

  let cloudFailed = false;

  if (cloud.provider !== 'none' && cloud.configured && typeof fetchImpl === 'function') {
    try {
      const translatedText =
        cloud.provider === 'libre'
          ? await callLibreTranslate({
              text: cleanText,
              source: normSource,
              target: normTarget,
              env,
              fetchImpl,
              timeoutMs
            })
          : await callGoogleTranslate({
              text: cleanText,
              source: normSource,
              target: normTarget,
              env,
              fetchImpl,
              timeoutMs
            });

      return {
        translatedText,
        source: normSource,
        target: normTarget,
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

  const dictHit = lookupDictionary(cleanText, normSource, normTarget);
  if (dictHit) {
    return {
      translatedText: dictHit,
      source: normSource,
      target: normTarget,
      provider: 'dictionary',
      fallback: cloudFailed,
      matched: true
    };
  }

  return {
    translatedText: cleanText,
    source: normSource,
    target: normTarget,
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
        reject(err);
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON body phải là một object');
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch (_) {
        const err = new Error('JSON không hợp lệ');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (aborted) return;
      err.statusCode = 400;
      reject(err);
    });
  });
}

function createServer({
  env = process.env,
  fetchImpl = globalThis.fetch,
  webIndexPath = WEB_INDEX_PATH
} = {}) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    if (pathname === '/healthz') {
      if (method !== 'GET') {
        return sendJson(
          res,
          405,
          { error: 'Phương thức không được hỗ trợ' },
          { Allow: 'GET' }
        );
      }
      const cloud = getCloudStatus(env);
      return sendJson(res, 200, {
        ok: true,
        service: SERVICE_NAME,
        version: APP_VERSION,
        uptimeSeconds: Math.floor(process.uptime()),
        cloudConfigured: cloud.configured
      });
    }

    if (pathname === '/') {
      if (method !== 'GET') {
        return sendJson(
          res,
          405,
          { error: 'Phương thức không được hỗ trợ' },
          { Allow: 'GET' }
        );
      }
      try {
        const html = fs.readFileSync(webIndexPath, 'utf8');
        setSecurityHeaders(res);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      } catch (_) {
        return sendJson(res, 404, { error: 'Không tìm thấy giao diện web' });
      }
    }

    if (pathname === '/translate') {
      if (method !== 'POST') {
        return sendJson(
          res,
          405,
          { error: 'Phương thức không được hỗ trợ, hãy dùng POST' },
          { Allow: 'POST' }
        );
      }

      let body;
      try {
        body = await readJsonBody(req, MAX_BODY_BYTES);
      } catch (err) {
        const code = err && err.statusCode === 413 ? 413 : 400;
        const extra = code === 413 ? { Connection: 'close' } : {};
        return sendJson(res, code, { error: err.message || 'Dữ liệu không hợp lệ' }, extra);
      }

      const rawText = body.text;
      if (typeof rawText !== 'string' || !rawText.trim()) {
        return sendJson(res, 400, { error: 'Trường text không được để trống' });
      }
      if (rawText.trim().length > MAX_TEXT_LENGTH) {
        return sendJson(res, 400, {
          error: `Trường text vượt quá giới hạn ${MAX_TEXT_LENGTH} ký tự`
        });
      }

      const source = normalizeLang(body.source);
      const target = normalizeLang(body.target);
      if (!source || !target) {
        return sendJson(res, 400, {
          error: 'Ngôn ngữ source/target phải thuộc {vi, ko} (hỗ trợ vi-VN, ko-KR)'
        });
      }
      if (source === target) {
        return sendJson(res, 400, {
          error: 'Ngôn ngữ source và target phải khác nhau'
        });
      }

      const result = await translateText(
        { text: rawText, source, target },
        { env, fetchImpl }
      );
      return sendJson(res, 200, result);
    }

    return sendJson(res, 404, { error: 'Không tìm thấy đường dẫn' });
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const server = createServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`${SERVICE_NAME} v${APP_VERSION} listening on http://0.0.0.0:${port}`);
  });
}

module.exports = {
  createServer,
  translateText,
  dictionary,
  normalizeLang,
  lookupDictionary
};
