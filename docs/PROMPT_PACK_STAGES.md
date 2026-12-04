# Review and pin a prompt pack stage

Build a signed prompt pack with the normal AMC pack command. Newly compiled packs bind the provider-specific system messages to their signed manifest. A stage accepts managed snapshots for the selected agent and workspace, checks artifact and lint signatures, requires passing lint and verifies the provider-file digest. Build a new snapshot for legacy packs without this binding.

```sh
amc prompt pack build --agent default
amc prompt pack stage prepare --agent default --stage canary --expect empty \
  --snapshot <managed-snapshot.amcprompt> --session <operator-session>
```

The preview includes the exact initial or prior stage event, workspace, agent, requester, pack digest, and changed fields across the provider variants. Submit the returned `compiled-plan` subject (kind, ID and SHA-256) through the existing signed human review process. A reviewer can request the bound review from the same managed snapshot and expected event.

```sh
amc prompt pack stage request-review --agent default --stage canary --expect empty \
  --snapshot <managed-snapshot.amcprompt> --session <reviewer-session> \
  --requester <requesting-operator-id> --decision approved --reason "Reviewed this candidate" > stage-review.json
```

The eligible quorum members use the ordinary AMC approvals workflow with the returned approval reference. Once quorum is met, the reviewer files the record with `amc prompt pack stage file-review --session <reviewer-session> --record stage-review.json`. The review must identify the actual requesting operator. Its reviewer must be independent and the approval current. Rejection, another pack, another stage, a stale head or a review for a different requester cannot authorize the move.

```sh
amc prompt pack stage apply --agent default --stage canary --expect empty \
  --snapshot <managed-snapshot.amcprompt> --session <operator-session>
amc prompt pack stage pin --agent default --stage canary --session <operator-session>
amc prompt pack stage history --agent default --stage canary --session <operator-session>
```

A pin contains the stage event digest, pack ID, exact archive digest and verified generic system message. Each promotion or rollback records an append-only signed event. For a rollback, prepare and approve the transition naming the current event and a prior event from that same stage. The new event points to the original archived pack and retains both earlier moves.

```sh
amc prompt pack stage prepare --agent default --stage canary --expect <current-event> \
  --rollback-to <prior-event> --session <operator-session>
amc prompt pack stage apply --agent default --stage canary --expect <current-event> \
  --rollback-to <prior-event> --session <operator-session>
```

Applications using AMC's playground can register a staged variant with `Playground.addStagedPrompt`. At comparison start the playground resolves every staged variant before invoking the first executor. It attaches the selected event and pack digest to the result and retains the selected text even if another operator moves the stage while a request is running. A missing template variable or unsupported setting fails before dispatch. Existing model executors retain responsibility for credentials, streaming and billing. Stage operations do not train a model or change its provider configuration.

Stage pins and updates verify the signed event chain against its published count and digest in the external AMC home. Back up this host checkpoint with the workspace. Restoring an older workspace onto the same host refuses the truncated alias. Restore the accepted signed events before resuming operation. After a process interruption, a matching fully signed pending event can finish the committed move.

## Edit a persona candidate from a trace

Select a span in Studio and follow **Open prompt playground**. A local owner or an operator with a current grant for that project and agent can open the editor. The source link returns to the verified span. The templates start empty. Enter the instructions you want to compare and use `{{name}}` for a native prompt variable. **Variables as a JSON object** accepts up to 32 named string values. For example, enter `Help {{team}} review this change.` with `{"team":"support"}`. **Compare prompts** renders the supplied texts, reports the first changed line and shows the candidate’s SHA-256. The editor runs locally without a model call.

**Download candidate text** checks the current grant and verifies the source again. It exports the validated, rendered persona as a UTF-8 file with LF line endings within the 16 KiB native candidate limit. **Open a local candidate text file** reads a previously exported candidate back into the editor. The file can be supplied to the existing `amc evolve meta --candidate-file` workflow when its suite, model and spend have been approved. Studio keeps no saved copy of the template or variables. The downloaded file is an unsigned candidate under the recipient’s control. Promotion of a managed prompt pack continues through the approval workflow above.

## Edit and release a managed revision in Studio

From **Open prompt playground**, choose **Manage prompt stages for this agent**. An owner or an operator with a current grant to the selected project and agent can use the page. Stage names belong to the agent across the workspace. Open an existing stage, then choose a built snapshot or a signed event. The editor shows the verified generic system message and its editable operator instructions.

**Save signed revision** replaces that instruction section across all six provider variants. It preserves each provider’s compiled message and settings, checks native persona rules and the signed workspace lint policy, and stores an immutable candidate snapshot. A retry with the same parent, instructions and author opens the same candidate. The latest pack and release stage keep their own publication steps.

**Preview stage change** displays the candidate path, requester, expected predecessor, exact review subject and changed provider fields. Give these to an independent reviewer for the existing request, quorum and filing commands above. **Apply approved change** checks the preview digest, the signed filed approval, the current stage event, the operator’s grant and signing authority before committing the move. For rollback, choose a prior event, preview it, obtain a review for that specific rollback and apply. A stale tab must reopen the stage. A separate provider run and a separate deployment are required to expose traffic.

## Stream a local stage preview

Start Studio with `AMC_PROMPT_PREVIEW_LOCAL_MODEL` set to an installed Ollama model. The provider must serve native chat on `127.0.0.1` with cloud disabled, for example by starting Ollama with `OLLAMA_NO_CLOUD=1`. Before each dispatch, AMC reads the server’s cloud status and model metadata, requires an installed local model and applies the workspace provider egress rules. The default port is 11434. To select another local port, set `AMC_PROMPT_PREVIEW_LOCAL_PORT`. This configuration enables **Preview the current stage locally** on the managed stage page. Enter a test prompt and a token cap, then choose **Start local preview**. **Stop preview** cancels the provider request. Disconnecting the browser also stops it.

The native session pins the current event and signed pack digest before sending the request. It runs one tool-free step, accepts at most 512 output tokens in the request and limits provider data to 256 KiB. Studio sets a 30-second deadline. Streamed text is provisional. The terminal record identifies the outcome and native session. The workspace’s native session log retains the test input and provider response under its normal data policy. Select a local model served by your own deployment.

To run the same preview from the workspace terminal, pass the current event from `amc prompt pack stage history`, a tracked operator session file and a UTF-8 test prompt file. The command writes newline-delimited JSON. Ctrl-C stops it.

```sh
amc prompt pack stage preview --agent support-bot --stage canary --expect "$STAGE_EVENT" \
  --model "$LOCAL_MODEL" --max-tokens 64 --timeout-ms 30000 \
  --session "$OPERATOR_SESSION" --prompt-file "$TEST_PROMPT"
```
