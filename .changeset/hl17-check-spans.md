---
"agent-maturity-compass": minor
---

Session traces now show check runs. Each `check-start` audit row of kind `native-validation`, `native-verify-baseline` or `native-goal-check` opens a `run_check <checkId>` span under its turn, and the matching `check-result` row closes it: OK for a passed check, ERROR for a failed, timed-out or denied one, UNSET for any other outcome, with ids, the config and arguments digests, the status, exit code and duration as attributes, and no command or output text. A start with no result closes at its turn's end with status `unknown`. A check skipped because an earlier layer failed has no span. Re-exporting an older session adds these spans and leaves its other spans unchanged.
