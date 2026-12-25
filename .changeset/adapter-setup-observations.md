---
"agent-maturity-compass": patch
---

**Behaviour change.** `amc integrate` previews templates and returns an error for unknown names. Supply `--output-dir` to create the files. Existing files are never replaced. The legacy `--project` option has no effect. LangChain, CrewAI and AutoGen show the command for running your own program. Three internal placeholder modules have been retired.

When you give a matching Python or Node program after `--` to a built-in framework adapter, AMC now starts that program instead of the bundled example. The framework guide explains how to check which model requests reached the gateway.
