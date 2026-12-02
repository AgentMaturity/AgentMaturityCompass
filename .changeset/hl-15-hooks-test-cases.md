---
"agent-maturity-compass": patch
---

`amc native-extension hooks test --cases <file>` checks your hooks against a JSON file of must-block, must-allow and exact-reason cases, run through the same decision path the agent loop uses. It exits 1 when a case does not match or no hook was reached, and 2 when the file is invalid.
