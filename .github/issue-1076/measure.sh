#!/usr/bin/env bash
set -euo pipefail

BASE=275c1d03bfac822cfc5c39ce0933c06c6da3ce4d
CONTROL="$GITHUB_WORKSPACE/control/.github/issue-1076"
SUBJECT="$GITHUB_WORKSPACE/subject"
R="$RESULT_ROOT"
PATH_TOOLS="$PATH"
mkdir -p "$R"
cd "$SUBJECT"

# Preserve only explicit, non-secret settings in the test processes.
isolated() {
  env -i HOME="$ISOLATED/h" TMPDIR="$ISOLATED/t" PATH="$PATH_TOOLS" \
    CI=1 LANG=C.UTF-8 TZ=UTC "$@"
}

remaining() {
  local start now left required="$1"
  start=$(<"$R/started.epoch")
  now=$(date +%s)
  left=$((1200 - (now - start)))
  printf 'remaining_seconds=%s required_seconds=%s\n' "$left" "$required"
  if (( left < required )); then
    echo 'Insufficient remaining 20-minute budget; stopping.' >&2
    return 1
  fi
}

# timeout is a last-resort ceiling on this runner's own command tree.
run_record() {
  local name="$1" required="$2"; shift 2
  remaining "$required"
  printf 'started\n' > "$R/$name.state"
  echo "Starting $name"
  local status=0
  /usr/bin/time -p -o "$R/$name.time" timeout --signal=TERM --kill-after=15s 300s \
    env -i HOME="$ISOLATED/h" TMPDIR="$ISOLATED/t" PATH="$PATH_TOOLS" \
    CI=1 LANG=C.UTF-8 TZ=UTC "$@" > "$R/$name.log" 2>&1 || status=$?
  printf '%s\n' "$status" > "$R/$name.exit"
  if (( status != 0 )); then
    printf 'failed-or-interrupted\n' > "$R/$name.state"
    echo "$name failed or was interrupted: exit=$status" >&2
    return "$status"
  fi
  printf 'finished\n' > "$R/$name.state"
  echo "Finished $name"
}

check_report() {
  python3 - "$R/$1.json" "$2" <<'PY'
import json, sys
from pathlib import Path
p, scope = Path(sys.argv[1]), sys.argv[2]
r = json.loads(p.read_text())
a = [a for f in r['testResults'] for a in f['assertionResults']]
selected = [a for a in a if 'marks malformed and invalid SessionSummary sources unavailable' in a['fullName']]
print(f"{p.name}: total={r['numTotalTests']} passed={r['numPassedTests']} skipped={r['numPendingTests']} failed={r['numFailedTests']} selected={len(selected)} selected_passed={sum(x['status']=='passed' for x in selected)}")
if not r.get('success') or r['numFailedTests'] or not selected or any(x['status'] != 'passed' for x in selected):
    raise SystemExit('report incomplete, failed, or selected case not executed')
if scope == 'target' and r['numPassedTests'] != len(selected):
    raise SystemExit('unexpected selected tests')
PY
}

case "${1:?mode required}" in
prepare)
  test -f "$R/started.epoch"
  test "$(git rev-parse HEAD)" = "$(<"$CONTROL/subject.txt")"
  test -z "$(git status --porcelain --untracked-files=normal)"
  git merge-base --is-ancestor "$BASE" HEAD
  python3 - "$BASE" <<'PY'
import subprocess, sys
base = sys.argv[1]
allowed = {'packages/cli/src/index.ts', 'packages/cli/src/session-command.test.ts', 'packages/cli/src/session-timeline-command.ts'}
changed = set(subprocess.check_output(['git', 'diff', '--name-only', base, 'HEAD'], text=True).splitlines())
if not changed <= allowed:
    raise SystemExit(f'subject includes unexpected paths: {sorted(changed - allowed)}')
print('subject changed paths:', ', '.join(sorted(changed)) or '(baseline)')
PY
  ISOLATED=$(mktemp -d /tmp/e1076.XXXXXXXX)
  mkdir "$ISOLATED/h" "$ISOLATED/t"
  printf '%s\n' "$ISOLATED" > "$R/isolated-root.txt"
  {
    printf 'base=%s\nsubject=%s\n' "$BASE" "$(git rev-parse HEAD)"
    printf 'runner_os=%s\nrunner_arch=%s\nimage_os=%s\nimage_version=%s\n' "${RUNNER_OS:-unknown}" "${RUNNER_ARCH:-unknown}" "${ImageOS:-unknown}" "${ImageVersion:-unknown}"
    printf 'node=%s\npnpm=%s\n' "$(node --version)" "$(pnpm --version)"
    printf 'logical_cpu=%s\navailable_parallelism=%s\n' "$(getconf _NPROCESSORS_ONLN)" "$(node -p 'require("node:os").availableParallelism()')"
    printf 'env=CI=1 LANG=C.UTF-8 TZ=UTC HOME and TMPDIR in dedicated /tmp; Vitest defaults; no dependency cache\n'
    uname -a
    lscpu
  } > "$R/environment.txt"
  test "$(node --version)" = v22.19.0
  test "$(pnpm --version)" = 10.33.4
  run_record install 90 pnpm install --frozen-lockfile
  run_record build 90 pnpm run build
  ;;
timing)
  ISOLATED=$(<"$R/isolated-root.txt")
  git diff --quiet && git diff --cached --quiet
  for n in 1 2 3; do
    run_record "target-$n" 60 pnpm --filter @agents-ensemble/cli exec vitest run src/session-command.test.ts -t 'marks malformed and invalid SessionSummary sources unavailable' --reporter=verbose --reporter=json --outputFile.json="$R/target-$n.json"
    check_report "target-$n" target | tee -a "$R/reports.txt"
  done
  for n in 1 2 3; do
    run_record "session-$n" 180 pnpm --filter @agents-ensemble/cli exec vitest run src/session-command.test.ts --reporter=verbose --reporter=json --outputFile.json="$R/session-$n.json"
    check_report "session-$n" session | tee -a "$R/reports.txt"
  done
  run_record cli 180 pnpm --filter @agents-ensemble/cli exec vitest run --reporter=verbose --reporter=json --outputFile.json="$R/cli.json"
  check_report cli cli | tee -a "$R/reports.txt"
  git diff --quiet && git diff --cached --quiet
  ;;
count)
  ISOLATED=$(<"$R/isolated-root.txt")
  test -f "$R/cli.exit" && test "$(<"$R/cli.exit")" = 0
  remaining 180
  testfile=packages/cli/src/session-command.test.ts
  backup="$RUNNER_TEMP/issue-1076-original-test.ts"
  cp "$testfile" "$backup"
  original=$(sha256sum "$testfile" | cut -d ' ' -f 1)
  restore() {
    cp "$backup" "$testfile"
    local restored
    restored=$(sha256sum "$testfile" | cut -d ' ' -f 1)
    if [[ "$restored" != "$original" ]] || ! git diff --quiet -- "$testfile"; then
      echo 'Failed to restore test file exactly' >&2
      return 1
    fi
    printf 'original_sha256=%s\nrestored_sha256=%s\n' "$original" "$restored" > "$R/count-restore.txt"
  }
  trap restore EXIT
  python3 "$CONTROL/count-patch.py" "$testfile"
  printf 'started\n' > "$R/count.state"
  status=0
  /usr/bin/time -p -o "$R/count.time" timeout --signal=TERM --kill-after=15s 300s \
    env -i HOME="$ISOLATED/h" TMPDIR="$ISOLATED/t" PATH="$PATH_TOOLS" CI=1 LANG=C.UTF-8 TZ=UTC \
    ISSUE1076_COUNT_FILE="$R/count.jsonl" pnpm --filter @agents-ensemble/cli exec vitest run src/session-command.test.ts \
    --reporter=verbose --reporter=json --outputFile.json="$R/count.json" > "$R/count.log" 2>&1 || status=$?
  printf '%s\n' "$status" > "$R/count.exit"
  if (( status != 0 )); then
    printf 'failed-or-interrupted\n' > "$R/count.state"
    exit "$status"
  fi
  check_report count session | tee -a "$R/reports.txt"
  python3 "$CONTROL/verify-count.py" "$R/count.jsonl" "$(git rev-parse HEAD)" "$BASE" | tee "$R/count-summary.txt"
  restore
  trap - EXIT
  printf 'finished\n' > "$R/count.state"
  ;;
*) echo 'unknown mode' >&2; exit 2 ;;
esac
