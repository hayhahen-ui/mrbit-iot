#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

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
  const state = new Map(); // undefined=unvisited, 1=visiting, 2=visited
  const stack = [];
  const cycles = [];
  const seen = new Set();

  function dfs(node) {
    state.set(node, 1);
    stack.push(node);
    const deps = graph.get(node) || [];
    for (const dep of deps) {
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
  const candidates = [
    raw,
    raw + '.js',
    path.join(raw, 'index.js')
  ];
  for (const cand of candidates) {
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

function checkJsRequireCycles(targetDir, rootDir = targetDir) {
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
  return { ok: cycles.length === 0, fileCount: graph.size, cycles };
}

function checkCIncludeCycles(dirs, rootDir = REPO_ROOT) {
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
  return { ok: cycles.length === 0, fileCount: graph.size, cycles };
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

function reconcileCppHostOutput(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const errors = [];
  const okMarker = lines.includes('HOST TESTS OK');
  if (!okMarker) errors.push('Missing "HOST TESTS OK" marker');
  const suites = lines.filter(l => l !== 'HOST TESTS OK' && /\bOK$/.test(l));
  if (!suites.length) errors.push('No C++ host test suite OK lines found');
  return { ok: errors.length === 0, suiteCount: suites.length, suites, errors };
}

function reconcileCHostProtocolOutput(text) {
  const suites = [];
  let totalChecks = 0;
  let totalFailures = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([a-zA-Z0-9_]+):\s+(\d+)\s+checks,\s+(\d+)\s+failures\s*$/.exec(line.trim());
    if (!m) continue;
    const checks = Number(m[2]);
    const failures = Number(m[3]);
    totalChecks += checks;
    totalFailures += failures;
    suites.push({ suite: m[1], checks, failures });
  }
  const errors = [];
  if (!suites.length) errors.push('No C host-protocol summary lines found');
  if (totalFailures !== 0) errors.push(`C host-protocol failures=${totalFailures}`);
  return { ok: errors.length === 0, suiteCount: suites.length, totalChecks, totalFailures, suites, errors };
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
  const combined = doc + '\n' + pr;
  if (/(?:AUTH_SESSION_SECRET|TRANSLATE_ACCESS_TOKEN|PROVISION_ACCESS_TOKEN|DEEPGRAM_API_KEY|GROQ_API_KEY)\s*=\s*['"]?[A-Za-z0-9+/=_-]{16,}/.test(combined)) {
    errors.push('Possible hardcoded secret assignment detected in docs/template');
  }
  return { ok: errors.length === 0, errors };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--reconcile-tap' && i + 1 < argv.length) opts.tapFile = argv[++i];
    else if (a === '--expect-tests' && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (!Number.isSafeInteger(n) || n < 0) throw new Error(`Invalid --expect-tests value`);
      opts.expectTests = n;
    } else if (a === '--reconcile-cpp' && i + 1 < argv.length) opts.cppFile = argv[++i];
    else if (a === '--reconcile-c' && i + 1 < argv.length) opts.cFile = argv[++i];
    else throw new Error(`Unknown or incomplete argument: ${a}`);
  }
  return opts;
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const report = {
    jsServer: checkJsRequireCycles(path.join(REPO_ROOT, 'server'), REPO_ROOT),
    cHostProtocol: checkCIncludeCycles([
      path.join(REPO_ROOT, 'firmware', 'host-protocol', 'include'),
      path.join(REPO_ROOT, 'firmware', 'host-protocol', 'src')
    ], REPO_ROOT),
    cppFirmware: checkCIncludeCycles([
      path.join(REPO_ROOT, 'firmware', 'include'),
      path.join(REPO_ROOT, 'firmware', 'src')
    ], REPO_ROOT),
    docs: checkLearningsDocs(REPO_ROOT)
  };
  if (opts.tapFile !== undefined) {
    const text = opts.tapFile === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(opts.tapFile, 'utf8');
    report.tap = reconcileTapOutput(text, opts.expectTests);
  }
  if (opts.cppFile !== undefined) {
    report.cppHost = reconcileCppHostOutput(fs.readFileSync(opts.cppFile, 'utf8'));
  }
  if (opts.cFile !== undefined) {
    report.cHost = reconcileCHostProtocolOutput(fs.readFileSync(opts.cFile, 'utf8'));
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
  checkJsRequireCycles,
  checkCIncludeCycles,
  reconcileTapOutput,
  reconcileCppHostOutput,
  reconcileCHostProtocolOutput,
  checkLearningsDocs
};
