#!/usr/bin/env bash
set -euo pipefail
# Run from an activated test virtual environment.
: "${VIRTUAL_ENV:?Activate a fresh Python 3.12 environment first.}"
python3 -m pip install -r "$(dirname "$0")/requirements.txt"
echo "Read the OpenHands README to configure the model-only profile."
