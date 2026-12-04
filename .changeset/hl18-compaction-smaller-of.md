---
"agent-maturity-compass": minor
---

A variant file for `amc eval suite run --variant` may list the switch `compaction-smaller-of`. Under it, a catalogued route keeps its 16,384-token compaction reserve only when that reserve fires no later than the threshold ratio; otherwise the ratio decides. The switch is off unless a variant file lists it; it is not a preset field and the default rule is unchanged.
