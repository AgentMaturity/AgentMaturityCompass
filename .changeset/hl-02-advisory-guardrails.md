---
"agent-maturity-compass": patch
---

`amc fix` and `amc guide --guardrails` no longer call the rules they write into AGENTS.md enforced. The generated section is now headed "Rules (advisory)", and the summary says nothing blocks a breach and points to `amc guardrails list` for the controls AMC does enforce. Run `amc fix` or `amc guide --apply` again to replace the old wording in an existing file.
