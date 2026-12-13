---
"agent-maturity-compass": patch
---

Label quickscore survey results as self-reported and cap the displayed maturity level at L1 across the CLI, hosted API, playground and Action. Raw answer points remain visible. The API accepts AMC bank IDs in `responses` for the full diagnostic or with `"mode": "rapid"` for the short survey. It returns 404 for an unpublished badge and drains active requests on shutdown.
