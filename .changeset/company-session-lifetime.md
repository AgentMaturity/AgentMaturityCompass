---
"agent-maturity-compass": major
---

Owners and company administrators who sign in with a password pair an authenticator. Everyone else signs in with the password alone. Link workspaces opened from a company dashboard to that sign-in. Signing out closes those linked sessions. Recheck workspace permissions during signing and record each failed password once. For deployment checks, supply a separate operator credential and a fresh pairing code. Helm and Compose verification no longer use the owner password.

freeze-exception: LIVE-VAULT - `amc user protect` Pair an owner's first authenticator with a private setup code.
freeze-exception: LIVE-VAULT - `amc host user protect` Pair an owner's first authenticator with a private setup code.
