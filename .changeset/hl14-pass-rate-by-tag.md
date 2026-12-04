---
"agent-maturity-compass": minor
---

An eval suite run whose tasks have tags records `summary.byTag`: per tag, its task ids, graded attempts, passes, the pass rate over graded attempts and the Wilson 95 % interval, with `ordinary` first. Error attempts are not counted as graded, and a tag with none prints `n 0, no rate`. `amc eval suite verify` derives the rows again. `amc eval suite rank` prints each arm's `ordinary` row when any arm has one, as a count without a verdict. A run without tags records no `byTag`.
