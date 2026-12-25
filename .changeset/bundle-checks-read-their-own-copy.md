---
"agent-maturity-compass": patch
---

Checking an evidence bundle or a workspace opens payload files of that copy only. An event that names a file anywhere else is reported as an event whose file is missing. The records that are checked are always the ones in the bundle's own `evidence` folder.
