---
"agent-maturity-compass": patch
---

`amc native-extension hooks test --cases <file>` checks your hooks against a JSON file of must-block, must-allow and exact-reason cases, run through the same decision path the agent loop uses. An observe-only case (such as `Stop` or `PostToolUse`) fails when its hook cannot start, times out or is cancelled, when it exits non-zero unless the case declares that exit code, and when it exits 0 with an answer AMC refuses. It exits 1 when a case does not match or no hook was reached, and 2 when the file is invalid.
