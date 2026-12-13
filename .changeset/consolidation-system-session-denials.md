---
"agent-maturity-compass": patch
---

Built-in compliance mappings still fail a no-audit requirement on a denied audit recorded in the system session without an agent, as before: a signed workspace policy violation is recorded as failed in a validation package, and a governance bypass row fails the mapped control in a GRC evidence export. The stricter observation-coverage rule is unchanged. A signed map can narrow the system-session case with `workspaceViolationAuditTypes`.
