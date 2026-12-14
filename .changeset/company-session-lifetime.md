---
"agent-maturity-compass": minor
---

Link workspaces opened from a company dashboard to that sign-in. Signing out closes those linked sessions. Recheck workspace permissions during signing and record each failed password once. For deployment checks, supply a separate operator credential and a fresh pairing code. Helm and Compose verification no longer use the owner password.

freeze-exception: LIVE-VAULT — The owner now needs a second sign-in step. The three new commands issue initial pairing codes for a workspace or host and replace an active administrator token.
