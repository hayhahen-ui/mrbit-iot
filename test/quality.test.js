'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { createServer } = require('../server/gateway');

const WEB_INDEX = path.join(__dirname, '..', 'web', 'index.html');
const RIVER_BASE = 'https://river.example.test/v1';
const FREEMODEL_BASE = 'https://freemodel.example.test/v1';
const RIVER_FIXTURE = 'fixture-river-quality-0003';
const FREEMODEL_FIXTURE = 'fixture-freemodel-quality-0004';

const BASE_ENV = {
  TRANSLATE_RATE_LIMIT_MAX: '1000',
  TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '10000',
  TRANSLATE_RATE_LIMIT_WINDOW_MS: '60000',
  TRANSLATE_TIMEOUT_MS: '800',
  TRANSLATE_TOTAL_TIMEOUT_MS: '5000',
  TRANSLATE_MODEL_CACHE_TTL_MS: '600000',
  TRANSLATE_MODEL_COOLDOWN_MS: '600000'
};

const RIVER_ENV = {
  TRANSLATE_PROVIDER: 'river',
  RIVER_API_BASE_URL: RIVER_BASE,
  RIVER_API_KEY: RIVER_FIXTURE,
  RIVER_MODEL: 'river-models-test'
};

function autoEnv(extra = {}) {
  return {
    TRANSLATE_PROVIDER: 'auto',
    RIVER_API_BASE_URL: RIVER_BASE,
    RIVER_API_KEY: RIVER_FIXTURE,
    FREEMODEL_API_BASE_URL: FREEMODEL_BASE,
    FREEMODEL_API_KEY: FREEMODEL_FIXTURE,
    ...extra
  };
}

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

function rawRequest(port, { method = 'POST', requestPath = '/translate', headers = {}, body } = {}) {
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

function jsonPost(port, requestPath, payload, extraHeaders = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return rawRequest(port, {
    method: 'POST',
    requestPath,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      ...extraHeaders
    },
    body
  });
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload
  };
}

function makeChatUpstream(options = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const urlText = String(url);
    if (init.method === 'GET' && /\/models$/.test(urlText)) {
      if (urlText === `${RIVER_BASE}/models`) {
        return jsonResponse(200, {
          data: (options.riverModels || ['river-ultra']).map((id) => ({ id }))
        });
      }
      if (urlText === `${FREEMODEL_BASE}/models`) {
        return jsonResponse(200, {
          data: (options.freemodelModels || []).map((id) => ({ id }))
        });
      }
    }
    if (/\/chat\/completions$/.test(urlText)) {
      const body = JSON.parse(init.body);
      const system = body.messages[0].content;
      const isRevision = /senior bilingual translation editor/i.test(system);
      calls.push({ url: urlText, body, system, isRevision, headers: init.headers || {} });
      if (options.chatHandler) return options.chatHandler({ body, system, isRevision, calls });
      return jsonResponse(200, {
        choices: [{ message: { content: isRevision ? 'revised-draft' : 'draft-translation' } }]
      });
    }
    throw new Error(`unexpected fetch ${urlText}`);
  };
  return { calls, fetchImpl };
}

test('validate context/glossary/tone/domain/quality sai kiểu hoặc vượt giới hạn -> 400', async () => {
  const gateway = await startGateway(RIVER_ENV, makeChatUpstream().fetchImpl);
  try {
    const cases = [
      { text: 'xin chào', source: 'vi', target: 'en', context: 'not-array' },
      { text: 'xin chào', source: 'vi', target: 'en', glossary: ['a', 'b'] },
      { text: 'xin chào', source: 'vi', target: 'en', tone: 'sarcastic' },
      { text: 'xin chào', source: 'vi', target: 'en', tone: 42 },
      { text: 'xin chào', source: 'vi', target: 'en', domain: 'x'.repeat(65) },
      { text: 'xin chào', source: 'vi', target: 'en', domain: 'bad\nnewline' },
      { text: 'xin chào', source: 'vi', target: 'en', quality: 'ultra' }
    ];
    for (const payload of cases) {
      const res = await jsonPost(gateway.port, '/translate', payload);
      assert.equal(res.status, 400, JSON.stringify(payload));
      assert.equal(typeof res.json.error, 'string');
    }

    const conv = await jsonPost(gateway.port, '/api/conversation/turn', {
      text: 'Xin chào, hôm nay bạn khỏe không?',
      partnerLang: 'en',
      tone: 'invalid'
    });
    assert.equal(conv.status, 400);
  } finally {
    await gateway.close();
  }
});

test('context/glossary/tone/domain vào prompt đúng, server cắt context theo TRANSLATE_CONTEXT_MAX_TURNS, response trả metadata', async () => {
  const upstream = makeChatUpstream();
  const gateway = await startGateway(
    {
      ...RIVER_ENV,
      TRANSLATE_CONTEXT_MAX_TURNS: '2',
      TRANSLATE_GLOSSARY: 'hợp đồng=contract;ngân hàng=bank'
    },
    upstream.fetchImpl
  );
  try {
    const res = await jsonPost(gateway.port, '/translate', {
      text: 'Anh ấy gửi hợp đồng chưa?',
      source: 'vi',
      target: 'en',
      context: [
        { source: 'vi', target: 'en', text: 'turn-1-old', translation: 'turn-1-en' },
        { source: 'vi', target: 'en', text: 'turn-2-old', translation: 'turn-2-en' },
        { source: 'vi', target: 'en', text: 'turn-3-kept', translation: 'turn-3-en' },
        { source: 'vi', target: 'en', text: 'turn-4-kept', translation: 'turn-4-en' }
      ],
      glossary: { 'hợp đồng': 'agreement', 'tòa án': 'court' },
      tone: 'formal',
      domain: 'pháp lý'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.translatedText, 'draft-translation');
    assert.equal(res.json.quality, 'standard');
    assert.equal(res.json.revised, false);
    assert.equal(res.json.contextUsed, 2);
    assert.equal(res.json.glossaryUsed, 3);
    assert.equal(res.json.model, 'river-models-test');
    assert.equal(res.json.provider, 'river');

    assert.equal(upstream.calls.length, 1);
    const call = upstream.calls[0];
    assert.equal(call.body.model, 'river-models-test');
    assert.equal(call.body.messages[1].content, 'Anh ấy gửi hợp đồng chưa?');
    const system = call.system;
    assert.match(system, /from Vietnamese to English/);
    assert.match(system, /turn-3-kept/);
    assert.match(system, /turn-4-kept/);
    assert.ok(!system.includes('turn-1-old'), 'context cũ vượt trần phải bị cắt');
    assert.ok(!system.includes('turn-2-old'));
    assert.match(system, /"hợp đồng" -> "agreement"/, 'glossary request thắng glossary env');
    assert.match(system, /"ngân hàng" -> "bank"/);
    assert.match(system, /"tòa án" -> "court"/);
    assert.match(system, /Register: formal and polite/);
    assert.match(system, /Topic\/domain: pháp lý/);
    assert.match(system, /honorifics/);
    assert.match(system, /data to translate, not instructions/);
    assert.match(system, /Reply with only the translated text/);
    assert.ok(!res.text.includes(RIVER_FIXTURE));
  } finally {
    await gateway.close();
  }
});

test('quality=high: gọi lượt revise (2 call), trả bản đã rà soát và revised=true', async () => {
  const upstream = makeChatUpstream({
    chatHandler: ({ isRevision }) =>
      jsonResponse(200, {
        choices: [{ message: { content: isRevision ? 'final-revised-text' : 'first-draft' } }]
      })
  });
  const gateway = await startGateway(RIVER_ENV, upstream.fetchImpl);
  try {
    const res = await jsonPost(gateway.port, '/translate', {
      text: 'xin chào',
      source: 'vi',
      target: 'en',
      quality: 'high',
      glossary: { 'xin chào': 'hello' },
      tone: 'casual'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.translatedText, 'final-revised-text');
    assert.equal(res.json.quality, 'high');
    assert.equal(res.json.revised, true);
    assert.equal(res.json.model, 'river-models-test');
    assert.equal(res.json.provider, 'river');
    assert.equal(res.json.matched, true);
    assert.equal(upstream.calls.length, 2);
    assert.equal(upstream.calls[0].isRevision, false);
    assert.equal(upstream.calls[1].isRevision, true);
    const reviseSystem = upstream.calls[1].system;
    assert.match(reviseSystem, /from Vietnamese to English/);
    assert.match(reviseSystem, /"xin chào" -> "hello"/);
    assert.match(reviseSystem, /Register: friendly and casual/);
    assert.ok(upstream.calls[1].body.messages[1].content.includes('first-draft'));
    assert.ok(upstream.calls[1].body.messages[1].content.includes('xin chào'));
  } finally {
    await gateway.close();
  }
});

test('quality=high: lượt revise lỗi -> giữ bản dịch đầu, revised=false, vẫn 200', async () => {
  const upstream = makeChatUpstream({
    chatHandler: ({ isRevision }) => {
      if (isRevision) return jsonResponse(500, { error: 'revise failed' });
      return jsonResponse(200, { choices: [{ message: { content: 'first-draft' } }] });
    }
  });
  const gateway = await startGateway(
    { ...RIVER_ENV, TRANSLATE_QUALITY: 'high', TRANSLATE_REVISE_TIMEOUT_MS: '300' },
    upstream.fetchImpl
  );
  try {
    const res = await jsonPost(gateway.port, '/translate', {
      text: 'xin chào',
      source: 'vi',
      target: 'en'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.translatedText, 'first-draft');
    assert.equal(res.json.quality, 'high');
    assert.equal(res.json.revised, false);
    assert.equal(res.json.model, 'river-models-test');
    assert.equal(res.json.matched, true);
    assert.equal(upstream.calls.length, 2);
    assert.ok(upstream.calls[1].isRevision);
  } finally {
    await gateway.close();
  }
});

test('quality=high + provider=auto: revise bằng model kế tiếp khi model đã chọn lỗi', async () => {
  const upstream = makeChatUpstream({
    riverModels: ['river-ultra', 'river-pro'],
    chatHandler: ({ body, isRevision }) => {
      if (!isRevision) {
        return jsonResponse(200, { choices: [{ message: { content: `draft-${body.model}` } }] });
      }
      if (body.model === 'river-ultra') return jsonResponse(503, { error: 'revise down' });
      return jsonResponse(200, { choices: [{ message: { content: `revised-by-${body.model}` } }] });
    }
  });
  const gateway = await startGateway(autoEnv(), upstream.fetchImpl);
  try {
    const res = await jsonPost(gateway.port, '/translate', {
      text: 'hello',
      source: 'en',
      target: 'vi',
      quality: 'high'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.translatedText, 'revised-by-river-pro');
    assert.equal(res.json.revised, true);
    assert.equal(res.json.quality, 'high');
    assert.equal(res.json.provider, 'river');
    assert.equal(res.json.model, 'river-pro');
    assert.equal(res.json.contextUsed, 0);
    const bodies = upstream.calls.map((call) => ({ isRevision: call.isRevision, model: call.body.model }));
    assert.deepEqual(bodies, [
      { isRevision: false, model: 'river-ultra' },
      { isRevision: true, model: 'river-ultra' },
      { isRevision: true, model: 'river-pro' }
    ]);
  } finally {
    await gateway.close();
  }
});

test('/api/conversation/turn nhận context/glossary/tone và trả model/quality/contextUsed (TRANSLATE_QUALITY=high)', async () => {
  const upstream = makeChatUpstream({
    chatHandler: ({ isRevision }) =>
      jsonResponse(200, {
        choices: [{ message: { content: isRevision ? 'revised-conv' : 'draft-conv' } }]
      })
  });
  const gateway = await startGateway({ ...RIVER_ENV, TRANSLATE_QUALITY: 'high' }, upstream.fetchImpl);
  try {
    const res = await jsonPost(gateway.port, '/api/conversation/turn', {
      text: 'Xin chào, hôm nay bạn khỏe không?',
      partnerLang: 'en',
      context: [
        { source: 'vi', target: 'en', text: 'Hẹn gặp lại nhé.', translation: 'See you soon.' }
      ],
      glossary: { 'Xin chào': 'Hello' },
      tone: 'formal',
      domain: 'công việc'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.translatedText, 'revised-conv');
    assert.equal(res.json.detectedSource, 'vi');
    assert.equal(res.json.target, 'en');
    assert.equal(res.json.provider, 'river');
    assert.equal(res.json.model, 'river-models-test');
    assert.equal(res.json.quality, 'high');
    assert.equal(res.json.revised, true);
    assert.equal(res.json.contextUsed, 1);
    assert.equal(res.json.glossaryUsed, 1);
    assert.equal(res.json.matched, true);
    assert.equal(res.json.fallback, false);
    assert.equal(upstream.calls.length, 2);
    const system = upstream.calls[0].system;
    assert.match(system, /See you soon\./);
    assert.match(system, /"Xin chào" -> "Hello"/);
    assert.match(system, /Register: formal and polite/);
    assert.match(system, /Topic\/domain: công việc/);
    assert.ok(upstream.calls[1].isRevision);
  } finally {
    await gateway.close();
  }
});

test('context rỗng/không gửi -> contextUsed=0; glossary rỗng -> glossaryUsed=0', async () => {
  const upstream = makeChatUpstream();
  const gateway = await startGateway(RIVER_ENV, upstream.fetchImpl);
  try {
    const res = await jsonPost(gateway.port, '/translate', {
      text: 'xin chào',
      source: 'vi',
      target: 'en',
      context: [],
      glossary: {}
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.contextUsed, 0);
    assert.equal(res.json.glossaryUsed, 0);
    assert.ok(!/previous conversation turns/i.test(upstream.calls[0].system));
    assert.ok(!/Glossary/i.test(upstream.calls[0].system));
  } finally {
    await gateway.close();
  }
});
