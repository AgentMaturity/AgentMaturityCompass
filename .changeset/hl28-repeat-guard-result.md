---
"agent-maturity-compass": patch
---

Repeating the same tool call in a turn is no longer refused when its result changed since the last time, such as a status check while waiting for something. A call that keeps returning the same result is still refused from the third time and ends the turn at the fifth.
