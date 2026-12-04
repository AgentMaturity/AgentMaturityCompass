---
"agent-maturity-compass": minor
---

New command `amc models list --provider <id>` (with `--protocol`, `--base-url`, `--credential`, `--credentials-home` and `--json`). It prints the models the provider's own list endpoint reports for `openai`, `openai-responses` and `deepseek`, labelled advisory and not probed; nothing is pinned or routed. `--json` prints the result as it is. Another provider, such as `anthropic`, is refused before a request. The `MODEL_UNAVAILABLE` guidance names this command.

freeze-exception: SH-PROVIDERS — amc models and amc models list (HL-49)
