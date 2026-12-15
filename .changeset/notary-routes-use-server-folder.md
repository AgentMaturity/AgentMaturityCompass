---
"agent-maturity-compass": major
---

The notary status, public key, log verification, signing and attestation creation HTTP routes refuse `notaryDir`. The crypto attestation endpoint also refuses `workspace` and attests only the workspace served by the route. Omit both fields, even when empty or null, to avoid HTTP 400. Set `AMC_NOTARY_DIR` when starting the server to change its default folder. The CLI still accepts `--notary-dir`.
