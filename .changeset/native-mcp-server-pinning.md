---
"agent-maturity-compass": patch
---

Bind new MCP reviews to the reported server identity, reviewed tool definitions and, for local launchers, the executable entry files. Refuse catalog drift by default, with signed opt-in for unchanged granted tools. Apply honest launcher labels, bind the reviewed config hash to signed grants, and check the machine-local project review generation. Indirect launchers require explicit acknowledgement, including a native program whose name or arguments launch other code and the macOS `/usr/bin` developer-tool shims. After a pinned review, this machine refuses an unbound grant or an unpinned config for that server as a rollback. Earlier reviews retain their harness digest. Re-reviewing changes it as a config change.

freeze-exception: SH-EXT — `amc mcp add --allow-unpinned` records specific consent before a launcher can fetch or select unpinned executable code.

freeze-exception: SH-EXT — `amc mcp add --allow-unchanged-subset` signs an explicit choice to retain eligible tools after catalog drift.
