---
"agent-maturity-compass": major
---

`GET /api/v1/adapters/detect` now needs the role operator or owner, because the check starts the tools it looks for. Every reader can still open the signed list of adapters at `GET /api/v1/adapters/list`.
