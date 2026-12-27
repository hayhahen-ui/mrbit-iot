# River / GPT BLOCK Learnings & Guardrails

Baseline `origin/main` when this document was added: `dcf5a05719ea64aecd6830a4ee467fcac91e2659`.

Purpose: convert lessons from the River / GPT BLOCK review cycle into durable repo documentation, PR checklist gates, and automated zero-network checks so the same failures cannot recur silently. This document and its guardrails do not change runtime translation, auth, or voice behavior.

## Evidence SHA Index

| Ref | Full SHA | Summary |
| --- | --- | --- |
| Base before River fixes | `0c8f99466aaa45e1691fdd0e360c3a534c91a66b` | Move Unity native test to `firmware/test/unity` |
| River provider fixes | `298729559d6a1862912f8946a77ee0bcfcea59bf` | Propagate abort signal and guard model cache refresh races |
| UX token fixes | `f45057b8e9f45a22e827d473122be2c0b68bc55f` | Normalize access tokens, clarify 401 states, redact banners, wipe on `pagehide` |
| Hyper P0 base | `b8b7a98ed2581500495c601f0f43b11d532e4d80` | Fix early replay invalidation and preserve untimed ASR finals |
| Voice P0 branch | `c9e78d41c33d052511ac43773a782cff8f920bc4` | 4 P0 fixes on `b8b7a98` (overlap, duration, renewal, limits) |
| Counterpart squash merge | `c8240c048d9c8cf04feb8de2411719549fbe18da` | Squash-merged voice P0 GPT stack (`OTA 60005`) onto `main` |
| Parallel merge into `main` | `d3b7ae10af114ac948753e0ee8edb8e694931a01` | Merge `fix/voice-p0-4-on-b8b7a98-carbon` (`c9e78d4`) after `f45057b` (`624f93e`) |
| Auth session branch | `46d663f00c7b6cab4e231f8e759152602ddc49cc` | Signed `HttpOnly` session cookies, CSRF, rate limits, login UX |
| Auth session merge on `main` | `dcf5a05719ea64aecd6830a4ee467fcac91e2659` | Merge `fix/auth-ux-session` (`46d663f`) into `main` |

---

## Core Learnings

### (a) P1 — `132 ≠ 134` Test-Count Mismatch

- **Problem:** Review reports cited a count mismatch (`132` vs `134`) without reconciled machine output. Unreconciled counts hide skipped, dropped, or newly added tests (or duplicate/missing test files).
- **Rule:**
  1. Never quote memory or hand-added test totals.
  2. Always paste the exact command and the final TAP / harness summary lines (`tests`, `pass`, `fail`, `cancelled`, `skipped`, `todo`).
  3. Reconcile `tests === pass + fail + cancelled + skipped + todo`, confirm `fail === 0` and `cancelled === 0`, and check totals against the previous baseline delta (expected `+N` new tests, `0` silently removed).
  4. Verify automatically with `node tools/check-learnings-guardrails.js --reconcile-tap <tap-file> --expect-tests <N>`.

### (b) Dependency Cycle Finding — Zero Cycles Allowed

- **Problem:** The BLOCK review flagged a cycle issue. Circular `require()` links in Node cause partially initialized module exports (`undefined` destructured functions/constants); circular `#include "..."` links in C/C++ cause fragile header ordering and build breaks across host and firmware targets.
- **Rule:**
  1. JS local `require()` cycles in `server/` must remain **0**.
  2. C `#include "..."` cycles in `firmware/host-protocol` and C/C++ `#include "..."` cycles in `firmware/{include,src}` must remain **0**.
  3. Shared constants live in leaf modules such as `server/limits.js`, `firmware/include/config.h`, and `firmware/host-protocol/include/config.h` with no back-edges.
  4. Verified automatically by `node tools/check-learnings-guardrails.js` and `test/learnings-guardrails.test.js`.

### (c) P2 / P3 BLOCK Items — Actionable In-Repo Evidence Required

- **Problem:** In the `0c8f994` baseline, external BLOCK references (`132≠134`, `cycle`, `P2`, `P3`, and a separate River branch) had no branch, commit, patch file, or review document in the repository. External-only notes cannot be traced to lines of code, verified, or regression-tested safely. Similarly, `9616d0b2` / `9e3f5808` referenced in `c8240c0`'s commit message were not resolvable git objects when branching from `b8b7a98`.
- **Rule:**
  1. Every BLOCK finding must land **in-repo** (PR review comment, committed doc, branch, or patch file) with exact file path, line range, reproduction steps, and base SHA before it is treated as actionable.
  2. If a referenced commit/finding cannot be located in git/GitHub, explicitly record that fact in the commit message and final report rather than fabricating a fix or provenance.

### (d) Abort Propagation & Model-Cache Refresh Races (`2987295`)

- **Evidence:** `298729559d6a1862912f8946a77ee0bcfcea59bf` (`server/gateway.js`, `server/models.js`, `test/models.test.js`).
- **Lessons:**
  1. **Abort propagation:** In `server/gateway.js` (`translateCandidate`), catch blocks must check `if (signal?.aborted)` and exit (`break` / rethrow `signal.reason || err`) instead of logging bogus upstream failures, poisoning model cooldowns, or falling through to another candidate after the caller already aborted.
  2. **Model-cache generation guard:** In `server/models.js` (`createModelRegistry`), track a monotonic `generations` counter per provider. Increment on `invalidate()` and on new loads; only write to `cache` if the resolved generation still matches, and only delete `inflight` if `inflight.get(provider) === promise`. Also guard `getAutoPlan(turn)` against writing a stale discovery response after `invalidate()`.

### (e) UX Token Hygiene (`f45057b`)

- **Evidence:** `f45057b8e9f45a22e827d473122be2c0b68bc55f` (`web/index.html`, `web/flash.html`, `test/conversation-replay.test.js`, `test/es3c28p-flash-mindmap.test.js`).
- **Lessons:**
  1. **Normalize pasted tokens:** strip leading `Bearer ` prefix and whitespace before sending, and reject non-printable ASCII / whitespace / newline characters client-side before `fetch`.
  2. **Distinct 401 states:** handle non-JSON 401 bodies safely (`readJsonSafe`), distinguish `auth_not_configured` from invalid/missing token, and report `/api/provision/profile` 401 as a token error rather than an expired claim.
  3. **Banner redaction:** pass error text through `redactLogText(...)` on `web/flash.html` so echoed secrets never appear in status banners or serial logs.
  4. **Lifecycle wipe:** clear token inputs and cached provisioning output on `pagehide` (leaving `visibilitychange` alone while the tab is only hidden).

### (f) Auth Session & Render Deployment Lessons (`dcf5a05`)

- **Evidence:** `46d663f00c7b6cab4e231f8e759152602ddc49cc` merged via `dcf5a05719ea64aecd6830a4ee467fcac91e2659` (`server/auth-session.js`, `server/gateway.js`, `server/audio.js`, `server/limits.js`, `web/index.html`, `web/flash.html`, `.env.example`, `render.yaml`, `test/auth-session.test.js`).
- **Lessons:**
  1. **Short-lived HttpOnly cookie:** after one-time token login (`POST /api/auth/login`), store an HMAC-SHA256 signed `mrbit_session` cookie (`HttpOnly; SameSite=Strict; Path=/; Max-Age=1200`, clamped `60..1800`, plus `Secure` in production/HTTPS), wipe the input from DOM immediately, and never write tokens to `localStorage`, `sessionStorage`, or JS-readable cookies.
  2. **CSRF + rate limiting:** enforce `checkCsrf` on cookie-authenticated mutations (and WS cookie upgrades), keep `Authorization: Bearer` backward compatible with no fallback from a wrong Bearer header to an ambient cookie, and bound login attempts per IP and per `IP+scope` (`429` + `Retry-After`, identical `401 auth_failed` with no token oracle).
  3. **Both env vars required on Render:** `AUTH_SESSION_SECRET` (32+ printable ASCII chars; otherwise login fails closed with `503 session_not_configured` while `/healthz` stays `200`) **and** `TRANSLATE_ACCESS_TOKEN` (and/or `PROVISION_ACCESS_TOKEN` for provision scope) must **both** be configured on Render, or `POST /api/auth/login` returns `503 auth_not_configured`. Never commit or log secret values.
  4. **Manual Render deploys:** Render Auto-Deploy is disabled for this service, so pushing to `main` does **not** roll out the new build automatically. Always verify production after a manual deploy by comparing a served asset/fingerprint (not just `GET /healthz` returning `200` and `version: "6.0.0"`, since `/healthz` does not expose a git commit SHA).

### (g) Parallel Merge & Ancestry Lessons (`d3b7ae1`)

- **Evidence:** `d3b7ae10af114ac948753e0ee8edb8e694931a01` (merge base `a56da1deb735d3ca5c31c68fa2c206969ba1a2a8` vs squash merge `c8240c048d9c8cf04feb8de2411719549fbe18da` on `main`).
- **Lessons:**
  1. **Check ancestry before merging parallel versions:** `git merge-base origin/main <branch>` revealed that `c9e78d4` branched from `b8b7a98`, which had already been squash-merged into `main` via `c8240c0` alongside `OTA 60005` — triggering 26 conflicts (18 files untouched by `c9e78d4` itself).
  2. **Separate untouched evolved files from overlapping edits:** compare `git diff --name-only <branch-base> <branch>` against unmerged files so newer `main` work (`OTA 60005`, `replay`/`boot_id`/`pcm_ack`, `batchOnGap`, `f45057b` UX fixes) is preserved instead of overwritten.
  3. **Catch duplicate declarations immediately:** resolving overlapping hunks left a duplicate `CANONICAL_UINT_RE` declaration in `server/audio.js`; running the full `node --test` suite right after conflict resolution caught it immediately before pushing.

---

## Automated Guardrail Commands

```bash
# 1. Cycle checks (server/ JS require cycles, firmware/host-protocol & firmware/ C/C++ #include cycles)
#    + learnings doc / PR template integrity check
node tools/check-learnings-guardrails.js

# 2. Full Node test run with TAP capture + exact count reconciliation
tmp_tap=$(mktemp)
set -o pipefail
node --test --test-concurrency=2 --test-timeout=30000 | tee "$tmp_tap"
node tools/check-learnings-guardrails.js --reconcile-tap "$tmp_tap"
rm -f "$tmp_tap"

# 3. Firmware C++ and C host-protocol suites + reconciliation
tmp_cpp=$(mktemp)
tmp_c=$(mktemp)
bash firmware/test/run_host_tests.sh | tee "$tmp_cpp"
make -C firmware/host-protocol/host_test test | tee "$tmp_c"
make -C firmware/host-protocol/host_test clean
node tools/check-learnings-guardrails.js --reconcile-cpp "$tmp_cpp" --reconcile-c "$tmp_c"
rm -f "$tmp_cpp" "$tmp_c"
```

---

## BLOCK Review Checklist

Every PR and review response must include:

- [ ] **Exact base SHA:** full 40-char SHA from `git rev-parse origin/main` (plus `git merge-base` check if merging a parallel branch).
- [ ] **Branch name & final commit SHA:** verified via `git ls-remote`.
- [ ] **In-repo finding references:** file paths, line ranges, and reproduction steps for every P0/P1/P2/P3 finding.
- [ ] **Test commands & exact pass/fail counts:** raw counts reconciled (`tests === pass + fail + cancelled + skipped + todo`, zero unrecorded skips/drops) for Node, C++ host tests, and C host-protocol checks.
- [ ] **Cycle check result:** `server/` JS require cycles (`0`), `firmware/host-protocol` C include cycles (`0`), `firmware/{include,src}` C/C++ include cycles (`0`).
- [ ] **Env var names changed (never values):** name, required/optional, format, safe default (noting both `AUTH_SESSION_SECRET` and `TRANSLATE_ACCESS_TOKEN` / `PROVISION_ACCESS_TOKEN` when auth is touched).
- [ ] **Merge & deploy status:** explicitly state merged vs unmerged, `main` touched vs untouched, deployed vs not deployed (Render Auto-Deploy is disabled; manual deploy + live asset verification required).
