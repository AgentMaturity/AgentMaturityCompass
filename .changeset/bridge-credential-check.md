---
"agent-maturity-compass": patch
---

Bridge checks the lease in the verification request even when an HTTP header names another lease. It accepts valid model restrictions, rejects duplicate JSON keys and keeps malformed credentials out of errors. Each model request still requires its own authorization. The local OpenAPI reference now lists all eleven model paths, the health and reporting routes and the six hook routes.
