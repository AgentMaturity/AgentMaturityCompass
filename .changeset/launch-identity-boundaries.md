---
"agent-maturity-compass": major
---

Studio replaces old bootstrap tokens on upgrade. Each new token expires after one hour. Run `amc studio rotate-admin-token` to rotate it immediately. Prefer a named user for daily work and a signed lease for your agent.

Studio migrates existing static agent tokens to SHA-256 verifiers. Keep the original token in your secret manager or switch to a lease. An incomplete token without a matching grant requires rotation. Listing agents no longer mints a token.

Changing an account password or replacing the whole user list now requires proof of a current session. Use a terminal prompt or supply a private file owned by your user with mode 0600. The Mac launcher preserves your password if the Keychain entry is out of date.

Local pack registries start read-only. See the publishing steps in Assurance Lab for how to allow uploads to an approved registry.

freeze-exception: LIVE-VAULT - `amc studio rotate-admin-token` Replace the local Studio bootstrap token for one hour.
