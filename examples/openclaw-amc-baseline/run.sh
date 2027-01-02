#!/usr/bin/env bash
set -euo pipefail
# Run from a test workspace. No login, key export or profile changes.
exec amc adapters run --agent default --adapter openclaw-cli -- --help
