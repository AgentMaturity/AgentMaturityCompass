---
"agent-maturity-compass": minor
---

`amc eval suite run` takes a judge route: `--judge-provider`, `--judge-model`, `--judge-base-url` and `--judge-credential`. Without them, model-judged checks run on the run's own provider, as before. With them, the judge's calibration is looked up on the judge route, the judge session runs on it, and the grading manifest keys on it. Each model-judged check, run or not, records `sameFamily`: true when the judge's vendor family is the subject's or when either family is unknown. The grading manifest is now `amc.eval-grading/v3` and names each judge's provider, model and family; a results file with a `v2` manifest reads as unknown grading conditions. `run` prints a line when a judge check may share the subject's family, and its calibrate hint names the judge route. The judge flags other than `--judge-provider` are refused without it. A signed `suite-judge` cross-vendor rule still stops the judge, also with a judge route from another vendor.
