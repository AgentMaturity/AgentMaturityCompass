---
"agent-maturity-compass": minor
---

A judge check that ran a judge session now records `usage: { sessions, tokens, costUsd, complete }` and `durationMs`, read from the judge sessions' signed receipts and rows and summed over the retry session. Unreported figures, such as every figure on the stub, are null rather than 0, with `complete` false. An eval suite run in which a judge session ran records `summary.judge` with the sum, `amc eval suite verify` derives it again, and the printed run shows one line for it.
