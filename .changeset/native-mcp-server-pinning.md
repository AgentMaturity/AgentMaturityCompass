---
"agent-maturity-compass": patch
---

Bind new MCP reviews to the reported server identity, reviewed tool definitions and, for local launchers, the executable entry files. Report catalog changes, keep unchanged granted tools available by default, and record pin decisions in signed evidence. Package launchers require explicit acknowledgement. Earlier reviews remain usable with a notice.

freeze-exception: SH-EXT — `amc mcp add --allow-unpinned` records specific consent before a launcher can fetch or select unpinned executable code.
