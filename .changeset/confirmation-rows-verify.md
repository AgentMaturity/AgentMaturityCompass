---
"agent-maturity-compass": patch
---

The rows that `POST /api/v1/shield/exploit-confirmation/scopes` and `/run` write into the signed ledger now verify: the receipt of a row names its exact bytes, and every row has its own closed session.
