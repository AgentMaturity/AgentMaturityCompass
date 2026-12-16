---
"agent-maturity-compass": patch
---

Keep a replacement Studio sign-in disabled until the required audit record is signed. A sign-out or password reset during sign-in now stops activation. If activation fails after the check, AMC records a separate failure and withholds the new session.
