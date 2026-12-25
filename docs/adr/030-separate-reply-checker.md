# 030 · Sign a reply check separately from its run

**Status** · Implemented for local, tool-free A4 examples on the launch branch. 14 December 2026.

A model can describe work it never performed. A workspace signature can authenticate that claim without showing whether a requirement was met. For a bounded text requirement, the owner can specify a direct observation before starting. The model never decides whether the requirement passed.

## Trust and timing

1. The local owner reviews a single input and optional text rules. The request digest covers the project head, provider, model, connection, instructions, input and SHA-256 of the canonical rules. The model request omits the rule fields.
2. Before dispatch, Studio opens a new process with an empty initial environment, a fixed entry file and Node permissions. The process creates an Ed25519 key in memory. Only the public key leaves the process. A separate sealed session records `REPLY_CHECK_RESERVED` with this key, the pinned recorder, the artifact key, excluded role keys, request and rules digests. The workspace key store refuses retrieval of the verifier private key.
3. After the run finishes, Studio verifies the signed session against the operator's monitor. It joins the one user prompt and all assistant blocks to the exact reviewed task, session and request. The checker verifies the operator-signed snapshot, its reservation and all reply block hashes. It receives a copy of the local rules, checks their digest and recomputes every selected comparison. Missing text, additional blocks, an incomplete turn or a changed snapshot cannot earn a pass.
4. The checker accepts one job, signs a domain-separated DSSE verdict and exits. The verdict names the snapshot digest and text digest. Its success-claim word match is advisory. Studio verifies the ledger again before recording the verdict in a second sealed session. Another task may append entries during the check. The earlier head must still appear at its original position, and the sealed session, lifecycle record, storage backend and monitor fingerprint must still match. Expiry after ten minutes, cancellation, lost process or failed validation leaves no signed success. No retry uses a fresh key after the reply is known.
5. Studio signs the final summary containing the reservation and optional proof. The verifier reconstructs the first snapshot by omitting only the proof. It checks both signatures, the original digest, the role exclusions, the time bounds and the pass calculation. The optional proof extends version 2 of the signed run. Older files remain readable. An older strict reader may require an update to understand a checked run.

## What a recipient can verify

Keep a trusted copy of the checker. Obtain the run code from the owner through a separate trusted channel. Run `amc session verify-export file.json --run-code CODE --json` or use the downloadable HTML file offline. A valid signature and a failed text rule can appear together. A missing result stays missing. Each reader checks that the verdict belongs to this signed run. The summary alone cannot reconstruct the reply or its private rules.

The signature establishes the identity of a separate checker within the local installation. It provides no outside attestation. The owner controls the host and software. A compromised operating system, modified application, stolen operator keys, or an untrusted replacement for both file and code can defeat the trust assumptions. [Node permissions](https://nodejs.org/docs/latest-v22.x/api/permissions.html) restrict accidental access in trusted code. Use an OS boundary for hostile code. The checker accepts bounded text data and executes no user command.

The result covers only selected text comparisons. A substring can occur in a negated phrase. It cannot prove factual accuracy, completeness, delivery, clinical safety or legal compliance. The score does not increase for reserving or signing a check. The check never authorizes a real action. A successful file comparison in a native task has its own evidence path.

## Files in background tasks

Studio reserves a fresh key before a queued task can send the first request. This applies when every selected check pins a file digest. The signed queue history binds the reservation to the original request, the check list and the first dispatch. The operator still has to approve each governed read. The checker has no file browser, shell or model connection.

Studio verifies the sealed session against the operator's recorder. It signs a bounded snapshot of file observations, the journal outcome, the seal, the reply digest and the reservation. It sends that snapshot, the approved rules and the recorded reply text over local IPC. The other process checks the signature and recomputes each comparison. The agent's words do not count toward a pass. For each check, the action journal must have a distinct signed receipt for its own read. AMC compares the session, actor, tool, call identifier, normalized arguments and evidence status. A missing, denied, cancelled or uncertain effect cannot earn one. A changed file can earn a signed negative result. Rechecking a digest says what was observed at the approved read. It cannot catch later changes to a file.

Studio records the checker’s signature in a sealed `COMPLETION_VERDICT` queue event. The response includes `queue.verdict` with the result, claim indicator, check count and public key fingerprint. A reader verifies the signature against the earlier reservation. A checker lost to a crash or timeout cannot be replaced after the work. In that case the task has no signed pass. A recovery summary or an arbitrary shell command also cannot qualify. Older preview histories that declare success without this proof fail authentication. Preserve them for inspection with the build that made them.

The snapshot and result rely on the same recorder and host. An administrator who controls the host can interfere with those processes. The protection here applies to the normal worker and editing interfaces. Use a separate trust domain and your own acceptance testing for higher assurance.

## Reproduction

With Node 22.23.1 and a built checkout, run the following locally.

```sh
AMC_REPLY_BENCH=1 pnpm exec vitest run --maxWorkers=1 tests/a4/replyChecker.test.ts --reporter=verbose
pnpm exec vitest run --maxWorkers=1 tests/a4/trialHttp.test.ts tests/a4/trialHistory.test.ts
pnpm exec vitest run --maxWorkers=1 tests/fileChecker.test.ts tests/nativeQueueStore.test.ts tests/nativeDetachedHttp.test.ts
AMC_PUBLIC_TASK_BROWSER=1 pnpm exec vitest run --maxWorkers=1 tests/a4/trialBrowser.test.ts
```

The [seeded run](../checks/completion-replies.json) on 14 December 2026 used 150 pairs of scripted replies with the same explicit success language. The four changes were an extra full stop, a missing character in a required phrase, a forbidden word in uppercase and a character over the limit. Each reply had a new checker process and a signed synthetic manifest. It caught all 150 wrong replies (Wilson 95% interval 97.5–100%) with zero false alarms among 150 matching replies (0–2.5%). These related cases measure deterministic comparisons on designed inputs. They do not estimate real-world accuracy. The [language-only comparison](../EVAL_SUITES.md) shows why words alone cannot determine the outcome.
