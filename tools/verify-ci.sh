#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

tmp_tap="$(mktemp)"
tmp_cpp="$(mktemp)"
tmp_c="$(mktemp)"
cleanup() {
  rm -f "$tmp_tap" "$tmp_cpp" "$tmp_c"
  make -C firmware/host-protocol/host_test clean >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "=== Node.js test suite ==="
node --test --test-concurrency=2 --test-timeout=30000 > "$tmp_tap" 2>&1 || {
  cat "$tmp_tap"
  exit 1
}
tail -n 10 "$tmp_tap"

echo "=== C++ firmware host tests ==="
bash firmware/test/run_host_tests.sh | tee "$tmp_cpp"

echo "=== C host-protocol tests ==="
make -C firmware/host-protocol/host_test test | tee "$tmp_c"

echo "=== P1/P2/P3 guardrails & count reconciliation ==="
node tools/check-learnings-guardrails.js \
  --manifest tools/expected-test-counts.json \
  --reconcile-tap "$tmp_tap" \
  --reconcile-cpp "$tmp_cpp" \
  --reconcile-c "$tmp_c"
