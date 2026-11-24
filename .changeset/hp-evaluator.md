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
Suites without criteria keep their verdicts. Two runs are ranked or gated against each other only when they were graded
the same way and both recorded how (evaluator build, grader files, criteria, judge calibration, sandbox mode and how
command checks actually ran); otherwise the commands name the difference, and a run graded by unsandboxed command checks
is never ranked or gated. Grading conditions use the `amc.eval-grading/v2` manifest, with every field required and
what applied in each attempt recorded; incomplete or varying conditions are unknown and never ranked or gated. A
judge runs with its exact instructions as the literal system text (calibrations from before are void), and each calibration item is bound to its run, labelled answer, judge key and the
trust root that admitted the labels. A calibration records a pending entry before its first judge call and recounts every item
from its own sealed judge session, so a calibration that stops leaves the judge uncalibrated. A judge's labelled set must be accepted by a person at a terminal (`--accept-labels`) or signed by a
trust-list key, and a calibration needs at least 50 labelled items. The shipped `stub-smoke` suite now keeps its test in
a grader-only folder. Command graders that cannot be sandboxed report `grader-not-confined`. See docs/EVALUATOR.md.

sdk-api: `AgentSessionInit` gains two optional fields, `fileBoundary` (a folder, with its saved device and inode, that
the file tools confine every path to at use) and `fixedContext` (the system prompt is the whole context, sent literally),
both absent unless an eval attempt or the eval judge sets them.

freeze-exception: SH-OBS — amc eval suite calibrate and rank, the evaluator commands built under HP-36 of the harness-papers plan (judge calibration under D-12, variant ranking for the evolve lane)
