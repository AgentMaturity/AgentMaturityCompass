---
"agent-maturity-compass": minor
---

`amc eval suite run` now records, per attempt, whether the final text claims the work is done (detector `amc-claim/1`, a regex heuristic that is wrong on some texts) and an outcome that joins it with the verdict: `claimed-pass`, `claimed-fail`, `claimed-unchecked`, `not-claimed` or `no-text`, beside the last turn check status. The results summary counts these under `claims`, with `falseClaimRate`, claimed-fail over claimed-pass plus claimed-fail, or null when that sum is 0. The claim is part of each signed verdict row, so a results file with an edited claim does not verify. The evaluator digest changes with this release.
