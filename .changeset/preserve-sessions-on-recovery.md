---
"agent-maturity-compass": patch
---

Pause new ledger writers before they create any files during a restore. Stop if replacement could hide a nested workspace or lose a session, even one with no events. Report both locations and keep the result unverified if staging files remain after a swap.
