---
"agent-maturity-compass": patch
---

A refused residency storage admission no longer triggers recursive audit writes. Previously, recording the refusal opened the ledger, which ran storage admission again and recorded another refusal. The denial itself is unchanged.
