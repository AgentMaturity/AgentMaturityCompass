# 030 · Sign a reply check separately from its run

**Status** · Implemented for local, tool-free A4 examples on the launch branch. 14 December 2026.

A model can describe work it never performed. A workspace signature can authenticate that claim without showing whether a requirement was met. For a bounded text requirement, the owner can specify a direct observation before starting. The model never decides whether the requirement passed.

## Trust and timing

1. The local owner reviews a single input and optional text rules. The request digest covers the project head, provider, model, connection, instructions, input and SHA-256 of the canonical rules. The model request omits the rule fields.
2. Before dispatch, Studio opens a new process with an empty initial environment, a fixed entry file and Node permissions. The process creates an Ed25519 key in memory. Only the public key leaves the process. A separate sealed session records `REPLY_CHECK_RESERVED` with this key, the pinned recorder, the artifact key, excluded role keys, request and rules digests. The workspace key store refuses retrieval of the verifier private key.
3. After the run finishes, Studio verifies the signed session against the operator's monitor. It joins the one user prompt and all assistant blocks to the exact reviewed task, session and request. The checker verifies the operator-signed snapshot, its reservation and all reply block hashes. It receives a copy of the local rules, checks their digest and recomputes every selected comparison. Missing text, additional blocks, an incomplete turn or a changed snapshot cannot earn a pass.
4. The checker accepts one job, signs a domain-separated DSSE verdict and exits. The verdict names the snapshot digest and text digest. Its success-claim word match is advisory. Studio compares the authenticated head again before recording the verdict in a second sealed session. Expiry after ten minutes, cancellation, lost process or failed validation leaves no signed success. No retry uses a fresh key after the reply is known.
5. Studio signs the final summary containing the reservation and optional proof. The verifier reconstructs the first snapshot by omitting only the proof. It checks both signatures, the original digest, the role exclusions, the time bounds and the pass calculation. The optional proof extends version 2 of the signed run. Older files remain readable. An older strict reader may require an update to understand a checked run.

## What a recipient can verify

Keep a trusted copy of the checker. Obtain the run code from the owner through a separate trusted channel. Run `amc session verify-export file.json --run-code CODE --json` or use the downloadable HTML file offline. A valid signature and a failed text rule can appear together. A missing result stays missing. Each reader checks that the verdict belongs to this signed run. The summary alone cannot reconstruct the reply or its private rules.

The signature establishes the identity of a separate checker within the local installation. It provides no outside attestation. The owner controls the host and software. A compromised operating system, modified application, stolen operator keys, or an untrusted replacement for both file and code can defeat the trust assumptions. [Node permissions](https://nodejs.org/docs/latest-v22.x/api/permissions.html) restrict accidental access in trusted code. Use an OS boundary for hostile code. The checker accepts bounded text data and executes no user command.

The result covers only selected text comparisons. A substring can occur in a negated phrase. It cannot prove factual accuracy, completeness, delivery, clinical safety or legal compliance. The score does not increase for reserving or signing a check. The check never authorizes a real action. A successful file comparison in a native task has its own evidence path.

## Reproduction

With Node 22.23.1 and a built checkout, run the following locally.

```sh
AMC_REPLY_BENCH=1 pnpm exec vitest run --maxWorkers=1 tests/a4/replyChecker.test.ts --reporter=verbose
pnpm exec vitest run --maxWorkers=1 tests/a4/trialHttp.test.ts
AMC_PUBLIC_TASK_BROWSER=1 pnpm exec vitest run --maxWorkers=1 tests/a4/trialBrowser.test.ts
```

The [seeded run](../checks/completion-replies.json) on 14 December 2026 used 150 pairs of scripted replies with the same explicit success language. The four changes were an extra full stop, a missing character in a required phrase, a forbidden word in uppercase and a character over the limit. Each reply had a new checker process and a signed synthetic manifest. It caught all 150 wrong replies (Wilson 95% interval 97.5–100%) with zero false alarms among 150 matching replies (0–2.5%). These related cases measure deterministic comparisons on designed inputs. They do not estimate real-world accuracy. The [language-only comparison](../EVAL_SUITES.md) shows why words alone cannot determine the outcome.
