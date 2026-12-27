'use strict';

const PROVIDER_META = {
  river: {
    baseUrlEnv: 'RIVER_API_BASE_URL',
    apiKeyEnv: 'RIVER_API_KEY',
    modelEnv: 'RIVER_MODEL',
    priorityEnv: 'RIVER_MODEL_PRIORITY',
    label: 'River'
  },
  freemodel: {
    baseUrlEnv: 'FREEMODEL_API_BASE_URL',
    apiKeyEnv: 'FREEMODEL_API_KEY',
    modelEnv: 'FREEMODEL_MODEL',
    priorityEnv: 'FREEMODEL_MODEL_PRIORITY',
    label: 'FreeModel'
  }
};

const PROVIDER_ORDER = ['river', 'freemodel'];
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_DISCOVERY_TIMEOUT_MS = 5000;
const DEFAULT_COOLDOWN_MS = 60 * 1000;
const MAX_PROVIDER_MODELS = 200;
const MAX_MODEL_ID_LENGTH = 160;

const NON_CHAT_MODEL_PATTERNS = [
  /embedding/i,
  /\bembed\b/i,
  /whisper/i,
  /transcrib/i,
  /\basr\b/i,
  /speech[-_]?to[-_]?text/i,
  /text[-_]?to[-_]?speech/i,
  /\btts\b/i,
  /\baudio\b/i,
  /\bvoice\b/i,
  /\bimage\b/i,
  /dall[-_]?e/i,
  /stable[-_]?diffusion/i,
  /sdxl/i,
  /\bflux\b/i,
  /\bvideo\b/i,
  /\bveo\b/i,
  /\bsora\b/i,
  /moderation/i,
  /\bguard\b/i,
  /\bsafety\b/i,
  /rerank/i,
  /\bocr\b/i,
  /\bclip\b/i,
  /\bbge[-_]/i,
  /\bminilm\b/i
];

const STRONG_NAME_PATTERNS = [
  /\bultra\b/i,
  /\bopus\b/i,
  /\bmax\b/i,
  /\bpro\b/i,
  /\bpremium\b/i,
  /\blarge\b/i,
  /\bplus\b/i,
  /\bmedium\b/i,
  /\bmini\b/i,
  /\bsmall\b/i,
  /\blite\b/i,
  /\bnano\b/i,
  /\bflash\b/i,
  /\bturbo\b/i
];

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function validateHttpsBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: 'missing_base_url' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (_) {
    return { ok: false, error: 'invalid_base_url' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'insecure_base_url' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'base_url_userinfo_not_allowed' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'base_url_query_not_allowed' };
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(cleanPath)) {
    return { ok: false, error: 'base_url_must_not_include_endpoint' };
  }
  if (/\/models$/i.test(cleanPath)) {
    return { ok: false, error: 'base_url_must_not_include_endpoint' };
  }
  return {
    ok: true,
    baseUrl: `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`
  };
}

function getProviderBaseTransport(provider, env = process.env) {
  const meta = PROVIDER_META[provider];
  if (!meta) return { ok: false, provider, error: 'unknown_provider', missing: [] };
  const baseUrlRaw = String(env[meta.baseUrlEnv] || '').trim();
  const apiKey = String(env[meta.apiKeyEnv] || '').trim();
  const fixedModel = String(env[meta.modelEnv] || '').trim();
  if (!baseUrlRaw || !apiKey) {
    return {
      ok: false,
      provider,
      error: 'missing_config',
      missing: [
        !baseUrlRaw ? meta.baseUrlEnv : null,
        !apiKey ? meta.apiKeyEnv : null
      ].filter(Boolean)
    };
  }
  const checked = validateHttpsBaseUrl(baseUrlRaw);
  if (!checked.ok) {
    return { ok: false, provider, error: checked.error, missing: [] };
  }
  return {
    ok: true,
    provider,
    baseUrl: checked.baseUrl,
    apiKey,
    fixedModel
  };
}

function isNonChatModel(id) {
  if (typeof id !== 'string' || !id.trim()) return true;
  for (const pattern of NON_CHAT_MODEL_PATTERNS) {
    if (pattern.test(id)) return true;
  }
  return false;
}

function parsePriorityList(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.length <= MAX_MODEL_ID_LENGTH)
    .slice(0, 100);
}

function heuristicStrength(id) {
  const text = String(id || '');
  if (/\bultra\b/i.test(text)) return 60;
  if (/\bopus\b/i.test(text) || /\bmax\b/i.test(text)) return 55;
  if (/\bpro\b/i.test(text) || /\bpremium\b/i.test(text)) return 45;
  if (/\blarge\b/i.test(text)) return 40;
  if (/\bplus\b/i.test(text) || /\bmedium\b/i.test(text)) return 30;
  if (/\bmini\b/i.test(text) || /\bsmall\b/i.test(text) || /\blite\b/i.test(text)) return 15;
  if (/\bnano\b/i.test(text)) return 10;
  if (/\bflash\b/i.test(text) || /\bturbo\b/i.test(text)) return 20;
  return 25;
}

function normalizeDiscoveredModels(rawPayload) {
  let list = null;
  if (Array.isArray(rawPayload)) list = rawPayload;
  else if (rawPayload && Array.isArray(rawPayload.data)) list = rawPayload.data;
  else if (rawPayload && Array.isArray(rawPayload.models)) list = rawPayload.models;
  if (!list) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (out.length >= MAX_PROVIDER_MODELS) break;
    const id =
      typeof item === 'string'
        ? item.trim()
        : item && typeof item.id === 'string'
          ? item.id.trim()
          : item && typeof item.name === 'string'
            ? item.name.trim()
            : '';
    if (!id || id.length > MAX_MODEL_ID_LENGTH || seen.has(id)) continue;
    seen.add(id);
    const rawContext =
      item && typeof item === 'object'
        ? item.context_length ||
          item.context_window ||
          item.max_context_length ||
          item.max_context_tokens ||
          (item.top_provider && item.top_provider.context_length)
        : null;
    const contextLength = Number.isFinite(Number(rawContext)) && Number(rawContext) > 0
      ? Math.floor(Number(rawContext))
      : null;
    const rawCreated =
      item && typeof item === 'object' ? item.created || item.created_at : null;
    let created = null;
    if (typeof rawCreated === 'number' && Number.isFinite(rawCreated) && rawCreated > 0) {
      created = Math.floor(rawCreated);
    } else if (typeof rawCreated === 'string' && rawCreated.trim()) {
      const parsed = Date.parse(rawCreated);
      if (Number.isFinite(parsed) && parsed > 0) created = Math.floor(parsed / 1000);
    }
    out.push({ id, contextLength, created });
  }
  return out;
}

function rankModels(provider, discovered, options = {}) {
  const fixedModel = typeof options.fixedModel === 'string' ? options.fixedModel.trim() : '';
  const priority = Array.isArray(options.priority) ? options.priority : [];
  const priorityLower = priority.map((item) => item.toLowerCase());

  const candidatesPool = [];
  const seen = new Set();
  const addCandidate = (entry) => {
    if (!entry || !entry.id || seen.has(entry.id)) return;
    seen.add(entry.id);
    candidatesPool.push(entry);
  };

  if (fixedModel && !seen.has(fixedModel)) {
    const found = discovered.find((item) => item.id === fixedModel);
    addCandidate(
      found
        ? { ...found }
        : { id: fixedModel, contextLength: null, created: null, source: 'env_fixed' }
    );
  }

  for (const entry of discovered) {
    if (!entry || !entry.id) continue;
    if (isNonChatModel(entry.id)) continue;
    addCandidate({ ...entry });
  }

  const ranked = candidatesPool.map((entry) => {
    const lower = entry.id.toLowerCase();
    const priorityIndex = priorityLower.indexOf(lower);
    let tier;
    let tierReason;
    if (fixedModel && entry.id === fixedModel) {
      tier = 0;
      tierReason = 'env_model_fixed';
    } else if (priorityIndex !== -1) {
      tier = 1;
      tierReason = `priority_env:${priorityIndex + 1}`;
    } else if (priority.length) {
      tier = 4;
      tierReason = 'unlisted_after_priority';
    } else if (STRONG_NAME_PATTERNS.some((pattern) => pattern.test(entry.id))) {
      tier = 2;
      tierReason = 'heuristic_name_fallback';
    } else {
      tier = 3;
      tierReason = 'metadata_only';
    }
    const strength = tier === 1 ? Math.max(0, 100 - priorityIndex) : heuristicStrength(entry.id);
    const contextBonus = Math.min(30, entry.contextLength ? Math.log10(entry.contextLength + 1) * 4 : 0);
    const score =
      tier === 0
        ? 1000000
        : tier === 1
          ? 100000 + strength
          : tier === 2
            ? 50000 + strength + contextBonus
            : tier === 3
              ? 10000 + contextBonus
              : 1000 + contextBonus;
    const rawReason = tierReason;
    const reasons = [rawReason];
    if (entry.contextLength) reasons.push(`context_length:${entry.contextLength}`);
    if (entry.created) reasons.push(`created:${entry.created}`);
    if (tier === 2) reasons.push('heuristic_name_fallback_not_priority');
    return {
      id: entry.id,
      rank: 0,
      score: Math.round(score * 100) / 100,
      reason: rawReason,
      reasons,
      contextLength: entry.contextLength || null,
      created: entry.created || null,
      provider
    };
  });

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if ((b.contextLength || 0) !== (a.contextLength || 0)) {
      return (b.contextLength || 0) - (a.contextLength || 0);
    }
    if ((b.created || 0) !== (a.created || 0)) return (b.created || 0) - (a.created || 0);
    return a.id.localeCompare(b.id);
  });
  ranked.forEach((item, index) => {
    item.rank = index + 1;
  });
  return ranked;
}

function createProviderError(code, message) {
  const err = new Error(message || 'Lỗi khám phá model');
  err.providerCode = code;
  return err;
}

async function fetchProviderModelList({ baseUrl, apiKey, fetchImpl, timeoutMs }) {
  if (typeof fetchImpl !== 'function') {
    throw createProviderError('fetch_unavailable');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${baseUrl}/models`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      signal: controller.signal
    });
    if (!response || !response.ok) {
      const status = response && Number.isInteger(response.status) ? response.status : 'error';
      throw createProviderError(`http_${status}`);
    }
    let data;
    try {
      data = await response.json();
    } catch (_) {
      throw createProviderError('invalid_response');
    }
    return normalizeDiscoveredModels(data);
  } catch (err) {
    if (err && err.providerCode) throw err;
    throw createProviderError(controller.signal.aborted ? 'timeout' : 'network_error');
  } finally {
    clearTimeout(timer);
  }
}

function isCooldownWorthyCode(code) {
  if (typeof code !== 'string') return false;
  if (code === 'http_429') return true;
  if (code === 'timeout') return true;
  if (/^http_5\d\d$/.test(code)) return true;
  return false;
}

function isRetryableDiscoveryCode(code) {
  return (
    code === 'timeout' ||
    code === 'http_429' ||
    /^http_5\d\d$/.test(code) ||
    code === 'fetch_unavailable'
  );
}

function createModelRegistry({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now()
} = {}) {
  const cacheTtlMs = positiveInt(env.TRANSLATE_MODEL_CACHE_TTL_MS, DEFAULT_CACHE_TTL_MS);
  const discoveryTimeoutMs = positiveInt(
    env.TRANSLATE_MODELS_TIMEOUT_MS,
    DEFAULT_DISCOVERY_TIMEOUT_MS
  );
  const cooldownMs = positiveInt(env.TRANSLATE_MODEL_COOLDOWN_MS, DEFAULT_COOLDOWN_MS);
  const cache = new Map();
  const inflight = new Map();
  const cooldowns = new Map();
  const generations = new Map();

  function nextGeneration(provider) {
    const gen = (generations.get(provider) || 0) + 1;
    generations.set(provider, gen);
    return gen;
  }

  async function loadProvider(provider, request = fetchImpl) {
    const meta = PROVIDER_META[provider];
    const fetchedAtMs = now();
    const expiresAtMs = fetchedAtMs + cacheTtlMs;
    const transport = getProviderBaseTransport(provider, env);
    if (!transport.ok) {
      const notConfigured = transport.error === 'missing_config';
      return {
        provider,
        status: notConfigured ? 'not_configured' : 'invalid_config',
        configured: false,
        missing: transport.missing || [],
        error: transport.error,
        discoveryError: null,
        candidates: [],
        selected: null,
        reason: transport.error,
        fetchedAtMs,
        expiresAtMs
      };
    }

    let discovered = [];
    let discoveryError = null;
    try {
      discovered = await fetchProviderModelList({
        baseUrl: transport.baseUrl,
        apiKey: transport.apiKey,
        fetchImpl: request,
        timeoutMs: discoveryTimeoutMs
      });
    } catch (err) {
      const rawCode = err && typeof err.providerCode === 'string' ? err.providerCode : '';
      discoveryError = /^[a-z0-9_]{1,48}$/.test(rawCode) ? rawCode : 'discovery_error';
      discovered = [];
    }

    const priority = parsePriorityList(meta && env[meta.priorityEnv]);
    const candidates = rankModels(provider, discovered, {
      fixedModel: transport.fixedModel,
      priority
    });

    if (!candidates.length) {
      const transient =
        !discoveryError ||
        discoveryError === 'no_models' ||
        discoveryError === 'network_error' ||
        discoveryError === 'invalid_response' ||
        isRetryableDiscoveryCode(discoveryError);
      return {
        provider,
        status: 'error',
        configured: true,
        missing: [],
        error: discoveryError || 'no_models',
        discoveryError,
        transient,
        candidates: [],
        selected: null,
        reason: discoveryError || 'no_models',
        fetchedAtMs,
        expiresAtMs: transient ? fetchedAtMs : expiresAtMs
      };
    }

    return {
      provider,
      status: 'ok',
      configured: true,
      missing: [],
      error: null,
      discoveryError,
      transient: false,
      candidates,
      selected: candidates[0].id,
      reason: candidates[0].reason,
      fetchedAtMs,
      expiresAtMs
    };
  }

  async function getProviderState(provider, { force = false } = {}) {
    if (!PROVIDER_META[provider]) return null;
    const cached = cache.get(provider);
    if (!force && cached && cached.expiresAtMs > now()) return cached;
    if (inflight.has(provider) && !force) return inflight.get(provider);
    const gen = nextGeneration(provider);
    const promise = loadProvider(provider)
      .then((state) => {
        if (generations.get(provider) === gen && !(state.status === 'error' && state.transient)) {
          cache.set(provider, state);
        }
        return state;
      })
      .finally(() => {
        if (inflight.get(provider) === promise) inflight.delete(provider);
      });
    inflight.set(provider, promise);
    return promise;
  }

  async function getPublicState({ force = false } = {}) {
    const states = {};
    for (const provider of PROVIDER_ORDER) {
      states[provider] = await getProviderState(provider, { force });
    }
    return buildPublicState(states);
  }

  function buildPublicState(states) {
    const generatedAtMs = now();
    const providers = {};
    for (const provider of PROVIDER_ORDER) {
      const state = states[provider];
      const candidates = (state.candidates || []).map((item) => ({
        id: item.id,
        rank: item.rank,
        score: item.score,
        reason: item.reason,
        reasons: item.reasons,
        contextLength: item.contextLength,
        created: item.created,
        coolingDownUntil: isCoolingDown(provider, item.id)
          ? new Date(cooldowns.get(`${provider}:${item.id}`)).toISOString()
          : null
      }));
      providers[provider] = {
        status: state.status,
        configured: state.configured,
        missing: state.missing || [],
        error: state.error || null,
        discoveryError: state.discoveryError || null,
        selected: state.selected || null,
        reason: state.reason || null,
        candidates,
        cachedAt: new Date(state.fetchedAtMs).toISOString(),
        expiresAt: new Date(state.expiresAtMs).toISOString()
      };
    }
    const autoSelect = pickAutoTop(providers);
    return {
      generatedAt: new Date(generatedAtMs).toISOString(),
      cacheTtlMs,
      cooldownMs,
      autoSelect,
      providers
    };
  }

  function pickAutoTop(providers) {
    for (const provider of PROVIDER_ORDER) {
      const info = providers[provider];
      if (!info || info.status !== 'ok' || !info.candidates.length) continue;
      const top = info.candidates.find((item) => !item.coolingDownUntil);
      if (top) {
        return {
          provider,
          model: top.id,
          reason: top.reason,
          score: top.score
        };
      }
    }
    return null;
  }

  function isCoolingDown(provider, model) {
    const until = cooldowns.get(`${provider}:${model}`);
    if (!until) return false;
    if (until <= now()) {
      cooldowns.delete(`${provider}:${model}`);
      return false;
    }
    return true;
  }

  function markFailure(provider, model, rawCode) {
    if (!PROVIDER_META[provider] || typeof model !== 'string' || !model) return;
    if (!isCooldownWorthyCode(rawCode)) return;
    cooldowns.set(`${provider}:${model}`, now() + cooldownMs);
  }

  function markSuccess(provider, model) {
    cooldowns.delete(`${provider}:${model}`);
  }

  function invalidate() {
    for (const provider of PROVIDER_ORDER) nextGeneration(provider);
    cache.clear();
    inflight.clear();
  }

  async function getAutoPlan(turn) {
    const states = {};
    const memo = turn && turn.discoveryMemo instanceof Map ? turn.discoveryMemo : null;
    for (const provider of PROVIDER_ORDER) {
      if (memo && memo.has(provider)) {
        states[provider] = memo.get(provider);
        continue;
      }
      const cached = cache.get(provider);
      if (turn && turn.fetchImpl && (!cached || cached.expiresAtMs <= now())) {
        // Never share an abortable discovery request with a different turn.
        const gen = generations.get(provider) || 0;
        turn.signal?.throwIfAborted?.();
        const loaded = await loadProvider(provider, turn.fetchImpl);
        turn.signal?.throwIfAborted?.();
        states[provider] = loaded;
        if ((generations.get(provider) || 0) === gen && !(loaded.status === 'error' && loaded.transient)) {
          cache.set(provider, loaded);
        }
      } else {
        states[provider] = await getProviderState(provider);
      }
      if (memo) memo.set(provider, states[provider]);
    }
    const plan = [];
    const coolingCandidates = [];
    let fatalError = null;
    for (const provider of PROVIDER_ORDER) {
      const state = states[provider];
      if (!state) continue;
      if (
        !fatalError &&
        state.status === 'error' &&
        state.configured &&
        state.discoveryError &&
        state.discoveryError !== 'no_models' &&
        !isRetryableDiscoveryCode(state.discoveryError) &&
        !state.transient
      ) {
        fatalError = { provider, code: state.discoveryError };
      }
      if (state.status !== 'ok') continue;
      for (const candidate of state.candidates || []) {
        if (isCoolingDown(provider, candidate.id)) {
          const until = cooldowns.get(`${provider}:${candidate.id}`) || Infinity;
          coolingCandidates.push({ provider, model: candidate.id, until });
          continue;
        }
        plan.push({ provider, model: candidate.id });
      }
    }
    coolingCandidates.sort((a, b) => a.until - b.until);

    return {
      plan,
      coolingCandidates: coolingCandidates.map(({ provider, model }) => ({ provider, model })),
      fatalError,
      states,
      anyConfigured: PROVIDER_ORDER.some((provider) => states[provider] && states[provider].configured),
      anyCoolingDown: coolingCandidates.length > 0
    };
  }

  return {
    getProviderState,
    getPublicState,
    getAutoPlan,
    isCoolingDown,
    markFailure,
    markSuccess,
    invalidate,
    cacheTtlMs,
    cooldownMs,
    discoveryTimeoutMs
  };
}

module.exports = {
  PROVIDER_META,
  PROVIDER_ORDER,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_COOLDOWN_MS,
  validateHttpsBaseUrl,
  getProviderBaseTransport,
  isNonChatModel,
  parsePriorityList,
  heuristicStrength,
  normalizeDiscoveredModels,
  rankModels,
  fetchProviderModelList,
  isCooldownWorthyCode,
  createModelRegistry,
  positiveInt
};
