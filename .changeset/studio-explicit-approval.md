---
"agent-maturity-compass": major
---

Studio requires an explicit choice on POST `/approvals/{id}/approve`. A signed-in reviewer who sends no decision or mode gets HTTP 400. The request remains pending. The shared admin token still cannot approve.
