---
"agent-maturity-compass": major
---

`amc config run` no longer copies the `env` blocks of `amcconfig.yaml` into its own process (it verifies evidence, and a workspace file must not change how), and it refuses an `env` key that is an AMC setting (every `AMC_*` key except `AMC_LOG_LEVEL`) or a loader, runtime, state-root or network variable (`NODE_*`, `LD_*`, `DYLD_*`, `PATH`, `HOME`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH`, `XDG_*`, `TMPDIR`, `TEMP`, `TMP`, `*_PROXY`, `SSL_CERT_*`, `GIT_*`, `SSH_*`), compared without regard to case, with a message naming the key. Set such values in the environment of the shell or CI job that runs `amc`. While it runs, the roots of this machine's state (the AMC home and the control checkpoint store) are pinned to their values from before.

A person-run rotation of the ledger-row vault key (`amc keys rotate --purpose ledger-row`, `amc vault rotate-keys`) now carries this machine's head anchor: the old key signs a transition record naming the new key, each store's current end and this machine's record, so verification continues without `amc session accept-head`. Verification accepts it only when signed by the key this machine had recorded, naming ends still in the evidence, with every earlier record still holding. A key-compromise rotation and a first provider-key bind are not carried; the command says so and names accept-head.
