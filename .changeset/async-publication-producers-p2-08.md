---
"agent-maturity-compass": patch
---

AMC checks the signer, the inputs and the destination before publishing signed audit packets, certificates, bundles and reports. A change during signing can stop publication. Existing signatures keep their format. If a later log write fails, check which files were already saved before trying again.
