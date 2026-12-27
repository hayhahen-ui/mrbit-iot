#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp include/{config,secrets.example}.h "$tmp"
printf '#include "config.h"\n' > "$tmp/probe.cpp"
"${CXX:-g++}" -std=c++17 -c -o "$tmp/probe.o" "$tmp/probe.cpp"
for flag in -DDEVICE_TOKEN=forbidden -DWIFI_PASSWORD=forbidden -DMRBIT_ALLOW_INSECURE; do
  if "${CXX:-g++}" -std=c++17 -c -o "$tmp/probe.o" "$flag" "$tmp/probe.cpp" 2> "$tmp/diag"; then exit 1; fi
  grep -q 'MRBIT: provision credentials at runtime' "$tmp/diag"
done
touch "$tmp/secrets.h"
cp "$tmp/probe.cpp" "$tmp/header_probe.cpp"
if "${CXX:-g++}" -std=c++17 -c -o "$tmp/header_probe.o" "$tmp/header_probe.cpp" 2> "$tmp/diag"; then exit 1; fi
grep -q 'MRBIT: provision credentials at runtime' "$tmp/diag"
echo 'check_build_guard: OK'
