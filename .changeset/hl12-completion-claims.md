---
"agent-maturity-compass": minor
---

`amc eval suite run` now records, per attempt, whether the final text claims the work is done and how the grading verdict judged that claim (`claimed-pass`, `claimed-fail`, `claimed-unchecked`, `not-claimed` or `no-text`), beside the last turn check status. The results summary counts these under `claims`, with `falseClaimRate` over the claims a verdict graded, or null when there are none. The run prints one line with the counts and the number of graded claims when at least one attempt claimed done. The claim is part of each signed verdict row, so a results file with an edited claim does not verify, and a results file without a claim still does. The evaluator digest now also changes when the claim detector or the suite scoring module changes.
