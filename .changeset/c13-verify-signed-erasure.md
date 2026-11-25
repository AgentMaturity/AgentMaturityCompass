---
"agent-maturity-compass": minor
---

`amc agent-loop verify` reports when an absent model input was erased under a verified data subject request. The report lists the references, request IDs and recorded erasure times. An otherwise verified run with erased input exits 3, or 0 with `--accept-erasure`. Both reports retain `ok: false`. Unexplained or interrupted absences still fail verification.

The experimental request source types (sdk-api) can carry structured evidence of a missing spill when inspection is requested.
