---
"agent-maturity-compass": patch
---

Contributor tooling only, no runtime change: the session-spine control-plane test requires more than 150 events/s and requires the second half of the run to take less than three times as long as the first half. These are test thresholds, not a production throughput measurement.
