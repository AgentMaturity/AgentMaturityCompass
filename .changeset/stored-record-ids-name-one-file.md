---
"agent-maturity-compass": patch
---

Freezes, casebooks, hand-off packets, step graphs, lessons and outcome reports are read and written only inside their own folder. An id keeps the file it has today: it may hold spaces and other characters, and the id of a casebook may hold a separator, such as `team/regression`. `POST /api/v1/drift/freeze/lift` and its two-person form answer 400 `BAD_INPUT` for any other id.
