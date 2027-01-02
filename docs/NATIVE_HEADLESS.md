# Headless native runs

`amc agent-loop run` for scripts and CI: the prompt from stdin, a machine-readable output format, and an exit code
that follows the execution contract ([Execution API](sdk/EXECUTION_API.md)). Everything below is true of the current
source build. The stub provider runs no model; its output is a synthetic demonstration, never a real-model result.

For one question and only its answer, use the shorter `amc ask` ([Ask one question](ASK.md)).

## Who approves tool calls

`amc agent-loop run` reports the effective approval setting on stderr before dispatch. If you
omit `--approval-mode` and neither you nor a signed preset sets `--approve-tools`, the run
adds no human approval gate. A permitted call can run without asking. Signed policies
still apply and may block a call or require approval. The word `none` in the notice
describes an unset option. To ask before calls outside `READ_ONLY`, use `--approval-mode default`.

## The prompt

- Positional text opens the turn, as before: `amc agent-loop run "Summarise the README"`.
- When the answer goes to a terminal, name the AI too, with `--provider` and `--model` or with `--preset`. The short
  examples here leave that out. Without a terminal, and with `--json`, `stub` answers when nothing is named.
- `-` reads the prompt from stdin to EOF: `cat task.md | amc agent-loop run - --provider stub`.
- With no positional prompt, no `--audio-input` and a stdin that is not a terminal, stdin is read as well, so
  `echo "..." | amc agent-loop run` works without the `-`.
- A typed question takes a pipe along: `cat error.log | amc agent-loop run "Why did this fail?"`. The question comes
  first, then `Text from the pipe:`, then the text between two fences. A file works in the same way (`< error.log`).
  The record holds both as one question, and stderr says how much came through the pipe.
- The stdin prompt is bounded at 10 MiB and refused over it; nothing is cut or sent. Beside a typed question AMC refuses
  bytes that are not text.
- An open stdin that never says anything (for example `docker run -i` without input) costs a typed question three
  seconds. Then AMC says so on stderr and asks only the question. Without a typed question it waits for EOF.
- In a shell loop that reads its lines from stdin, add `< /dev/null` to the command, or it takes the other lines along.
- `--list-skills` and `--list-agents` answer before any prompt is read (with `text` or `json`; it is refused with `stream-json`, which
  streams a run, not a catalog). `--audio-input` takes its parts from its manifest and never reads stdin.

- `--workflow-plan` takes no prompt and ignores piped input. Use text or JSON for its result because a workflow pass has no root turn to stream.

## `--output-format text|json|stream-json`

- `text` (default) prints the recorded summary as today.
- `json` prints one JSON object: the recorded summary, the `execution` phases and the `exitCode`. `--json` is the
  alias of `--output-format json`; passing `--json` with another format is refused.
- `stream-json` prints one JSON event per line on stdout and nothing else there. Human progress keeps going to
  stderr, exactly as under `--json`. The stream covers one root turn. Use text or JSON with `--goal-rounds`,
  `--workflow-plan`, `--list-skills`, `--list-agents`, or `--interactive-steer`, which can queue more turns.
- On `--session <id>` and `--fork-from <id>` the stream carries only this run's rows. The session's existing rows
  (earlier turns, or the copied parent history) are authenticated under the same checks before the turn starts, but
  none is emitted and none counts against the per-turn output budget; the first `update` has a `seq` after them.

Every event has `type` and `sessionId` (`null` before a session exists). The schema version is `1`.

| Event | When | Fields |
|---|---|---|
| `system` (`subtype: "init"`) | once the session exists, so a `--fork-from` run reports the child's id | `schemaVersion`, `agentId`, `provider`, `model`, `tools`, `approvals` (the action class, or null) |
| `turn_start`, `turn_end`, `step_start`, `step_end`, `retry`, `compaction`, `inbox`, `status` | the loop's live notifications, as they happen | the notification's own fields, named per kind in `notificationEvent` (`turn`, `step`, `ending`, `attempt`, `decision`, `delayMs`, `message`, `eventIds`, `op`, `target`, `messageIds`, `status`). A `compaction` message is the loop's own fixed text; when the summary step failed it names the failure's code and HTTP status, never the provider's text |
| `context` | after each step (SH-LOOP-07), live only; `amc session show` reads the same figures back from the signed rows | `turn`, `step`, `promptTokens` (input plus cache read and write tokens the step sent), `contextWindowTokens` (the effective window), `ratio`; each is null when the provider reported nothing or no window is configured, never a fabricated zero |
| `error` (with `turn`/`step`) | a request or step failed inside the loop | `turn`, `step`, `code`, `httpStatus`, `summary`, `nextAction`: the fixed public guidance the text path prints, never the provider's or exception's own text (it can carry request details or credentials) |
| `text_delta`, `text_end` | the provider's live text, as it streams | `trust: "provisional"`, `headerEventId`, `text` or `truncated`. Provisional means the reply is not settled yet: each piece of text is shown only after a signed `LIVE_TEXT_COMMITTED` row commits to it (see [Live text](#live-text)), and the committed `agent_message_chunk` below is the reply of record. |
| `update` | each row this run newly commits, authenticated, in commit order | `seq`, `eventId`, `eventHash`, and `update` in ACP's `session/update` shape: `agent_message_chunk`, `tool_call` (with `kind`, `title`, `locations` as absolute workspace paths), `tool_call_update`, `plan` (the signed current plan after each `todo` call) |
| `result` | last, after a final flush of the rows written while the turn settled | the recorded summary, `execution` phases, `goalRounds` when present, `exitCode` |
| `error` | last, instead of `result` | `message` (the last refusal line, a projection failure, or a fixed line for an unhandled exception whose text stays on stderr), `exitCode` |

Committed updates go through the same authentication ACP uses before an editor sees them (`src/acp/acpCommittedStream.ts`):
each new row's signature, hash chain and sequence envelope are checked, unsigned rows are refused, and one event is
bounded at 900,000 bytes with 8 MiB per turn. If any of that fails, the stream ends with `error`, the turn is
cancelled (cause `disposed`, by `stream-json:projection`) and the process exits 1. A quietly shorter stream would read
as a faithful one. Tool output in `tool_call_update` is the recorded text; a result that was spilled or pruned refuses
the projection rather than printing a placeholder.

The stream is not a verification verdict. `amc agent-loop verify <sessionId>` is.

### Live text

Live text (`text_delta` here, `--stream` on stderr, the reply chat shows while it streams, and the [live words of a
Studio task](NATIVE_STUDIO_TASKS.md#live-words-of-an-answer)) is released in flushes, and AMC writes a signed
record before each flush (HP-27). The record is an audit row, `LIVE_TEXT_COMMITTED`, that carries the byte count
and SHA-256 of the provider's text received so far for each text block. It does not carry the text a second time. A
flush happens at the first text, at the end of each text block and of the reply, and otherwise once 500 ms have
passed since the last flush. In a session with more than 1,000 rows the wait is half a millisecond for each row (1
second at 2,000 rows), because every reading of the session checks all its rows again. The time is checked only
when the next piece of text arrives. The text shown has control characters removed and any resolved credential
replaced with `<redacted>`. An ending that could still become the credential waits until the next text decides it.
Display stops at 1 MiB per request. The summary that automatic compaction asks for is not part of the answer, so it
is not shown and has none of these rows.

When the request settles, one `LIVE_TEXT_SETTLED` row compares the last commitment with the recorded reply:

- `complete` means the request completed and every committed block was recorded exactly as committed.
- `prefix` means the committed text is the start of the recorded block. This is what a cut-off or cancelled stream
  records; the cut-off reply itself stays in the signed record, labelled, as before.
- `mismatch` means the recorded block does not start with the committed text. AMC then also writes a
  `LIVE_TEXT_MISMATCH` audit row naming the request and the blocks that differ, and tells the person once that the
  signed record is the authoritative text: a line after the end line on `--stream`, `mismatch: true` with a `notice`
  on `text_end`, and a line in `amc session show`. Nothing is retried and the run does not stop.

Text that arrived after the last flush of a stream that was then cut has no commitment. It is not shown, and
`text_end` then says `truncated: true`. If AMC cannot write a commitment, it shows nothing more for that request. A
process that stops between the recorded outcome and the settlement row leaves commitments with no settlement.

`amc agent-loop verify` checks these rows where they exist. Each commitment must name an earlier request of its session
and come before that request settles, and a block's committed length never shrinks. Each request has at most one
settlement. The settlement must name that request's outcome and repeat the last commitment of each block. A `complete`
settlement must belong to a completed request whose recorded blocks hash to the committed digests. Sessions recorded
before this change, and runs without live text (no `--stream`, and the isolated sampling and evaluator sessions, which
have no live channel), have no such rows and verify as before. The rows are not model history, so the bytes AMC sends
to providers and the recorded reply are unchanged.

Example:

```sh
echo "Check the recording path." | amc agent-loop run --provider stub --output-format stream-json | jq -c '.type'
# "system" "turn_start" "step_start" ... "update" ... "turn_end" "result"
```

## Did the agent finish the job?

Read `completion.status` on the JSON summary or the final `result` event of the stream. Studio shows the same decision on the answer. A fresh workspace needs no setup for this field. If an older client omits it, treat completion as unknown.

| Value | How to use it |
| --- | --- |
| `checks-passed` | The built-in comparisons for `completion.turn` matched the file fingerprints set before the turn. This says nothing about whether the expected content is correct. |
| `not-verified` | An action did not settle, a check failed or changed, or the record was insufficient. Read the reason and inspect the action history before retrying. |
| `not-checkable` | No applicable check ran for this answer. For a workflow or a group of goal rounds, inspect the individual runs. |

The model's wording cannot turn any of these into a pass. Use `--validate` to select reviewed checks up front. A configured workspace can also run signed checks after an edit. A shell command still gets its own result under `validation`. A successful command can depend on files the agent could edit, so its completion reason is `editable-check`. The same limit applies to a mix of commands and file comparisons.

### Compare a file without a shell

Keep the check definition under operator control, outside the agent's write scope. This example expects the six bytes of `ready` followed by a newline in `workspace/receipt.txt`.

```json
{
  "schemaVersion": 1,
  "checks": [{
    "id": "receipt",
    "title": "Compare the approved receipt",
    "command": "amc:sha256 ed1a545bb85e55816bbf9566b028b2a0bc456b88f49f6f266c0401048824194b workspace/receipt.txt"
  }]
}
```

Select it with `--validation-config /path/to/checks.json --validation-config-sha256 DIGEST --validate receipt`. Replace `DIGEST` with the SHA-256 of the reviewed JSON file. The digest inside the file describes the expected output. Studio takes its configuration path from `AMC_NATIVE_VALIDATION_CONFIG` and pins the selected configuration.

AMC needs the signed `fs.read` permission for that path. Normal approvals and limits still apply. The built-in reader compares the entire regular file, including its line endings. It returns no file text and grants no read-before-edit credit. An unavailable local reader, a refusal, a mismatch or a timeout cannot qualify the result. The comparison records a point in time. Verify the receipt and recheck the artifact if it may have changed afterward.

Existing exit codes describe execution. Software that depends on a checked outcome should also require `completion.status === "checks-passed"` and verify the receipt against the expected monitor.

In Studio, a background task with these file checks also needs a [separate signed verdict](adr/030-separate-reply-checker.md#files-in-background-tasks) to show that the files matched. Keep the referenced files unchanged after the check or compare them again. A command you supply to a shell cannot earn this background verdict.

## Exit codes

Derived from the execution phases in `src/execution/executionContract.ts`, never restated beside them
(`src/cli/agentLoopOutputOptions.ts`):

| Code | Meaning |
|---|---|
| 0 | admission, model completion and side-effect completion all succeeded (a `complete` ending, every journaled action settled `completed`) |
| 1 | the run failed: the driver failed, an `error` ending, no readable ending was recorded for this run's turn, requested validation not passed, goal rounds `failed`, `refused`, `check-failed` or `check-unavailable`, a receipt chain failed integrity, or a refusal before dispatch (unknown flag value, missing prompt, a route it cannot compose) |
| 3 | the turn was `cancelled` (Ctrl-C, SIGTERM, `--cancel-after`) or `interrupted` (closed by crash repair); goal rounds `cancelled` or stopped for a `human` |
| 4 | a bounded ending: `max_steps`, `max_tokens`, an operator `--stop` limit, or goal rounds hitting `max-rounds` |
| 5 | `blocked`: a guard refused the turn, or goal rounds stopped `blocked` |
| 6 | the turn completed (or goal rounds reached `done`) but the session's journaled side effects did not all settle as completed (a refused, unknown or still-open receipt) |

The ending is this invocation's: a `--session` turn is judged by the ending it recorded, not by an earlier turn's.
The side-effect phase is the whole session's receipts (the same `execution` object the summary prints), so a
`--session` turn after a turn whose side effect was refused exits 6 even when it made no tool call; the `execution`
field says which receipt. Under `--goal-rounds` the stop reason decides (`src/cli/agentLoopOutputOptions.ts`
`GOAL_STOP_EXIT_CODES`; a stop reason this version does not know exits 1). A goal run records no model turn in the
root session, so its side effects are read from the receipts of the root session and of every session its rounds ran in: each round is a
delegated child session named by a signed `agent_delegation_started` row, and a round's own delegates are read too.
`done` exits 0 only when all of those receipts settled `completed` (else 6), an integrity failure in any of them exits
1 whatever the stop reason, and a delegation row that names no child reads as an integrity failure. The `json` summary
carries those receipts as `goalReceiptStates`; its `execution` object stays the root session's own phases.

The parent runs the run's checks: the `--validate` selection, or else the signed
`tools.afterEdits.checks` in `.amc/tools.yaml`. With neither, `--goal-rounds` is refused before any session row, unless
`--no-verify-on-stop` is given; then the run prints that no check decides it. The parent runs the checks in a turn it opens in the root session, through the
run's own tool seam, so the approval gate is asked about them as it is about a model's calls. When every check passed, the run stops `done`. When a check failed, the next round is given its
output as untrusted check data. The run stops `check-failed` when, three rounds running, the failing checks, their exit
codes, timed-out flags and the last 4096 bytes of each one's output are equal after ISO timestamps, durations (a number
followed by `ms`, `s`, `sec`, `secs`, `seconds`, `m` or `min`) and whitespace runs are normalised; a changed failure
count such as `120 failed` and `115 failed` is not equal. The run stops `check-unavailable` when a check
could not run, for example when its approval was denied. A check that exited non-zero in an earlier round leaves a
`completed` receipt, so a later round whose checks pass exits 0. Under an Action Policy that runs the shell as
`SIMULATE`, a check has no exit code and the run stops `check-unavailable`.

`--goal-hands-off <path>` (repeatable, with `--goal-rounds` only) names a workspace file the rounds must leave alone. The
path is a plain relative path: no globs, no `..`, not absolute. A symlink, a directory or a path under a symlinked
directory is refused at start. A difference stops the run `check-failed`, naming
the path. This detects a change; it does not prevent one.

`--goal-hands-off-taken <path=fingerprint>` (repeatable) is for a second run of the same goal. It says that you take this file as
it is now, although it had the given fingerprint at the start of the earlier goal. The record of the new run names both.

`2` is `amc agent-loop verify`'s integrity-only exit and is never produced by `run`. The `json` summary and the
`result` event carry the same `exitCode` and include `runLimit` when an operator limit stopped the run; the process exit code is authoritative (a cleanup failure after the result
line still exits 1, and a stream that ends with a terminal `error` always exits non-zero). A code once recorded is
never replaced by a later, lesser one: a failure (1) reported before the summary stands over the summary's 3 to 6, and
the first table code stands over a second. `agent-loop chat` reads 3 to 6 from its turn child as "completion not
established", not as a failed turn: 3 to 5 are named by the recorded ending, 6 by the code itself ("the session's side
effects did not all settle"). Chat sends the entered prompt to its turn child over stdin (`run -`), so the prompt is
never an argv word.

### Verify a recorded run

`amc agent-loop verify <session-id> --json` checks signed history and tries to rebuild the recorded model requests. Use the monitor fingerprint saved separately from the workspace, or an admitted key from your trust list.

AMC checks the signed review, used approval and finished deletion record for each affected input. JSON `erasedReferences` lists the input reference, the data subject request ID and the recorded erasure time. If repeated requests erased the same input, the report lists them all and marks the most recent removal. When the input is still absent, that completed removal accounts for the absence. The affected model request is marked `payload-erased` and stays out of the count of rebuilt requests.

| What AMC finds | JSON result and exit code |
|---|---|
| An input is absent after a signed erasure and the other checks pass | `verified-with-erasure`, `ok: false`, `integrityOk: true`, exit 3. `--accept-erasure` changes the exit code to 0 and returns the same report. |
| An erased input is present again, for example after a backup restore, and the other checks pass | `restored-after-erasure`, `restoredAfterErasure` details, `ok: false`, exit 3. AMC reports whether it rebuilt the request from the current bytes. The exit code stays 3 even with `--accept-erasure`. |
| The erasure or restoration affects a run that also has quarantined sessions and the other checks pass | `verified-with-quarantine`, with both findings in the report. The exit code stays 3 even with `--accept-erasure` and `--accept-quarantined`. |
| An erasure record names an input and the monitor key lacks an independent anchor | AMC lists `unanchoredErasureRecords`, warns that the signed record needs an independently saved monitor fingerprint or another trusted monitor key, then exits 1. |
| An unexplained absence, an interrupted or failed removal, or another failed check | Exit 1. |

The signed approval records supply the reviewer IDs and recorded authentication. The verifier checks those fields against the approval rules. A holder of the workspace signing keys can create a matching set of records. Confirming the reviewers against the user registry or establishing that two different people approved the request takes separate evidence.

Validation packages leave out a session with an erased input, an erased input that is present again, or an erasure record without a monitor pin, and give that reason. Monitoring leaves out a session whose request cannot be rebuilt because its input was erased. It names the erasure only for sessions it checks against the full ledger, such as forks after a rewind and compacted sessions; for other sessions it gives its general reason. Monitoring does not look up erasure records for an input that is present, so a restored input counts there as ordinary evidence. Ledger-only commands such as `amc verify` and `amc session verify` continue to check the signed records without trying to rebuild model requests. See [subject rights](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SUBJECT_RIGHTS.md#erasure).

## What this is not

- Not `--input-format stream-json`: a multi-turn stdio protocol already exists, `amc acp` ([ACP](ACP.md)).
- Not a structured-output contract: `agent-loop run` has no `--json-schema`. One question whose answer has to be an
  object with certain fields is `amc ask --shape <file>` ([Ask one question](ASK.md#an-object-for-a-program)).
- Not a bill. The result holds the usage that the AI company reported and an estimate of the cost, where AMC knows the
  price of the model. The company's own bill counts.
