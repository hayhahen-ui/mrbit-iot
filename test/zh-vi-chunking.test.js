'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  createServer,
  translateText,
  splitZhForTranslation
} = require('../server/gateway');
const { createModelRegistry } = require('../server/models');

const RIVER_BASE = 'https://river.example.test/v1';
const FREEMODEL_BASE = 'https://freemodel.example.test/v1';
const RIVER_KEY = 'fixture-river-zh-vi-0001';
const FREEMODEL_KEY = 'fixture-freemodel-zh-vi-0002';

const ZH_PARAGRAPH =
  '今天天气非常好，我们早上八点一起去机场接客户。见面以后，我们先去会议室讨论合作项目，认真确认产品规格、交货时间、付款方式和售后服务；如果对方还有其他问题，我们可以在下午继续沟通并整理详细的会议纪要！最后请大家把更新后的报价单和合同草案发给项目经理，确保明天上午以前能够顺利完成所有准备工作，大家辛苦了！';

const WALK = [
  ['今天早上我和家人一起去公园散步我们沿着河边的小路慢慢往前走去', 'Sáng nay tôi cùng gia đình đi dạo trong công viên dọc theo con đường nhỏ ven sông.'],
  ['我们看见许多孩子在草地上放风筝还有几位老人在大树下开心地聊天', 'Chúng tôi thấy nhiều trẻ em thả diều trên bãi cỏ và vài cụ già trò chuyện vui vẻ dưới gốc cây.'],
  ['中午我们在附近的小餐馆吃了一顿简单的午饭然后一起去附近的书店', 'Buổi trưa chúng tôi ăn một bữa đơn giản ở quán gần đó rồi cùng đi hiệu sách.'],
  ['我们给孩子们买了几本有趣的故事书下午回家的时候突然下起了小雨', 'Chúng tôi mua vài cuốn truyện thú vị cho các con. Chiều về trời bất chợt đổ mưa nhẹ.'],
  ['我们坐在窗边一边喝茶一边听雨觉得非常开心', 'Chúng tôi vui vẻ ngồi bên cửa sổ uống trà và nghe mưa.']
];
const UNPUNCTUATED = WALK.map(([zh]) => zh).join('');

const BASE_ENV = {
  TRANSLATE_RATE_LIMIT_MAX: '1000',
  TRANSLATE_RATE_LIMIT_GLOBAL_MAX: '10000',
  TRANSLATE_RATE_LIMIT_WINDOW_MS: '60000',
  TRANSLATE_TIMEOUT_MS: '800',
  TRANSLATE_TOTAL_TIMEOUT_MS: '5000',
  TRANSLATE_MODEL_CACHE_TTL_MS: '600000',
  TRANSLATE_MODEL_COOLDOWN_MS: '600000'
};

function riverEnv(extra = {}) {
  return {
    ...BASE_ENV,
    TRANSLATE_PROVIDER: 'river',
    RIVER_API_BASE_URL: RIVER_BASE,
    RIVER_API_KEY: RIVER_KEY,
    RIVER_MODEL: 'river-zh-test',
    ...extra
  };
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload
  };
}

// Mirrors validTranslation() in web/index.html.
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

function fakeViMap(input, index) {
  const dict = {
    '今天天气非常好，我们早上八点一起去机场接客户。':
      'Hôm nay thời tiết rất đẹp, sáng nay tám giờ chúng tôi cùng ra sân bay đón khách.',
    '见面以后，我们先去会议室讨论合作项目，认真确认产品规格、交货时间、付款方式和售后服务；':
      'Sau khi gặp, chúng tôi vào phòng họp bàn dự án hợp tác, xác nhận kỹ thông số, giao hàng, thanh toán và hậu mãi;',
    '如果对方还有其他问题，我们可以在下午继续沟通并整理详细的会议纪要！':
      'Nếu đối tác còn câu hỏi khác, chúng ta có thể trao đổi tiếp buổi chiều và lập biên bản chi tiết!',
    '最后请大家把更新后的报价单和合同草案发给项目经理，确保明天上午以前能够顺利完成所有准备工作，大家辛苦了！':
      'Cuối cùng xin gửi báo giá và dự thảo hợp đồng đã cập nhật cho quản lý dự án để hoàn tất chuẩn bị trước sáng mai!'
  };
  return dict[input] || `Bản dịch đoạn ${index + 1}`;
}

async function startGateway(env, fetchImpl) {
  const server = createServer({ env, fetchImpl });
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
        res.on('data', (chunk) => chunks.push(chunk));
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

test('splitZhForTranslation: giữ nguyên câu ngắn, tách theo 。！？；，、 có giới hạn độ dài và trần số chunk', () => {
  assert.ok(Array.from(ZH_PARAGRAPH).length >= 140);

  const shortZh = '你好，今天天气怎么样？';
  assert.deepEqual(splitZhForTranslation(shortZh), [shortZh]);

  const chunks = splitZhForTranslation(ZH_PARAGRAPH);
  assert.equal(chunks.length, 4);
  for (const chunk of chunks) {
    assert.ok(Array.from(chunk).length <= 60, `chunk quá dài: ${chunk}`);
    assert.match(chunk, /[。！？；，、]$/);
  }
  assert.equal(chunks.join(''), ZH_PARAGRAPH);

  const quoted =
    '他说：“今天必须完成所有检查！”然后继续说道：“明天早上八点准时出发。”接着大家开始整理会议资料、核对预算清单、确认车辆安排；最后项目经理提醒每个人仔细检查护照和机票信息，确保没有任何遗漏。';
  const quotedChunks = splitZhForTranslation(quoted);
  assert.ok(quotedChunks.length >= 2);
  assert.ok(quotedChunks.every((c) => Array.from(c).length <= 60));
  assert.ok(!quotedChunks.some((c) => !/[\p{L}\p{N}]/u.test(c)));
  assert.equal(quotedChunks.join(''), quoted);

  // Surrogate pair (U+20000 𠀀) must never be split across UTF-16 code units.
  const noPunct = '𠀀'.repeat(145);
  const hardChunks = splitZhForTranslation(noPunct);
  assert.deepEqual(
    hardChunks.map((c) => Array.from(c).length),
    [60, 60, 25]
  );
  assert.equal(hardChunks.join(''), noPunct);

  const huge = '今天我们讨论合作方案，确认交货日期。'.repeat(110);
  const hugeChunks = splitZhForTranslation(huge);
  assert.ok(hugeChunks.length <= 20, `quá nhiều chunk: ${hugeChunks.length}`);
  assert.equal(hugeChunks.join(''), huge);
});

test('POST /translate và /api/conversation/turn: đoạn zh>=140 ký tự tách chunk, giữ thứ tự, trả tiếng Việt hợp lệ', async () => {
  const seenInputs = [];
  const fetchImpl = async (_url, init) => {
    const input = JSON.parse(init.body).messages[1].content;
    seenInputs.push(input);
    // Simulate upstream rejecting long segments (>80 chars) just like the bug repro.
    if (Array.from(input).length > 80) {
      return jsonResponse(200, { choices: [{ message: { content: '' } }] });
    }
    const idx = seenInputs.length - 1;
    return jsonResponse(200, {
      choices: [{ message: { content: fakeViMap(input, idx) } }]
    });
  };

  const gateway = await startGateway(riverEnv(), fetchImpl);
  try {
    const res = await postJson(gateway.port, '/translate', {
      text: ZH_PARAGRAPH,
      source: 'zh',
      target: 'vi'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.matched, true);
    assert.equal(res.json.provider, 'river');
    assert.equal(res.json.fallback, false);
    assert.equal(res.json.source, 'zh');
    assert.equal(res.json.target, 'vi');
    assert.ok(res.json.translatedText.length > 0);
    assert.notEqual(res.json.translatedText, 'Chưa có bản dịch phù hợp.');
    assert.equal(webValidTranslation(res.json, ZH_PARAGRAPH, 'zh', 'vi'), true);

    assert.equal(seenInputs.length, 4);
    assert.ok(seenInputs.every((c) => Array.from(c).length <= 60));
    assert.equal(seenInputs.join(''), ZH_PARAGRAPH);
    const pos1 = res.json.translatedText.indexOf('Hôm nay thời tiết rất đẹp');
    const pos2 = res.json.translatedText.indexOf('Sau khi gặp');
    const pos3 = res.json.translatedText.indexOf('Nếu đối tác còn câu hỏi khác');
    const pos4 = res.json.translatedText.indexOf('Cuối cùng xin gửi báo giá');
    assert.ok(pos1 >= 0 && pos1 < pos2 && pos2 < pos3 && pos3 < pos4);

    seenInputs.length = 0;
    const conv = await postJson(gateway.port, '/api/conversation/turn', {
      text: ZH_PARAGRAPH,
      partnerLang: 'zh'
    });
    assert.equal(conv.status, 200);
    assert.equal(conv.json.detectedSource, 'zh');
    assert.equal(conv.json.target, 'vi');
    assert.equal(conv.json.matched, true);
    assert.equal(webValidTranslation(conv.json, ZH_PARAGRAPH, 'zh', 'vi'), true);
    assert.equal(seenInputs.length, 4);

    // BCP-47 aliases (zh-Hant -> vi-VN) must trigger the same chunking path.
    seenInputs.length = 0;
    const alias = await postJson(gateway.port, '/translate', {
      text: ZH_PARAGRAPH,
      source: 'zh-Hant',
      target: 'vi-VN'
    });
    assert.equal(alias.status, 200);
    assert.equal(alias.json.matched, true);
    assert.equal(seenInputs.length, 4);
  } finally {
    await gateway.close();
  }
});

test('140 unpunctuated characters recover from empty and oversized chunks in both HTTP flows', async t => {
  assert.equal(UNPUNCTUATED.length, 140);
  const translations = new Map(WALK);
  const calls = [];
  const gateway = await startGateway(riverEnv(), async (_url, init) => {
    const input = JSON.parse(init.body).messages[1].content;
    calls.push(input);
    if (input.length > 35 && input.startsWith('中午')) return jsonResponse(413, {});
    const content = translations.get(input) ?? '';
    return jsonResponse(200, { choices: [{ message: { content } }] });
  });
  t.after(gateway.close);
  for (const [path, payload] of [
    ['/translate', { source: 'zh-Hans', target: 'vi' }],
    ['/api/conversation/turn', { partnerLang: 'zh', hintLang: 'zh' }]
  ]) {
    calls.length = 0;
    const response = await postJson(gateway.port, path, { ...payload, text: UNPUNCTUATED });
    assert.equal(response.status, 200);
    assert.equal(response.json.translatedText, WALK.map(([, vi]) => vi).join(' '));
    assert.equal(response.json.fallback, true);
    assert.ok(webValidTranslation(response.json, UNPUNCTUATED, 'zh', 'vi'));
    assert.deepEqual(calls.filter(input => translations.has(input)), [...translations.keys()]);
  }
});

test('longer unpunctuated text preserves a failed span and all later translations in order', async () => {
  const text = UNPUNCTUATED + '傍晚雨停了我们在家一起做了一顿丰盛的晚餐吃完晚饭以后孩子们高兴地给我们讲了两个故事';
  const chunks = splitZhForTranslation(text);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every(chunk => chunk.length >= 10 && chunk.length <= 60));
  const seen = [];
  const result = await translateText({ text, source: 'zh', target: 'vi' }, {
    env: riverEnv(),
    fetchImpl: async (_url, init) => {
      const input = JSON.parse(init.body).messages[1].content;
      seen.push(input);
      const content = chunks[1].includes(input) ? input : 'Phần ' + chunks.indexOf(input);
      return jsonResponse(200, { choices: [{ message: { content } }] });
    }
  });
  assert.equal(result.matched, true);
  assert.equal(result.fallback, true);
  assert.equal(result.translatedText, chunks.map((chunk, i) => i === 1 ? chunk : 'Phần ' + i).join(' '));
  assert.equal(seen.length, chunks.length + 2);
});

test('retries on long input leave room in the call budget for the final chunk', async () => {
  const text = UNPUNCTUATED.repeat(8) + '明天我们还会再来';
  const chunks = splitZhForTranslation(text);
  const seen = [];
  const result = await translateText({ text, source: 'zh', target: 'vi' }, {
    env: riverEnv(),
    fetchImpl: async (_url, init) => {
      const input = JSON.parse(init.body).messages[1].content;
      seen.push(input);
      const content = input.endsWith('明天我们还会再来') ? 'Ngày mai chúng tôi sẽ quay lại.' : '';
      return jsonResponse(200, { choices: [{ message: { content } }] });
    }
  });
  assert.ok(seen.length <= 24);
  assert.equal(seen.at(-1), chunks.at(-1));
  assert.equal(result.translatedText, chunks.slice(0, -1).join('') + ' Ngày mai chúng tôi sẽ quay lại.');
});

test('hard splits keep words and grapheme clusters intact', () => {
  for (const token of ['公园', '👨‍👩‍👧', 'e\u0301', 'MRBIT2026']) {
    const text = '𠀀'.repeat(59) + token + '今天下午去散步'.repeat(6);
    const chunks = splitZhForTranslation(text);
    assert.equal(chunks.join(''), text);
    assert.ok(chunks.some(chunk => chunk.includes(token)));
  }
});

test('short and punctuated zh→vi and unpunctuated zh→en retain their original request boundaries', async () => {
  for (const [text, target, expected] of [
    ['你好', 'vi', ['你好']],
    [ZH_PARAGRAPH, 'vi', splitZhForTranslation(ZH_PARAGRAPH)],
    [UNPUNCTUATED, 'en', [UNPUNCTUATED]]
  ]) {
    const seen = [];
    const result = await translateText({ text, source: 'zh', target }, {
      env: riverEnv(),
      fetchImpl: async (_url, init) => {
        const input = JSON.parse(init.body).messages[1].content;
        seen.push(input);
        return jsonResponse(200, { choices: [{ message: { content: fakeViMap(input, seen.length - 1) } }] });
      }
    });
    assert.deepEqual(seen, expected);
    assert.equal(result.fallback, false);
    assert.equal(result.translatedText, expected.map(fakeViMap).join(' '));
  }
});

test('per-chunk fallback: chunk lỗi giữ nguyên văn gốc rõ ràng, chunk khác vẫn dịch đúng thứ tự', async () => {
  const seen = [];
  const badChunk = '如果对方还有其他问题，我们可以在下午继续沟通并整理详细的会议纪要！';
  const result = await translateText(
    { text: ZH_PARAGRAPH, source: 'zh', target: 'vi' },
    {
      env: riverEnv(),
      fetchImpl: async (_url, init) => {
        const input = JSON.parse(init.body).messages[1].content;
        seen.push(input);
        if (input === badChunk || badChunk.includes(input)) {
          // Echo unchanged (triggers echo rejection) on the untranslatable chunk and its sub-parts.
          return jsonResponse(200, { choices: [{ message: { content: input } }] });
        }
        return jsonResponse(200, {
          choices: [{ message: { content: fakeViMap(input, seen.length - 1) } }]
        });
      }
    }
  );

  assert.equal(result.matched, true);
  assert.equal(result.fallback, true);
  assert.equal(result.provider, 'river');
  assert.equal(webValidTranslation(result, ZH_PARAGRAPH, 'zh', 'vi'), true);
  // Failed sub-parts collapse back to the exact original chunk with no injected spaces.
  assert.ok(result.translatedText.includes(badChunk));
  const pos1 = result.translatedText.indexOf('Hôm nay thời tiết rất đẹp');
  const posBad = result.translatedText.indexOf(badChunk);
  const pos4 = result.translatedText.indexOf('Cuối cùng xin gửi báo giá');
  assert.ok(pos1 >= 0 && pos1 < posBad && posBad < pos4);
});

test('per-chunk sub-split fallback: chunk gộp chứa 1 mệnh đề lỗi vẫn dịch được mệnh đề còn lại', async () => {
  const badPhrase = '专有代号无法翻译。';
  const input =
    '今天早上我们准时到达机场迎接重要客户。' +
    badPhrase +
    '接着大家一起前往会议室确认新的合作合同和交货计划，同时安排好翻译和记录工作。' +
    '下午我们会逐项检查产品质量和包装标准，保证所有流程符合出口要求并按时提交检验报告。' +
    '最后请负责人汇总今天的会议结果并通知全体成员明天继续跟进，确保所有事项按期落实并及时反馈进度。';
  assert.ok(Array.from(input).length >= 140);
  const initialChunks = splitZhForTranslation(input);
  assert.ok(
    initialChunks.some((c) => c.includes(badPhrase) && c !== badPhrase),
    `cần chunk gộp chứa mệnh đề lỗi, thực tế: ${JSON.stringify(initialChunks)}`
  );

  const result = await translateText(
    { text: input, source: 'zh', target: 'vi' },
    {
      env: riverEnv(),
      fetchImpl: async (_url, init) => {
        const chunk = JSON.parse(init.body).messages[1].content;
        if (chunk.includes('专有代号')) {
          return jsonResponse(200, { choices: [{ message: { content: '' } }] });
        }
        return jsonResponse(200, {
          choices: [{ message: { content: `VI:${chunk}` } }]
        });
      }
    }
  );

  assert.equal(result.matched, true);
  assert.equal(result.fallback, true);
  assert.ok(result.translatedText.includes('VI:今天早上我们准时到达机场迎接重要客户。'));
  assert.ok(result.translatedText.includes(badPhrase));
  assert.ok(result.translatedText.includes('VI:最后请负责人汇总今天的会议结果并通知全体成员明天继续跟进，确保所有事项按期落实并及时反馈进度。'));
  assert.equal(webValidTranslation(result, input, 'zh', 'vi'), true);
});

test('fail-closed khi mọi chunk đều lỗi; câu zh ngắn và các cặp ngôn ngữ khác giữ nguyên', async () => {
  // All chunks fail -> fail closed (matched=false, provider='none').
  const allFailed = await translateText(
    { text: ZH_PARAGRAPH, source: 'zh', target: 'vi' },
    {
      env: riverEnv(),
      fetchImpl: async () => jsonResponse(503, { error: 'down' })
    }
  );
  assert.equal(allFailed.matched, false);
  assert.equal(allFailed.provider, 'none');
  assert.equal(allFailed.fallback, true);
  assert.equal(allFailed.translatedText, '');

  // Short zh->vi stays a single call (unchanged).
  const shortCalls = [];
  const shortZh = '你好，今天天气非常好。';
  const shortRes = await translateText(
    { text: shortZh, source: 'zh', target: 'vi' },
    {
      env: riverEnv(),
      fetchImpl: async (_url, init) => {
        shortCalls.push(JSON.parse(init.body).messages[1].content);
        return jsonResponse(200, { choices: [{ message: { content: 'Xin chào, hôm nay trời rất đẹp.' } }] });
      }
    }
  );
  assert.deepEqual(shortCalls, [shortZh]);
  assert.equal(shortRes.matched, true);
  assert.equal(shortRes.fallback, false);

  // Other pairs (>=140 chars) stay a single call (unchanged).
  const longVi =
    'Hôm nay thời tiết rất đẹp, sáng sớm chúng tôi đi sân bay đón khách hàng quan trọng. Sau đó cả nhóm vào phòng họp thảo luận dự án hợp tác lâu dài và xác nhận lịch giao hàng cụ thể.'.repeat(
      1
    );
  assert.ok(longVi.length >= 140);
  const otherPairs = [
    { text: longVi, source: 'vi', target: 'zh' },
    { text: ZH_PARAGRAPH, source: 'zh', target: 'en' },
    { text: longVi, source: 'vi', target: 'en' }
  ];
  for (const req of otherPairs) {
    const calls = [];
    const res = await translateText(req, {
      env: riverEnv(),
      fetchImpl: async (_url, init) => {
        calls.push(JSON.parse(init.body).messages[1].content);
        return jsonResponse(200, { choices: [{ message: { content: 'translated-single' } }] });
      }
    });
    assert.equal(calls.length, 1, `${req.source}->${req.target} không được tách chunk`);
    assert.equal(res.translatedText, 'translated-single');
  }
});

test('tôn trọng giới hạn tần suất FreeModel, timeout tổng, abort signal, cache/cooldown và lỗi 4xx fatal', async () => {
  // 1. FreeModel RPM=1 stops subsequent chunk calls immediately after limit is hit.
  let fmCalls = 0;
  const fmRes = await translateText(
    { text: ZH_PARAGRAPH, source: 'zh', target: 'vi' },
    {
      env: {
        ...BASE_ENV,
        TRANSLATE_PROVIDER: 'freemodel',
        FREEMODEL_API_BASE_URL: FREEMODEL_BASE,
        FREEMODEL_API_KEY: FREEMODEL_KEY,
        FREEMODEL_MODEL: 'free-zh-model',
        FREEMODEL_MAX_RPM: '1',
        FREEMODEL_MAX_CONCURRENT: '1'
      },
      fetchImpl: async (_url, init) => {
        fmCalls += 1;
        const input = JSON.parse(init.body).messages[1].content;
        return jsonResponse(200, { choices: [{ message: { content: `VI:${input}` } }] });
      }
    }
  );
  assert.equal(fmCalls, 1);
  assert.equal(fmRes.matched, true);
  assert.equal(fmRes.fallback, true);
  assert.equal(fmRes.provider, 'freemodel');
  assert.ok(fmRes.translatedText.includes('VI:今天天气非常好'));

  // 2. Total timeout budget prevents issuing further chunks after deadline is nearly exhausted.
  let timeoutCalls = 0;
  const timeoutRes = await translateText(
    { text: ZH_PARAGRAPH, source: 'zh', target: 'vi', totalTimeoutMs: 400 },
    {
      env: riverEnv({ TRANSLATE_TIMEOUT_MS: '500', TRANSLATE_TOTAL_TIMEOUT_MS: '400' }),
      fetchImpl: async (_url, init) => {
        timeoutCalls += 1;
        const input = JSON.parse(init.body).messages[1].content;
        await new Promise((r) => setTimeout(r, 200));
        return jsonResponse(200, { choices: [{ message: { content: `VI:${input}` } }] });
      }
    }
  );
  assert.equal(timeoutCalls, 1);
  assert.equal(timeoutRes.matched, true);
  assert.equal(timeoutRes.fallback, true);

  // 3. Caller abort propagates signal.reason instead of returning partial fallback.
  const ac = new AbortController();
  const reason = new Error('caller_aborted_zh_vi');
  let abortCalls = 0;
  await assert.rejects(
    () =>
      translateText(
        { text: ZH_PARAGRAPH, source: 'zh', target: 'vi', signal: ac.signal },
        {
          env: riverEnv(),
          fetchImpl: (_url, init) => {
            abortCalls += 1;
            const input = JSON.parse(init.body).messages[1].content;
            if (abortCalls === 1) {
              return Promise.resolve(
                jsonResponse(200, { choices: [{ message: { content: `VI:${input}` } }] })
              );
            }
            return new Promise((_resolve, reject) => {
              init.signal.addEventListener('abort', () =>
                reject(new DOMException('Aborted', 'AbortError'))
              );
              setImmediate(() => ac.abort(reason));
            });
          }
        }
      ),
    (err) => err === reason
  );
  assert.equal(abortCalls, 2);

  // 4. Fatal 401 fails immediately without chunk-level retries or swallowing.
  let authCalls = 0;
  const authGateway = await startGateway(riverEnv(), async () => {
    authCalls += 1;
    return jsonResponse(401, { error: 'bad api key' });
  });
  try {
    const authRes = await postJson(authGateway.port, '/translate', {
      text: ZH_PARAGRAPH,
      source: 'zh',
      target: 'vi'
    });
    assert.equal(authRes.status, 502);
    assert.equal(authRes.json.code, 'upstream_auth_error');
    assert.equal(authCalls, 1);
  } finally {
    await authGateway.close();
  }

  // 5. provider=auto reuses cached /models discovery and respects cooldown across chunks.
  let modelsFetches = 0;
  const autoModelsCalled = [];
  const autoEnv = {
    ...BASE_ENV,
    TRANSLATE_PROVIDER: 'auto',
    RIVER_API_BASE_URL: RIVER_BASE,
    RIVER_API_KEY: RIVER_KEY,
    FREEMODEL_API_BASE_URL: FREEMODEL_BASE,
    FREEMODEL_API_KEY: FREEMODEL_KEY
  };
  const autoFetch = async (url, init = {}) => {
    const urlText = String(url);
    if (init.method === 'GET' && /\/models$/.test(urlText)) {
      modelsFetches += 1;
      if (urlText.startsWith(RIVER_BASE)) {
        return jsonResponse(200, { data: [{ id: 'river-ultra' }, { id: 'river-pro' }] });
      }
      return jsonResponse(200, { data: [] });
    }
    const body = JSON.parse(init.body);
    autoModelsCalled.push(body.model);
    const input = body.messages[1].content;
    if (body.model === 'river-ultra' && input.includes('见面以后')) {
      return jsonResponse(503, { error: 'overloaded' });
    }
    return jsonResponse(200, {
      choices: [{ message: { content: `VI:${input}` } }]
    });
  };
  const registry = createModelRegistry({ env: autoEnv, fetchImpl: autoFetch });
  const autoRes = await translateText(
    { text: ZH_PARAGRAPH, source: 'zh', target: 'vi' },
    { env: autoEnv, fetchImpl: autoFetch, registry }
  );
  assert.equal(autoRes.matched, true);
  assert.equal(modelsFetches, 2, 'chỉ discovery 1 lần cho river và 1 lần cho freemodel');
  assert.equal(registry.isCoolingDown('river', 'river-ultra'), true);
  // Chunk 1: river-ultra; Chunk 2: river-ultra(503)->river-pro; Chunk 3 & 4: river-pro (skip cooling river-ultra)
  assert.deepEqual(autoModelsCalled, [
    'river-ultra',
    'river-ultra',
    'river-pro',
    'river-pro',
    'river-pro'
  ]);
});

test('tương thích nhà cung cấp google và libre khi tách chunk zh->vi', async () => {
  for (const provider of ['google', 'libre']) {
    const seen = [];
    const env =
      provider === 'google'
        ? { ...BASE_ENV, TRANSLATE_PROVIDER: 'google', GOOGLE_TRANSLATE_API_KEY: 'fixture-g-key' }
        : { ...BASE_ENV, TRANSLATE_PROVIDER: 'libre', TRANSLATE_API_URL: 'https://libre.example.test/translate' };
    const res = await translateText(
      { text: ZH_PARAGRAPH, source: 'zh', target: 'vi' },
      {
        env,
        fetchImpl: async (_url, init) => {
          const input = JSON.parse(init.body).q;
          seen.push(input);
          if (provider === 'google') {
            return jsonResponse(200, { data: { translations: [{ translatedText: `VI:${input}` }] } });
          }
          return jsonResponse(200, { translatedText: `VI:${input}` });
        }
      }
    );
    assert.equal(res.matched, true, provider);
    assert.equal(res.provider, provider);
    assert.equal(seen.length, 4, provider);
    assert.equal(seen.join(''), ZH_PARAGRAPH, provider);
  }
});
