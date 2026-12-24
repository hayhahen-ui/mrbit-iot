'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('../server/gateway');

const WEB_INDEX = path.join(__dirname, '..', 'web', 'index.html');
const BASE_ENV = {
  TRANSLATE_PROVIDER: 'river',
  TRANSLATE_TIMEOUT_MS: '8000',
  TRANSLATE_RATE_LIMIT_MAX: '1000',
  TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '10000',
  TRANSLATE_RATE_LIMIT_WINDOW_MS: '60000',
  RIVER_API_BASE_URL: 'https://api.river.ai/v1',
  RIVER_API_KEY: 'river-secret-key-conv',
  RIVER_MODEL: 'river-model-test'
};

const VI_TEXT = 'Xin chào, hôm nay bạn khỏe không?';
const PARTNER_TEXT = {
  en: 'Hello, how are you today?',
  ko: '\uC548\uB155\uD558\uC138\uC694, \uC624\uB298 \uAE30\uBD84\uC774 \uC5B4\uB54C\uC694?',
  zh: '\u4F60\u597D\uFF0C\u4ECA\u5929\u5929\u6C14\u600E\u4E48\u6837\uFF1F',
  ru: '\u041F\u0440\u0438\u0432\u0435\u0442, \u043A\u0430\u043A \u0434\u0435\u043B\u0430 \u0441\u0435\u0433\u043E\u0434\u043D\u044F?'
};
const LANG_NAMES = {
  vi: 'Vietnamese',
  en: 'English',
  ko: 'Korean',
  zh: 'Chinese',
  ru: 'Russian'
};

async function startGateway(env = {}, fetchImpl) {
  const server = createServer({
    env: { ...BASE_ENV, ...env },
    fetchImpl: fetchImpl || (async () => { throw new Error('unexpected fetch call'); }),
    webIndexPath: WEB_INDEX
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    close: async () => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

function rawRequest(port, { method = 'POST', requestPath = '/api/conversation/turn', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (_) { json = null; }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function jsonRequest(port, requestPath, payload, extraHeaders = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return rawRequest(port, {
    requestPath,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      ...extraHeaders
    },
    body
  });
}

function jsonPost(port, payload, extraHeaders = {}) {
  return jsonRequest(port, '/api/conversation/turn', payload, extraHeaders);
}

function makeMockUpstream() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const parsed = JSON.parse(init.body);
    calls.push({ url: String(url), headers: init.headers, body: parsed });
    const system = parsed.messages[0].content;
    const match = /from (\w+) to (\w+)/.exec(system);
    const content = match ? `T:${match[1]}->${match[2]}` : 'T:unknown';
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content } }] })
    };
  };
  return { calls, fetchImpl };
}

test('hội thoại đủ 8 chiều vi->en/ko/zh/ru và en/ko/zh/ru->vi qua mock River', async () => {
  const upstream = makeMockUpstream();
  const gateway = await startGateway({}, upstream.fetchImpl);
  try {
    for (const partnerLang of ['en', 'ko', 'zh', 'ru']) {
      const viTurn = await jsonPost(gateway.port, { text: VI_TEXT, partnerLang });
      assert.equal(viTurn.status, 200, 'vi->' + partnerLang);
      assert.equal(viTurn.json.originalText, VI_TEXT);
      assert.equal(viTurn.json.detectedSource, 'vi');
      assert.equal(viTurn.json.source, 'vi');
      assert.equal(viTurn.json.target, partnerLang);
      assert.equal(viTurn.json.nextListenLang, partnerLang);
      assert.equal(viTurn.json.speaker, 'self');
      assert.equal(viTurn.json.partnerLang, partnerLang);
      assert.equal(viTurn.json.partnerLangSuggested, null);
      assert.equal(viTurn.json.translatedText, `T:Vietnamese->${LANG_NAMES[partnerLang]}`);
      assert.equal(viTurn.json.provider, 'river');
      assert.equal(viTurn.json.fallback, false);
      assert.equal(viTurn.json.matched, true);
      assert.ok(viTurn.json.confidence >= 0.7);
      assert.equal(viTurn.json.confirmedBy, 'detector');
      assert.ok(viTurn.headers['ratelimit-limit']);

      const lastCall = upstream.calls[upstream.calls.length - 1];
      assert.equal(lastCall.url, 'https://api.river.ai/v1/chat/completions');
      assert.equal(lastCall.headers.Authorization, 'Bearer river-secret-key-conv');
      const system = lastCall.body.messages[0].content;
      assert.match(system, new RegExp(`from Vietnamese to ${LANG_NAMES[partnerLang]}`));
      assert.equal(lastCall.body.messages[1].role, 'user');
      assert.equal(lastCall.body.messages[1].content, VI_TEXT);

      const partnerTurn = await jsonPost(gateway.port, {
        text: PARTNER_TEXT[partnerLang],
        partnerLang
      });
      assert.equal(partnerTurn.status, 200, partnerLang + '->vi');
      assert.equal(partnerTurn.json.originalText, PARTNER_TEXT[partnerLang]);
      assert.equal(partnerTurn.json.detectedSource, partnerLang);
      assert.equal(partnerTurn.json.target, 'vi');
      assert.equal(partnerTurn.json.nextListenLang, 'vi');
      assert.equal(partnerTurn.json.speaker, 'partner');
      assert.equal(partnerTurn.json.translatedText, `T:${LANG_NAMES[partnerLang]}->Vietnamese`);
      assert.equal(partnerTurn.json.provider, 'river');
      assert.ok(partnerTurn.json.confidence >= 0.7);

      const partnerCall = upstream.calls[upstream.calls.length - 1];
      assert.match(partnerCall.body.messages[0].content, new RegExp(`from ${LANG_NAMES[partnerLang]} to Vietnamese`));
      assert.equal(partnerCall.body.messages[1].content, PARTNER_TEXT[partnerLang]);
    }
    assert.equal(upstream.calls.length, 8);
  } finally {
    await gateway.close();
  }
});

const PARTNERS = Object.keys(PARTNER_TEXT);

function assertRejected(res, code) {
  assert.equal(res.status, 422);
  assert.equal(res.json.code, code);
  assert.ok(res.json.reason);
  assert.equal(res.json.needsConfirmation, true);
  assert.equal(res.json.matched, false);
  for (const field of ['translatedText', 'target', 'nextListenLang']) {
    assert.equal(Object.hasOwn(res.json, field), false, field);
  }
}

test('ngôn ngữ thứ ba ngoài cặp -> 422, không dịch kể cả khi có hint', async () => {
  const upstream = makeMockUpstream();
  const gateway = await startGateway({}, upstream.fetchImpl);
  try {
    for (const partnerLang of PARTNERS) {
      for (const third of PARTNERS.filter(x => x !== partnerLang)) {
        for (const payload of [
          { text: PARTNER_TEXT[third], partnerLang },
          { text: PARTNER_TEXT[third], partnerLang, hintLang: 'vi' },
          { text: 'ok', partnerLang, hintLang: third },
          { text: 'ok', counterpart: partnerLang, source: third }
        ]) {
          const res = await jsonPost(gateway.port, payload);
          assertRejected(res, 'language_outside_pair');
          assert.equal(res.json.detectedSource, third);
          assert.equal(res.json.partnerLangSuggested, third);
          assert.deepEqual(res.json.candidates, ['vi', partnerLang]);
        }
      }
    }
    assert.equal(upstream.calls.length, 0);
  } finally {
    await gateway.close();
  }
});

// Exhaustive over the four pairs. Vary transcript, casing, Unicode composition,
// punctuation and whitespace reproducibly without a property-testing dependency.
function* variants(text) {
  for (const value of [text, text.toUpperCase(), text.toLowerCase()]) {
    for (const form of ['NFC', 'NFD']) {
      for (const suffix of ['', ' 42!']) yield '  ' + value.normalize(form) + suffix + ' ';
    }
  }
}

for (const partnerLang of PARTNERS) {
  test('property: round-trip vi → ' + partnerLang + ' → vi, hai cạnh khác nhau', async t => {
    const upstream = makeMockUpstream();
    const gateway = await startGateway({}, upstream.fetchImpl);
    t.after(() => gateway.close());
    const samples = {
      vi: 'Cảm ơn bạn', en: 'Can you please open the door?',
      ko: '감사합니다', zh: '谢谢你', ru: 'Большое спасибо'
    };
    const forward = [...variants(VI_TEXT), ...variants(samples.vi)];
    const reverse = [...variants(PARTNER_TEXT[partnerLang]), ...variants(samples[partnerLang])];
    for (let i = 0; i < forward.length; i++) {
      const first = await jsonPost(gateway.port, { text: forward[i], partnerLang });
      const second = await jsonPost(gateway.port, { text: reverse[i], partnerLang, source: 'auto' });
      for (const [response, from, to] of [[first, 'vi', partnerLang], [second, partnerLang, 'vi']]) {
        assert.equal(response.status, 200, partnerLang + ' sample ' + i + ' ' + from);
        const data = response.json;
        assert.equal(data.detectedSource, from);
        assert.equal(data.source, from);
        assert.notEqual(data.source, data.target);
        assert.equal(data.target, to);
        assert.equal(data.nextListenLang, to);
        assert.equal(data.matched, true);
        assert.equal(data.confirmedBy, 'detector');
        assert.equal(data.translatedText, 'T:' + LANG_NAMES[from] + '->' + LANG_NAMES[to]);
      }
      assert.equal(first.json.nextListenLang, second.json.source);
      assert.equal(second.json.nextListenLang, first.json.source);
    }
    assert.equal(upstream.calls.length, forward.length * 2);
  });
}

test('property: câu mơ hồ không có bản dịch hay hướng tiếp theo ở bất kỳ cặp nào', async t => {
  const upstream = makeMockUpstream();
  const gateway = await startGateway({}, upstream.fetchImpl);
  t.after(() => gateway.close());
  for (const partnerLang of PARTNERS) {
    for (const text of ['ok', 'OK OK', 'Kimi', '...', '2026', '🤔', '谢谢 hello', 'Chào bạn hello',
      'xin chào 안녕', 'the can', 'XQ ZT', 'あい', 'Ж', '好', '아', 'OK Minh', 'Nam Tran',
      'bonjour comment ça va', 'こんにちは、元気ですか？']) {
      const res = await jsonPost(gateway.port, { partnerLang, text });
      assertRejected(res, 'needs_confirmation');
      assert.equal(res.json.partnerLangSuggested, null);
    }
  }
  assert.equal(upstream.calls.length, 0);
});

test('câu Việt ngắn có dấu vẫn tự dịch đúng qua từ điển khi offline', async t => {
  const gateway = await startGateway({ TRANSLATE_PROVIDER: 'none' });
  t.after(() => gateway.close());
  for (const text of ['Tạm biệt', 'Xin lỗi', 'Rẽ trái', 'Ngon quá']) {
    const res = await jsonPost(gateway.port, { text: text.normalize('NFD'), partnerLang: 'ko' });
    assert.equal(res.status, 200, text);
    assert.equal(res.json.source, 'vi');
    assert.equal(res.json.target, 'ko');
    assert.equal(res.json.provider, 'dictionary');
    assert.equal(res.json.matched, true);
    assert.match(res.json.translatedText, /[가-힣]/);
  }
});

test('câu mơ hồ -> 422 needsConfirmation kèm ứng viên và không gọi upstream; hintLang chốt được chiều', async () => {
  const upstream = makeMockUpstream();
  const gateway = await startGateway({}, upstream.fetchImpl);
  try {
    for (const text of ['ok', 'Kimi', '12345']) {
      const res = await jsonPost(gateway.port, { text, partnerLang: 'en' });
      assert.equal(res.status, 422, text);
      assert.equal(res.json.code, 'needs_confirmation');
      assert.equal(res.json.needsConfirmation, true);
      assert.ok(Array.isArray(res.json.alternatives));
      assert.ok(Array.isArray(res.json.candidates));
      assert.equal(typeof res.json.confidence, 'number');
      assert.ok(res.json.confidence < 0.7);
      assert.equal(typeof res.json.error, 'string');
    }
    assert.equal(upstream.calls.length, 0, 'không được gọi upstream khi chưa chắc ngôn ngữ');

    const hintVi = await jsonPost(gateway.port, { text: 'ok', partnerLang: 'en', hintLang: 'vi' });
    assert.equal(hintVi.status, 200);
    assert.equal(hintVi.json.detectedSource, 'vi');
    assert.equal(hintVi.json.target, 'en');
    assert.equal(hintVi.json.nextListenLang, 'en');
    assert.equal(hintVi.json.confirmedBy, 'hint');
    assert.equal(hintVi.json.translatedText, 'T:Vietnamese->English');

    const hintEn = await jsonPost(gateway.port, { text: 'ok', partnerLang: 'en', hintLang: 'en' });
    assert.equal(hintEn.status, 200);
    assert.equal(hintEn.json.detectedSource, 'en');
    assert.equal(hintEn.json.target, 'vi');
    assert.equal(hintEn.json.nextListenLang, 'vi');
    assert.equal(hintEn.json.translatedText, 'T:English->Vietnamese');
    assert.equal(upstream.calls.length, 2);
  } finally {
    await gateway.close();
  }
});

test('partnerLang sai/thiếu, text rỗng/quá dài, hintLang sai -> 400; method sai -> 405; không gọi upstream', async () => {
  const upstream = makeMockUpstream();
  const gateway = await startGateway({}, upstream.fetchImpl);
  try {
    const badPayloads = [
      { text: VI_TEXT, partnerLang: 'vi' },
      { text: VI_TEXT, partnerLang: 'fr' },
      { text: VI_TEXT, partnerLang: 'ko-invalid' },
      { text: VI_TEXT, partnerLang: 'en', hintLang: 'vi-invalid' },
      { text: VI_TEXT, partnerLang: 'en', source: 'fr' },
      { text: VI_TEXT, partnerLang: 'en', counterpart: 'ru' },
      { text: VI_TEXT, partnerLang: 'en', source: 'auto', hintLang: 'vi' },
      { text: VI_TEXT },
      { text: VI_TEXT, partnerLang: '' },
      { text: '', partnerLang: 'en' },
      { text: '   ', partnerLang: 'en' },
      { partnerLang: 'en' },
      { text: 'x'.repeat(2001), partnerLang: 'en' },
      { text: VI_TEXT, partnerLang: 'en', hintLang: 'fr' },
      { text: VI_TEXT, partnerLang: 'en', hintLang: 'ja' }
    ];
    for (const payload of badPayloads) {
      const res = await jsonPost(gateway.port, payload);
      assert.equal(res.status, 400, JSON.stringify(payload).slice(0, 80));
      assert.equal(typeof res.json.error, 'string');
    }
    assert.equal(upstream.calls.length, 0);

    const getRes = await rawRequest(gateway.port, { method: 'GET' });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.allow, 'POST');

    const notJson = await rawRequest(gateway.port, {
      headers: { 'Content-Type': 'text/plain', 'Content-Length': 2 },
      body: '{}'
    });
    assert.equal(notJson.status, 415);
    const malformed = await rawRequest(gateway.port, {
      headers: { 'Content-Type': 'application/json', 'Content-Length': 3 },
      body: '{x}'
    });
    assert.equal(malformed.status, 400);
  } finally {
    await gateway.close();
  }
});

test('Content-Type matched: thiếu/text-plain/multipart/charset sai -> 415; application/json; charset=utf-8 -> 200', async () => {
  const upstream = makeMockUpstream();
  const gateway = await startGateway({}, upstream.fetchImpl);
  try {
    const payload = JSON.stringify({ text: VI_TEXT, partnerLang: 'en' });
    const badHeaders = [
      { 'Content-Length': Buffer.byteLength(payload) },
      { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(payload) },
      { 'Content-Type': 'multipart/form-data; boundary=x', 'Content-Length': Buffer.byteLength(payload) },
      { 'Content-Type': 'application/json; charset=iso-8859-1', 'Content-Length': Buffer.byteLength(payload) },
      { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': Buffer.byteLength(payload) }
    ];
    for (const headers of badHeaders) {
      const res = await rawRequest(gateway.port, { headers, body: payload });
      assert.equal(res.status, 415, JSON.stringify(headers));
    }
    const okRes = await rawRequest(gateway.port, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload)
      },
      body: payload
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.detectedSource, 'vi');
    assert.equal(upstream.calls.length, 1);
  } finally {
    await gateway.close();
  }
});

test('auth bearer cho conversation: thiếu/sai -> 401, đúng -> 200; rate-limit -> 429 + Retry-After', async () => {
  const token = 'conv-access-token-123456';
  const upstream = makeMockUpstream();
  const gateway = await startGateway({ TRANSLATE_ACCESS_TOKEN: token }, upstream.fetchImpl);
  try {
    const missing = await jsonPost(gateway.port, { text: VI_TEXT, partnerLang: 'en' });
    assert.equal(missing.status, 401);
    assert.equal(missing.headers['www-authenticate'], 'Bearer');
    const wrong = await jsonPost(gateway.port, { text: VI_TEXT, partnerLang: 'en' }, { Authorization: 'Bearer nope' });
    assert.equal(wrong.status, 401);
    assert.equal(upstream.calls.length, 0);

    const ok = await jsonPost(
      gateway.port,
      { text: VI_TEXT, partnerLang: 'en' },
      { Authorization: 'Bearer ' + token }
    );
    assert.equal(ok.status, 200);
    assert.equal(ok.json.detectedSource, 'vi');
    assert.equal(upstream.calls.length, 1);
  } finally {
    await gateway.close();
  }

  const limitedUpstream = makeMockUpstream();
  const limited = await startGateway(
    { TRANSLATE_RATE_LIMIT_MAX: '2', TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '100' },
    limitedUpstream.fetchImpl
  );
  try {
    const a = await jsonPost(limited.port, { text: VI_TEXT, partnerLang: 'en' });
    const b = await jsonPost(limited.port, { text: PARTNER_TEXT.en, partnerLang: 'en' });
    const c = await jsonPost(limited.port, { text: VI_TEXT, partnerLang: 'en' });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(c.status, 429);
    assert.ok(Number(c.headers['retry-after']) >= 1);
    assert.ok(c.headers['ratelimit-limit']);
    assert.equal(limitedUpstream.calls.length, 2);
  } finally {
    await limited.close();
  }
});

test('upstream lỗi trong conversation -> fallback 200 giữ contract, không lộ key', async () => {
  const failing = async () => { throw new Error('upstream down key=river-secret-key-conv'); };
  const gateway = await startGateway({}, failing);
  const originalWarn = console.warn;
  const logs = [];
  console.warn = (...args) => logs.push(args.map(String).join(' '));
  try {
    const res = await jsonPost(gateway.port, { text: VI_TEXT, partnerLang: 'en' });
    assert.equal(res.status, 200);
    assert.equal(res.json.detectedSource, 'vi');
    assert.equal(res.json.target, 'en');
    assert.equal(res.json.nextListenLang, 'en');
    assert.equal(res.json.originalText, VI_TEXT);
    assert.equal(typeof res.json.translatedText, 'string');
    assert.equal(res.json.provider, 'none');
    assert.equal(res.json.fallback, true);
    assert.equal(res.json.matched, false);
    assert.equal(res.text.includes('river-secret-key-conv'), false);
    assert.match(logs.join('\n'), /provider=river/);
    assert.equal(logs.join('\n').includes('river-secret-key-conv'), false);
  } finally {
    console.warn = originalWarn;
    await gateway.close();
  }
});

test('/translate source="auto" trả detectedSource/confidence và giữ contract cũ; mơ hồ -> 422', async () => {
  const upstream = makeMockUpstream();
  const gateway = await startGateway({}, upstream.fetchImpl);
  try {
    const cases = [
      { text: VI_TEXT, target: 'en', detected: 'vi', expected: 'T:Vietnamese->English' },
      { text: PARTNER_TEXT.en, target: 'vi', detected: 'en', expected: 'T:English->Vietnamese' },
      { text: PARTNER_TEXT.ko, target: 'vi', detected: 'ko', expected: 'T:Korean->Vietnamese' },
      { text: PARTNER_TEXT.zh, target: 'vi', detected: 'zh', expected: 'T:Chinese->Vietnamese' },
      { text: PARTNER_TEXT.ru, target: 'vi', detected: 'ru', expected: 'T:Russian->Vietnamese' },
      { text: PARTNER_TEXT.zh, target: 'ru', detected: 'zh', expected: 'T:Chinese->Russian' }
    ];
    for (const item of cases) {
      const res = await jsonRequest(gateway.port, '/translate', {
        text: item.text,
        source: 'auto',
        target: item.target
      });
      assert.equal(res.status, 200, item.text);
      assert.equal(res.json.detectedSource, item.detected);
      assert.equal(res.json.confidence >= 0.7, true);
      assert.equal(res.json.source, item.detected);
      assert.equal(res.json.target, item.target);
      assert.equal(res.json.translatedText, item.expected);
      assert.equal(typeof res.json.fallback, 'boolean');
      assert.equal(typeof res.json.matched, 'boolean');
      assert.equal(typeof res.json.provider, 'string');
      assert.equal(res.json.needsConfirmation, false);
    }

    const before = upstream.calls.length;
    const ambiguous = await jsonRequest(gateway.port, '/translate', {
      text: 'ok',
      source: 'auto',
      target: 'vi'
    });
    assert.equal(ambiguous.status, 422);
    assert.equal(ambiguous.json.code, 'needs_confirmation');
    assert.equal(ambiguous.json.needsConfirmation, true);
    assert.ok(ambiguous.json.candidates.includes('en'));
    assert.equal(upstream.calls.length, before, 'không gọi upstream khi mơ hồ');

    const explicit = await jsonRequest(gateway.port, '/translate', {
      text: VI_TEXT,
      source: 'vi',
      target: 'en'
    });
    assert.equal(explicit.status, 200);
    assert.equal('detectedSource' in explicit.json, false, 'source tường minh giữ nguyên contract cũ');
    assert.equal(explicit.json.source, 'vi');
    assert.equal(explicit.json.target, 'en');
  } finally {
    await gateway.close();
  }
});

test('UI hội thoại có đủ panel, nút, nhãn trạng thái và gọi /api/conversation/turn', () => {
  const html = fs.readFileSync(WEB_INDEX, 'utf8');
  for (const needle of [
    'id="conversation-panel"',
    'id="partner-lang"',
    'value="en"', 'value="ko"', 'value="zh"', 'value="ru"',
    'id="btn-conv-mic"',
    'id="btn-conv-self"',
    'id="btn-conv-partner"',
    'id="btn-conv-clear"',
    'id="conv-status"',
    'id="conv-interim"',
    'id="conv-candidates"',
    'id="conv-log"',
    'id="conv-manual"',
    'id="btn-conv-send"',
    '/api/conversation/turn',
    'nextListenLang',
    'Đang nghe (',
    'Đang dịch...',
    'Đang đọc (',
    'Chờ xác nhận ngôn ngữ',
    "headers: authHeaders({ 'Content-Type': 'application/json' })",
    'speechSynthesis',
    'SpeechRecognition',
    "conv.state === 'confirming'"
  ]) {
    assert.ok(html.includes(needle), 'thiếu trong web/index.html: ' + needle);
  }
});
