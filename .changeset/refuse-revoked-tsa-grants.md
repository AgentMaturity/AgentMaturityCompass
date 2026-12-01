---
"agent-maturity-compass": patch
---

Refuse timestamp replies during certificate issuance and ledger checkpointing when an operator's signed trust list records a TSA path certificate revoked at the token time. Try the next configured authority instead of storing a token that offline verification would reject.
