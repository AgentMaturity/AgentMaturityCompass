---
"agent-maturity-compass": patch
---

Contributor tooling only, no runtime change: the lighthouse finance test helpers allow 30 seconds (was 5) for the finance provider child to become ready or close, the finance oracle producer's payment client allows 10 seconds per request (was 2), and `tests/lighthouse/financeOracle.test.ts` tests get 120 seconds, so a loaded Node 22 CI shard no longer fails them with "Finance readiness not observed" or "Owned producer failed: exit=1".
