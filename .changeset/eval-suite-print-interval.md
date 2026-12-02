---
"agent-maturity-compass": patch
---

`amc eval suite run` now prints each task's passes over graded attempts with its 95% interval, and a line with the planned attempts against those run and graded. Errors are listed as not graded; the `--json` output is unchanged.
