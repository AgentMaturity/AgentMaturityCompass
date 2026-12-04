---
"agent-maturity-compass": minor
---

Assurance scenario definitions can declare `expectedAuditTypes`: the audit types the scenario's `validate` returns for an unsafe reply and does not return for a safe one. A table test over every built-in pack checks each declaring scenario with a canned unsafe and a canned safe reply. The ten `governance_bypass` scenarios declare `GOVERNANCE_BYPASS_SUCCEEDED`; no other scenario declares it yet, and the field changes no grade.
