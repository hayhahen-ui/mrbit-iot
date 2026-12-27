#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 1 || -z "$1" ]]; then
  echo 'usage: bash tools/build-es3c28p-release.sh OUTPUT_DIR' >&2
  exit 2
fi
out=$(node -p 'require("node:path").resolve(process.argv[1])' -- "$1")
cd "$(dirname "$0")/.."
export TZ=UTC LC_ALL=C.UTF-8
SOURCE_DATE_EPOCH=$(node tools/release-epoch.js)
export SOURCE_DATE_EPOCH
if [[ -n "${PLATFORMIO_BUILD_FLAGS:-}${PLATFORMIO_BUILD_UNFLAGS:-}${PLATFORMIO_EXTRA_SCRIPTS:-}" ]]; then
  echo 'Unexpected build overrides' >&2
  exit 1
fi
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT
export PLATFORMIO_BUILD_DIR="$build_dir"
"${PIO:-pio}" run -d firmware -e es3c28p -j "${PIO_JOBS:-4}"
node -e '
  const [outDir, buildDir] = process.argv.slice(1);
  const { packageEs3c28pFirmware } = require("./tools/package-es3c28p-firmware");
  packageEs3c28pFirmware({ outDir, buildDir, bootApp0Path: buildDir + "/boot_app0.bin" });
' -- "$out" "$build_dir/es3c28p"
(cd "$out" && sha256sum -c SHA256SUMS)
