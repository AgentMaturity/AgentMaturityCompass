---
"agent-maturity-compass": patch
---

Require durable intent before dispatching native MCP writes, including tools granted as `WRITE_LOW`. An uncertain write blocks later journaled calls for the same workspace and agent until reconciled.
