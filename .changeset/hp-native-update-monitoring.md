---
"agent-maturity-compass": minor
---

Native sessions check a signed workspace update policy against the existing agent version manifest. A workspace can require a current approval, require a verified passing suite result for the exact version, or record a signed notice. The status command reports the last verified version observation and what the policy requires. Session records show the decision and its evidence reference.

The post-market monitoring report reads verified evidence for one agent and time window. It signs the JSON report and can write a self-contained HTML copy. It identifies evidence gaps and describes recorded activity.

freeze-exception: P2-23 — `amc lifecycle update-policy` and `amc lifecycle update-status` install and inspect an update policy and bind approval requests to an observed version.

freeze-exception: SH-OBS — `amc audit monitoring report` and `amc audit monitoring verify` build and check a signed report of verified monitoring evidence.
