#!/usr/bin/env bash
# Smoke-tests a standalone binary from build.mjs: version, built-in schemas,
# and a real init → change → change show --artifacts → instructions run in a scratch project.
#
#   bash scripts/binary/smoke.sh dist-bin/tspec-<os>-<arch>
set -euo pipefail

expected=$(sed -nE 's/^  "version": "([^"]+)".*/\1/p' "$(dirname "$0")/../../package.json")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Run it from, and keep its data under, paths with a space and non-ASCII
# characters, as on a machine whose user name has them. Renamed too, as a
# user would after downloading.
mkdir -p "$work/bin dir ü"
bin="$work/bin dir ü/tspec"
case "$1" in *.exe) bin="$bin.exe" ;; esac
cp "$1" "$bin"

# Keep the run off the user's real config and data, and offline.
export XDG_CONFIG_HOME="$work/config ü" XDG_DATA_HOME="$work/data ü"
export TSPEC_TELEMETRY=0 TSPEC_NO_UPDATE_CHECK=1 NO_COLOR=1
node "$(dirname "$0")/../../test/helpers/skill-release.mjs" "$work/release"
export GH_HOST=skills.example.invalid GIT_CONFIG_GLOBAL="$work/release/gitconfig"
mkdir "$work/project" && cd "$work/project"

fail() { echo "FAIL: $*" >&2; exit 1; }

version=$("$bin" --version)
[ "$version" = "$expected" ] || fail "--version printed '$version', expected '$expected'"

"$bin" schemas --json | grep -q '"source": "package"' || fail "built-in schema not found"
"$bin" init --scope project --tools claude > /dev/null
[ -f .claude/skills/tspec/SKILL.md ] || fail "Claude cannot read the tspec skill"
[ -f tspec/config.yaml ] || fail "init did not write tspec/config.yaml"
grep -q 'schema: spec-driven-org' tspec/config.yaml || fail "init did not configure spec-driven-org"
"$bin" change new demo --clarified --artifacts proposal,specs,design,tasks > /dev/null
"$bin" change show demo --artifacts --json | grep -q '"id": "proposal"' || fail "change show --artifacts did not report proposal"
"$bin" instructions proposal --change demo --detail template | grep -q '#+TITLE: Proposal' || fail "instructions missing the proposal template"

# A damaged copy of the extracted schemas is repaired, not trusted.
find "$XDG_DATA_HOME" -path '*binary-schemas*' -name proposal.org -delete
"$bin" instructions proposal --change demo --detail template | grep -q '#+TITLE: Proposal' || fail "damaged schema copy was not repaired"

# Standalone task tree read on a fixed release-sample fixture.
"$bin" change new release-sample --clarified --artifacts tasks > /dev/null
cat > tspec/changes/release-sample/tasks.org <<'EOF'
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
task_tree=$("$bin" task tree --change release-sample --json)
printf '%s\n' "$task_tree" | grep -q '"handle": "sample-root-task"' || fail "task tree missing sample-root-task"
printf '%s\n' "$task_tree" | grep -q '"handle": "sample-dependent-task"' || fail "task tree missing sample-dependent-task"

# The CLI must run once per invocation, not once per entry point.
[ "$("$bin" schemas | grep -c 'Available schemas')" = 1 ] || fail "CLI ran more than once"

echo "OK: $(basename "$1") ($version)"
