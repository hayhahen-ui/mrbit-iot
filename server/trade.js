'use strict';

const crypto = require('crypto');
const { journalStore } = require('./journal-store');

const DEFAULT_JOURNAL_MAX = 500;
const DEFAULT_NN_TIMEOUT_MS = 5000;
const DEFAULT_LLM_TIMEOUT_MS = 8000;
const VALID_VERDICTS = new Set(['allow_shadow', 'caution', 'reject_shadow']);

// Bảng ánh xạ tài sản/ký hiệu mặc định (Việt / Anh -> Mã chuẩn MT5 không hậu tố)
const DEFAULT_SYMBOL_ALIASES = [
  ['bảng anh', 'GBPUSD'],
  ['bang anh', 'GBPUSD'],
  ['đồng yên', 'USDJPY'],
  ['yên nhật', 'USDJPY'],
  ['yen nhat', 'USDJPY'],
  ['dầu thô', 'XTIUSD'],
  ['dau tho', 'XTIUSD'],
  ['crude oil', 'XTIUSD'],
  ['dow jones', 'US30'],
  ['xau/usd', 'XAUUSD'],
  ['xauusd', 'XAUUSD'],
  ['vàng', 'XAUUSD'],
  ['vang', 'XAUUSD'],
  ['gold', 'XAUUSD'],
  ['xau', 'XAUUSD'],
  ['xag/usd', 'XAGUSD'],
  ['xagusd', 'XAGUSD'],
  ['silver', 'XAGUSD'],
  ['bạc', 'XAGUSD'],
  ['bac', 'XAGUSD'],
  ['xag', 'XAGUSD'],
  ['eur/usd', 'EURUSD'],
  ['eurusd', 'EURUSD'],
  ['euro', 'EURUSD'],
  ['eur', 'EURUSD'],
  ['gbp/usd', 'GBPUSD'],
  ['gbpusd', 'GBPUSD'],
  ['bảng', 'GBPUSD'],
  ['bang', 'GBPUSD'],
  ['gbp', 'GBPUSD'],
  ['usd/jpy', 'USDJPY'],
  ['usdjpy', 'USDJPY'],
  ['yên', 'USDJPY'],
  ['yen', 'USDJPY'],
  ['jpy', 'USDJPY'],
  ['xti/usd', 'XTIUSD'],
  ['xtiusd', 'XTIUSD'],
  ['usoil', 'XTIUSD'],
  ['dầu', 'XTIUSD'],
  ['dau', 'XTIUSD'],
  ['oil', 'XTIUSD'],
  ['wti', 'XTIUSD'],
  ['xti', 'XTIUSD'],
  ['btc/usd', 'BTCUSD'],
  ['btcusd', 'BTCUSD'],
  ['bitcoin', 'BTCUSD'],
  ['btc', 'BTCUSD'],
  ['eth/usd', 'ETHUSD'],
  ['ethusd', 'ETHUSD'],
  ['ethereum', 'ETHUSD'],
  ['eth', 'ETHUSD'],
  ['nas100', 'NAS100'],
  ['nasdaq', 'NAS100'],
  ['ustec', 'NAS100'],
  ['us30', 'US30'],
  ['dj30', 'US30']
];

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildUnicodeWordRegex(phrase, flags = 'iu') {
  const pattern = escapeRegex(phrase.trim()).replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${pattern}(?![\\p{L}\\p{N}_])`, flags);
}

function loadSymbolResolver(env = process.env) {
  const aliasMap = new Map(DEFAULT_SYMBOL_ALIASES);
  const canonicalOverrides = new Map();

  const rawJson = String(env.SYMBOL_MAP_JSON || '').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          const cleanKey = String(k || '').trim().toLowerCase();
          const cleanVal = String(v || '').trim();
          if (cleanKey && cleanVal) {
            aliasMap.set(cleanKey, cleanVal);
            canonicalOverrides.set(cleanKey.toUpperCase(), cleanVal);
          }
        }
      }
    } catch (_) {
      // Bỏ qua SYMBOL_MAP_JSON lỗi cú pháp, giữ bảng mặc định an toàn
    }
  }

  // Sắp xếp từ khoá dài trước để khớp chính xác cụm đa từ
  const entries = Array.from(aliasMap.entries()).sort((a, b) => b[0].length - a[0].length);

  return function resolveSymbolFromText(text) {
    for (const [alias, mapped] of entries) {
      const re = buildUnicodeWordRegex(alias, 'iu');
      const match = re.exec(text);
      if (match) {
        const finalSymbol = canonicalOverrides.get(mapped.toUpperCase()) || mapped;
        return {
          symbol: finalSymbol,
          index: match.index,
          length: match[0].length
        };
      }
    }
    return { symbol: null, index: -1, length: 0 };
  };
}

function parseNumberValue(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const cleaned = String(raw).trim().replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function maskSpan(chars, start, length) {
  for (let i = start; i < start + length && i < chars.length; i++) {
    chars[i] = ' ';
  }
}

function extractSide(text, hasSymbolOrLevels) {
  const buyRe = buildUnicodeWordRegex('mua', 'iu');
  const buyEnRe = /\b(buy|long)\b/i;
  const sellViRe = buildUnicodeWordRegex('bán', 'iu');
  const sellEnRe = /\b(sell|short)\b/i;
  const sellAsciiRe = /\bban\b/i;

  const candidates = [];
  for (const [re, side] of [
    [buyRe, 'buy'],
    [buyEnRe, 'buy'],
    [sellViRe, 'sell'],
    [sellEnRe, 'sell']
  ]) {
    const m = re.exec(text);
    if (m) candidates.push({ side, index: m.index, length: m[0].length });
  }

  if (candidates.length === 0 && hasSymbolOrLevels) {
    const m = sellAsciiRe.exec(text);
    if (m) candidates.push({ side: 'sell', index: m.index, length: m[0].length });
  }

  if (candidates.length === 0) return { side: null, index: -1, length: 0 };
  candidates.sort((a, b) => a.index - b.index);
  return candidates[0];
}

function extractTimeframe(text) {
  const tfRe = /(?<![\p{L}\p{N}_])(m1|m5|m15|m30|h1|h4|d1|w1)(?![\p{L}\p{N}_])/iu;
  const m = tfRe.exec(text);
  if (!m) return { timeframe: null, index: -1, length: 0 };
  return {
    timeframe: m[1].toLowerCase(),
    index: m.index,
    length: m[0].length
  };
}

function computeRiskReward({ side, entry, sl, tp }) {
  if (entry === null || sl === null || tp === null) return null;
  let risk;
  let reward;
  if (side === 'buy') {
    risk = entry - sl;
    reward = tp - entry;
  } else if (side === 'sell') {
    risk = sl - entry;
    reward = entry - tp;
  } else {
    risk = Math.abs(entry - sl);
    reward = Math.abs(tp - entry);
  }
  if (risk <= 0) return 0;
  if (reward <= 0) return 0;
  return Number((reward / risk).toFixed(2));
}

function generateJournalId(nowMs = Date.now()) {
  return `jrn_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
}

function parseTradeJournal(
  rawText,
  { deviceId = 'unknown', env = process.env, now = () => Date.now(), id } = {}
) {
  const cleanText = String(rawText || '').trim().replace(/\s+/g, ' ');
  const nowMs = typeof now === 'function' ? now() : Date.now();

  const resolveSymbol = loadSymbolResolver(env);
  const symbolMatch = resolveSymbol(cleanText);
  const tfMatch = extractTimeframe(cleanText);

  const chars = Array.from(cleanText);
  if (symbolMatch.index >= 0) {
    maskSpan(chars, symbolMatch.index, symbolMatch.length);
  }
  if (tfMatch.index >= 0) {
    maskSpan(chars, tfMatch.index, tfMatch.length);
  }

  let working = chars.join('');

  // Tách SL, TP, Lot, Entry có nhãn
  let sl = null;
  let tp = null;
  let lot = null;
  let entry = null;

  const slRe =
    /(?<![\p{L}\p{N}_])(?:sl|stop\s*loss|stoploss|cắt\s*lỗ|cat\s*lo)\s*[:=@]?\s*(\d+(?:[.,]\d+)?)/iu;
  const slMatch = slRe.exec(working);
  if (slMatch) {
    sl = parseNumberValue(slMatch[1]);
    maskSpan(chars, slMatch.index, slMatch[0].length);
    working = chars.join('');
  }

  const tpRe =
    /(?<![\p{L}\p{N}_])(?:tp|take\s*profit|takeprofit|chốt\s*lời|chot\s*loi)\s*[:=@]?\s*(\d+(?:[.,]\d+)?)/iu;
  const tpMatch = tpRe.exec(working);
  if (tpMatch) {
    tp = parseNumberValue(tpMatch[1]);
    maskSpan(chars, tpMatch.index, tpMatch[0].length);
    working = chars.join('');
  }

  const lotPrefixRe =
    /(?<![\p{L}\p{N}_])(?:lot|lots|vol|volume|khối\s*lượng|khoi\s*luong)\s*[:=@]?\s*(\d+(?:[.,]\d+)?)/iu;
  const lotSuffixRe = /(\d+(?:[.,]\d+)?)\s*(?:lot|lots)(?![\p{L}\p{N}_])/iu;
  const lotMatch = lotPrefixRe.exec(working) || lotSuffixRe.exec(working);
  if (lotMatch) {
    lot = parseNumberValue(lotMatch[1]);
    maskSpan(chars, lotMatch.index, lotMatch[0].length);
    working = chars.join('');
  }

  const entryLabeledRe =
    /(?<![\p{L}\p{N}_])(?:entry|giá|gia|price|at|vùng|vung)\s*[:=@]?\s*(\d+(?:[.,]\d+)?)|@\s*(\d+(?:[.,]\d+)?)/iu;
  const entryLabeledMatch = entryLabeledRe.exec(working);
  if (entryLabeledMatch) {
    entry = parseNumberValue(entryLabeledMatch[1] || entryLabeledMatch[2]);
    maskSpan(chars, entryLabeledMatch.index, entryLabeledMatch[0].length);
    working = chars.join('');
  }

  const hasSymbolOrLevels = Boolean(
    symbolMatch.symbol || sl !== null || tp !== null || lot !== null || entry !== null
  );
  const sideMatch = extractSide(cleanText, hasSymbolOrLevels);

  // Nếu entry chưa có nhãn rõ ràng, lấy số dương độc lập đầu tiên còn lại
  if (entry === null) {
    const bareNumberRe = /(?<![\p{L}\p{N}_.])(\d+(?:[.,]\d+)?)(?![\p{L}\p{N}_])/u;
    const bareMatch = bareNumberRe.exec(working);
    if (bareMatch) {
      entry = parseNumberValue(bareMatch[1]);
    }
  }

  const rr = computeRiskReward({
    side: sideMatch.side,
    entry,
    sl,
    tp
  });

  return {
    id: id || generateJournalId(nowMs),
    ts: new Date(nowMs).toISOString(),
    deviceId: String(deviceId || 'unknown').trim() || 'unknown',
    rawText: cleanText,
    symbol: symbolMatch.symbol,
    side: sideMatch.side,
    timeframe: tfMatch.timeframe,
    entry,
    sl,
    tp,
    lot,
    rr,
    mode: 'shadow',
    executed: false
  };
}

function hasTradeIntent(text, env = process.env) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  const parsed = parseTradeJournal(clean, { env });
  if (parsed.side && parsed.symbol) return true;
  if (
    parsed.symbol &&
    (parsed.sl !== null || parsed.tp !== null || parsed.lot !== null || parsed.entry !== null)
  ) {
    return true;
  }
  if (parsed.side && (parsed.sl !== null || parsed.tp !== null || parsed.lot !== null)) {
    return true;
  }
  return false;
}

function buildShadowFeatures(entry) {
  return {
    symbol: entry.symbol || null,
    side: entry.side || null,
    timeframe: entry.timeframe || null,
    rr: typeof entry.rr === 'number' && Number.isFinite(entry.rr) ? entry.rr : null,
    hasSl: typeof entry.sl === 'number' && Number.isFinite(entry.sl),
    hasTp: typeof entry.tp === 'number' && Number.isFinite(entry.tp),
    lot: typeof entry.lot === 'number' && Number.isFinite(entry.lot) ? entry.lot : null
  };
}

function evaluateHeuristicShadow(entry) {
  const reasons = [];
  const missing = [];
  if (!entry.symbol) missing.push('symbol');
  if (!entry.side) missing.push('side');
  if (entry.entry === null) missing.push('entry');

  if (missing.length > 0) {
    reasons.push(`Thiếu thông tin cốt lõi: ${missing.join(', ')}`);
    return {
      score: 0.15,
      verdict: 'reject_shadow',
      reasons,
      provider: 'heuristic',
      fallback: true,
      shadow: true,
      executed: false
    };
  }

  if (entry.sl === null) {
    reasons.push('Thiếu Stop Loss (SL) — rủi ro không giới hạn');
    return {
      score: 0.25,
      verdict: 'reject_shadow',
      reasons,
      provider: 'heuristic',
      fallback: true,
      shadow: true,
      executed: false
    };
  }

  const invalidSlDirection =
    (entry.side === 'buy' && entry.sl >= entry.entry) ||
    (entry.side === 'sell' && entry.sl <= entry.entry);
  const invalidTpDirection =
    entry.tp !== null &&
    ((entry.side === 'buy' && entry.tp <= entry.entry) ||
      (entry.side === 'sell' && entry.tp >= entry.entry));

  if (invalidSlDirection || invalidTpDirection) {
    reasons.push('Mức SL hoặc TP ngược chiều với hướng lệnh');
    return {
      score: 0.1,
      verdict: 'reject_shadow',
      reasons,
      provider: 'heuristic',
      fallback: true,
      shadow: true,
      executed: false
    };
  }

  if (entry.tp === null || entry.rr === null) {
    reasons.push('Có Entry và SL hợp lệ nhưng thiếu Take Profit (TP) để tính R:R');
    return {
      score: 0.5,
      verdict: 'caution',
      reasons,
      provider: 'heuristic',
      fallback: true,
      shadow: true,
      executed: false
    };
  }

  if (entry.rr < 1.0) {
    reasons.push(`Tỷ lệ R:R quá thấp (${entry.rr} < 1.0)`);
    return {
      score: 0.3,
      verdict: 'reject_shadow',
      reasons,
      provider: 'heuristic',
      fallback: true,
      shadow: true,
      executed: false
    };
  }

  if (entry.rr < 1.5) {
    reasons.push(`Tỷ lệ R:R dưới ngưỡng khuyến nghị (${entry.rr} < 1.5)`);
    return {
      score: 0.6,
      verdict: 'caution',
      reasons,
      provider: 'heuristic',
      fallback: true,
      shadow: true,
      executed: false
    };
  }

  reasons.push('Đủ Entry, SL và TP đúng chiều');
  reasons.push(`Tỷ lệ R:R đạt ngưỡng (${entry.rr} >= 1.5)`);

  let score = 0.85;
  let verdict = 'allow_shadow';

  if (entry.lot !== null) {
    if (entry.lot > 1.0) {
      reasons.push(`Khối lượng lot lớn (${entry.lot} > 1.0) — cần lưu ý quản trị vốn`);
      score = 0.68;
      verdict = 'caution';
    } else {
      reasons.push(`Khối lượng lot kiểm soát (${entry.lot})`);
      score = 0.9;
    }
  } else {
    reasons.push('Chưa khai báo lot (chỉ ghi nhận tham chiếu shadow)');
  }

  return {
    score,
    verdict,
    reasons,
    provider: 'heuristic',
    fallback: true,
    shadow: true,
    executed: false
  };
}

function normalizeShadowResult(raw, provider = 'nn_remote', fallback = false) {
  if (!raw || typeof raw !== 'object') return null;
  const numScore = Number(raw.score);
  const verdict = String(raw.verdict || '').trim();
  if (!Number.isFinite(numScore) || !VALID_VERDICTS.has(verdict)) {
    return null;
  }
  const clampedScore = Math.max(0, Math.min(1, Number(numScore.toFixed(4))));
  const reasons = Array.isArray(raw.reasons)
    ? raw.reasons.map((r) => String(r)).filter(Boolean)
    : [`NN Shadow đánh giá: ${verdict} (score=${clampedScore})`];

  // BẤT BIẾN AN TOÀN: Luôn shadow:true và executed:false, tuyệt đối không thực thi lệnh
  return {
    score: clampedScore,
    verdict,
    reasons,
    provider,
    fallback,
    shadow: true,
    executed: false
  };
}

async function evaluateShadow(
  entry,
  { env = process.env, fetchImpl = globalThis.fetch, nnShadow } = {}
) {
  const features = buildShadowFeatures(entry);

  if (typeof nnShadow === 'function') {
    try {
      const customRes = await nnShadow({ features, entry, env });
      const normalized = normalizeShadowResult(customRes, 'nn_injected', false);
      if (normalized) return normalized;
    } catch (_) {
      // Rơi về heuristic fallback bên dưới nếu nnShadow giả/inject gặp lỗi
    }
    return evaluateHeuristicShadow(entry);
  }

  const shadowUrl = String(env.NN_SHADOW_URL || '').trim();
  if (shadowUrl && typeof fetchImpl === 'function') {
    const rawTimeout = Number(env.NN_SHADOW_TIMEOUT_MS);
    const timeoutMs =
      Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_NN_TIMEOUT_MS;
    const apiKey = String(env.NN_SHADOW_API_KEY || '').trim();
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
      headers['X-API-Key'] = apiKey;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const endpoint = new URL(shadowUrl);
      if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        return evaluateHeuristicShadow(entry);
      }
      const res = await fetchImpl(shadowUrl, {
        redirect: 'error',
        method: 'POST',
        headers,
        body: JSON.stringify({ features }),
        signal: controller.signal
      });
      if (res.ok) {
        const data = await res.json();
        const normalized = normalizeShadowResult(data, 'nn_remote', false);
        if (normalized) return normalized;
      }
    } catch (_) {
      // Lỗi mạng/timeout -> dùng heuristic fallback an toàn
    } finally {
      clearTimeout(timer);
    }
  }

  return evaluateHeuristicShadow(entry);
}

function buildTemplateSummary(entry, shadow) {
  let label = 'incomplete_setup';
  if (shadow.verdict === 'allow_shadow') {
    label = 'shadow_rr_qualified';
  } else if (shadow.verdict === 'caution') {
    label = 'shadow_caution_review';
  } else if (entry.sl === null && entry.entry !== null) {
    label = 'missing_stop_loss';
  } else if (entry.rr !== null && entry.rr < 1.5) {
    label = 'low_rr_rejected';
  }

  const sideLabel = entry.side ? entry.side.toUpperCase() : 'CHƯA RÕ CHIỀU';
  const symLabel = entry.symbol || 'CHƯA RÕ MÃ';
  const tfLabel = entry.timeframe ? ` (${entry.timeframe.toUpperCase()})` : '';
  const priceParts = [];
  if (entry.entry !== null) priceParts.push(`Entry ${entry.entry}`);
  if (entry.sl !== null) priceParts.push(`SL ${entry.sl}`);
  if (entry.tp !== null) priceParts.push(`TP ${entry.tp}`);
  if (entry.lot !== null) priceParts.push(`Lot ${entry.lot}`);
  if (entry.rr !== null) priceParts.push(`R:R ${entry.rr}`);

  const detailStr = priceParts.length > 0 ? ` tại ${priceParts.join(', ')}` : '';
  const reasonStr =
    shadow.reasons && shadow.reasons.length > 0 ? ` (${shadow.reasons[0]})` : '';

  const summary =
    `Nhật ký SHADOW ${sideLabel} ${symLabel}${tfLabel}${detailStr}. ` +
    `Kết quả NN Shadow: ${shadow.verdict} — điểm ${shadow.score}${reasonStr}; chỉ ghi sổ, không đặt lệnh MT5.`;

  return {
    summary,
    label,
    provider: 'template',
    fallback: true
  };
}

async function summarizeJournal(
  entry,
  shadow,
  { env = process.env, fetchImpl = globalThis.fetch, llm } = {}
) {
  if (typeof llm === 'function') {
    try {
      const res = await llm({ entry, shadow, env });
      if (typeof res === 'string' && res.trim()) {
        return {
          summary: res.trim(),
          label: shadow.verdict === 'allow_shadow' ? 'shadow_rr_qualified' : 'custom_review',
          provider: 'llm_injected',
          fallback: false
        };
      }
      if (res && typeof res.summary === 'string' && res.summary.trim()) {
        return {
          summary: res.summary.trim(),
          label: String(res.label || 'custom_review').trim(),
          provider: 'llm_injected',
          fallback: false
        };
      }
    } catch (_) {
      return buildTemplateSummary(entry, shadow);
    }
  }

  const provider = String(env.LLM_PROVIDER || 'none').trim().toLowerCase();
  const rawApiKey = env.OPENAI_API_KEY;
  const apiKey =
    typeof rawApiKey === 'string' && !/[\r\n\t\0-\x1F\x7F]/.test(rawApiKey) &&
    /^[A-Za-z0-9._~+/=:-]{1,512}$/.test(rawApiKey.trim())
      ? rawApiKey.trim()
      : '';

  if (provider === 'openai' && apiKey && typeof fetchImpl === 'function') {
    const model = String(env.LLM_MODEL || 'gpt-4o-mini').trim() || 'gpt-4o-mini';
    const chatUrl =
      String(env.OPENAI_CHAT_URL || 'https://api.openai.com/v1/chat/completions').trim();
    const rawTimeout = Number(env.LLM_TIMEOUT_MS);
    const timeoutMs =
      Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_LLM_TIMEOUT_MS;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (chatUrl !== 'https://api.openai.com/v1/chat/completions') return buildTemplateSummary(entry, shadow);
      const res = await fetchImpl(chatUrl, {
        redirect: 'error',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'Bạn là trợ lý ghi nhật ký giao dịch chế độ SHADOW (không thực thi lệnh, không tư vấn đầu tư). ' +
                'Hãy trả về JSON {"summary":"1-2 câu tiếng Việt tóm tắt setup và mức rủi ro","label":"nhãn_ngắn_snake_case"}.'
            },
            {
              role: 'user',
              content: JSON.stringify({ entry, shadow })
            }
          ]
        }),
        signal: controller.signal
      });

      if (res.ok) {
        const data = await res.json();
        const content =
          data &&
          Array.isArray(data.choices) &&
          data.choices[0] &&
          data.choices[0].message &&
          typeof data.choices[0].message.content === 'string'
            ? data.choices[0].message.content.trim()
            : '';

        if (content) {
          try {
            const parsed = JSON.parse(content);
            if (parsed && typeof parsed.summary === 'string' && parsed.summary.trim()) {
              return {
                summary: parsed.summary.trim(),
                label: String(parsed.label || 'llm_shadow_note').trim(),
                provider: 'openai',
                fallback: false
              };
            }
          } catch (_) {
            return {
              summary: content,
              label: 'llm_shadow_note',
              provider: 'openai',
              fallback: false
            };
          }
        }
      }
    } catch (_) {
      // Fallback sang template khi mạng/API lỗi
    } finally {
      clearTimeout(timer);
    }
  }

  return buildTemplateSummary(entry, shadow);
}

function getTradeConfigStatus(env = process.env, { llm, nnShadow } = {}) {
  const llmProvider = String(env.LLM_PROVIDER || 'none').trim().toLowerCase();
  const rawKey = env.OPENAI_API_KEY;
  const validOpenAi =
    typeof rawKey === 'string' && !/[\r\n\t\0-\x1F\x7F]/.test(rawKey) &&
    /^[A-Za-z0-9._~+/=:-]{1,512}$/.test(rawKey.trim());
  const llmConfigured =
    typeof llm === 'function' ||
    (llmProvider === 'openai' && validOpenAi);

  const nnShadowConfigured =
    typeof nnShadow === 'function' || Boolean(String(env.NN_SHADOW_URL || '').trim());

  return { llmConfigured, nnShadowConfigured };
}

function parseQuotaMinutes(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function createTradeService({
  env = process.env,
  fetchImpl = globalThis.fetch,
  llm,
  nnShadow,
  now = () => Date.now()
} = {}) {
  const rawMax = Number(env.JOURNAL_MAX);
  const maxEntries =
    Number.isFinite(rawMax) && rawMax >= 1 ? Math.floor(rawMax) : DEFAULT_JOURNAL_MAX;
  const file = String(env.JOURNAL_FILE || '').trim() || 'data/journal.jsonl';
  const store = journalStore(file, maxEntries);
  const usage = journalStore(file + '.asr.jsonl', maxEntries);

  const globalQuotaMin = parseQuotaMinutes(env.ASR_MAX_MINUTES ?? env.ASR_QUOTA_MINUTES);
  const deviceQuotaMin = parseQuotaMinutes(env.ASR_DEVICE_MAX_MINUTES);
  const rawWindowMs = Number(env.ASR_QUOTA_WINDOW_MS);
  const quotaWindowMs = Number.isFinite(rawWindowMs) && rawWindowMs > 0 ? Math.floor(rawWindowMs) : 0;

  let quotaHydrated = false;
  let cachedTotalMs = 0;
  const cachedDeviceMs = new Map();

  function windowSince() {
    return quotaWindowMs > 0 ? Math.max(1, now() - quotaWindowMs) : 0;
  }

  function evaluateQuota(totalDurationMs, deviceDurationMs) {
    const asrMinutes = totalDurationMs / 60000;
    const deviceAsrMinutes = deviceDurationMs / 60000;
    if (globalQuotaMin > 0 && asrMinutes >= globalQuotaMin) {
      return {
        allowed: false,
        scope: 'global',
        asrMinutes,
        deviceAsrMinutes,
        quotaMinutes: globalQuotaMin
      };
    }
    if (deviceQuotaMin > 0 && deviceAsrMinutes >= deviceQuotaMin) {
      return {
        allowed: false,
        scope: 'device',
        asrMinutes,
        deviceAsrMinutes,
        quotaMinutes: deviceQuotaMin
      };
    }
    return {
      allowed: true,
      scope: null,
      asrMinutes,
      deviceAsrMinutes,
      quotaMinutes: globalQuotaMin || deviceQuotaMin || 0
    };
  }

  async function checkAsrQuota(deviceId) {
    if (globalQuotaMin <= 0 && deviceQuotaMin <= 0) {
      return { allowed: true, scope: null, asrMinutes: cachedTotalMs / 60000, deviceAsrMinutes: 0, quotaMinutes: 0 };
    }
    const { totalDurationMs, deviceDurationMs } = await usage.sumDuration(deviceId, windowSince());
    cachedTotalMs = totalDurationMs;
    if (deviceId) cachedDeviceMs.set(deviceId, deviceDurationMs);
    quotaHydrated = true;
    return evaluateQuota(totalDurationMs, deviceDurationMs);
  }

  function checkAsrQuotaCached(deviceId) {
    if (globalQuotaMin <= 0 && deviceQuotaMin <= 0) {
      return { ready: true, allowed: true, scope: null, asrMinutes: cachedTotalMs / 60000, quotaMinutes: 0 };
    }
    if (!quotaHydrated || quotaWindowMs > 0) {
      return { ready: false, allowed: true };
    }
    return { ready: true, ...evaluateQuota(cachedTotalMs, cachedDeviceMs.get(deviceId) || 0) };
  }

  let asrJournalFailures = 0;
  function recordAsr(deviceId, durationMs, turnId) {
    const safeMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
    cachedTotalMs += safeMs;
    if (deviceId) cachedDeviceMs.set(deviceId, (cachedDeviceMs.get(deviceId) || 0) + safeMs);
    return usage.append({
      id: crypto.randomUUID(), deviceId, ...(turnId ? { turnId } : {}), timestamp: now(), durationMs: safeMs,
      asrMinutes: safeMs / 60000, executed: false, shadow: { executed: false }
    }).catch((err) => { asrJournalFailures += 1; throw err; });
  }

  async function recordJournal({ text, deviceId = 'http-client', asrMinutes }) {
    const baseEntry = parseTradeJournal(text, { deviceId, env, now });
    // Đảm bảo bất biến shadow-only
    baseEntry.mode = 'shadow';
    baseEntry.executed = false;

    const shadow = await evaluateShadow(baseEntry, { env, fetchImpl, nnShadow });
    shadow.shadow = true;
    shadow.executed = false;

    const llmResult = await summarizeJournal(baseEntry, shadow, { env, fetchImpl, llm });

    const entry = {
      ...baseEntry,
      ...(asrMinutes === undefined ? {} : { asrMinutes }),
      mode: 'shadow',
      executed: false
    };

    const storedRecord = {
      ...entry,
      summary: llmResult.summary,
      setupLabel: llmResult.label,
      shadow,
      llm: llmResult
    };

    // A failed rotation or write must never be acknowledged as a saved trade.
    await store.append(storedRecord);

    return {
      entry,
      shadow,
      llm: llmResult,
      record: storedRecord
    };
  }

  async function listJournal(limit = 50, deviceId) {
    const safeLimit = Math.max(1, Math.min(maxEntries, Math.floor(Number(limit) || 50)));
    const journal = await store.list(safeLimit, deviceId);
    const { totalDurationMs, deviceDurationMs } = await usage.sumDuration(deviceId, 0);
    cachedTotalMs = totalDurationMs;
    if (deviceId) cachedDeviceMs.set(deviceId, deviceDurationMs);
    quotaHydrated = true;
    const scopedMs = deviceId ? deviceDurationMs : totalDurationMs;
    const quota = evaluateQuota(totalDurationMs, deviceDurationMs);
    return {
      ...journal,
      asrMinutes: scopedMs / 60000,
      ...(globalQuotaMin > 0 || deviceQuotaMin > 0
        ? { asrQuotaMinutes: quota.quotaMinutes, asrQuotaExceeded: !quota.allowed }
        : {})
    };
  }

  async function flush() {
    await Promise.all([store.flush(), usage.flush()]);
  }

  // Eagerly hydrate quota counters in background when a quota threshold is configured
  if (globalQuotaMin > 0 || deviceQuotaMin > 0) {
    usage.sumDuration(undefined, windowSince()).then(({ totalDurationMs }) => {
      cachedTotalMs = totalDurationMs;
      quotaHydrated = true;
    }).catch(() => {});
  }

  return {
    recordJournal,
    recordAsr,
    checkAsrQuota,
    checkAsrQuotaCached,
    listJournal,
    flush,
    parseJournal: (text, deviceId) => parseTradeJournal(text, { deviceId, env, now }),
    hasTradeIntent: (text) => hasTradeIntent(text, env),
    getStatus: () => ({
      ...getTradeConfigStatus(env, { llm, nnShadow }), ...store.status(),
      journalStorageError: store.status().journalStorageError || usage.status().journalStorageError,
      asrJournalFailures,
      ...(globalQuotaMin > 0 || deviceQuotaMin > 0
        ? {
            asrQuotaMinutes: globalQuotaMin || deviceQuotaMin,
            asrQuotaExceeded: quotaHydrated ? !evaluateQuota(cachedTotalMs, 0).allowed : false
          }
        : {})
    })
  };
}

module.exports = {
  DEFAULT_SYMBOL_ALIASES,
  parseTradeJournal,
  hasTradeIntent,
  buildShadowFeatures,
  evaluateHeuristicShadow,
  evaluateShadow,
  summarizeJournal,
  getTradeConfigStatus,
  createTradeService
};
