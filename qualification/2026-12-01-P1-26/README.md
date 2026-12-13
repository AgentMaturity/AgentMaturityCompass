# P1-26: Rekor v2 fixture and offline proof verification

This packet qualifies AMC's fixture public-anchoring path, not public deployment. From a built checkout with OpenSSL on PATH, run:

```sh
AMC_P126_KEEP_FIXTURE=1 npx vitest run tests/transparency tests/time/tsaRevocationSurfaces.test.ts tests/keys/asyncCheckpointNote.test.ts
```

`tests/transparency/publicAnchorLifecycle.test.ts` uses a loopback TSA and a separate loopback log. The latter verifies the submitted P-256 signature over the note, checks the digest on the request, and returns a two-leaf RFC 9162 inclusion proof under a C2SP checkpoint signed by a fixture key. OpenSSL independently verifies the RFC 3161 responses against the captured requests. The log listener closes before the offline verifier runs. The latest ledger checkpoint has no receipt; its new entry must not be reported as anchored by the earlier receipt.

`reports.json` records the compiled CLI's complete anchored verdict, excerpts of the negative verdicts, actual process exit codes and fixture observations. The verifier only needs the exported bundle, auditor public key, signed trust list and independently pinned root; it runs from outside the producer workspace with its own AMC home.

An anchored result requires an admitted log origin and signer, valid inclusion and consistency paths, a pinned RFC 3161 timestamp over the exact note, and an entry inside the anchored prefix. Missing or unpinned evidence is not anchored and can still exit 0 for a valid local proof. Bad proofs, wrong signers or imprints, and known TSA revocations invalidate the report and exit 1.

No real public log or TSA was contacted. No owner approval, live submission, or live verification evidence is claimed. G12 remains open. The fixture tests run on `origin/main` without the changes in the separate P1-25 branch; P1-25 remains the planned predecessor for releasing the full workflow, including producer-side refusal of known-revoked TSAs.
