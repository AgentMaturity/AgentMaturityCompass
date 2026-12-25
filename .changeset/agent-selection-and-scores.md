---
"agent-maturity-compass": major
---

When a workspace has several agents, name one. Many commands exit 1 without a name. HTTP requests return 409 with `AGENT_NOT_NAMED`. Score history shows the chosen agent. The commands `amc mechanic gap` and `amc mechanic plan create` use that agent when no scope is given.

The latest run can be a failed run. A missing measurement reads `null`. Zero is a measured result.
