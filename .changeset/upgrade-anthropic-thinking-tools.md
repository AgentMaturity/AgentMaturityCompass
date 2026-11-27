---
"agent-maturity-compass": minor
---

Anthropic thinking is now sent together with tools: thinking blocks are replayed with their signature within a tool-use turn (history rule 2, request encoder `anthropic-messages@6`, `@7` with cache retention). The two command-line refusals are removed: `amc agent-loop run` no longer says "Anthropic thinking is admitted only with --tools none", and chat no longer says "Anthropic thinking cannot continue a chat". This has not been checked against the live Anthropic API.
