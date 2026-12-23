---
"agent-maturity-compass": minor
---

A lease that AMC signed and refuses now leaves a signed `LEASE_REFUSED` row at Studio's tool and agent routes, at the Bridge's hook and report routes, on the wire and at the workspace router. The row names the agent, the lease ID, the path and the reason. One lease writes at most ten such rows a minute. When that minute is over, or when AMC closes, one more row counts the rest. No score and no compliance check reads the new row. In host mode a token that the named workspace did not sign gets one answer, 401 `signature verification failed`.
