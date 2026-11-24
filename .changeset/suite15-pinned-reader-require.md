---
"agent-maturity-compass": patch
---

The built package can be loaded with `require()` again. A file-reading helper used a top-level `await`, which made Node refuse to load every module that imports it, including the workspace and ledger modules, from CommonJS.
