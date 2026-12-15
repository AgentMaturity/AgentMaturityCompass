---
"agent-maturity-compass": major
---

The notary status, public key, log verification, sign and attestation HTTP routes no longer take a notary folder from the request. They use the folder the server process was started with: `AMC_NOTARY_DIR`, or `.amc-notary` in the server user's home folder. A request that names a notary folder, even with an empty or null value, is refused with 400, and the refusal names the `notaryDir` field.

This is a breaking change for a client that sent the field: the previous version accepted it, and this version refuses the request. Such a client must stop sending the field and set `AMC_NOTARY_DIR` for the server process instead. The `--notary-dir` option of the notary commands is unchanged.

The crypto notary attestation route also no longer takes a `workspace` field. It attests the workspace the request was made to. A request that names a workspace, even with a null value, is refused with 400, and the refusal names the `workspace` field. This is a breaking change for a client that sent the field: such a client must stop sending it.
