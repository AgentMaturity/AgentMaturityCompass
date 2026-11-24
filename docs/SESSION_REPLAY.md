# Re-run a recorded native session

Start in a separate, initialized SQLite AMC workspace with a local ledger signing key. Supply the destination vault passphrase through `AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE`. Reading a locked source vault for encrypted payloads uses `AMC_VAULT_PASSPHRASE`. Supply the source workspace path and the full monitor fingerprint you obtained independently from it.

```bash
amc session replay-request <session-id> --run \
  --source-workspace /path/to/source \
  --expect-monitor <64-character-source-monitor-fingerprint>
```

The source session must be sealed. AMC authenticates the signed source snapshot before it starts a new session. The native loop re-encodes each model request from the signed inputs and compares the body digest. Matching requests receive the recorded responses. Tools receive their recorded results. No model provider, tool body, hook, recorded process, MCP server or sub-agent runs during replay.

- `reproduced` means every request and tool call in a supported trace matched, the loop finished all turns, and it used no recorded decisions of the kinds listed below.
- `reproduced (with recorded decisions)` means the checks passed and the trace relied on one or more signed approvals, hook decisions, sub-agent results or human answers. AMC checks the approval pair against the call it approved and verifies the hook audit row. The receipt and console report the count of each kind taken from the record.
- `diverged` identifies the first detected difference with the step number, field names and available digests. The report omits model, user and tool text.
- `cannot replay` means AMC lacked required evidence or declined an unsupported trace. A missing payload reports `missing-payload`.
- `tampered source` means verification detected altered evidence, including a required payload whose bytes fail authentication or the signed digest. AMC refuses before opening a replay session or writing a receipt.

Both reproduction results exit with status 0. Divergence and refusals exit with status 1.

## Source authority and receipt

The receipt identifies the source monitor fingerprint and how it was admitted. In place of `--expect-monitor`, you can supply a signed `--trust-list <path>` and an independently pinned `--trust-root <fingerprint>` through AMC trust configuration. When a list admits the monitor key, the receipt also records the list ID. For a source you are willing to trust on its own, explicitly pass `--allow-self-reported`. The output says `Source authority: self-reported.` Verification in this mode establishes consistency with the key supplied by the source. Independent confirmation of the key's origin requires an external pin or trusted list.

Use `--json` for the signed receipt's fields. The replay workspace's key asserts that a replay with the reported result ran against the source session and store heads named in the receipt. Preserve the source and its monitor fingerprint to check that relationship independently. In the replay workspace, `amc session show <replay-id>` displays the receipt with an unverified label. Run `amc agent-loop verify <replay-id>` to verify the replay session's own signature chain.

Without `--run`, `replay-request` still reconstructs outgoing requests from the original workspace. `--out` applies only to that mode. The separate `--live-model` option currently refuses. Live comparison needs a governed dispatch with the governing workspace's budget and approval authority plus an explicit boundary for archived text. A live comparison would have its own result, `compared`.

## Evidence replay uses

Replay supports sealed, completed turns with full text and tool-call response blocks, one successful request per step, and tool results that fit without spill. The current source workspace check can produce `diverged` when hooks, skills, action or approval policy, instruction files, sub-agent definitions, project MCP servers, or built-in workspace tool descriptions change. The workspace comparison also covers AMC's other recorded workspace components, such as budgets and the managed floor.

Changes to the system prompt text under the same version, the tool allow-list and MCP tool descriptions used for the archived requests, the model or route, and the run's approval mode do not by themselves produce replay divergence. Replay uses the archived prompt, route and offered schemas. It takes recorded approvals as evidence without applying today's approval mode. Changes that also affect a checked workspace component, such as a signed tools configuration or approval policy, still trigger the workspace drift check. The report distinguishes the full source harness digest, the current source workspace digest and the offline replay harness digest. Where the full records differ, `Harness differs: <parts>` names the differing components using the same comparison as `amc harness diff`.

Retries, cancellation, compaction, incomplete streams, multimodal input, code sub-calls, missing payloads and spill results can prevent replay. A retained spill reports `unsupported-spill` because its model-visible preview contains the original session's locator. Generating a new spill would change that preview. An expired or absent spill reports `missing-payload`. The replay reads at most 2,000 steps and 32 MiB of required plaintext, with a 512 KiB limit on each payload. AMC copies the source SQLite database and any WAL or rollback journal to private scratch in the replay workspace, with a combined 128 MiB cap, and reads the copy. Committed WAL rows remain visible. SQLite coordination files and key-adoption marks stay in the scratch directory, which AMC removes after the run. Verification reads the selected signed store and grows with its size.

Replay uses the retained text, including any redaction tokens already in it. It never expands tokens back to their original value. Redaction can remove material needed to reconstruct a request or distinguish inputs. Steps whose needed bytes are missing receive no reproduction claim.

## Compared fields

The independent comparison is the reconstructed model request body. Tool calls come from the archived model responses. Replay still compares their IDs, names and canonical JSON arguments against the signed tool-call rows and checks all call results and completed turn endings. JSON object key order is immaterial. Array order and values are preserved. The following values are outside those comparisons.

- Source and replay session IDs, event IDs, inbox IDs, chain signatures and projection addresses identify separate evidence.
- Event wall-clock timestamps and dispatch durations describe the new run. Recorded clock text inside a model request remains in the body.
- Raw provider chunk boundaries and tool completion timing are absent from the supported trace. The loop consumes complete response blocks and records tool results in model order.
- Credentials and transport headers are outside the historical request-body commitment. The recorded model adapter has neither credentials nor a transport.

Replay retains input copies under the replay workspace's vault and retention policy. If the source encrypts its ledger, enable ledger and blob encryption in the replay workspace and use a local ledger encryption key. SQLite stores replay payloads in the blob store. If the source encrypts only its blobs, enable blob encryption in the replay workspace. Store the replay workspace with the same care as the source.
