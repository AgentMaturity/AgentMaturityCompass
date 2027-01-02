---
"agent-maturity-compass": patch
---

A drift comparison that lacks a previous full score, signed rules or enough evidence now returns exit code 3 and an explicit reason code. Check for COMPARED before treating a result as a completed comparison. A requested run must exist.
