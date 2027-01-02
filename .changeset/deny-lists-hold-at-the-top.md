---
"agent-maturity-compass": patch
---

A deny pattern for paths in `.amc/tools.yaml` now holds for a name at the top of the workspace as it does for one in a folder. `**/.git/**` covers `.git/config`, `**/.env` covers `.env`, and `secret/**` covers `secret/key.txt`. Allow patterns are read as before. A tool call that such a pattern names is refused with the reason `blocked by denylist`.
