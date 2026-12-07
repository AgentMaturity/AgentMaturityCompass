---
"agent-maturity-compass": patch
---

A refused residency storage admission is refused once. Before, the audit event for the refusal opened the ledger, which ran storage admission again and audited that refusal too, until the stack overflowed: a refused request took about a minute and left one duplicate guard event per level. The denial itself is unchanged.
