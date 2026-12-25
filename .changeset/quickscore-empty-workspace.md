---
"agent-maturity-compass": patch
---

On a newly initialized workspace with no agent activity, `amc quickscore --auto` now exits with status 1 and explains how to capture evidence. JSON output returns `AUTO_NO_EVIDENCE` without score fields. A recorded turn still returns a diagnostic even when no question accepts the evidence.

Studio now confirms when the assessment finishes. When the agent is still waiting for evidence, the details show N/A for the overall score.
