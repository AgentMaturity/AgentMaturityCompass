#!/usr/bin/env bash
# Run at the root of a complete checkout. Only committed history and indexed files are in scope.
set -euo pipefail
umask 077
scanner="${1:?Pass the absolute path to Gitleaks 8.30.1}"
[[ "$scanner" == /* && "$("$scanner" version)" == "8.30.1" ]] || { echo 'Expected Gitleaks 8.30.1.' >&2; exit 1; }
[[ "$(git rev-parse --is-shallow-repository)" == false && -z "$(git rev-parse --show-prefix)" ]] ||
  { echo 'Scan from the root of a complete checkout.' >&2; exit 1; }

work="$(mktemp -d "${TMPDIR:-/tmp}/amc-secret-review.XXXXXXXX")"
printf '[extend]\nuseDefault = true\n' > "$work/defaults.toml"
: > "$work/.gitleaksignore"
# Exclude ignored operator state, local builds and dependencies from the directory walk.
mkdir "$work/tracked"
git checkout-index --all --prefix="$work/tracked/"
flags=(--no-banner --redact=100 --log-level error --ignore-gitleaks-allow --config "$work/defaults.toml"
  --gitleaks-ignore-path "$work/.gitleaksignore" --exit-code 10 --report-format json --report-path -)

result=0
scan() {
  local scope="$1"
  shift
  local -a statuses
  # Finding text and git metadata must never reach the console, even on errors.
  set +e
  "$scanner" "$@" "${flags[@]}" 2>/dev/null | node -e '
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => { input += chunk; });
    process.stdin.on("end", () => {
      try {
        const rows = JSON.parse(input);
        if (!Array.isArray(rows)) throw new Error();
        const findings = new Set();
        for (const row of rows) {
          if (typeof row.File !== "string" || typeof row.RuleID !== "string") throw new Error();
          const prefix = process.argv[2];
          const file = row.File.startsWith(prefix) ? row.File.slice(prefix.length) : row.File;
          findings.add(JSON.stringify({ file, rule: row.RuleID }));
        }
        if (process.env.AMC_PRIVATE_SCAN_PATHS === "1" && !process.env.CI) {
          for (const row of [...findings].sort()) console.log(row);
        }
        console.log(process.argv[1], "file and rule pairs to review", findings.size);
        if (findings.size) process.exitCode = 10;
      } catch {
        console.error("Scanner report was absent or unreadable.");
        process.exitCode = 1;
      }
    });
  ' "$scope" "$work/tracked/"
  statuses=("${PIPESTATUS[@]}")
  set -e
  if (( statuses[0] == 10 && statuses[1] == 10 )); then
    echo "$scope requires private review." >&2
    result=10
  elif (( statuses[0] != 0 || statuses[1] != 0 )); then
    echo "$scope scan could not complete." >&2
    exit 1
  fi
}

scan Index dir "$work/tracked"
scan History git --log-opts="--all --full-history -m" .
exit "$result"
