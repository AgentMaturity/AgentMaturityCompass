---
"agent-maturity-compass": patch
---

Claims: the CLI, MCP server, API and Studio now get a run's claim, an Industry Pack's score and claim, and a subject's review state from one service (`src/claims/claimEligibilityService.ts`), so the same input gets the same claim everywhere. The API now labels an unsealed or tampered run, and an unsealed 1.x run, as the other surfaces do (evidence untrusted, or the 1.x notice) instead of as an unbound result; the claim kind and result are unchanged. The reviewer-independence receipt refuses an unknown decision, a decision time that is not a date, and a rejected or escalated second review on a high-risk approval.
