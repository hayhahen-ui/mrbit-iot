#!/usr/bin/env bash
# Chay toan bo host test (logic thuan C++, khong can board/toolchain ESP32).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${TMPDIR:-/tmp}/mrbit-host-test"
mkdir -p "$OUT"
CXX="${CXX:-g++}"
for t in test/test_*.cpp; do
  name="$(basename "$t" .cpp)"
  extra=""
  if [ "$name" = "test_board_es3c28p" ]; then extra="-DMRBIT_BOARD_ES3C28P=1"; fi
  # shellcheck disable=SC2086
  "$CXX" -std=c++17 -Wall -Wextra -Werror -Iinclude $extra "$t" \
    src/pcm_proc.cpp src/protocol.cpp src/ws_frame.cpp src/ota.cpp src/kaizen_p0.cpp -o "$OUT/$name"
  "$OUT/$name"
done
echo "HOST TESTS OK"
