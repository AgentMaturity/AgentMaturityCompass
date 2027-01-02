---
"agent-maturity-compass": patch
---

A backup can be restored into another folder while the original workspace goes on working. Before, an open session that began after the backup made AMC refuse the restore and report removed evidence.

- A session starts only when AMC can sign its records. A try with a locked vault now leaves no unfinished session in the ledger. `amc wire` therefore needs an unlocked vault when it starts.
- When several drafts of one agent run at the same time, a check of a reply waits up to 30 seconds for its neighbours to finish writing. Studio ends such a check when it closes.
