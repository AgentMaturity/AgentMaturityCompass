---
"agent-maturity-compass": patch
---

Forking a session with an unsettled automatic compaction (one a crash interrupted, or whose summary step failed) is now refused (`UNRECOVERED`) until the session is resumed once, which settles the compaction; `amc session recover` alone does not. Before, the fork copied the half-done compaction, including the summary request.
