---
"agent-maturity-compass": patch
---

Before saving a timestamp, check that the signed checkpoint and the events present when the request began still exist in order. New events can be added while AMC waits. If the history changed, the checkpoint stays pending.
