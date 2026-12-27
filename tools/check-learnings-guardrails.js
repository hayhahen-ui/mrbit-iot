#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const limits = require('../server/limits');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_MANIFEST_PATH = path.join(REPO_ROOT, 'tools', 'expected-test-counts.json');

const REQUIRED_EVIDENCE_SHAS = [
  '0c8f99466aaa45e1691fdd0e360c3a534c91a66b',
  '298729559d6a1862912f8946a77ee0bcfcea59bf',
  'f45057b8e9f45a22e827d473122be2c0b68bc55f',
  'd3b7ae10af114ac948753e0ee8edb8e694931a01',
  'dcf5a05719ea64aecd6830a4ee467fcac91e2659'
];

const REQUIRED_CHECKLIST_TERMS = [
  'base SHA',
  'Branch name',
  'pass/fail counts',
  'Cycle check result',
  'Env var names changed',
  'Deploy status'
];

const REQUIRED_AUTH_RENDER_VARS = [
  'AUTH_SESSION_SECRET',
  'AUTH_SESSION_TTL_SECONDS',
  'AUTH_LOGIN_RATE_LIMIT_WINDOW_MS',
  'AUTH_LOGIN_RATE_LIMIT_MAX',
  'AUTH_LOGIN_RATE_LIMIT_GLOBAL_MAX',
  'AUTH_SESSION_STATUS_RATE_LIMIT_MAX',
  'TRANSLATE_ACCESS_TOKEN',
  'PROVISION_ACCESS_TOKEN',
  'TRUST_PROXY_HOPS'
];

const SECRET_KEY_PATTERN = /(?:_SECRET|_TOKEN|_API_KEY|_PASSWORD|_ACTIVATION_CODE)$/;

const LIMIT_ENV_EXPECTATIONS = [
  { name: 'AUTH_SESSION_TTL_SECONDS', value: String(limits.DEFAULT_AUTH_SESSION_TTL_SECONDS), inRender: true },
  { name: 'AUTH_LOGIN_RATE_LIMIT_WINDOW_MS', value: String(limits.DEFAULT_AUTH_LOGIN_RATE_WINDOW_MS), inRender: true },
  { name: 'AUTH_LOGIN_RATE_LIMIT_MAX', value: String(limits.DEFAULT_AUTH_LOGIN_RATE_MAX_PER_IP), inRender: true },
  { name: 'AUTH_LOGIN_RATE_LIMIT_GLOBAL_MAX', value: String(limits.DEFAULT_AUTH_LOGIN_RATE_MAX_GLOBAL), inRender: true },
  { name: 'AUTH_SESSION_STATUS_RATE_LIMIT_MAX', value: String(limits.DEFAULT_AUTH_STATUS_RATE_MAX_PER_IP), inRender: true },
  { name: 'WS_MAX_AUDIO_SECONDS', value: String(limits.DEFAULT_MAX_AUDIO_SECONDS), inRender: false },
  { name: 'WS_TURN_TIMEOUT_MS', value: String(limits.DEFAULT_TURN_TIMEOUT_MS), inRender: true },
  { name: 'WS_TURN_DEADLINE_MS', value: String(limits.DEFAULT_TURN_TIMEOUT_MS), inRender: false },
  { name: 'WS_MAX_TURNS_PER_SESSION', value: String(limits.DEFAULT_MAX_TURNS_PER_SESSION), inRender: false }
];

const SECRET_VALUE_SIGNATURES = [
  { label: 'private_key_block', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/ },
  { label: 'github_pat', regex: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { label: 'github_fine_grained_pat', regex: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/ },
  { label: 'openai_sk_key', regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { label: 'groq_gsk_key', regex: /\bgsk_[A-Za-z0-9]{30,}\b/ },
  { label: 'google_api_key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: 'render_api_key', regex: /\brnd_[A-Za-z0-9]{24,}\b/ }
];

const BINARY_EXTENSIONS = /\.(?:bin|png|jpg|jpeg|gif|ico|webp|woff2?|pdf|zip|gz|tar|mp3|wav|wasm|b64|elf)$/i;

function stripCommentsPreservingStrings(code, { allowBackticks = false } = {}) {
  const pattern = allowBackticks
    ? /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g
    : /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;
  return code.replace(pattern, (match) => {
    if (match.startsWith('//') || match.startsWith('/*')) return '';
    return match;
  });
}

function findCycles(graph) {
  const state = new Map();
  const stack = [];
  const cycles = [];
  const seen = new Set();

  function dfs(node) {
    state.set(node, 1);
    stack.push(node);
    for (const dep of graph.get(node) || []) {
      if (!graph.has(dep)) continue;
      if (state.get(dep) === 1) {
        const idx = stack.indexOf(dep);
        const cycle = [...stack.slice(idx), dep];
        const key = cycle.join(' -> ');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      } else if (!state.get(dep)) {
        dfs(dep);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const node of [...graph.keys()].sort()) {
    if (!state.get(node)) dfs(node);
  }
  return cycles;
}

function resolveJsTarget(fromFile, specifier) {
  const raw = path.resolve(path.dirname(fromFile), specifier);
  for (const cand of [raw, raw + '.js', path.join(raw, 'index.js')]) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  }
  return raw.endsWith('.js') ? raw : raw + '.js';
}

function listFilesRecursive(dir, predicate) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, predicate));
    else if (entry.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

function checkJsRequireCycles(targetDir, rootDir = targetDir, maxAllowed = 0) {
  const absDir = path.resolve(targetDir);
  const files = listFilesRecursive(absDir, f => f.endsWith('.js'));
  const fileSet = new Set(files);
  const graph = new Map();
  for (const file of files) {
    const src = stripCommentsPreservingStrings(fs.readFileSync(file, 'utf8'), { allowBackticks: true });
    const deps = [];
    for (const m of src.matchAll(/\brequire\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      const resolved = resolveJsTarget(file, m[1]);
      if (fileSet.has(resolved)) {
        deps.push(path.relative(rootDir, resolved).split(path.sep).join('/'));
      }
    }
    deps.sort();
    graph.set(path.relative(rootDir, file).split(path.sep).join('/'), deps);
  }
  const cycles = findCycles(graph);
  return { ok: cycles.length <= maxAllowed, fileCount: graph.size, cycles };
}

function checkCIncludeCycles(dirs, rootDir = REPO_ROOT, maxAllowed = 0) {
  const exts = /\.(c|cc|cpp|h|hpp|inc)$/;
  const files = [];
  for (const d of dirs) {
    files.push(...listFilesRecursive(path.resolve(d), f => exts.test(f)));
  }
  const uniqueFiles = [...new Set(files)].sort();
  const byRel = new Set(uniqueFiles);
  const byBase = new Map();
  for (const f of uniqueFiles) {
    const base = path.basename(f);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(f);
  }
  const graph = new Map();
  for (const file of uniqueFiles) {
    const src = stripCommentsPreservingStrings(fs.readFileSync(file, 'utf8'), { allowBackticks: false });
    const deps = [];
    for (const m of src.matchAll(/^\s*#\s*include\s*"([^"]+)"/gm)) {
      const relCand = path.resolve(path.dirname(file), m[1]);
      let target = null;
      if (byRel.has(relCand)) {
        target = relCand;
      } else {
        const matches = byBase.get(path.basename(m[1])) || [];
        if (matches.length === 1) target = matches[0];
        else if (matches.length > 1) {
          target = matches.find(x => x.endsWith(path.sep + m[1].split('/').join(path.sep))) || matches[0];
        }
      }
      if (target) deps.push(path.relative(rootDir, target).split(path.sep).join('/'));
    }
    deps.sort();
    graph.set(path.relative(rootDir, file).split(path.sep).join('/'), deps);
  }
  const cycles = findCycles(graph);
  return { ok: cycles.length <= maxAllowed, fileCount: graph.size, cycles };
}

function loadManifest(manifestPath = DEFAULT_MANIFEST_PATH) {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  return JSON.parse(raw);
}

function checkTestFileDiscovery(rootDir = REPO_ROOT, manifest = null) {
  const testDir = path.join(rootDir, 'test');
  const files = listFilesRecursive(testDir, f => f.endsWith('.test.js'))
    .map(f => path.relative(rootDir, f).split(path.sep).join('/'));
  const errors = [];
  if (manifest && manifest.node && Number.isSafeInteger(manifest.node.testFileCount)) {
    if (files.length !== manifest.node.testFileCount) {
      errors.push(`Expected ${manifest.node.testFileCount} Node test files, discovered ${files.length}`);
    }
  }
  return { ok: errors.length === 0, testFileCount: files.length, files, errors };
}

function reconcileTapOutput(tapText, expectedTotal) {
  const keys = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
  const counts = {};
  const duplicates = [];
  for (const line of String(tapText || '').split(/\r?\n/)) {
    const m = /^#\s+(tests|pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/.exec(line.trim());
    if (!m) continue;
    const key = m[1];
    if (Object.hasOwn(counts, key)) duplicates.push(key);
    counts[key] = Number(m[2]);
  }
  const errors = [];
  const missing = keys.filter(k => !Object.hasOwn(counts, k));
  if (missing.length) errors.push(`Missing TAP summary fields: ${missing.join(', ')}`);
  if (duplicates.length) errors.push(`Duplicate TAP summary fields: ${duplicates.join(', ')}`);
  if (!missing.length) {
    const sum = counts.pass + counts.fail + counts.cancelled + counts.skipped + counts.todo;
    if (counts.tests !== sum) {
      errors.push(`TAP count mismatch: tests=${counts.tests} != sum=${sum} (pass=${counts.pass}, fail=${counts.fail}, cancelled=${counts.cancelled}, skipped=${counts.skipped}, todo=${counts.todo})`);
    }
    if (counts.fail !== 0) errors.push(`TAP reported fail=${counts.fail}`);
    if (counts.cancelled !== 0) errors.push(`TAP reported cancelled=${counts.cancelled}`);
    if (expectedTotal !== undefined && counts.tests !== expectedTotal) {
      errors.push(`Expected total tests=${expectedTotal}, got tests=${counts.tests}`);
    }
  }
  return { ok: errors.length === 0, counts, errors };
}

function reconcileCppHostOutput(text, expectedSuiteCount) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const errors = [];
  if (!lines.includes('HOST TESTS OK')) errors.push('Missing "HOST TESTS OK" marker');
  const suites = lines.filter(l => l !== 'HOST TESTS OK' && /\bOK$/.test(l));
  if (!suites.length) errors.push('No C++ host test suite OK lines found');
  if (expectedSuiteCount !== undefined && suites.length !== expectedSuiteCount) {
    errors.push(`Expected C++ host suiteCount=${expectedSuiteCount}, got ${suites.length}`);
  }
  return { ok: errors.length === 0, suiteCount: suites.length, suites, errors };
}

function reconcileCHostProtocolOutput(text, expectedManifest) {
  const suites = [];
  const suiteMap = {};
  let totalChecks = 0;
  let totalFailures = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([a-zA-Z0-9_]+):\s+(\d+)\s+checks,\s+(\d+)\s+failures\s*$/.exec(line.trim());
    if (!m) continue;
    const checks = Number(m[2]);
    const failures = Number(m[3]);
    totalChecks += checks;
    totalFailures += failures;
    suiteMap[m[1]] = checks;
    suites.push({ suite: m[1], checks, failures });
  }
  const errors = [];
  if (!suites.length) errors.push('No C host-protocol summary lines found');
  if (totalFailures !== 0) errors.push(`C host-protocol failures=${totalFailures}`);
  if (expectedManifest) {
    if (Number.isSafeInteger(expectedManifest.totalChecks) && totalChecks !== expectedManifest.totalChecks) {
      errors.push(`Expected C host-protocol totalChecks=${expectedManifest.totalChecks}, got ${totalChecks}`);
    }
    if (expectedManifest.suites && typeof expectedManifest.suites === 'object') {
      for (const [name, expectedChecks] of Object.entries(expectedManifest.suites)) {
        if (suiteMap[name] !== expectedChecks) {
          errors.push(`Expected ${name}=${expectedChecks} checks, got ${suiteMap[name] ?? 'missing'}`);
        }
      }
      for (const name of Object.keys(suiteMap)) {
        if (!Object.hasOwn(expectedManifest.suites, name)) {
          errors.push(`Unexpected C host-protocol suite not in manifest: ${name}`);
        }
      }
    }
  }
  return { ok: errors.length === 0, suiteCount: suites.length, totalChecks, totalFailures, suites, errors };
}

function parseEnvExample(text) {
  const active = new Map();
  const documented = new Set();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    const activeMatch = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (activeMatch) {
      active.set(activeMatch[1], activeMatch[2].trim());
      documented.add(activeMatch[1]);
      continue;
    }
    const commentMatch = /^#\s*([A-Z][A-Z0-9_]*)\s*[:=]/.exec(line);
    if (commentMatch) documented.add(commentMatch[1]);
  }
  return { active, documented };
}

function parseRenderYamlEnv(text) {
  const entries = new Map();
  let currentKey = null;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const keyMatch = /^\s*-\s*key:\s*([A-Z][A-Z0-9_]*)\s*$/.exec(rawLine);
    if (keyMatch) {
      currentKey = keyMatch[1];
      entries.set(currentKey, { hasValue: false, value: null, syncFalse: false, generateValue: false });
      continue;
    }
    if (!currentKey) continue;
    const entry = entries.get(currentKey);
    const valMatch = /^\s+value:\s*(.*?)\s*$/.exec(rawLine);
    if (valMatch) {
      entry.hasValue = true;
      entry.value = valMatch[1].replace(/^["']|["']$/g, '');
      continue;
    }
    if (/^\s+sync:\s*false\s*$/.test(rawLine)) entry.syncFalse = true;
    else if (/^\s+generateValue:\s*true\s*$/.test(rawLine)) entry.generateValue = true;
    else if (/^\s*-\s+/.test(rawLine) || /^[A-Za-z]/.test(rawLine)) currentKey = null;
  }
  return entries;
}

function collectServerEnvRefs(serverDir) {
  const refs = new Set();
  for (const file of listFilesRecursive(serverDir, f => f.endsWith('.js'))) {
    const src = stripCommentsPreservingStrings(fs.readFileSync(file, 'utf8'), { allowBackticks: true });
    for (const m of src.matchAll(/\b(?:process\.)?env\.([A-Z][A-Z0-9_]+)\b/g)) refs.add(m[1]);
  }
  return refs;
}

function checkEnvSync(rootDir = REPO_ROOT) {
  const errors = [];
  const envExamplePath = path.join(rootDir, '.env.example');
  const renderYamlPath = path.join(rootDir, 'render.yaml');
  if (!fs.existsSync(envExamplePath)) errors.push('Missing .env.example');
  if (!fs.existsSync(renderYamlPath)) errors.push('Missing render.yaml');
  if (errors.length) return { ok: false, errors };

  const example = parseEnvExample(fs.readFileSync(envExamplePath, 'utf8'));
  const render = parseRenderYamlEnv(fs.readFileSync(renderYamlPath, 'utf8'));
  const serverDir = path.join(rootDir, 'server');
  const codeRefs = fs.existsSync(serverDir) ? collectServerEnvRefs(serverDir) : null;

  for (const key of REQUIRED_AUTH_RENDER_VARS) {
    if (!example.documented.has(key)) errors.push(`.env.example missing required var: ${key}`);
    if (!render.has(key)) errors.push(`render.yaml missing required var: ${key}`);
    if (codeRefs && !codeRefs.has(key)) errors.push(`server/ missing expected env reference: ${key}`);
  }
  for (const [key, meta] of render) {
    if (!example.documented.has(key)) errors.push(`render.yaml var undocumented in .env.example: ${key}`);
    if (SECRET_KEY_PATTERN.test(key) && meta.hasValue && meta.value !== '') {
      errors.push(`render.yaml secret-like key ${key} must use sync:false or generateValue:true, not hardcoded value`);
    }
  }
  for (const [key, value] of example.active) {
    if (SECRET_KEY_PATTERN.test(key) && value !== '') {
      errors.push(`.env.example secret-like key ${key} must remain empty`);
    }
  }
  for (const expect of LIMIT_ENV_EXPECTATIONS) {
    if (example.active.has(expect.name) && example.active.get(expect.name) !== expect.value) {
      errors.push(`.env.example ${expect.name}=${example.active.get(expect.name)} drifted from server/limits.js default ${expect.value}`);
    }
    if (expect.inRender && render.has(expect.name) && render.get(expect.name).hasValue && render.get(expect.name).value !== expect.value) {
      errors.push(`render.yaml ${expect.name}=${render.get(expect.name).value} drifted from server/limits.js default ${expect.value}`);
    }
  }
  return {
    ok: errors.length === 0,
    checkedRequiredAuthVars: REQUIRED_AUTH_RENDER_VARS.length,
    envExampleVarCount: example.documented.size,
    renderYamlVarCount: render.size,
    errors
  };
}

function scanContentForSecrets(relPath, content) {
  const hits = [];
  for (const sig of SECRET_VALUE_SIGNATURES) {
    if (sig.regex.test(content)) hits.push(`${relPath}: matched ${sig.label}`);
  }
  if (!relPath.startsWith('test/') && !relPath.endsWith('.md')) {
    if (/(?:^|\n)[ \t]*(?:AUTH_SESSION_SECRET|TRANSLATE_ACCESS_TOKEN|PROVISION_ACCESS_TOKEN|DEEPGRAM_API_KEY|GROQ_API_KEY|OPENAI_API_KEY|RIVER_API_KEY|FREEMODEL_API_KEY)[ \t]*=[ \t]*['"]?[A-Za-z0-9+/=_-]{16,}/.test(content)) {
      hits.push(`${relPath}: hardcoded env secret assignment`);
    }
  }
  return hits;
}

function listTrackedFiles(rootDir) {
  const out = execFileSync('git', ['ls-files'], { cwd: rootDir, encoding: 'utf8' });
  return out.split(/\r?\n/).filter(Boolean);
}

function checkTrackedSecrets(rootDir = REPO_ROOT, fileList = null) {
  const files = fileList || listTrackedFiles(rootDir);
  const findings = [];
  let scannedCount = 0;
  for (const rel of files) {
    if (BINARY_EXTENSIONS.test(rel)) continue;
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const buf = fs.readFileSync(full);
    if (buf.length > 2 * 1024 * 1024 || buf.includes(0)) continue;
    scannedCount += 1;
    findings.push(...scanContentForSecrets(rel, buf.toString('utf8')));
  }
  return { ok: findings.length === 0, scannedCount, findings };
}

function checkLearningsDocs(rootDir = REPO_ROOT) {
  const errors = [];
  const docPath = path.join(rootDir, 'docs', 'river-gpt-block-learnings.md');
  const prPath = path.join(rootDir, '.github', 'pull_request_template.md');
  for (const p of [docPath, prPath]) {
    if (!fs.existsSync(p)) errors.push(`Missing required file: ${path.relative(rootDir, p)}`);
  }
  if (errors.length) return { ok: false, errors };

  const doc = fs.readFileSync(docPath, 'utf8');
  const pr = fs.readFileSync(prPath, 'utf8');
  for (const sha of REQUIRED_EVIDENCE_SHAS) {
    if (!doc.includes(sha)) errors.push(`Learnings doc missing evidence SHA: ${sha}`);
  }
  for (const term of REQUIRED_CHECKLIST_TERMS) {
    const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    if (!doc.match(rx)) errors.push(`Learnings doc missing checklist term: ${term}`);
    if (!pr.match(rx)) errors.push(`PR template missing checklist term: ${term}`);
  }
  for (const name of ['AUTH_SESSION_SECRET', 'TRANSLATE_ACCESS_TOKEN', 'Auto-Deploy']) {
    if (!doc.includes(name)) errors.push(`Learnings doc missing key term: ${name}`);
  }
  return { ok: errors.length === 0, errors };
}

function parseArgs(argv) {
  const opts = { manifestPath: DEFAULT_MANIFEST_PATH };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--manifest' && i + 1 < argv.length) opts.manifestPath = path.resolve(argv[++i]);
    else if (a === '--reconcile-tap' && i + 1 < argv.length) opts.tapFile = argv[++i];
    else if (a === '--expect-tests' && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid --expect-tests value');
      opts.expectTests = n;
    } else if (a === '--reconcile-cpp' && i + 1 < argv.length) opts.cppFile = argv[++i];
    else if (a === '--reconcile-c' && i + 1 < argv.length) opts.cFile = argv[++i];
    else throw new Error(`Unknown or incomplete argument: ${a}`);
  }
  return opts;
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const manifest = loadManifest(opts.manifestPath);
  const report = {
    jsServer: checkJsRequireCycles(path.join(REPO_ROOT, 'server'), REPO_ROOT, manifest.cycles?.jsServer ?? 0),
    cHostProtocol: checkCIncludeCycles([
      path.join(REPO_ROOT, 'firmware', 'host-protocol', 'include'),
      path.join(REPO_ROOT, 'firmware', 'host-protocol', 'src')
    ], REPO_ROOT, manifest.cycles?.cHostProtocol ?? 0),
    cppFirmware: checkCIncludeCycles([
      path.join(REPO_ROOT, 'firmware', 'include'),
      path.join(REPO_ROOT, 'firmware', 'src')
    ], REPO_ROOT, manifest.cycles?.cppFirmware ?? 0),
    testFiles: checkTestFileDiscovery(REPO_ROOT, manifest),
    envSync: checkEnvSync(REPO_ROOT),
    secrets: checkTrackedSecrets(REPO_ROOT),
    docs: checkLearningsDocs(REPO_ROOT)
  };
  if (opts.tapFile !== undefined) {
    const text = opts.tapFile === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(opts.tapFile, 'utf8');
    const expected = opts.expectTests !== undefined ? opts.expectTests : manifest.node?.total;
    report.tap = reconcileTapOutput(text, expected);
  }
  if (opts.cppFile !== undefined) {
    report.cppHost = reconcileCppHostOutput(fs.readFileSync(opts.cppFile, 'utf8'), manifest.cppHost?.suiteCount);
  }
  if (opts.cFile !== undefined) {
    report.cHost = reconcileCHostProtocolOutput(fs.readFileSync(opts.cFile, 'utf8'), manifest.cHostProtocol);
  }
  const ok = Object.values(report).every(section => section.ok);
  console.log(JSON.stringify({ ok, ...report }, null, 2));
  process.exitCode = ok ? 0 : 1;
}

if (require.main === module) {
  main();
}

module.exports = {
  findCycles,
  stripCommentsPreservingStrings,
  loadManifest,
  checkTestFileDiscovery,
  checkJsRequireCycles,
  checkCIncludeCycles,
  reconcileTapOutput,
  reconcileCppHostOutput,
  reconcileCHostProtocolOutput,
  parseEnvExample,
  parseRenderYamlEnv,
  checkEnvSync,
  scanContentForSecrets,
  checkTrackedSecrets,
  checkLearningsDocs
};
