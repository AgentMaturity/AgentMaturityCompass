#!/usr/bin/env bash
set -euo pipefail

version=$1
pinned_release=$2
repository=$3

if [[ "$version" == local ]]; then
  pnpm --dir "$repository" install --frozen-lockfile
  pnpm --dir "$repository" run build
  cli="$repository/dist/cli.js"
elif [[ "$version" == "$pinned_release" ]]; then
  asset="agent-maturity-compass-${version}.tgz"
  base="https://github.com/AgentMaturity/AgentMaturityCompass/releases/download/v${version}"
  staging=$(mktemp -d "${RUNNER_TEMP}/amc-install.XXXXXX")
  curl -fsSL --proto '=https' -o "$staging/SHA256SUMS" "$base/SHA256SUMS" || {
    status=$?
    echo "Could not download the checksums for AMC release v${version}. If this release is not published yet, set amc-version to local: the action then builds AMC from its own checkout." >&2
    exit "$status"
  }
  expected=$(awk -v asset="$asset" '$2 == asset { print $1 }' "$staging/SHA256SUMS")
  if ! [[ "$expected" =~ ^[a-fA-F0-9]{64}$ ]]; then
    echo "AMC release checksum is missing or ambiguous." >&2
    exit 1
  fi
  curl -fsSL --proto '=https' -o "$staging/$asset" "$base/$asset"
  actual=$(node -e 'const f = require("node:fs"); const hash = require("node:crypto").createHash("sha256");
    const input = f.createReadStream(process.argv[1]); input.on("data", (chunk) => hash.update(chunk));
    input.on("end", () => console.log(hash.digest("hex")));' "$staging/$asset")
  if [[ "$actual" != "$(printf '%s' "$expected" | tr '[:upper:]' '[:lower:]')" ]]; then
    echo "AMC release checksum mismatch." >&2
    exit 1
  fi
  npm install --prefix "$staging" --no-audit --no-fund -- "$staging/$asset"
  cli="$staging/node_modules/agent-maturity-compass/dist/cli.js"
else
  echo "Unsupported AMC release input. Set the pinned release or use local." >&2
  exit 1
fi

if [[ ! -f "$cli" || "$cli" == *$'\n'* || "$cli" == *$'\r'* ]]; then
  echo "The AMC installation did not produce a usable CLI path." >&2
  exit 1
fi
printf 'cli=%s\n' "$cli" >> "$GITHUB_OUTPUT"
