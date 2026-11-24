# Re-run a recorded native session

Start in a separate, initialized SQLite AMC workspace with an unlocked vault. Supply the path to the source workspace and the full monitor fingerprint you obtained independently from it.

```bash
amc session replay-request <session-id> --run \
  --source-workspace /path/to/source \
  --expect-monitor <64-character-source-monitor-fingerprint>
```

The source must be sealed. AMC authenticates the signed source snapshot, then starts a new session in the replay workspace. The native loop re-encodes each model request from the signed inputs and compares the body digest. A matching request receives the recorded response. Recorded tools return stored results. AMC does not start tool bodies, hooks, recorded processes, MCP servers or sub-agents, or contact a model provider. The original files, approvals and other tool effects are outside the replay.

- `reproduced` means every request and tool call in a supported trace matched and the same loop finished all turns.
- `diverged` identifies the first detected difference with the step number, field names and available digests. The report omits model, user and tool text.
- `cannot replay` means AMC lacked required evidence or declined an unsupported trace. Both this result and divergence exit with status 1.

Use `--json` for the signed receipt's fields. In the replay workspace, `amc session show <replay-id>` displays it and `amc agent-loop verify <replay-id>` verifies the replay session. The receipt names the source ID and exact source head. Preserve the source and its fingerprint to check that relationship independently.

Without `--run`, `replay-request` still reconstructs outgoing requests from the original workspace. `--out` applies only to that mode. The separate `--live-model` option currently refuses. Live comparison needs a governed dispatch with the governing workspace's budget and approval authority plus an explicit boundary for archived text. A live comparison would have its own result, `compared`.

## Evidence replay uses

Replay supports sealed, completed turns containing full text and tool-call response blocks, one successful request per step and tool results that fit without spill. The current workspace check uses the same component comparison as `amc harness diff`. It reports changes to workspace inputs such as trusted hooks, skills and tool policy. It also checks current descriptions for known built-in workspace tools. The run uses its archived prompt, provider settings and schema. The receipt distinguishes the full historical harness digest from the current workspace-only digest. It cannot attest current run-time composition from the archived bytes.

Retries, cancellation, compaction, incomplete streams, multimodal input, code sub-calls, missing payloads and spill results can prevent replay. A spill's model-visible preview contains a locator belonging to the original session. A replay cannot safely recreate it by writing a new spill. The replay reads at most 2,000 steps and 32 MiB of required plaintext, with a 512 KiB limit on each payload. The source store preflight caps its evidence files at 128 MiB. Verification reads the whole selected signed store and grows with its size. SQLite may create an empty coordination file on a cold read.

Replay uses the retained text, including any redaction tokens already in it. It never expands tokens back to their original value. Redaction can remove material needed to reconstruct a request or distinguish inputs. Steps whose needed bytes are missing receive no reproduction claim.

## Compared fields

Model comparison uses the exact provider request body. Tool comparison preserves call IDs and tool names and hashes canonical JSON arguments. JSON object key order is immaterial. Array order and values are preserved. The loop checks all call results and completed turn endings. The following values are outside those comparisons.

- Source and replay session IDs, event IDs, inbox IDs, chain signatures and projection addresses identify separate evidence.
- Event wall-clock timestamps and dispatch durations describe the new run. Recorded clock text inside a model request remains in the body.
- Raw provider chunk boundaries and tool completion timing are absent from the supported trace. The loop consumes complete response blocks and records tool results in model order.
- Credentials and transport headers are outside the historical request-body commitment. The recorded model adapter has neither credentials nor a transport.

Replay retains input copies under the replay workspace's vault and retention policy. Store the replay workspace with the same care as the source.
