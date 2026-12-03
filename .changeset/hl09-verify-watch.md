---
"agent-maturity-compass": minor
---

`afterEdits.watch` in a signed `.amc/tools.yaml` (version 3) lists `paths` the checks read and `tests` files, as globs. When a turn starts, AMC takes a snapshot of the matching files, and again at the end of a turn that changed files (not with `--validate` or with checks turned off). When a compared file differs, was added or was deleted, the turn gets one signed record with counts of watched files edited, test files deleted, edited and added, and skip and only markers added, plus up to 50 paths, and its status record says `verificationChanged`, which `amc agent-loop verify` checks. The turn's status and exit code do not change. Operating profile comparisons now judge removing a check, a watch entry or the watch block, or turning `baseline` from true to false, as a weakening.
