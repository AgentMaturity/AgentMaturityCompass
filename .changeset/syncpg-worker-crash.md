---
"agent-maturity-compass": patch
---

The Postgres session store no longer crashes the host process when its driver worker dies, and a reply it cannot pass back fails at once instead of after the full timeout. When a connection is lost or times out after a statement was sent, the error now says the outcome is unknown instead of claiming nothing was written.
