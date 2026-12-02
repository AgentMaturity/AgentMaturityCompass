---
"agent-maturity-compass": minor
---

An Action Policy rule, a `tools.yaml` tool entry and a `hooks.json` handler can now carry four optional notes: `why`, `source`, `removeWhen` and `reviewBy` (a `YYYY-MM-DD` day). AMC keeps them when it reads and rewrites the file, `amc native-extension hooks inspect` shows them, and `amc doctor` warns with `control-review-overdue` when a `reviewBy` date has passed and reports with `control-reasons` how many controls record no reason. The notes change no decision, and existing signed files keep verifying. Adding a note changes the file, so sign or trust it again with `amc fix-signatures`, `amc tools sign` or `amc native-extension hooks trust --sha256 <value>`. An older AMC build refuses a `hooks.json` that uses the notes.
