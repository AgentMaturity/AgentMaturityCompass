---
"agent-maturity-compass": minor
---

A tool program (also called an MCP server) that is saved only for you works in every folder of yours. You add it once, and each folder asks you once before its agents may use it. `amc mcp review <name>` shows the tools and asks, without its settings being typed again. The same command looks at a program that was copied from another assistant, or that changed since your yes. `amc mcp list` says for each one whether this folder allows it. A yes in one folder no longer takes away the yes of another.

freeze-exception: SH-UI - `amc mcp review` Look at the tools of a saved MCP server and allow them in this folder, also after it changed.
