---
"agent-maturity-compass": minor
---

The sdk-api snapshot now lists `reconcileOnResume(signal?)` on the experimental `OrderedAgentSession`. The resume reconciliation work (P1-04) added the method: on a resumed session it settles the calls the earlier process left interrupted, once, before the next prompt runs, and it resolves at once on a session that was not resumed. Code that implements `OrderedAgentSession` itself must add the method.
