---
"agent-maturity-compass": patch
---

A native run now writes an audit row, `ADVISORY_RULE_WOULD_APPLY`, when a `bash` call matches the deny pattern `amc rules propose` suggests for an advisory rule, or a `web_fetch` call reaches the exact host of an advisory host rule. The row names the rule by id with the call's outcome and mode, and never holds the rule text, the command, the URL or a refusal reason. The rules are read once when the run starts; at most 50 rows are written per run; a row that cannot be written prints one line on stderr and never stops the run. `amc session show` and the run summary show the rows, and say that only native `bash` and `web_fetch` calls are compared, so no row does not mean a rule was followed.
