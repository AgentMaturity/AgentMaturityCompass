---
"agent-maturity-compass": patch
---

Session exports in JSON and HTML now return HTTP 409 with a reason code and instructions for checking the workspace when its session history cannot be verified. A session missing from verified history returns 404.

The oversight API and `amc oversight assess` use the requested agent's latest verified diagnostic run. An agent with no applicable oversight scores backed by evidence receives `not_evaluated` and a null score. The API returns 404 for an unknown agent. The CLI exits with status 1 when it cannot produce a score.

The native agent refuses an invalid inbox target before it queues the message or wakes the driver. It records the refusal in the signed session history, and `amc session show` displays the reason.

The memory assessment API and `amc memory assess` now use the named agent's verified diagnostic. Missing evidence produces a null score, and a measured zero stays zero. The API returns 404 for an unknown agent, and the CLI exits with status 1 when it cannot assess the agent.

Diagnostic and assurance report readers now check that each report is a regular file inside the workspace and at most 16 MiB before reading it. A linked path, named pipe, or oversized file cannot supply a trusted report.
