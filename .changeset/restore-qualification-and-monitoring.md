---
"agent-maturity-compass": patch
---

Require the separate signed control checkpoints during backup verification and restoration. The release gate checks regulatory currency and performs a concurrent SQLite backup, clean restore, verification and kill-switch drill. The optional metrics endpoint and Helm alerts now cover verification freshness, unresolved actions, backup age, key provider errors and security events.
