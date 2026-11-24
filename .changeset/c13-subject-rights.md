---
"agent-maturity-compass": minor
---

Add person-run session search and a signed data subject request workflow with reviewed references and an encrypted index of identifier occurrences. Eligible spill erasure requires two separately signed-in reviewer accounts, neither of them the requester. Reports identify retained records and outstanding work. See [the subject rights guide](../docs/SUBJECT_RIGHTS.md).

Legacy `vault dsar submit`, `status`, `list`, `complete` and `vault dsar-status` still run without a terminal for owner scripts. They now refuse callers with known agent markers or workspaces in agent mode because their output can include plaintext subject identifiers.

freeze-exception: SH-TRUST — add amc session search and signed vault dsar commands to review and handle data subject requests under HP-18 and HP-44
