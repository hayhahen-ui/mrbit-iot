'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createServer, translateText } = require('../server/gateway');
const { createModelRegistry } = require('../server/models');

const WEB_INDEX = path.join(__dirname, '..', 'web', 'index.html');
const RIVER_BASE = 'https://river.example.test/v1';
const FREEMODEL_BASE = 'https://freemodel.example.test/v1';
const GOOGLE_URL = 'https://translation.googleapis.com/language/translate/v2';
const LIBRE_URL = 'https://libre.example.test/translate';

const ZH_140 =
  '今天天气非常好，我们早上八点一起去机场接客户。见面以后，我们先去会议室讨论合作项目，认真确认产品规格、交货时间、付款方式和售后服务；如果对方还有其他问题，我们可以在下午继续沟通并整理详细的会议纪要！最后请大家把更新后的报价单和合同草案发给项目经理，确保明天上午以前能够顺利完成所有准备工作，大家辛苦了！';

const ZH_ALT =
  '明天上午我们将在深圳总部召开季度产品评审会议，请研发团队提前准备好硬件测试报告、功耗数据和固件更新清单；另外采购部门需要核实芯片交货周期与备用供应商方案，如果发现任何风险，请在会议开始前及时发送邮件说明，方便大家快速决策并推进量产计划！';

const BASE_ENV = {
  TRANSLATE_RATE_LIMIT_MAX: '1000',
  TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '10000',
  TRANSLATE_RATE_LIMIT_WINDOW_MS: '60000',
  TRANSLATE_TIMEOUT_MS: '600',
  TRANSLATE_TOTAL_TIMEOUT_MS: '4000',
  TRANSLATE_MODEL_CACHE_TTL_MS: '600000',
  TRANSLATE_MODEL_COOLDOWN_MS: '60000'
};

function singleUseJsonResponse(status, payload) {
  let consumed = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (consumed) {
        throw new TypeError('Body has already been read');
      }
      consumed = true;
      return payload;
    }
  };
}

function webValidTranslation(data, clean, source, target) {
  if (
    data.matched !== true ||
    data.source !== source ||
    data.target !== target ||
    typeof data.provider !== 'string' ||
    !data.provider.trim() ||
    data.provider === 'none' ||
    typeof data.translatedText !== 'string' ||
    !data.translatedText.trim()
  ) {
    return false;
  }
  const same = data.translatedText.trim().normalize() === clean.normalize();
  if (source === target) return same && data.provider === 'identity';
  return !same && data.provider !== 'identity';
}

async function startGateway(env, fetchImpl, options = {}) {
  const server = createServer({ env: { ...BASE_ENV, ...env }, fetchImpl, webIndexPath: WEB_INDEX, now: options.now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

function postJson(port, requestPath, payload) {
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: requestPath,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, json: JSON.parse(text), text });
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function silenceWarnings(fn) {
  const orig = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const result = await fn(warnings);
    return { result, warnings };
  } finally {
    console.warn = orig;
  }
}

test('consumed-stream: single-use responses, fresh AbortSignal and fresh body across 5 identical + varied repeats', async (t) => {
  const signals = new Set();
  const bodies = [];
  let seq = 0;

  const gateway = await startGateway(
    {
      TRANSLATE_PROVIDER: 'river',
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: 'fixture-river-stream',
      RIVER_MODEL: 'river-stream'
    },
    async (_url, init) => {
      assert.ok(init.signal, 'each call must carry an AbortSignal');
      assert.equal(init.signal.aborted, false, 'signal must be fresh and unaborted');
      assert.equal(signals.has(init.signal), false, 'AbortSignal must never be reused across calls');
      signals.add(init.signal);
      bodies.push(init.body);
      const input = JSON.parse(init.body).messages[1].content;
      seq += 1;
      // Enforce single-use body consumption on every mocked response.
      return singleUseJsonResponse(200, {
        choices: [{ message: { content: `Bản dịch tiếng Việt #${seq} (${Array.from(input).length})` } }]
      });
    }
  );
  t.after(gateway.close);

  const inputs = [
    ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }],
    ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }],
    ['/translate', { text: ZH_ALT, source: 'zh', target: 'vi' }],
    ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }],
    ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }],
    ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }],
    ['/api/conversation/turn', { text: ZH_140, partnerLang: 'zh' }],
    ['/api/conversation/turn', { text: ZH_140, partnerLang: 'zh' }]
  ];

  for (const [reqPath, payload] of inputs) {
    const res = await postJson(gateway.port, reqPath, payload);
    assert.equal(res.status, 200);
    assert.equal(res.json.matched, true);
    assert.equal(res.json.provider, 'river');
    assert.ok(res.json.translatedText.includes('Bản dịch tiếng Việt'));
    assert.equal(webValidTranslation(res.json, payload.text, 'zh', 'vi'), true);
  }
  assert.equal(signals.size, bodies.length);
  assert.ok(bodies.length >= 30);
});

test('cache-poison-and-keys: transient /models errors and empty/echo/partial outputs are never cached as success', async (t) => {
  // 1. Transient /models failures (503, 429, empty [], invalid JSON, network error) never poison discovery cache.
  const failures = [
    () => singleUseJsonResponse(503, { error: 'down' }),
    () => singleUseJsonResponse(429, { error: 'limit' }),
    () => singleUseJsonResponse(200, { data: [] }),
    () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }),
    () => { throw new Error('econnreset'); }
  ];
  for (let i = 0; i < failures.length; i += 1) {
    let modelCalls = 0;
    const registry = createModelRegistry({
      env: {
        RIVER_API_BASE_URL: RIVER_BASE,
        RIVER_API_KEY: 'fixture-r',
        TRANSLATE_MODEL_CACHE_TTL_MS: '600000'
      },
      fetchImpl: async () => {
        modelCalls += 1;
        if (modelCalls === 1) return failures[i]();
        return singleUseJsonResponse(200, { data: [{ id: 'river-recovered' }] });
      }
    });
    const first = await registry.getProviderState('river');
    assert.equal(first.status, 'error');
    const second = await registry.getProviderState('river');
    assert.equal(second.status, 'ok');
    assert.equal(second.selected, 'river-recovered');
    assert.equal(modelCalls, 2);
  }

  // 2. Empty, echo, and partial outputs are never cached across consecutive requests; cache keys do not collide.
  let mode = 'empty';
  let riverCalls = 0;
  const gateway = await startGateway(
    {
      TRANSLATE_PROVIDER: 'river',
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: 'fixture-r',
      RIVER_MODEL: 'river-cache-test'
    },
    async (_url, init) => {
      riverCalls += 1;
      const body = JSON.parse(init.body);
      const input = body.messages[1].content;
      const system = body.messages[0].content;
      if (mode === 'empty') return singleUseJsonResponse(200, { choices: [{ message: { content: '   ' } }] });
      if (mode === 'echo') return singleUseJsonResponse(200, { choices: [{ message: { content: input } }] });
      if (mode === 'partial' && input.includes('最后请大家')) {
        return singleUseJsonResponse(200, { choices: [{ message: { content: input } }] });
      }
      if (system.includes('to English')) {
        return singleUseJsonResponse(200, { choices: [{ message: { content: `EN:${riverCalls}:ok` } }] });
      }
      if (system.includes('Glossary')) {
        return singleUseJsonResponse(200, { choices: [{ message: { content: `GLOSS:${riverCalls}:ok` } }] });
      }
      return singleUseJsonResponse(200, { choices: [{ message: { content: `VI:${riverCalls}:ok` } }] });
    }
  );
  t.after(gateway.close);

  await silenceWarnings(async () => {
    const emptyRes = await postJson(gateway.port, '/translate', { text: ZH_140, source: 'zh', target: 'vi' });
    assert.equal(emptyRes.json.matched, false);
    assert.equal(emptyRes.json.translatedText, '');

    mode = 'echo';
    const echoRes = await postJson(gateway.port, '/translate', { text: ZH_140, source: 'zh', target: 'vi' });
    assert.equal(echoRes.json.matched, false);
    assert.equal(echoRes.json.translatedText, '');

    mode = 'partial';
    const partialRes = await postJson(gateway.port, '/translate', { text: ZH_140, source: 'zh', target: 'vi' });
    assert.equal(partialRes.json.matched, true);
    assert.equal(partialRes.json.fallback, true);
    assert.ok(partialRes.json.translatedText.includes('最后请大家'));

    // Next identical request must NOT serve cached empty/echo/partial output.
    mode = 'ok';
    const recovered = await postJson(gateway.port, '/translate', { text: ZH_140, source: 'zh', target: 'vi' });
    assert.equal(recovered.json.matched, true);
    assert.equal(recovered.json.fallback, false);
    assert.ok(!recovered.json.translatedText.includes('最后请大家'));

    // Target and glossary variations must produce distinct fresh translations (no key collision).
    const asEn = await postJson(gateway.port, '/translate', { text: ZH_140, source: 'zh', target: 'en' });
    assert.ok(asEn.json.translatedText.startsWith('EN:'));
    const withGlossary = await postJson(gateway.port, '/translate', {
      text: ZH_140,
      source: 'zh',
      target: 'vi',
      glossary: { '客户': 'khách hàng' }
    });
    assert.ok(withGlossary.json.translatedText.startsWith('GLOSS:'));
  });
});

test('repeat 1..5: cooldown after 429 on chunk 3 falls through to google for identical, varied and conversation turns', async (t) => {
  let riverCalls = 0;
  const gateway = await startGateway(
    {
      TRANSLATE_PROVIDER: 'auto',
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: 'fixture-r',
      GOOGLE_TRANSLATE_API_KEY: 'fixture-g'
    },
    async (url, init = {}) => {
      const u = String(url);
      if (init.method === 'GET' && u.endsWith('/models')) {
        return singleUseJsonResponse(200, { data: [{ id: 'river-ultra' }] });
      }
      if (u === GOOGLE_URL) {
        const q = JSON.parse(init.body).q;
        return singleUseJsonResponse(200, { data: { translations: [{ translatedText: `G_VI:${q.slice(0, 6)}` }] } });
      }
      riverCalls += 1;
      if (riverCalls === 3) return singleUseJsonResponse(429, { error: 'rate limit' });
      const content = JSON.parse(init.body).messages[1].content;
      return singleUseJsonResponse(200, { choices: [{ message: { content: `R_VI:${content.slice(0, 6)}` } }] });
    }
  );
  t.after(gateway.close);

  await silenceWarnings(async () => {
    const seq = [
      ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }, 'river'],
      ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }, 'google'],
      ['/translate', { text: ZH_ALT, source: 'zh', target: 'vi' }, 'google'],
      ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }, 'google'],
      ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }, 'google'],
      ['/translate', { text: ZH_140, source: 'zh', target: 'vi' }, 'google'],
      ['/api/conversation/turn', { text: ZH_140, partnerLang: 'zh' }, 'google']
    ];
    for (const [reqPath, payload, expectedProvider] of seq) {
      const res = await postJson(gateway.port, reqPath, payload);
      assert.equal(res.status, 200);
      assert.equal(res.json.matched, true);
      assert.equal(res.json.provider, expectedProvider);
      assert.equal(res.json.fallback, true);
      assert.ok(res.json.translatedText.length > 0);
      assert.equal(webValidTranslation(res.json, payload.text, 'zh', 'vi'), true);
    }
  });
});

test('repeat 1..5: single cooling model with no fallback probes half-open and clears cooldown on recovery', async (t) => {
  let riverCalls = 0;
  const gateway = await startGateway(
    {
      TRANSLATE_PROVIDER: 'auto',
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: 'fixture-r',
      TRANSLATE_MODEL_COOLDOWN_MS: '60000'
    },
    async (url, init = {}) => {
      const u = String(url);
      if (init.method === 'GET' && u.endsWith('/models')) {
        return singleUseJsonResponse(200, { data: [{ id: 'river-only' }] });
      }
      riverCalls += 1;
      // Fail chunk 3 once with 429 to put river-only into 60s cooldown, then succeed on all later calls.
      if (riverCalls === 3) return singleUseJsonResponse(429, { error: 'transient 429' });
      const content = JSON.parse(init.body).messages[1].content;
      return singleUseJsonResponse(200, { choices: [{ message: { content: `R_OK:${content.slice(0, 6)}` } }] });
    }
  );
  t.after(gateway.close);

  await silenceWarnings(async () => {
    for (const text of [ZH_140, ZH_140, ZH_ALT, ZH_140, ZH_140, ZH_140]) {
      const res = await postJson(gateway.port, '/translate', { text, source: 'zh', target: 'vi' });
      assert.equal(res.status, 200);
      assert.equal(res.json.matched, true);
      assert.equal(res.json.provider, 'river');
      assert.equal(res.json.model, 'river-only');
      assert.equal(webValidTranslation(res.json, text, 'zh', 'vi'), true);
    }
  });
});

test('repeat 1..5: echo does not markSuccess and falls through river -> freemodel -> google -> libre', async (t) => {
  const visited = [];
  const gateway = await startGateway(
    {
      TRANSLATE_PROVIDER: 'river',
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: 'fixture-r',
      RIVER_MODEL: 'river-1',
      FREEMODEL_API_BASE_URL: FREEMODEL_BASE,
      FREEMODEL_API_KEY: 'fixture-fm',
      FREEMODEL_MODEL: 'fm-1',
      GOOGLE_TRANSLATE_API_KEY: 'fixture-g',
      TRANSLATE_API_URL: LIBRE_URL
    },
    async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith(RIVER_BASE)) {
        visited.push('river');
        const content = JSON.parse(init.body).messages[1].content;
        return singleUseJsonResponse(200, { choices: [{ message: { content } }] }); // echo
      }
      if (u.startsWith(FREEMODEL_BASE)) {
        visited.push('freemodel');
        return singleUseJsonResponse(200, { choices: [{ message: { content: '  ' } }] }); // empty
      }
      if (u === GOOGLE_URL) {
        visited.push('google');
        return singleUseJsonResponse(503, { error: 'busy' });
      }
      if (u === LIBRE_URL) {
        visited.push('libre');
        const q = JSON.parse(init.body).q;
        return singleUseJsonResponse(200, { translatedText: `LIBRE_VI:${q.slice(0, 6)}` });
      }
      throw new Error(`unexpected ${u}`);
    }
  );
  t.after(gateway.close);

  await silenceWarnings(async ({ warnings } = {}) => {
    void warnings;
    const res = await postJson(gateway.port, '/translate', { text: ZH_140, source: 'zh', target: 'vi' });
    assert.equal(res.status, 200);
    assert.equal(res.json.matched, true);
    assert.equal(res.json.provider, 'libre');
    assert.equal(res.json.fallback, true);
    assert.equal(webValidTranslation(res.json, ZH_140, 'zh', 'vi'), true);
    assert.deepEqual(visited.slice(0, 4), ['river', 'freemodel', 'google', 'libre']);
  });

  // Also ensure echo in auto mode does NOT call markSuccess on the echoing model.
  const registry = createModelRegistry({
    env: {
      TRANSLATE_PROVIDER: 'auto',
      RIVER_API_BASE_URL: RIVER_BASE,
      RIVER_API_KEY: 'fixture-r'
    },
    fetchImpl: async () => singleUseJsonResponse(200, { data: [{ id: 'river-ultra' }, { id: 'river-pro' }] })
  });
  let markSuccessCalls = 0;
  const origMarkSuccess = registry.markSuccess;
  const succeededModels = [];
  registry.markSuccess = (p, m) => {
    markSuccessCalls += 1;
    succeededModels.push(`${p}:${m}`);
    return origMarkSuccess(p, m);
  };
  await silenceWarnings(async () => {
    const res = await translateText(
      { text: ZH_140, source: 'zh', target: 'vi' },
      {
        env: { ...BASE_ENV, TRANSLATE_PROVIDER: 'auto', RIVER_API_BASE_URL: RIVER_BASE, RIVER_API_KEY: 'fixture-r' },
        registry,
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(init.body);
          const input = body.messages[1].content;
          if (body.model === 'river-ultra') {
            return singleUseJsonResponse(200, { choices: [{ message: { content: input } }] });
          }
          return singleUseJsonResponse(200, { choices: [{ message: { content: `PRO:${input.slice(0, 6)}` } }] });
        }
      }
    );
    assert.equal(res.matched, true);
    assert.equal(res.provider, 'river');
    assert.equal(res.model, 'river-pro');
    assert.ok(markSuccessCalls > 0);
    assert.ok(succeededModels.every((id) => id === 'river:river-pro'));
  });
});

test('repeat 1..5: FreeModel RPM=4 and concurrency=1 fall through to google/libre without emptying', async (t) => {
  // RPM=4 exhausted by req1 (4 chunks); req2..5 and varied input succeed on google.
  const rpmGateway = await startGateway(
    {
      TRANSLATE_PROVIDER: 'freemodel',
      FREEMODEL_API_BASE_URL: FREEMODEL_BASE,
      FREEMODEL_API_KEY: 'fixture-fm',
      FREEMODEL_MODEL: 'free-zh',
      FREEMODEL_MAX_RPM: '4',
      GOOGLE_TRANSLATE_API_KEY: 'fixture-g'
    },
    async (url, init = {}) => {
      if (String(url) === GOOGLE_URL) {
        const q = JSON.parse(init.body).q;
        return singleUseJsonResponse(200, { data: { translations: [{ translatedText: `G_VI:${q.slice(0, 6)}` }] } });
      }
      const input = JSON.parse(init.body).messages[1].content;
      return singleUseJsonResponse(200, { choices: [{ message: { content: `FM_VI:${input.slice(0, 6)}` } }] });
    }
  );
  t.after(rpmGateway.close);

  await silenceWarnings(async () => {
    const r1 = await postJson(rpmGateway.port, '/translate', { text: ZH_140, source: 'zh', target: 'vi' });
    assert.equal(r1.json.matched, true);
    assert.equal(r1.json.provider, 'freemodel');
    for (const text of [ZH_140, ZH_ALT, ZH_140, ZH_140, ZH_140]) {
      const r = await postJson(rpmGateway.port, '/translate', { text, source: 'zh', target: 'vi' });
      assert.equal(r.json.matched, true);
      assert.equal(r.json.provider, 'google');
      assert.equal(r.json.fallback, true);
      assert.equal(webValidTranslation(r.json, text, 'zh', 'vi'), true);
    }
  });

  // Concurrency=1 overlapping request falls through to libre immediately.
  let releaseFirst;
  const firstStarted = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let finishFirst;
  const concGateway = await startGateway(
    {
      TRANSLATE_PROVIDER: 'freemodel',
      FREEMODEL_API_BASE_URL: FREEMODEL_BASE,
      FREEMODEL_API_KEY: 'fixture-fm',
      FREEMODEL_MODEL: 'free-zh',
      FREEMODEL_MAX_CONCURRENT: '1',
      TRANSLATE_API_URL: LIBRE_URL
    },
    async (url, init = {}) => {
      if (String(url) === LIBRE_URL) {
        const q = JSON.parse(init.body).q;
        return singleUseJsonResponse(200, { translatedText: `LIBRE:${q}` });
      }
      releaseFirst();
      await new Promise((resolve) => { finishFirst = resolve; });
      const input = JSON.parse(init.body).messages[1].content;
      return singleUseJsonResponse(200, { choices: [{ message: { content: `FM:${input}` } }] });
    }
  );
  t.after(concGateway.close);

  await silenceWarnings(async () => {
    const p1 = postJson(concGateway.port, '/translate', { text: '你好世界', source: 'zh', target: 'vi' });
    await firstStarted;
    const r2 = await postJson(concGateway.port, '/translate', { text: '早上好朋友', source: 'zh', target: 'vi' });
    finishFirst();
    const r1 = await p1;
    assert.equal(r1.json.matched, true);
    assert.equal(r1.json.provider, 'freemodel');
    assert.equal(r2.json.matched, true);
    assert.equal(r2.json.provider, 'libre');
  });
});

test('transient retry after backoff recovers; fatal 4xx fails fast; abort propagates during backoff sleep', async (t) => {
  // 1. Single provider transient empty_response / 503 recovers on bounded retry.
  let attempts = 0;
  const retryRes = await silenceWarnings(() =>
    translateText(
      { text: '你好', source: 'zh', target: 'vi' },
      {
        env: {
          ...BASE_ENV,
          TRANSLATE_PROVIDER: 'river',
          RIVER_API_BASE_URL: RIVER_BASE,
          RIVER_API_KEY: 'fixture-r',
          RIVER_MODEL: 'river-retry'
        },
        retryBaseMs: 5,
        fetchImpl: async () => {
          attempts += 1;
          if (attempts === 1) return singleUseJsonResponse(200, { choices: [{ message: { content: '' } }] });
          return singleUseJsonResponse(200, { choices: [{ message: { content: 'Xin chào' } }] });
        }
      }
    )
  );
  assert.equal(retryRes.result.matched, true);
  assert.equal(retryRes.result.translatedText, 'Xin chào');
  assert.equal(attempts, 2);

  // 2. Fatal 4xx fails fast without falling through to freemodel/google/libre.
  for (const status of [400, 401, 403, 422]) {
    let calls = 0;
    const fatalGateway = await startGateway(
      {
        TRANSLATE_PROVIDER: 'river',
        RIVER_API_BASE_URL: RIVER_BASE,
        RIVER_API_KEY: 'fixture-r',
        RIVER_MODEL: 'river-fatal',
        FREEMODEL_API_BASE_URL: FREEMODEL_BASE,
        FREEMODEL_API_KEY: 'fixture-fm',
        FREEMODEL_MODEL: 'fm-unused',
        GOOGLE_TRANSLATE_API_KEY: 'fixture-g',
        TRANSLATE_API_URL: LIBRE_URL
      },
      async () => {
        calls += 1;
        return singleUseJsonResponse(status, { error: 'fatal' });
      }
    );
    try {
      const { result } = await silenceWarnings(() =>
        postJson(fatalGateway.port, '/translate', { text: ZH_140, source: 'zh', target: 'vi' })
      );
      assert.equal(result.status, 502);
      assert.equal(calls, 1, `status ${status} must fail fast in 1 call`);
    } finally {
      await fatalGateway.close();
    }
  }

  // 3. Abort during retry backoff sleep rejects immediately with signal.reason.
  const ac = new AbortController();
  const reason = new Error('abort_during_backoff');
  let abortAttempts = 0;
  await silenceWarnings(async () => {
    await assert.rejects(
      () =>
        translateText(
          { text: '你好', source: 'zh', target: 'vi', signal: ac.signal },
          {
            env: {
              ...BASE_ENV,
              TRANSLATE_PROVIDER: 'river',
              RIVER_API_BASE_URL: RIVER_BASE,
              RIVER_API_KEY: 'fixture-r',
              RIVER_MODEL: 'river-abort'
            },
            retryBaseMs: 200,
            fetchImpl: async () => {
              abortAttempts += 1;
              setTimeout(() => ac.abort(reason), 15);
              return singleUseJsonResponse(503, { error: 'temp' });
            }
          }
        ),
      (err) => err === reason
    );
  });
  assert.equal(abortAttempts, 1);
  void t;
});

function createUiTestHarness(fetchImpl) {
  const elements = new Map();
  const makeElement = (tag, id) => {
    const listeners = {};
    const attrs = {};
    const classes = new Set();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id: id || '',
      value: '',
      textContent: '',
      innerHTML: '',
      className: '',
      hidden: false,
      disabled: false,
      dataset: {},
      style: {},
      children: [],
      parentNode: null,
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        toggle: (name, force) => {
          const on = force === undefined ? !classes.has(name) : Boolean(force);
          if (on) classes.add(name);
          else classes.delete(name);
          return on;
        },
        contains: (name) => classes.has(name)
      },
      setAttribute: (name, value) => {
        attrs[name] = String(value);
        if (name === 'id') el.id = String(value);
      },
      getAttribute: (name) => (name in attrs ? attrs[name] : null),
      addEventListener: (type, fn) => {
        (listeners[type] = listeners[type] || []).push(fn);
      },
      removeEventListener: () => {},
      appendChild: (child) => {
        el.children.push(child);
        if (child) child.parentNode = el;
        return child;
      },
      remove: () => {},
      click: () => {
        for (const fn of listeners.click || []) fn({ preventDefault() {}, stopPropagation() {} });
      },
      focus: () => {},
      select: () => {}
    };
    return el;
  };
  const document = {
    hidden: false,
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, makeElement('div', id));
      return elements.get(id);
    },
    createElement: (tag) => makeElement(tag),
    body: makeElement('body'),
    addEventListener: () => {},
    execCommand: () => false
  };
  elements.set('source-lang', makeElement('select', 'source-lang'));
  elements.set('target-lang', makeElement('select', 'target-lang'));
  elements.set('partner-lang', makeElement('select', 'partner-lang'));
  elements.get('source-lang').value = 'zh';
  elements.get('target-lang').value = 'vi';
  elements.get('partner-lang').value = 'zh';
  document.getElementById('btn-replay-translation').disabled = true;
  document.getElementById('btn-conv-replay-latest').disabled = true;

  const utterances = [];
  class FakeUtterance {
    constructor(text) { this.text = text; this.lang = ''; this.onend = null; }
  }
  const windowObj = {
    speechSynthesis: { getVoices: () => [], addEventListener: () => {}, cancel: () => {}, speak: (u) => utterances.push(u) },
    SpeechSynthesisUtterance: FakeUtterance,
    screen: { width: 390, height: 844 },
    devicePixelRatio: 2,
    location: { href: 'http://localhost:3000/', origin: 'http://localhost:3000' },
    addEventListener: () => {}
  };
  windowObj.window = windowObj;

  const timers = new Set();
  const intervals = new Set();
  const sandbox = {
    window: windowObj,
    document,
    navigator: { userAgent: 'test', platform: 'Linux', maxTouchPoints: 0, language: 'vi-VN', languages: ['vi-VN'] },
    fetch: fetchImpl,
    console,
    AbortController,
    SpeechSynthesisUtterance: FakeUtterance,
    setTimeout: (fn, ms, ...args) => {
      const timer = setTimeout(() => { timers.delete(timer); fn(...args); }, ms);
      timers.add(timer);
      timer.unref?.();
      return timer;
    },
    clearTimeout: (timer) => { timers.delete(timer); clearTimeout(timer); },
    setInterval: (fn, ms, ...args) => {
      const id = setInterval(() => fn(...args), ms);
      intervals.add(id);
      id.unref?.();
      return id;
    },
    clearInterval: (id) => { intervals.delete(id); clearInterval(id); }
  };
  const cleanup = () => {
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
    timers.clear();
    intervals.clear();
  };
  const html = fs.readFileSync(WEB_INDEX, 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '../web/session-warning.js'), 'utf8') + '\n' + html.match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInContext(script, vm.createContext(sandbox), { filename: 'web-index-inline.js' });
  return { elements, utterances, cleanup };
}

async function flushAsync() {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test('ui-guard: consecutive translations render, empty shows retry cue, stale responses ignored, session poll race prevented', async (t) => {
  const translateHandlers = [];
  const convHandlers = [];
  let resolveSlowSession = null;
  let loginDone = false;

  const ui = createUiTestHarness(async (url, init = {}) => {
    const u = String(url);
    if (u === '/api/auth/session') {
      return new Promise((resolve) => {
        resolveSlowSession = resolve;
      });
    }
    if (u === '/api/auth/login') {
      loginDone = true;
      return singleUseJsonResponse(200, {
        authenticated: true,
        scope: 'translate',
        expiresAt: new Date(Date.now() + 600000).toISOString()
      });
    }
    if (u === '/api/device/detect') {
      return singleUseJsonResponse(200, { device: { classification: 'phone', os: {}, browser: {}, capabilities: {} } });
    }
    if (u === '/translate') {
      const handler = translateHandlers.shift();
      return handler(JSON.parse(init.body), init);
    }
    if (u === '/api/conversation/turn') {
      const handler = convHandlers.shift();
      return handler(JSON.parse(init.body), init);
    }
    throw new Error(`unexpected fetch ${u}`);
  });
  t.after(ui.cleanup);

  // 1. Session/status poll race: late unauthenticated /api/auth/session cannot clobber newer login state.
  ui.elements.get('provision-token').value = 'tok-valid-123456';
  ui.elements.get('btn-auth-login').click();
  await flushAsync();
  assert.equal(loginDone, true);
  assert.equal(ui.elements.get('btn-auth-logout').hidden, false);
  resolveSlowSession(singleUseJsonResponse(200, { authenticated: false, scope: null, expiresAt: null }));
  await flushAsync();
  assert.equal(ui.elements.get('btn-auth-logout').hidden, false, 'stale session poll must not log out UI');

  // 2. Five consecutive translations (identical + varied) render each result cleanly and keep button enabled.
  for (let i = 1; i <= 5; i += 1) {
    const text = i === 2 ? ZH_ALT : ZH_140;
    translateHandlers.push(() =>
      singleUseJsonResponse(200, {
        matched: true,
        source: 'zh',
        target: 'vi',
        provider: 'river',
        fallback: false,
        translatedText: `Bản dịch lần ${i}`
      })
    );
    ui.elements.get('manual-text').value = text;
    ui.elements.get('btn-manual').click();
    await flushAsync();
    assert.equal(ui.elements.get('translation').textContent, `Bản dịch lần ${i}`);
    assert.equal(ui.elements.get('btn-replay-translation').disabled, false);
    assert.equal(ui.elements.get('btn-manual').disabled, false);
    assert.equal(ui.elements.get('status').textContent, 'Hoàn tất.');
  }

  // 3. Empty 2nd response shows explicit warn/retry cue instead of silently blanking, and retry succeeds.
  translateHandlers.push(() =>
    singleUseJsonResponse(200, {
      matched: false,
      source: 'zh',
      target: 'vi',
      provider: 'none',
      fallback: true,
      translatedText: ''
    })
  );
  const spokenBeforeEmpty = ui.utterances.length;
  ui.elements.get('manual-text').value = ZH_140;
  ui.elements.get('btn-manual').click();
  await flushAsync();
  assert.equal(ui.elements.get('translation').textContent, '');
  assert.equal(ui.elements.get('btn-replay-translation').disabled, true);
  assert.equal(ui.elements.get('btn-manual').disabled, false);
  assert.match(ui.elements.get('status').className, /warn/);
  assert.match(ui.elements.get('status').textContent, /thử lại/i);
  assert.equal(ui.utterances.length, spokenBeforeEmpty);

  translateHandlers.push(() =>
    singleUseJsonResponse(200, {
      matched: true,
      source: 'zh',
      target: 'vi',
      provider: 'google',
      fallback: true,
      translatedText: 'Bản dịch sau khi thử lại'
    })
  );
  ui.elements.get('btn-manual').click();
  await flushAsync();
  assert.equal(ui.elements.get('translation').textContent, 'Bản dịch sau khi thử lại');
  assert.equal(ui.elements.get('btn-replay-translation').disabled, false);

  // 4. Stale in-flight response cannot overwrite a newer rendered result.
  let resolveStale;
  translateHandlers.push(() => new Promise((resolve) => { resolveStale = resolve; }));
  translateHandlers.push(() =>
    singleUseJsonResponse(200, {
      matched: true,
      source: 'zh',
      target: 'vi',
      provider: 'river',
      fallback: false,
      translatedText: 'Kết quả mới hơn'
    })
  );
  ui.elements.get('manual-text').value = ZH_140;
  ui.elements.get('btn-manual').click();
  ui.elements.get('manual-text').value = ZH_ALT;
  ui.elements.get('btn-manual').click();
  await flushAsync();
  assert.equal(ui.elements.get('translation').textContent, 'Kết quả mới hơn');
  resolveStale(
    singleUseJsonResponse(200, {
      matched: true,
      source: 'zh',
      target: 'vi',
      provider: 'river',
      fallback: false,
      translatedText: 'Kết quả cũ bị ghi đè'
    })
  );
  await flushAsync();
  assert.equal(ui.elements.get('translation').textContent, 'Kết quả mới hơn');

  // 5. Conversation turn resets busy/state on partner language mismatch and shows retry cue on empty.
  let resolveConvMismatch;
  convHandlers.push(() => new Promise((resolve) => { resolveConvMismatch = resolve; }));
  ui.elements.get('conv-manual').value = ZH_140;
  ui.elements.get('btn-conv-send').click();
  ui.elements.get('partner-lang').value = 'en';
  resolveConvMismatch(
    singleUseJsonResponse(200, {
      matched: true,
      source: 'zh',
      detectedSource: 'zh',
      target: 'vi',
      nextListenLang: 'vi',
      provider: 'river',
      fallback: false,
      translatedText: 'Stale partner mismatch'
    })
  );
  await flushAsync();
  assert.equal(ui.elements.get('conv-log').children.length, 0);

  ui.elements.get('partner-lang').value = 'zh';
  convHandlers.push(() =>
    singleUseJsonResponse(200, {
      matched: false,
      source: 'zh',
      detectedSource: 'zh',
      target: 'vi',
      nextListenLang: 'vi',
      provider: 'none',
      fallback: true,
      translatedText: ''
    })
  );
  ui.elements.get('conv-manual').value = ZH_140;
  ui.elements.get('btn-conv-send').click();
  await flushAsync();
  assert.match(ui.elements.get('conv-status').className, /warn/);
  assert.match(ui.elements.get('conv-status').textContent, /thử lại/i);

  convHandlers.push(() =>
    singleUseJsonResponse(200, {
      matched: true,
      source: 'zh',
      detectedSource: 'zh',
      target: 'vi',
      nextListenLang: 'vi',
      provider: 'google',
      fallback: true,
      translatedText: 'Hội thoại phục hồi'
    })
  );
  ui.elements.get('conv-manual').value = ZH_140;
  ui.elements.get('btn-conv-send').click();
  await flushAsync();
  assert.equal(ui.elements.get('conv-log').children.length, 1);
  assert.equal(ui.elements.get('conv-latest-trans').textContent, 'Hội thoại phục hồi');
});
