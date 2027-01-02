#!/usr/bin/env bash
set -euo pipefail
: "${VIRTUAL_ENV:?Activate the example environment first.}"
examples="$(cd "$(dirname "$0")/.." && pwd)"
exec amc adapters run --agent default --adapter crewai-cli -- python3 "$examples/crewai/main.py"
