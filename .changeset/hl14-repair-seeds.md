---
"agent-maturity-compass": minor
---

A new example suite, `examples/eval-suites/repair-seeds`, holds three constructed JavaScript repair tasks taken from `examples/harness-comparison`: ranges, quoted CSV and dependency order. Each has a buggy fixture, a hidden oracle as a `tests` check in its `graderFixture`, a `referenceSolution` and tags. `amc eval suite validate` holds on it with `--unsafe-unconfined-graders`. Its README says these are not recorded failures and that the tasks from real failures are still owed.
