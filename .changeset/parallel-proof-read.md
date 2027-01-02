---
"agent-maturity-compass": patch
---

Studio can now recover a checked draft when an unrelated record arrives during its final ledger read. It rereads the ledger at most twice and still requires the original signed history, session and monitor key. The model and checker each run once.
