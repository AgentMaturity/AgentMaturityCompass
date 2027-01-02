---
"agent-maturity-compass": patch
---

AMC now treats the PKCS#11 PIN variables, `AMC_PKCS11_PIN` and `AMC_PKCS11_PIN_FILE`, as its own secrets. The launch paths that already remove AMC's secrets from a child's environment (wrapped agents, runtimes, probes and git hooks) now remove these two as well, and a confined shell is denied the file `AMC_PKCS11_PIN_FILE` names. AMC's own runtime child still receives them, because it signs evidence with the workspace key.
