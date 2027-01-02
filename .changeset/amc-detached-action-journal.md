---
"agent-maturity-compass": patch
---

The native sdk-api adds the optional `AgentSessionInit.journalAllCalls` setting. Detached Studio sessions use it to require an authorization record for each action class before a tool can run. Existing sessions keep their previous defaults.
