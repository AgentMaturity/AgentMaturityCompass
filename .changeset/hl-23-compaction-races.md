---
"agent-maturity-compass": patch
---

Forking a session that crashed during an automatic compaction and was only closed with `amc session recover` is now refused (`UNRECOVERED`) until the session is resumed once, which settles the compaction. Before, the fork copied the half-done compaction, including the summary request.
