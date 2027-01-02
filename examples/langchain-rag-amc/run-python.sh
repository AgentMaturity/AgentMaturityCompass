#!/usr/bin/env bash
set -euo pipefail
: "${VIRTUAL_ENV:?Activate the example environment first.}"
examples="$(cd "$(dirname "$0")/.." && pwd)"
exec amc adapters run --agent default --adapter langchain-python -- python3 "$examples/langchain-python/main.py"
