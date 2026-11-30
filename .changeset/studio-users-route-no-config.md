---
"agent-maturity-compass": patch
---

Studio's `GET /users` on a workspace that has no users yet now answers 404 with "No console users are set up in this workspace yet. Run amc user init to create the first owner." Before, it answered with a server error (500).
