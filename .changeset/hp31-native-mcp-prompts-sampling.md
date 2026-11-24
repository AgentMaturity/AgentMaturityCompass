---
"agent-maturity-compass": patch
---

List MCP server prompts and explicitly use one in a native agent run. AMC checks the arguments, scans the returned text and presents it to the model as untrusted user content. A signed server configuration can opt into sampling on POSIX stdio. Each sampling request needs a person's approval and uses the session's pinned model and workspace agent budget. The organisation floor can disable sampling. Inspect signed prompt and sampling decisions in `amc session show`.
