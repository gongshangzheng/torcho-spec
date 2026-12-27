#!/usr/bin/env bash
# Checks `tspec install` matches the current install-standalone.ts contract:
# until a trusted installer is published with release assets, both the Node
# build and the standalone binary must refuse production installs and invalid
# versions without writing or modifying any binary. Needs `pnpm build`.
#
#   bash scripts/binary/install-check.sh dist-bin/tspec-<asset>
set -euo pipefail

asset=$1
ext=""
case "$asset" in *.exe) ext=".exe" ;; esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export XDG_CONFIG_HOME="$work/config" XDG_DATA_HOME="$work/data" TSPEC_TELEMETRY=0 TSPEC_NO_UPDATE_CHECK=1
unset TSPEC_DOWNLOAD_URL TSPEC_RELEASES_URL TSPEC_VERSION
fail() { echo "FAIL: $*" >&2; exit 1; }

assert_install_refused() {
  local label=$1
  local expected=$2
  shift 2
  local out=""
  if out=$("$@" 2>&1); then
    fail "$label unexpectedly succeeded: $out"
  fi
  printf '%s\n' "$out" | grep -q "$expected" || fail "$label printed unexpected output: $out"
}

# 1. From the Node build, into a fresh folder.
assert_install_refused "node install" "No trusted installer is published with the release assets yet" \
  env TSPEC_INSTALL_DIR="$work/from-node" node bin/tspec.js install
[ ! -e "$work/from-node/tspec$ext" ] || fail "node install wrote a binary without a trusted installer"

assert_install_refused "node install invalid version" "Not a release version" \
  env TSPEC_INSTALL_DIR="$work/from-node" node bin/tspec.js install main
[ ! -e "$work/from-node/tspec$ext" ] || fail "node install wrote a binary for an invalid version"

# 2. From the standalone binary, existing bytes remain untouched.
mkdir "$work/self"
self="$work/self/my-tspec$ext"
cp "$asset" "$self"
"$self" version | grep -q '(standalone)' || fail "binary copy is not standalone"

assert_install_refused "standalone install" "No trusted installer is published with the release assets yet" \
  env -u TSPEC_INSTALL_DIR -u TSPEC_INSTALL_NAME "$self" install
cmp "$self" "$asset" || fail "standalone install modified the existing binary"

assert_install_refused "standalone install invalid version" "Not a release version" \
  env -u TSPEC_INSTALL_DIR -u TSPEC_INSTALL_NAME "$self" install main
cmp "$self" "$asset" || fail "standalone install modified the existing binary for an invalid version"

echo "OK: tspec install refusal contract ($asset)"
