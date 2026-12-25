#!/usr/bin/env bash
set -euo pipefail
: "${VIRTUAL_ENV:?Activate a fresh Python 3.12 environment in a test workspace.}"
python3 -m pip install -r "$(dirname "$0")/../langchain-python/requirements.txt"
echo "Dependencies installed. Review the model-only profile before launching."
