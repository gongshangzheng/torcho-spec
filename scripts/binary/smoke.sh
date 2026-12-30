#!/usr/bin/env bash
# Smoke-tests a standalone binary from build.mjs: version, built-in schemas,
# and a real init → change → change show → instruction run in a scratch project.
#
#   bash scripts/binary/smoke.sh dist-bin/tspec-<os>-<arch>
#   bash scripts/binary/smoke.sh --no-node-only dist-bin/tspec-<os>-<arch>
set -euo pipefail

mode=smoke
if [ "${1:-}" = "--no-node-only" ]; then
  mode=no-node-only
  shift
fi
[ "$#" -eq 1 ] || {
  echo "Usage: bash scripts/binary/smoke.sh [--no-node-only] <tspec-binary>" >&2
  exit 2
}

expected=$(sed -nE 's/^  "version": "([^"]+)".*/\1/p' "$(dirname "$0")/../../package.json")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

input_bin=$1
case "$input_bin" in
  /*|[A-Za-z]:/*) bin="$input_bin" ;;
  *) bin="$(cd "$(dirname "$input_bin")" && pwd)/$(basename "$input_bin")" ;;
esac

check_without_node() {
  local bin_path=$1
  local project=$2
  local node_free="$work/no-node"
  mkdir -p "$node_free"
  if PATH="$node_free" command -v node >/dev/null 2>&1; then
    fail "node remained reachable on the restricted PATH"
  fi

  local version_out version_code tree_out tree_code help_out help_code
  set +e
  version_out=$(cd "$project" && PATH="$node_free" "$bin_path" --version 2>&1)
  version_code=$?
  tree_out=$(cd "$project" && PATH="$node_free" "$bin_path" task tree --change release-sample --json 2>&1)
  tree_code=$?
  help_out=$(cd "$project" && PATH="$node_free" "$bin_path" --help --json 2>&1)
  help_code=$?
  set -e

  printf 'node-free tspec --version exit=%s output=%s\n' "$version_code" "$version_out"
  printf 'node-free tspec task tree exit=%s output=%s\n' "$tree_code" "$tree_out"
  printf 'node-free tspec --help --json exit=%s chars=%s\n' "$help_code" "${#help_out}"
  [ "$version_code" -eq 0 ] && [ "$version_out" = "$expected" ] \
    || fail "node-free --version printed '$version_out' (exit $version_code), expected '$expected'"
  [ "$tree_code" -eq 0 ] || fail "node-free task tree failed (exit $tree_code)"
  [ "$help_code" -eq 0 ] || fail "node-free --help --json failed (exit $help_code)"
  printf '%s\n' "$tree_out" | grep -q '"handle": "sample-root-task"' \
    || fail "node-free task tree missing sample-root-task"
  printf '%s\n' "$tree_out" | grep -q '"handle": "sample-dependent-task"' \
    || fail "node-free task tree missing sample-dependent-task"
  case "$help_out" in
    *'"code": "schemas_command"'*) ;;
    *) fail "node-free --help --json output was truncated" ;;
  esac
}

write_release_sample() {
  mkdir -p "$1/tspec/changes/release-sample"
  cat > "$1/tspec/changes/release-sample/tasks.org" <<'EOF'
#+TITLE: Release Sample Tasks
#+STARTUP: num
#+TSPEC_TASK_MODEL: workflow-v1
#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED

* TODO Sample root task
:PROPERTIES:
:ID: 11111111-1111-4111-8111-111111111111
:HANDLE: sample-root-task
:END:

* TODO Sample dependent task
:PROPERTIES:
:ID: 22222222-2222-4222-8222-222222222222
:HANDLE: sample-dependent-task
:DEPENDS_ON: 11111111-1111-4111-8111-111111111111
:END:
EOF
}

export XDG_CONFIG_HOME="$work/config ü 测试" XDG_DATA_HOME="$work/data ü 测试"
export TSPEC_TELEMETRY=0 TSPEC_NO_UPDATE_CHECK=1 NO_COLOR=1

if [ "$mode" = "no-node-only" ]; then
  write_release_sample "$work/project"
  check_without_node "$bin" "$work/project"
  echo "OK (no Node.js): $(basename "$input_bin") ($expected)"
  exit 0
fi

# Run it from, and keep its data under, paths with a space and non-ASCII
# characters, as on a machine whose user name has them. Renamed too, as a
# user would after downloading.
mkdir -p "$work/bin dir ü 测试"
run_bin="$work/bin dir ü 测试/tspec"
case "$input_bin" in *.exe) run_bin="$run_bin.exe" ;; esac
cp "$input_bin" "$run_bin"

# Keep the run off the user's real config and data, and offline.
node "$(dirname "$0")/../../test/helpers/skill-release.mjs" "$work/release"
export GH_HOST=skills.example.invalid GIT_CONFIG_GLOBAL="$work/release/gitconfig"
mkdir "$work/project" && cd "$work/project"

version=$("$run_bin" --version)
[ "$version" = "$expected" ] || fail "--version printed '$version', expected '$expected'"

"$run_bin" schemas --json | grep -q '"source": "package"' || fail "built-in schema not found"
"$run_bin" init --scope project --tools claude > /dev/null
[ -f .claude/skills/tspec/SKILL.md ] || fail "Claude cannot read the tspec skill"
[ -f tspec/config.yaml ] || fail "init did not write tspec/config.yaml"
grep -q 'schema: spec-driven-org' tspec/config.yaml || fail "init did not configure spec-driven-org"
"$run_bin" change new demo --clarified --artifacts proposal,specs,design,tasks > /dev/null
"$run_bin" change show demo --artifacts --json | grep -q '"id": "proposal"' || fail "change show --artifacts did not report proposal"
"$run_bin" instruction proposal --content | grep -q 'Author `proposal.org`' || fail "built-in proposal instruction not found"
"$run_bin" change show demo --artifact proposal --detail template | grep -q '#+TITLE: Proposal' || fail "proposal template not found"

# A damaged copy of the extracted schemas is repaired, not trusted.
find "$XDG_DATA_HOME" -path '*binary-schemas*' -name proposal.org -delete
"$run_bin" change show demo --artifact proposal --detail template | grep -q '#+TITLE: Proposal' || fail "damaged schema copy was not repaired"

# Standalone task tree read on a fixed release-sample fixture.
"$run_bin" change new release-sample --clarified --artifacts tasks > /dev/null
write_release_sample "$work/project"
task_tree=$("$run_bin" task tree --change release-sample --json)
printf '%s\n' "$task_tree" | grep -q '"handle": "sample-root-task"' || fail "task tree missing sample-root-task"
printf '%s\n' "$task_tree" | grep -q '"handle": "sample-dependent-task"' || fail "task tree missing sample-dependent-task"

check_without_node "$run_bin" "$work/project"

# The CLI must run once per invocation, not once per entry point.
[ "$("$run_bin" schemas | grep -c 'Available schemas')" = 1 ] || fail "CLI ran more than once"

echo "OK: $(basename "$input_bin") ($version)"
