---
"agent-maturity-compass": major
---

Label quickscore survey results as self-reported and cap the displayed maturity level at L1 across the CLI, hosted API, playground and Action. Raw answer points remain visible. The API accepts AMC bank IDs in `responses` for the full diagnostic or with `"mode": "rapid"` for the short survey. It returns 404 for an unpublished badge and drains active requests on shutdown.

Existing workflows with an answers file and a target of L2 or above will fail the gate. Supply observed evidence to qualify for higher levels. The interactive guide also caps the self-reported starting level at L1. Industry pack questionnaires retain their separate scoring scales.

Existing badge clients must handle JSON with HTTP 404 in place of a placeholder SVG. Bank IDs use the complete selected questionnaire as denominator. Missing responses count as zero. Unknown or mixed bank IDs and non-integer, out-of-range bank answers return 400. A body above the request size limit returns 413.
