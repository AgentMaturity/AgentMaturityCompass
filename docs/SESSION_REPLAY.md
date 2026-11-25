# Re-run a recorded native session

Start in a separate, initialized SQLite AMC workspace with a local ledger signing key. Supply the destination vault passphrase through `AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE`. Reading a locked source vault for encrypted payloads uses `AMC_VAULT_PASSPHRASE`. Supply the source workspace path and the full monitor fingerprint you obtained independently from it.

```bash
amc session replay-request <session-id> --run \
  --source-workspace /path/to/source \
  --expect-monitor <64-character-source-monitor-fingerprint>
```

The source session must be sealed. AMC authenticates the signed source snapshot before it starts a new session. The native loop re-encodes each model request from the signed inputs and compares the body digest. Matching requests receive the recorded responses. Tools receive their recorded results. No model provider, tool body, hook, recorded process, MCP server or sub-agent runs during replay.

- `reproduced` means every request and tool call in a supported trace matched, the loop finished all turns, and it used no recorded decisions of the kinds listed below.
- `reproduced (with recorded decisions)` means the checks passed and the trace relied on one or more signed approvals, hook decisions, verified sub-agent results or human answers. AMC checks the call ID and outcome for approvals and tool hooks. For a supported one-shot delegation, AMC matches the output to a sealed child in the signed source store. The receipt and console report the count of each kind taken from the record.
- `diverged` identifies the first detected difference with the step number, field names and available digests. A retry difference also names the attempt within the step. The report omits model, user and tool text.
- `cannot replay` means AMC lacked required evidence or declined an unsupported trace. A missing payload reports `missing-payload`. A composition this build cannot reproduce reports `composition-differs` and lists the parts under `Harness differs`. A trace over a stated bound reports `over-row-limit`, `over-step-limit` or `over-tape-limit`. A decision that conflicts with its call, or a delegation result without a verified match, reports `inconsistent-record`. An unfamiliar decision-bearing audit row reports `unrecognised-decision`.
- `tampered source` means verification detected altered evidence, including a required payload whose bytes fail authentication or the signed digest. AMC refuses before opening a replay session or writing a receipt.

## Source authority and receipt

The receipt identifies the source monitor fingerprint and how AMC admitted it. `AMC_EXPECTED_MONITOR_FINGERPRINT` supplies the pin when you omit `--expect-monitor`. AMC refuses a mismatched pin even if `--allow-self-reported` is set. A signed `--trust-list <path>` and independently pinned `--trust-root <fingerprint>` can also admit the monitor key. The receipt records the list ID when a list admits the key.

For a source you are willing to trust on its own, pass `--allow-self-reported`. Each completed result carries `(source authority self-reported)`, for example `reproduced (source authority self-reported)`. Scripts can also read `sourceAuthoritySelfReported` in the JSON output. Self-reported authority checks consistency with the key the workspace supplied. An external pin or signed trust list authenticates its origin independently.

| Exit status | Outcome |
| --- | --- |
| `0` | Reproduced under a pin or signed trust list, including reproduction with recorded decisions. |
| `1` | Divergence or refusal under a pin or signed trust list, or a refusal before replay produced a receipt. |
| `2` | Reproduced under self-reported authority, including reproduction with recorded decisions. |
| `3` | A replay under self-reported authority returned a divergence or cannot-replay receipt. |

Use `--json` for the replay outcome and receipt details. The replay workspace's key asserts that a replay ran against the source session and store heads named in the signed receipt. Preserve the source and its monitor fingerprint to check that relationship independently. In the replay workspace, `amc session show <replay-id>` displays the receipt with an unverified label. Run `amc agent-loop verify <replay-id>` to verify the replay session's own signature chain.

Without `--run`, `replay-request` still reconstructs outgoing requests from the original workspace. `--out` applies only to that mode.

Live-model comparison is not offered, and `--live-model` always refuses. A live model call is not a replay: it asks a model a new question, so its answer says nothing about what the recorded run did, and it costs money. Replay never contacts a model provider.

## Evidence replay uses

Replay supports sealed, completed turns with full text and tool-call response blocks. Each step ends in one successful request, after any number of recorded request-boundary retries. Tool results may be inline or spilled. The current source workspace check can produce `diverged` when hooks, skills, action or approval policy, instruction files, sub-agent definitions, project MCP servers, or built-in workspace tool descriptions change. The workspace comparison also covers AMC's other recorded workspace components, such as budgets and the managed floor. AMC captures the current source harness once before it starts the loop.

Replay uses the archived prompt, route and offered schemas. It takes recorded approvals as evidence without applying today's approval mode. Changes that also affect a checked source workspace component, such as a signed tools configuration or approval policy, still trigger the workspace drift check.

The report shows the full source harness digest, the captured source workspace digest and the offline replay harness digest. `Harness differs: <parts>` compares the AMC version, provider and model, provider parameters, plan mode and turn guards. A clean replay omits that line. The following components are excluded from that specific comparison.

- Agent ID, composition and loop settings identify a dedicated replay agent and the step bound derived from the recording.
- Folder trust, instruction files, hooks, skills, tools configuration, action and approval policies, budgets, compiled policy, managed floor, MCP servers, sub-agent definitions, agent resources and sandbox describe the workspace available to a live run. The offline loop supplies responses and results from the archive and does not compose that live environment. The separate source drift check still checks those source workspace parts.
- System prompt and offered tools come from the archived requests. The independent request body comparison covers the actual prompt and schemas presented to the recorded model adapter.
- Approval mode and gate, run limits, verify-on-stop, validation, delegation, shell mode, tool mode, tool source, tool filter and sub-agent settings configure live dispatch or composition. The offline loop uses recorded responses, schemas and tool outcomes in their place. A declared fallback route list refuses as `unsupported-failover`, and the recorded retry setting rebuilds the retry policy described under Retries.

Cancellation, compaction, incomplete streams, multimodal input, code sub-calls and missing payloads can prevent replay. The supported delegation evidence binds one sealed child result to one direct call. Workflow aggregates, kept-open child continuations and decision rows whose call order is ambiguous cannot be safely replayed.

### Spilled tool results

A tool result whose full output was spilled replays from the recorded preview, because that preview is what the model read. A new spill would mint a new locator and change the preview. AMC reads the full object back through the spill store's verified reader, which checks the stored size, ciphertext and plaintext digest against the signed reference, and pairs it with the signed spill commitment for the same call. It then checks that this build's spill policy, given the full bytes and the recorded locator, still decides to spill and produces exactly the recorded preview. A changed decision or preview is a `diverged` tool difference, `spillDecision` or `spillPreview`. An erased, expired or absent object, or one the session could not retain when it ran, reports `missing-payload`. An object whose bytes fail the check refuses as a tampered source. Spills of inputs, attachments and file before-images report `unsupported-spill`. The replay session records the preview as an ordinary result and writes no spill of its own.

### Retries

A step with recorded request-boundary retries replays every attempt in recorded order. Each attempt's request is rebuilt and compared like any other. A failed attempt settles through the ordinary stream recorder with its recorded failure, so the loop takes its own retry decision under the route's retry policy, which AMC rebuilds from the signed run settings. A run that recorded no retry setting is taken to have used the default policy of this build; the recorded failure rows must then agree with that policy's verdict. AMC then compares the decision, the wait's source, the retries remaining and the failure's policy verdict with the recorded `loop/retry` and `request/failure` rows. A provider-requested wait must match exactly. Jitter is not recorded, so a local backoff wait must lie inside the policy's jitter range. Replay never waits. The first difference is a `diverged` result of kind `retry`, `retry-changed`, naming the step and attempt.

The following retries refuse by name. A failed attempt that had already produced blocks reports `unsupported-partial-reply`. A move to another route in the signed fallback chain, or a run that declared one, reports `unsupported-failover`. A context-window overflow that compacts and asks again reports `unsupported-overflow-retry`. A retry policy recorded only as a digest reports `unsupported-retry-policy`.

### Composition

Before the loop runs, AMC compares every recorded run record with the offline replay record and refuses with `composition-differs` when this build cannot reproduce a part: the AMC version, the model and provider, provider settings, plan mode, turn guards, the history rule fixed by the session's first request, or a request encoder this build does not have. Replay never runs under a different composition and calls it a match. The recorded composition digest also commits to inputs recorded only inside that digest, such as the adapter, base URL, plugins, approval gate and composition sources. AMC cannot recompute those offline. Replay does not compose a live run, and the receipt never claims those inputs matched. The request body comparison still covers the prompt and offered tools the recorded model received.

### Bounds

Replay holds the parts of the trace it needs in memory and refuses a trace over a stated bound rather than reading it partly. The bounds are 50,000 rows in the replayed session (`over-row-limit`), 2,000 steps (`over-step-limit`), 32 MiB of required plaintext including spilled outputs (`over-tape-limit`), 512 KiB for each inline payload and 16 MiB for each spilled output (`payload-too-large`), and 128 MiB for the copied source SQLite files, which refuses before replay starts. Replay does not stream a session through the loop. Source authentication loads and verifies the whole selected store first, so the row, step and plaintext bounds apply after that load; only the 128 MiB copy limit applies before it.

AMC copies the source SQLite database and any WAL or rollback journal to an owner-only scratch directory under the replay workspace's `.amc`, with a combined 128 MiB cap. Committed WAL rows remain visible. AMC keeps source rollback marks in that directory and records the replay session's own marks normally in AMC home. AMC removes the scratch directory when source preparation ends or on a handled signal. A later replay reports and removes a marked leftover owned by a dead replay process. Verification reads the selected signed store and grows with its size.

Replay uses the retained text, including any redaction tokens already in it. It never expands tokens back to their original value. Redaction can remove material needed to reconstruct a request or distinguish inputs. Steps whose needed bytes are missing receive no reproduction claim.

## Compared fields

The independent comparison is the reconstructed model request body. Tool calls come from the archived model responses. Replay still compares their IDs, names and canonical JSON arguments against the signed tool-call rows and checks all call results and completed turn endings. JSON object key order is immaterial. Array order and values are preserved. The following values are outside those comparisons.

- Source and replay session IDs, event IDs, inbox IDs, chain signatures and projection addresses identify separate evidence.
- Event wall-clock timestamps and dispatch durations describe the new run. Recorded clock text inside a model request remains in the body.
- Raw provider chunk boundaries and tool completion timing are absent from the supported trace. The loop consumes complete response blocks and records tool results in model order.
- Credentials and transport headers are outside the historical request-body commitment. The recorded model adapter has neither credentials nor a transport.

Replay retains input copies under the replay workspace's vault and retention policy. If the source encrypts its ledger, enable ledger and blob encryption in the replay workspace and use a local ledger encryption key. SQLite stores replay payloads in the blob store. If the source encrypts only its blobs, enable blob encryption in the replay workspace. Store the replay workspace with the same care as the source.
