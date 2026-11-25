---
"agent-maturity-compass": patch
---

Write versioned, session-bound seals in SQLite, JSONL, and PostgreSQL. Existing exports with valid legacy nonempty
seals stay readable and report weaker integrity. An older verifier can print `SIGNATURE_INVALID` for a bundle with
a newer seal format. Use an updated verifier to check that bundle.

SQLite and JSONL keep a local seal checkpoint for verification. A writer can establish it on first use on another
machine. Ordinary reads and sealing work without a checkpoint. A verdict relying on a legacy seal reports an
unchecked result when the checkpoint is missing.

After upgrading, JSONL verification flags older sealed sessions that have no events. Review them with
`amc session verify --orphans`. Workspace owners can acknowledge an eligible finding with
`amc session verify --quarantine SESSION_ID` while leaving the original evidence and its failed verification intact.
Quarantining the new legacy-empty finding is forward-only. Older AMC releases cannot read a journal containing
that reason. Current releases authenticate the journal but ignore and report a disposition with an unrecognized
reason.
