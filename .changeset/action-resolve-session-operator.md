---
"agent-maturity-compass": major
---

`amc action resolve` now takes its operator from a signed-in session. This is a breaking change for unauthenticated use: the command refuses to run without `--session-token-file <file>` (written by `amc approvals login`), and nothing is filed or recorded when it refuses. `--operator` is no longer required and, when given, must name the signed-in user (id or username). The operator is recorded as the resolution approval's initiator by username, so the rule that the operator never approves their own resolution applies to the person who really filed it, through both the CLI and Studio approval paths.
