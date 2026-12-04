---
"agent-maturity-compass": minor
---

New command `amc eval suite validate <suite>` (with `--json` and `--unsafe-unconfined-graders`). For each task it grades the fixture alone with an empty final text, where the task must not pass, and the fixture with the task's `referenceSolution`, where every runnable required check must pass; only required checks decide. Evidence and judge checks are listed as not checked and never count as passed. A required command check the sandbox refused, or a task with no runnable required check, leaves the task unvalidated. A task with no reference solution is checked on the bare state only. The command exits 0 when every task holds, 1 otherwise, and 2 when the suite does not load; it writes no ledger row and no results file.

freeze-exception: SH-OBS — `amc eval suite validate` is the suite lint HL-14 asks for; it reads a suite and writes nothing.
