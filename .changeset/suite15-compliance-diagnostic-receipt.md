---
"agent-maturity-compass": patch
---

A failed diagnostic run no longer changes an agent's trust-tier coverage in the compliance report. The signed record of the failed run is AMC's own bookkeeping, not something the agent reported about itself, so the compliance engine now leaves it out, as the diagnostic already did.
