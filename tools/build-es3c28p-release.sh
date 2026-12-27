#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 1 ]]; then
  echo 'usage: bash tools/build-es3c28p-release.sh OUTPUT_DIR' >&2
  exit 2
fi
SOURCE_DATE_EPOCH=$(node tools/release-epoch.js)
export SOURCE_DATE_EPOCH
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT
export PLATFORMIO_BUILD_DIR="$build_dir"
"${PIO:-pio}" run -d firmware -e es3c28p -j "${PIO_JOBS:-4}"
node -e 'require("./tools/package-es3c28p-firmware").packageEs3c28pFirmware({outDir: process.argv[1], buildDir: process.argv[2]})' "$1" "$build_dir/es3c28p"
