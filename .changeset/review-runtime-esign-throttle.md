---
"agent-maturity-compass": patch
---

Studio signing has a throttle of its own. Failed `/auth/login` attempts, from this machine or any other address, no longer lock a signed-in approver out of signing: signing is refused after five wrong passwords in 15 minutes in that session, or ten for the account across its sessions, so it is still not an unthrottled password oracle. The signed record's `reauth.failedAttempts` and each `ESIGN_REAUTH_FAILED` row's `attempt` now carry the real count of this user's failed attempts on the request since their last success there (before, Studio always wrote 0 and 1). An older AMC refuses a Studio signature record with more than 2 failed attempts.
