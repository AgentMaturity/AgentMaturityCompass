---
"agent-maturity-compass": minor
---

New command `amc eval suite validate <suite>` (with `--json` and `--unsafe-unconfined-graders`). For each task it grades the fixture alone, where the task must not pass, and the fixture with the task's `referenceSolution`, where every runnable required check must pass. Evidence and judge checks, and command checks the sandbox refused, are listed as not checked and never count as passed. A task with no runnable required check, or with no reference solution, cannot be validated. The command exits 0 when every task holds, 1 otherwise, and 2 when the suite does not load; it writes no ledger row and no results file.

freeze-exception: SH-OBS — `amc eval suite validate` is the suite lint HL-14 asks for; it reads a suite and writes nothing.
