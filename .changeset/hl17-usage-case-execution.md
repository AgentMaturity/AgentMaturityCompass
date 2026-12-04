---
"agent-maturity-compass": minor
---

`amc usage` now leaves out requests from sessions stamped as case executions (rows that carry `caseExecution`) unless `--include-eval` is given. The text report says how many requests it left out in one line, and `--json` is now `amc.usage-report/v2` with `excluded: { requests, reason: "case-execution" }`, which counts only requests inside the window and the `--agent` filter and is 0 with `--include-eval`. A store with only such sessions reports zero totals and the excluded count, not an error. Budgets and the fleet page's per-agent cost still count these requests.
