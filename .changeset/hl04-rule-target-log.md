---
"agent-maturity-compass": patch
---

A native run now writes an audit row, `RULE_TARGET_MATCHED`, when a `bash` call matches the deny pattern `amc rules propose` makes for a command read from an instruction file that the tools policy does not refuse, or a `web_fetch` call reaches the exact host of such a host. AMC does not understand the sentences, so a row does not mean a rule was broken, and no row does not mean one was followed. The row names the sentence by id with the call's outcome and mode, and never holds the sentence text, the command, the URL or a refusal reason. The commands and hosts are read once when the run's tools are built; at most 50 rows are written per run; a row that cannot be written prints one line on stderr and never stops the run. `amc session show` (JSON key `ruleTargetMatches`) and the run summary show the rows, and say that only native `bash` and `web_fetch` calls are compared, and only with commands and hosts the tools policy does not refuse.
