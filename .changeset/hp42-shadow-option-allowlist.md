---
"agent-maturity-compass": patch
---

Shadow runs (`amc audit monitoring shadow run`) now accept only a reviewed list of `agent-loop run` options and refuse every other option, including `--trust-workspace`, `--mcp-prompt-config`, `--mcp-prompt-arg` and options added later. The options are checked before the run reads or records anything, so a refused `--trust-workspace` no longer writes a trust record.
