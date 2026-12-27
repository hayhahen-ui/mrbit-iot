'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { createServer, translateText } = require('../server/gateway');
const { isNonChatModel, rankModels, parsePriorityList, createModelRegistry } = require('../server/models');

const WEB_INDEX = path.join(__dirname, '..', 'web', 'index.html');
const BASE_ENV = {
  TRANSLATE_PROVIDER: 'auto',
  TRANSLATE_TIMEOUT_MS: '800',
  TRANSLATE_RATE_LIMIT_MAX: '1000',
  TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '10000',
  TRANSLATE_RATE_LIMIT_WINDOW_MS: '60000',
  TRANSLATE_MODEL_CACHE_TTL_MS: '600000',
  TRANSLATE_MODEL_COOLDOWN_MS: '600000',
  TRANSLATE_TOTAL_TIMEOUT_MS: '5000'
};
const RIVER_BASE = 'https://river.example.test/v1';
const FREEMODEL_BASE = 'https://freemodel.example.test/v1';
const RIVER_FIXTURE = 'fixture-river-auth-0001';
const FREEMODEL_FIXTURE = 'fixture-freemodel-auth-0002';

async function startGateway(env = {}, fetchImpl, options = {}) {
  const server = createServer({
    env: { ...BASE_ENV, ...env },
    fetchImpl: fetchImpl || (async () => { throw new Error('unexpected fetch call'); }),
    webIndexPath: WEB_INDEX,
    now: options.now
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

function jsonRequest(port, method, requestPath, payload, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  let body;
  if (payload !== undefined) {
    body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  return rawRequest(port, { method, requestPath, headers, body });
}

async function captureWarnings(fn) {
  const messages = [];
  const original = console.warn;
  console.warn = (...args) => { messages.push(args.map(String).join(' ')); };
  try {
    const result = await fn(messages);
    return { result, messages };
  } finally {
    console.warn = original;
  }
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload
  };
}

function makeUpstream({ riverModels = [], freemodelModels = [], chatHandler } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const urlText = String(url);
    const headers = init.headers || {};
    const method = init.method || 'GET';
    calls.push({ url: urlText, method, headers, body: init.body });
    if (method === 'GET' && urlText === `${RIVER_BASE}/models`) {
      assert.equal(headers.Authorization, `Bearer ${RIVER_FIXTURE}`);
      return jsonResponse(200, {
        object: 'list',
        data: riverModels.map((id) => (typeof id === 'string' ? { id } : id))
      });
    }
    if (method === 'GET' && urlText === `${FREEMODEL_BASE}/models`) {
      assert.equal(headers.Authorization, `Bearer ${FREEMODEL_FIXTURE}`);
      return jsonResponse(200, {
        object: 'list',
        data: freemodelModels.map((id) => (typeof id === 'string' ? { id } : id))
      });
    }
    if (method === 'POST' && /\/chat\/completions$/.test(urlText)) {
      if (chatHandler) return chatHandler({ url: urlText, init, calls });
      const body = JSON.parse(init.body);
      return jsonResponse(200, {
        choices: [{ message: { content: `translated-by-${body.model}` } }]
      });
    }
    throw new Error(`unexpected fetch ${method} ${urlText}`);
  };
  return { calls, fetchImpl };
}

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

test('rankModels: loại embedding/tts/whisper/image/moderation/rerank, giữ model chat', () => {
  for (const bad of [
    'text-embedding-3-large',
    'embedding-english',
    'whisper-large-v3',
    'tts-1-hd',
    'dall-e-3',
    'omni-moderation-latest',
    'bge-reranker-v2',
    'stable-diffusion-xl'
  ]) {
    assert.equal(isNonChatModel(bad), true, bad);
  }
  for (const good of ['gpt-4o', 'claude-opus', 'llama-3.1-70b', 'qwen-max']) {
    assert.equal(isNonChatModel(good), false, good);
  }
  const ranked = rankModels(
    'river',
    [
      { id: 'text-embedding-3-large', contextLength: null, created: null },
      { id: 'whisper-large-v3', contextLength: null, created: null },
      { id: 'river-pro', contextLength: 8192, created: 100 },
      { id: 'river-ultra', contextLength: 8192, created: 100 }
    ],
    {}
  );
  assert.deepEqual(ranked.map((item) => item.id), ['river-ultra', 'river-pro']);
  assert.equal(ranked[0].reason, 'heuristic_name_fallback');
});

test('rankModels: priority env thắng heuristic; *_MODEL cố định thắng tất cả; metadata phá thế hòa', () => {
  const discovered = [
    { id: 'model-ultra', contextLength: 4096, created: 10 },
    { id: 'model-small', contextLength: 16384, created: 30 },
    { id: 'model-medium', contextLength: 8192, created: 20 }
  ];

  const heuristic = rankModels('river', discovered, {});
  assert.equal(heuristic[0].id, 'model-ultra');
  assert.equal(heuristic[0].reason, 'heuristic_name_fallback');

  const withPriority = rankModels('river', discovered, {
    priority: parsePriorityList('model-small, model-medium')
  });
  assert.deepEqual(withPriority.map((item) => item.id), ['model-small', 'model-medium', 'model-ultra']);
  assert.equal(withPriority[0].reason, 'priority_env:1');
  assert.equal(withPriority[2].reason, 'unlisted_after_priority');

  const withFixed = rankModels('river', discovered, {
    fixedModel: 'model-medium',
    priority: parsePriorityList('model-small,model-ultra')
  });
  assert.equal(withFixed[0].id, 'model-medium');
  assert.equal(withFixed[0].reason, 'env_model_fixed');

  const metadataOnly = rankModels(
    'river',
    [
      { id: 'alpha', contextLength: 8192, created: 100 },
      { id: 'beta', contextLength: 8192, created: 200 },
      { id: 'gamma', contextLength: 32768, created: 50 }
    ],
    {}
  );
  assert.deepEqual(metadataOnly.map((item) => item.id), ['gamma', 'beta', 'alpha']);
  assert.equal(metadataOnly[0].reason, 'metadata_only');
});

test('GET /api/models: khám phá, xếp hạng, freemodel not_configured, không lộ key, cần auth', async () => {
  const token = 'models-access-token-123456';
  const upstream = makeUpstream({
    riverModels: [
      'river-embedding-v1',
      'river-tts-fast',
      'river-mini',
      'river-pro',
      'river-ultra'
    ]
  });
  const gateway = await startGateway(
    {
      TRANSLATE_ACCESS_TOKEN: token,
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: RIVER_FIXTURE,
      FREEMODEL_API_BASE_URL: '',
      FREEMODEL_API_KEY: ''
    },
    upstream.fetchImpl
  );
  try {
    const unauth = await jsonRequest(gateway.port, 'GET', '/api/models');
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers['www-authenticate'], 'Bearer');

    const wrong = await jsonRequest(gateway.port, 'GET', '/api/models', undefined, {
      Authorization: 'Bearer wrong-token'
    });
    assert.equal(wrong.status, 401);

    const res = await jsonRequest(gateway.port, 'GET', '/api/models', undefined, {
      Authorization: `Bearer ${token}`
    });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^application\/json/);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.ok(!res.text.includes(RIVER_FIXTURE), 'response không được chứa API key');
    assert.ok(!res.text.includes(FREEMODEL_FIXTURE));
    assert.equal(res.json.provider, 'auto');

    const river = res.json.providers.river;
    assert.equal(river.status, 'ok');
    assert.equal(river.selected, 'river-ultra');
    assert.equal(river.reason, 'heuristic_name_fallback');
    assert.ok(river.candidates.every((item) => !/embedding|tts/.test(item.id)));
    assert.equal(river.candidates[0].id, 'river-ultra');
    assert.equal(typeof river.cachedAt, 'string');
    assert.equal(typeof river.expiresAt, 'string');
    assert.ok(river.candidates[0].reasons.includes('heuristic_name_fallback_not_priority'));

    const freemodel = res.json.providers.freemodel;
    assert.equal(freemodel.status, 'not_configured');
    assert.deepEqual(freemodel.missing, ['FREEMODEL_API_BASE_URL', 'FREEMODEL_API_KEY']);
    assert.equal(freemodel.selected, null);

    assert.equal(res.json.autoSelect.provider, 'river');
    assert.equal(res.json.autoSelect.model, 'river-ultra');

    const discoveryCalls = upstream.calls.filter((call) => /\/models$/.test(call.url));
    assert.equal(discoveryCalls.length, 1);

    const second = await jsonRequest(gateway.port, 'GET', '/api/models', undefined, {
      Authorization: `Bearer ${token}`
    });
    assert.equal(second.status, 200);
    const discoveryCallsAfter = upstream.calls.filter((call) => /\/models$/.test(call.url));
    assert.equal(discoveryCallsAfter.length, 1, 'cache TTL còn hạn thì không gọi lại /models');
  } finally {
    await gateway.close();
  }
});

test('GET /api/models: priority env và *_MODEL cố định được phản ánh đúng', async () => {
  const upstream = makeUpstream({
    riverModels: ['river-ultra', 'river-pro', 'river-small']
  });
  const gateway = await startGateway(
    {
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: RIVER_FIXTURE,
      RIVER_MODEL_PRIORITY: 'river-small,river-pro',
      FREEMODEL_API_BASE_URL: '',
      FREEMODEL_API_KEY: ''
    },
    upstream.fetchImpl
  );
  try {
    const res = await jsonRequest(gateway.port, 'GET', '/api/models');
    assert.equal(res.status, 200);
    assert.equal(res.json.providers.river.selected, 'river-small');
    assert.equal(res.json.providers.river.reason, 'priority_env:1');
  } finally {
    await gateway.close();
  }

  const fixedUpstream = makeUpstream({ riverModels: ['river-ultra', 'river-fixed'] });
  const fixedGateway = await startGateway(
    {
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: RIVER_FIXTURE,
      RIVER_MODEL: 'river-fixed',
      RIVER_MODEL_PRIORITY: 'river-ultra',
      FREEMODEL_API_BASE_URL: '',
      FREEMODEL_API_KEY: ''
    },
    fixedUpstream.fetchImpl
  );
  try {
    const res = await jsonRequest(fixedGateway.port, 'GET', '/api/models');
    assert.equal(res.json.providers.river.selected, 'river-fixed');
    assert.equal(res.json.providers.river.reason, 'env_model_fixed');
  } finally {
    await fixedGateway.close();
  }
});

test('POST /api/models/refresh: 415 nếu Content-Type sai, 401 nếu thiếu auth, 200 làm mới cache', async () => {
  const token = 'refresh-access-token-654321';
  const upstream = makeUpstream({ riverModels: ['river-pro'] });
  const gateway = await startGateway(
    {
      TRANSLATE_ACCESS_TOKEN: token,
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: RIVER_FIXTURE,
      FREEMODEL_API_BASE_URL: '',
      FREEMODEL_API_KEY: ''
    },
    upstream.fetchImpl
  );
  try {
    const first = await jsonRequest(gateway.port, 'GET', '/api/models', undefined, {
      Authorization: `Bearer ${token}`
    });
    assert.equal(first.status, 200);
    assert.equal(upstream.calls.filter((c) => /\/models$/.test(c.url)).length, 1);

    const noAuth = await jsonRequest(gateway.port, 'POST', '/api/models/refresh', {});
    assert.equal(noAuth.status, 401);

    const wrongType = await jsonRequest(
      gateway.port,
      'POST',
      '/api/models/refresh',
      '{}',
      { 'Content-Type': 'text/plain', Authorization: `Bearer ${token}` }
    );
    assert.equal(wrongType.status, 415);

    const refreshed = await jsonRequest(gateway.port, 'POST', '/api/models/refresh', {}, {
      Authorization: `Bearer ${token}`
    });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.json.refreshed, true);
    assert.ok(!refreshed.text.includes(RIVER_FIXTURE));
    assert.equal(upstream.calls.filter((c) => /\/models$/.test(c.url)).length, 2);
  } finally {
    await gateway.close();
  }
});

test('provider=auto: chọn model mạnh nhất giữa hai provider, trả metadata model', async () => {
  const upstream = makeUpstream({
    riverModels: ['river-mini', 'river-pro', 'river-ultra'],
    freemodelModels: ['free-max', 'free-small']
  });
  const gateway = await startGateway(autoEnv(), upstream.fetchImpl);
  try {
    const res = await jsonRequest(gateway.port, 'POST', '/translate', {
      text: 'xin chào',
      source: 'vi',
      target: 'en'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.provider, 'river');
    assert.equal(res.json.model, 'river-ultra');
    assert.equal(res.json.translatedText, 'translated-by-river-ultra');
    assert.equal(res.json.fallback, false);
    assert.equal(res.json.matched, true);
    assert.equal(res.json.quality, 'standard');
    assert.equal(res.json.contextUsed, 0);

    const chatCalls = upstream.calls.filter((call) => /\/chat\/completions$/.test(call.url));
    assert.equal(chatCalls.length, 1);
    assert.equal(chatCalls[0].headers.Authorization, `Bearer ${RIVER_FIXTURE}`);
    const body = JSON.parse(chatCalls[0].body);
    assert.equal(body.model, 'river-ultra');
    assert.match(body.messages[0].content, /from Vietnamese to English/);
  } finally {
    await gateway.close();
  }
});

test('provider=auto: fallback model→model khi 429, model kế tiếp thành model chính; circuit-breaker tránh gọi lại', async () => {
  let mode = 'first';
  const upstream = makeUpstream({
    riverModels: ['river-ultra', 'river-pro'],
    freemodelModels: ['free-small'],
    chatHandler: ({ init }) => {
      const body = JSON.parse(init.body);
      if (mode === 'first' && body.model === 'river-ultra') {
        return jsonResponse(429, { error: 'rate limited' });
      }
      return jsonResponse(200, {
        choices: [{ message: { content: `ok-${body.model}` } }]
      });
    }
  });
  const gateway = await startGateway(autoEnv(), upstream.fetchImpl);
  try {
    const first = await captureWarnings(() =>
      jsonRequest(gateway.port, 'POST', '/translate', { text: 'hello', source: 'en', target: 'zh' })
    );
    assert.equal(first.result.status, 200);
    assert.equal(first.result.json.provider, 'river');
    assert.equal(first.result.json.model, 'river-pro');
    assert.equal(first.result.json.translatedText, 'ok-river-pro');
    assert.equal(first.result.json.fallback, false);
    assert.equal(first.result.json.matched, true);

    const firstChatModels = upstream.calls
      .filter((c) => /\/chat\/completions$/.test(c.url))
      .map((c) => JSON.parse(c.body).model);
    assert.deepEqual(firstChatModels, ['river-ultra', 'river-pro']);
    assert.ok(first.messages.some((line) => /provider=river model=river-ultra fallback reason=http_429/.test(line)));
    for (const line of first.messages) {
      assert.ok(!line.includes(RIVER_FIXTURE));
      assert.ok(!line.includes('hello'));
    }

    mode = 'second';
    const callsBefore = upstream.calls.length;
    const second = await jsonRequest(gateway.port, 'POST', '/translate', {
      text: 'hello again',
      source: 'en',
      target: 'zh'
    });
    assert.equal(second.status, 200);
    assert.equal(second.json.model, 'river-pro');
    const secondModels = upstream.calls
      .slice(callsBefore)
      .filter((c) => /\/chat\/completions$/.test(c.url))
      .map((c) => JSON.parse(c.body).model);
    assert.deepEqual(secondModels, ['river-pro'], 'model đang cooldown không được gọi lại');
  } finally {
    await gateway.close();
  }
});

test('provider=auto: fallback sang provider còn lại khi mọi model provider đầu lỗi 5xx, rồi dictionary/none', async () => {
  let failAll = false;
  const upstream = makeUpstream({
    riverModels: ['river-ultra', 'river-pro'],
    freemodelModels: ['free-max'],
    chatHandler: ({ init }) => {
      if (!failAll) {
        const body = JSON.parse(init.body);
        if (body.model.startsWith('river-')) return jsonResponse(503, { error: 'down' });
        return jsonResponse(200, {
          choices: [{ message: { content: `ok-${body.model}` } }]
        });
      }
      return jsonResponse(500, { error: 'down' });
    }
  });
  const gateway = await startGateway(autoEnv(), upstream.fetchImpl);
  try {
    const res = await captureWarnings(() =>
      jsonRequest(gateway.port, 'POST', '/translate', { text: 'xin chào', source: 'vi', target: 'ko' })
    );
    assert.equal(res.result.status, 200);
    assert.equal(res.result.json.provider, 'freemodel');
    assert.equal(res.result.json.model, 'free-max');
    assert.equal(res.result.json.translatedText, 'ok-free-max');
    assert.equal(res.result.json.matched, true);
    const models = upstream.calls
      .filter((c) => /\/chat\/completions$/.test(c.url))
      .map((c) => JSON.parse(c.body).model);
    assert.deepEqual(models, ['river-ultra', 'river-pro', 'free-max']);

    failAll = true;
    const freshGateway = await startGateway(
      autoEnv({ TRANSLATE_MODEL_COOLDOWN_MS: '1' }),
      upstream.fetchImpl
    );
    try {
      const koFallback = await captureWarnings(() =>
        jsonRequest(freshGateway.port, 'POST', '/translate', { text: 'xin chào', source: 'vi', target: 'ko' })
      );
      assert.equal(koFallback.result.status, 200);
      assert.equal(koFallback.result.json.provider, 'dictionary');
      assert.equal(koFallback.result.json.matched, true);
      assert.equal(koFallback.result.json.fallback, true);
      assert.equal(koFallback.result.json.model, null);

      const otherFallback = await jsonRequest(freshGateway.port, 'POST', '/translate', {
        text: 'hello world',
        source: 'en',
        target: 'zh'
      });
      assert.equal(otherFallback.status, 200);
      assert.equal(otherFallback.json.provider, 'none');
      assert.equal(otherFallback.json.matched, false);
      assert.equal(otherFallback.json.fallback, true);
      assert.equal(otherFallback.json.translatedText, '');
    } finally {
      await freshGateway.close();
    }
  } finally {
    await gateway.close();
  }
});

test('provider=auto: timeout model đầu thì chuyển model kế tiếp, không vượt trần tổng', async () => {
  const fetchImpl = async (url, init = {}) => {
    const urlText = String(url);
    if (init.method === 'GET' && urlText === `${RIVER_BASE}/models`) {
      return jsonResponse(200, { data: [{ id: 'river-ultra' }, { id: 'river-pro' }] });
    }
    if (init.method === 'GET' && urlText === `${FREEMODEL_BASE}/models`) {
      return jsonResponse(200, { data: [] });
    }
    if (/\/chat\/completions$/.test(urlText)) {
      const body = JSON.parse(init.body);
      if (body.model === 'river-ultra') {
        return new Promise((resolve, reject) => {
          const rejectAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          if (init.signal && init.signal.aborted) return rejectAbort();
          if (init.signal) init.signal.addEventListener('abort', rejectAbort, { once: true });
        });
      }
      return jsonResponse(200, { choices: [{ message: { content: 'fast-ok' } }] });
    }
    throw new Error(`unexpected ${urlText}`);
  };
  const gateway = await startGateway(
    autoEnv({ TRANSLATE_TIMEOUT_MS: '60', TRANSLATE_TOTAL_TIMEOUT_MS: '2000', FREEMODEL_API_KEY: '' }),
    fetchImpl
  );
  try {
    const started = Date.now();
    const res = await captureWarnings(() =>
      jsonRequest(gateway.port, 'POST', '/translate', { text: 'hello', source: 'en', target: 'ru' })
    );
    const elapsed = Date.now() - started;
    assert.equal(res.result.status, 200);
    assert.equal(res.result.json.model, 'river-pro');
    assert.equal(res.result.json.translatedText, 'fast-ok');
    assert.ok(elapsed < 2000, `elapsed ${elapsed}ms vượt trần tổng`);
    assert.ok(res.messages.some((line) => /provider=river model=river-ultra fallback reason=timeout/.test(line)));
  } finally {
    await gateway.close();
  }
});

test('provider=auto: chưa cấu hình key/base → not_configured, không gọi mạng, không lộ key', async () => {
  const upstream = makeUpstream({});
  const gateway = await startGateway(
    {
      TRANSLATE_PROVIDER: 'auto',
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: '',
      FREEMODEL_API_BASE_URL: '',
      FREEMODEL_API_KEY: ''
    },
    upstream.fetchImpl
  );
  try {
    const res = await captureWarnings(() =>
      jsonRequest(gateway.port, 'POST', '/translate', { text: 'hello', source: 'en', target: 'zh' })
    );
    assert.equal(res.result.status, 200);
    assert.equal(res.result.json.provider, 'none');
    assert.equal(res.result.json.fallback, true);
    assert.equal(res.result.json.matched, false);
    assert.equal(upstream.calls.length, 0);
    assert.ok(res.messages.some((line) => /reason=not_configured/.test(line)));

    const models = await jsonRequest(gateway.port, 'GET', '/api/models');
    assert.equal(models.status, 200);
    assert.equal(models.json.providers.river.status, 'not_configured');
    assert.ok(models.json.providers.river.missing.includes('RIVER_API_KEY'));
    assert.equal(models.json.providers.freemodel.status, 'not_configured');
    assert.equal(models.json.autoSelect, null);
    assert.ok(!models.text.includes(RIVER_FIXTURE));
  } finally {
    await gateway.close();
  }
});

test('provider=auto: *_MODEL cố định thắng auto-discovery khi dịch (kể cả khi discovery lỗi)', async () => {
  const fetchImpl = async (url, init = {}) => {
    const urlText = String(url);
    if (init.method === 'GET' && /\/models$/.test(urlText)) {
      return jsonResponse(500, { error: 'models endpoint down' });
    }
    if (/\/chat\/completions$/.test(urlText)) {
      const body = JSON.parse(init.body);
      return jsonResponse(200, { choices: [{ message: { content: `fixed-${body.model}` } }] });
    }
    throw new Error(`unexpected ${urlText}`);
  };
  const gateway = await startGateway(
    autoEnv({
      RIVER_MODEL: 'river-pinned',
      FREEMODEL_API_KEY: ''
    }),
    fetchImpl
  );
  try {
    const res = await jsonRequest(gateway.port, 'POST', '/translate', {
      text: 'hello',
      source: 'en',
      target: 'vi'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.provider, 'river');
    assert.equal(res.json.model, 'river-pinned');
    assert.equal(res.json.translatedText, 'fixed-river-pinned');
  } finally {
    await gateway.close();
  }
});

test('GET /api/models trả 405 với method sai; /api/models/refresh thiếu body JSON vẫn 200', async () => {
  const upstream = makeUpstream({ riverModels: ['river-pro'] });
  const gateway = await startGateway(
    {
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: RIVER_FIXTURE,
      FREEMODEL_API_KEY: ''
    },
    upstream.fetchImpl
  );
  try {
    const wrongMethod = await jsonRequest(gateway.port, 'POST', '/api/models', {});
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.allow, 'GET');

    const refreshBody = await jsonRequest(gateway.port, 'POST', '/api/models/refresh', {});
    assert.equal(refreshBody.status, 200);
    assert.equal(refreshBody.json.refreshed, true);
  } finally {
    await gateway.close();
  }
});

test('provider=river: caller abort ném đúng signal.reason thay vì fallback từ điển', async () => {
  const ac = new AbortController();
  const reason = new Error('caller_aborted_river');
  const warnings = await captureWarnings(async () => {
    await assert.rejects(
      () =>
        translateText(
          { text: 'xin chào', source: 'vi', target: 'ko', signal: ac.signal },
          {
            env: {
              ...BASE_ENV,
              TRANSLATE_PROVIDER: 'river',
              RIVER_API_BASE_URL: RIVER_BASE,
              RIVER_API_KEY: RIVER_FIXTURE,
              RIVER_MODEL: 'river-pro'
            },
            fetchImpl: (_url, init) =>
              new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () =>
                  reject(new DOMException('Aborted', 'AbortError'))
                );
                setImmediate(() => ac.abort(reason));
              })
          }
        ),
      (err) => err === reason
    );
  });
  assert.equal(warnings.messages.length, 0);
});

test('provider=auto quality=high: caller abort trong lượt revise không đưa model vào cooldown', async () => {
  const ac = new AbortController();
  const registry = createModelRegistry({
    env: autoEnv({ FREEMODEL_API_KEY: '' }),
    fetchImpl: async (url) => {
      assert.equal(String(url), `${RIVER_BASE}/models`);
      return jsonResponse(200, { data: [{ id: 'river-ultra' }] });
    }
  });
  let chatCalls = 0;
  const warnings = await captureWarnings(async () => {
    const result = await translateText(
      { text: 'hello world', source: 'en', target: 'vi', quality: 'high', signal: ac.signal },
      {
        env: autoEnv({ FREEMODEL_API_KEY: '' }),
        registry,
        fetchImpl: (_url, init) => {
          chatCalls += 1;
          if (chatCalls === 1) {
            return Promise.resolve(
              jsonResponse(200, { choices: [{ message: { content: 'bản nháp' } }] })
            );
          }
          return new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError'))
            );
            setImmediate(() => ac.abort(new Error('caller_aborted_revise')));
          });
        }
      }
    );
    assert.equal(result.translatedText, 'bản nháp');
    assert.equal(result.revised, false);
  });
  assert.equal(chatCalls, 2);
  assert.equal(registry.isCoolingDown('river', 'river-ultra'), false);
  assert.equal(warnings.messages.length, 0);
});

test('createModelRegistry: discovery cũ và invalidate không ghi đè cache hoặc xóa inflight mới hơn', async () => {
  const resolvers = [];
  const registry = createModelRegistry({
    env: {
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: RIVER_FIXTURE
    },
    fetchImpl: () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      })
  });

  const p1 = registry.getProviderState('river');
  const p2 = registry.getProviderState('river', { force: true });
  assert.equal(resolvers.length, 2);

  resolvers[0](jsonResponse(200, { data: [{ id: 'river-stale' }] }));
  const s1 = await p1;
  assert.equal(s1.selected, 'river-stale');

  // p1 finishing must not evict p2 from inflight.
  const p2Shared = registry.getProviderState('river');
  assert.equal(resolvers.length, 2);

  resolvers[1](jsonResponse(200, { data: [{ id: 'river-fresh' }] }));
  const [s2, s2Shared] = await Promise.all([p2, p2Shared]);
  assert.equal(s2.selected, 'river-fresh');
  assert.equal(s2Shared, s2);
  assert.equal((await registry.getProviderState('river')).selected, 'river-fresh');

  // Invalidating while a discovery is in flight prevents repopulating stale state.
  const p3 = registry.getProviderState('river', { force: true });
  assert.equal(resolvers.length, 3);
  registry.invalidate();
  const p4 = registry.getProviderState('river');
  assert.equal(resolvers.length, 4);
  resolvers[2](jsonResponse(200, { data: [{ id: 'river-before-invalidate' }] }));
  await p3;
  resolvers[3](jsonResponse(200, { data: [{ id: 'river-after-invalidate' }] }));
  await p4;
  assert.equal((await registry.getProviderState('river')).selected, 'river-after-invalidate');
  assert.equal(resolvers.length, 4);

  // An in-flight getAutoPlan(turn) discovery invalidated mid-flight must not overwrite cache.
  const turnAc = new AbortController();
  let turnResolve;
  registry.invalidate();
  const autoPlanPromise = registry.getAutoPlan({
    signal: turnAc.signal,
    fetchImpl: () =>
      new Promise((resolve) => {
        turnResolve = resolve;
      })
  });
  registry.invalidate();
  const p5 = registry.getProviderState('river');
  assert.equal(resolvers.length, 5);
  resolvers[4](jsonResponse(200, { data: [{ id: 'river-newest' }] }));
  await p5;
  turnResolve(jsonResponse(200, { data: [{ id: 'river-stale-turn' }] }));
  await autoPlanPromise;
  assert.equal((await registry.getProviderState('river')).selected, 'river-newest');
});
