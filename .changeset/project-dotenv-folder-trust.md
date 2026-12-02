---
"agent-maturity-compass": patch
---

A `.env` in a folder this machine has not trusted is no longer read for provider keys or MCP credential references, so a cloned repository can no longer supply the key AMC uses. Lookup falls through to your user `.env`. When a key kept in a skipped `.env` is needed, the missing-credential refusal of `amc agent-loop run`, the first-use guide (which `amc agent-loop chat` shows) and `amc credentials describe` (text, and a `note` field in `--json`) say that the file exists, that it was not read because nobody has trusted the folder on this machine, and that a person runs `amc trust workspace`. The refusals from `amc acp` (and so the SDK) and from schedules do not name the skipped file yet. In a folder that has its signing keys, `--trust-workspace` and `AMC_TRUST_WORKSPACE=1` count from the run or ACP session that gives them. A folder with no signing key cannot be trusted, so its `.env` is not read. The folder-trust prompt lists the `.env`.
