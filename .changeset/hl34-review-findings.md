---
"agent-maturity-compass": minor
---

`amc eval cross-review` now asks the reviewer for findings tied to the reviewed text. The reviewer writes up to eight findings, each with a line number, a severity, a quote from that line and a description, and ends with `CLEAN`, `FINDINGS` or `UNSURE`. AMC keeps a finding only when its quote is on the line it names, and counts the ones it drops. The `CROSS_VENDOR_REVIEW` record and the `--json` result carry the kept findings and the dropped count, with secrets in them replaced by their type. A new verdict, `unsure`, exits with 0; `no-verdict` and a refused review still exit with 1. The review has its own instructions now, so the suite judge's instructions and its calibrations are unchanged.
