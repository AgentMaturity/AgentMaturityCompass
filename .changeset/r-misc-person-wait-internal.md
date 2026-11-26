---
"agent-maturity-compass": minor
---

The experimental `AgentSession` type (sdk-api) no longer lists `personWait`. It was an internal member of the ACP runtime; the ACP host now keeps it on its own session type, and the person-wait notices ACP clients receive are unchanged.
