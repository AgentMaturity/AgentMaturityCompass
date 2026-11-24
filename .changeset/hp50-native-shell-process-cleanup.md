---
"agent-maturity-compass": patch
---

Stop processes remaining in a native shell call's original process group when the call ends. Signed cleanup records in `amc session show` distinguish a stop request from observed group exit. An interrupted session's verification reports shell process state as unknown.
