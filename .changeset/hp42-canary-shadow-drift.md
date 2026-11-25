---
"agent-maturity-compass": minor
---

Post-market monitoring gains a version canary, a shadow run preflight and traffic-level drift reports (HP-42). These are NOT TESTED: they were added without automated tests.

- `amc audit monitoring canary plan|status|hold|promote|rollback`: an owner signs a canary plan for a candidate version that already holds a current version approval, with a share of new sessions, an optional candidate session cap, a window and stop conditions. At session start AMC records a signed assignment from the plan's seed and the session ID, shown in `amc session show`, and refuses a session that presents the candidate outside its arm or after a hold, rollback, expiry or cap. Baseline sessions are never refused by the canary. `canary status` evaluates stop conditions and records a drift report and an automatic hold when one trips; promotion and rollback are owner commands. A canary needs a signed notify update policy; under a block policy it is refused.
- `amc audit monitoring shadow run|status`: checks owner, canary, shadow settings, shadow budget and the baseline session, then refuses without calling a model, because AMC cannot yet compose the candidate version outside its deployed run path. Shadow runs are off by default.
- `amc audit monitoring drift report`: a signed comparison of traffic signals from verified session evidence (tool-call mix by action class, guard denials, approvals, verification failures, budget stops, turn errors, retries, steps and latency), candidate against baseline or a window against a pinned reference window, with differences in proportions and Newcombe-Wilson intervals, and "insufficient data" below 30.
- The monitoring report lists canary changes and drift reports in the period. Reports signed earlier still verify.

freeze-exception: SH-OBS — post-market monitoring needs governed release controls for a new agent version (canary, shadow, traffic drift); new subcommands under the existing `amc audit monitoring` family only.
