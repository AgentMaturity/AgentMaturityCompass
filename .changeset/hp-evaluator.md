---
"agent-maturity-compass": minor
---

Evaluator for eval suites (HP-36). `amc eval suite run` now grades every attempt in a separate step after the agent's
session has closed, reading only what the agent left behind and its signed record, never its own claims. Suites can
name criteria with file, evidence (turn completed, tool called or not, approval asked, no denied call, no secret in the
reply, call caps) and JSON checks, plus the existing graders; files in the new `graderFixture` folder are seen only by
command checks, never by the agent. Each attempt records a verdict per criterion with a reason and an evidence
reference, and wall, model, tool and approval-wait time from its records (unknown when a record is missing). The
evaluator's work is its own sealed, signed session naming the harness digests it graded. New commands:
`amc eval suite rank` (orders variants by criteria passed; time only breaks ties, approval wait excluded) and
`amc eval suite calibrate` (checks a model judge against a labelled set stored with the suite). A model judge is used
only once calibrated and never as the only check of a required criterion; otherwise it is reported as not run.
Suites without criteria keep their verdicts. See docs/EVALUATOR.md.

freeze-exception: SH-OBS — amc eval suite calibrate and rank, the evaluator commands built under HP-36 of the harness-papers plan (judge calibration under D-12, variant ranking for the evolve lane)
