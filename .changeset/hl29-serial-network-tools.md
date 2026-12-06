---
"agent-maturity-compass": patch
---

Tool calls classed as external network or data export now run one at a time within a step unless the tool's author declared them safe to overlap. This covers `acp_delegate`, MCP tools granted either class and plugin tools that do not declare it; `web_fetch` and `web_search` still run in parallel.
