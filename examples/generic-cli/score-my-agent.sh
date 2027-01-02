#!/usr/bin/env bash
set -euo pipefail
if (( $# == 0 )); then
  echo 'Supply a command and its arguments. Start AMC in this workspace first.' >&2
  exit 2
fi
exec amc adapters run --agent default --adapter generic-cli -- "$@"
