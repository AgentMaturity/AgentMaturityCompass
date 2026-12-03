---
"agent-maturity-compass": minor
---

`afterEdits.baseline: true` in a signed `.amc/tools.yaml` runs the workspace checks once in a turn, before the first call that can change files is dispatched; a call to a tool the session does not offer, or one the loop refuses itself, does not start it. The baseline's records have their own kind and never count as the check after a change; in protected-data mode their output is redacted like other check output. When a check fails at the end of the turn and also failed at the baseline, the agent is told it was already failing before the turn's first change, and the turn's record lists those checks as `baselineFailed`, which `amc agent-loop verify` checks. The continuation, the status and the exit code do not change. It is off unless set, because it runs the checks a second time in each changing turn.
