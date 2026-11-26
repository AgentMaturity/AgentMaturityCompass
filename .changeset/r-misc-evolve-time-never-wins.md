---
"agent-maturity-compass": patch
---

`amc evolve run` picks its select winner on score alone (attempts passed, then required, then optional criteria passed). Before, a candidate that only ran faster than the baseline on select could win on the time tiebreak, and the loop then claimed and ran the test split for it. Ties keep the earlier candidate, so the same results always pick the same winner.
