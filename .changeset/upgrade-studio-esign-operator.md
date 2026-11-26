---
"agent-maturity-compass": patch
---

Electronic signatures made in Studio are recorded with `operator: { tty: false, channel: "studio", mode }` in place of the terminal form `{ tty: true, mode, osUser }`. An AMC build without Studio signing refuses a signature record in the Studio form when it reads or verifies it, so verify evidence that holds Studio signatures with this release or later.
