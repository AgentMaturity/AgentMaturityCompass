---
"agent-maturity-compass": minor
---

`amc agent-loop run --goal-rounds` now stops on evidence. After each round the parent runs the run's checks (the `--validate` selection, or else the signed `tools.afterEdits.checks`) in a turn it opens in the root session, through the same tool seam and approval gate as a model's calls, and records them as `native-goal-check` rows. The run ends `done` (exit 0) when every check passed; a failing check's output goes to the next round as untrusted check data; the run stops `check-failed` when the failing output is the same three rounds running, and `check-unavailable` when a check could not run. With no checks to run, `--goal-rounds` is now refused unless `--no-verify-on-stop` is given. The new `--goal-hands-off <path>` flag names a workspace file the rounds must leave unchanged; a change stops the run `check-failed`. It detects a change and does not prevent one.
