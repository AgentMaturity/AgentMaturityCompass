---
"agent-maturity-compass": patch
---

Write versioned, session-bound seals in SQLite and JSONL and keep existing exports with valid legacy nonempty seals
readable. Verify mixed-format histories against the first locally recorded seal checkpoint.

After upgrading, JSONL verification flags older sealed sessions that have no events. Review them with
`amc session verify --orphans`. Workspace owners can acknowledge an eligible finding with
`amc session verify --quarantine SESSION_ID` while leaving the original evidence and its failed verification intact.
