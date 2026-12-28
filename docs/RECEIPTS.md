# RECEIPTS

AMC receipts are compact signed records minted by trusted monitor/gateway processes.

## Format (AMC Receipt v1)

```
<base64url(canonical_json_payload)>.<base64url(ed25519_signature)>
```

Payload fields:
- `v`
- `kind` (`llm_request|llm_response|tool_action|tool_result|guard_check|work_accepted`; `action_state` is always v2)
- `receipt_id`
- `ts`
- `agentId`
- `providerId`
- `model`
- `event_hash`
- `body_sha256`
- `session_id`

## How Receipts Are Used

1. Gateway writes signed ledger evidence (`llm_request` / `llm_response`).
2. Gateway mints receipts bound to the event hash.
3. Gateway injects headers:
   - `x-amc-request-id`
   - `x-amc-receipt`
   - `x-amc-monitor-pub-fpr`
4. Runtime traces include receipt values.
5. `amc run` correlates traces with receipts and ledger rows deterministically.

AMC checks every receipt payload against its contract (`legacy-receipt` for v1, `receipt` for v2;
`spec/schemas/v1/`) before it checks the signature. A v1 payload may carry signed members the contract does not
name; they are accepted and left out of the payload AMC returns.

## Action-state receipts (v2)

A consequential action is a tool call in an authorized class: by default every class except `READ_ONLY` and
`WRITE_LOW` (P1-02). Each one gets an append-only chain of receipts in the evidence ledger (P1-03), one per state.

| State | Meaning |
|---|---|
| `requested` | The call entered the tool pipeline. Nothing has run. |
| `authorized` | The authorization record bound. Its digest is on every later receipt. |
| `denied` | Refused before dispatch: blocked, approval, guard, binding or recheck. `reason` names the code. |
| `cancelled` | Stopped before dispatch. A call is never `cancelled` once `started`. |
| `started` | The intent (`amc.action-intent/v1`, digests only) was committed durably. Only then does the body run. |
| `completed` | The body returned. `effect` is `applied`, `not_applied`, or null when the adapter did not declare. |
| `outcome_unknown` | The body was dispatched and AMC cannot say whether the effect happened. |

Allowed transitions: `requested` to `authorized`, `denied` or `cancelled`; `authorized` to `started`, `denied` or
`cancelled`; `started` to `completed` or `outcome_unknown`; `outcome_unknown` to `completed` only through
reconciliation (P1-04, below). A receipt may repeat its predecessor's state only to mark the evidence incomplete, for
example when the recorder failed after the effect, or, through reconciliation only, to mark a `completed` execution's
evidence complete again.

**What outcome unknown means.** The effect may or may not have happened: the body threw without proving it had no
effect, it declared `effect: "unknown"`, a `FINANCIAL`, `DATA_EXPORT` or `IDENTITY` body declared no effect, or the
process died after `started`. A command that somebody stops is `completed` when its fence held and every process of it
is gone, and a command that the fence never started is `not_applied`. So is opening a page or a web search that failed,
because asking changes nothing. AMC records an unknown end honestly and never
replays the call. An `outcome_unknown` execution, one
whose evidence is incomplete, or a `started` one whose process died or whose heartbeat is older than 60 s, blocks the
same agent's later consequential calls (`blocked_by_unreconciled`) until it is reconciled or an operator resolves it
(below); the denial names the execution and the command. The block is read when the
call enters, again after any approval wait, and once more inside the transaction that writes `started`, so neither a
long approval wait nor another process can start a call past it. A body that shows no effect happened throws `DefiniteFailureError` and gets `completed` /
`not_applied`. AMC never promises exactly-once delivery: a local ledger cannot make an external effect happen once,
so it records what it knows and refuses to guess.

**Where they live.** Each receipt is a canonical `amc.action-receipt/v1` record in `action_transitions`, hash-linked
to its predecessor (`prevReceiptDigest`), and the payload of a signed `ACTION_STATE` audit row written in the same
SQLite transaction. That row carries a `v: 2` receipt of kind `action_state` whose `body_sha256` is the receipt's
digest, so the chain head is bound to a signed record. Receipts hold digests, never arguments or outputs.
`action_executions` indexes each chain's head. Each row has its own ledger session, sealed in the same transaction.
The journal refuses to open unless SQLite commits with `synchronous=FULL` or `EXTRA`, and under `AMC_NO_SIGN=1`; a
journaled call is then denied `journal_unavailable` and nothing runs.

**Recovery.** When the journal opens, and when a native session is recovered, a `started` execution whose owner
process died on this host, or whose heartbeat is older than 60 s on another host, becomes `outcome_unknown`
(`process_died`); a `requested` or `authorized` one whose owner died becomes `cancelled`. Recovery never dispatches.
A synthetic `TOOL_OUTCOME_UNKNOWN` result names the call's `executionId`.

**Verification.** A chain verifies when its `seq` values are consecutive, every link and transition is allowed, it
names one workspace and one agent, the index row names its head, and each receipt's evidence row and `v: 2` receipt
verify against the workspace's monitor keys and bind the same bytes and state. A deleted, duplicated, reordered or
cross-workspace receipt fails. These are the workspace's own keys: a local audit trail, not a portable verdict.

**Action evidence.** `actionEvidenceCoverage(workspace, sessionId)` counts a session's consequential calls as linked
(exactly one execution, its chain verified, `completed`, evidence complete), operator-resolved (settled by an operator's
self-reported statement, never counted as linked), unknown (including a call with more than
one execution, also counted as `duplicateExecutions`), unlinked, or integrity failures, which dominate every other
outcome for their call. It verifies the ledger first and counts only rows it re-verified in the same read; a ledger
that fails verification is not evaluated, with the integrity errors. A session with no consequential call is not
evaluated.

### Idempotency keys

Before a consequential call is dispatched, AMC mints its idempotency key (`amc1_` and 26 Crockford base32 characters,
128 random bits) into the authorization record; nothing takes it from a caller. The same key is on the journal row, the
intent and every receipt of the execution, and the tool's signed `effects.idempotency` carries it to the system of
record ([TOOLHUB](TOOLHUB.md#protected-facts-and-effects)). The unique index refuses a key used twice in a workspace. A
new call with the same tool and arguments as an execution that is `outcome_unknown`, from any agent in the workspace, is
denied `possible_duplicate_of:<executionId>`. AMC never retries or replays a dispatched call, and a revocation after
`started` cannot recall an effect already in flight; the recheck stops every later dispatch.

### Reconciliation and operator resolution

`reconcile(executionId, { workspace, adapters })` settles an `outcome_unknown` execution, or a `completed` one whose
evidence is incomplete, by asking the system of record what happened under the execution's key, through the adapter
the tool's signed `effects.reconcile` names. It never calls the tool body and never dispatches; a lookup is read-only.

| The system of record says | Result |
|---|---|
| `applied`, with the bound amount, recipient, destination and resource | `completed` / `applied` with its `externalRef`, evidence complete |
| `applied`, with other facts | `completed` / `applied`, evidence still incomplete; a signed incident is recorded and the agent stays blocked |
| `not_applied` | `completed` / `not_applied` |
| `unknown`, an adapter error, a 30 s timeout, or `not_applied` after the adapter's key retention window | nothing changes; this process asks again after 1 minute, doubling to 1 hour |

An adapter's answer is labelled observed: AMC asked the system of record. The system of record's own `observedAt` is
recorded as its claim; the receipt's `at` is AMC's clock.

A tool with no adapter stays `outcome_unknown` until an operator resolves it under dual control:

1. `amc action resolve <executionId> --effect applied|not_applied --session-token-file <file> --note <text> [--external-ref <ref>]`
   files an approval request (tool `amc.action.resolve`, the execution's action class and that class's quorum) bound to
   the exact receipt being settled and to everything the operator stated. The operator is the signed-in user of the
   session token file written by `amc approvals login`; the command refuses to run without one. `--operator` is optional
   and, when given, must name that user (id or username); any other name is refused and nothing is filed.
2. Someone approves it: `amc approvals approve <approvalRequestId> --agent <agentId> --mode execute ...`. The command
   before prints this line. Where the class's rule requires distinct users, it has to be somebody else, and the engine
   refuses the operator's own approval. For a command or a web page of a chat, one yes is enough while the owner's signed
   rule "My own yes is enough" counts, and it may be the operator's.
3. The same `amc action resolve` command with the same session token file and `--approval <approvalRequestId>` records
   the resolution and consumes the approval.

The resolution is a `completed` receipt with `resolution: "operator"`, written in the verified chain at AMC's clock, on
a `SELF_REPORTED` evidence row whose meta names the operator, the approvers, the approval and the note (claim kind
`self_reported`): AMC did not observe the effect. It cannot contradict an effect the tool body declared, a chain that
moved after the approval was filed refuses it, and agent mode refuses it, as it refuses `reconcile`. The TypeScript API
is `requestManualResolution` and `resolveManually`.

Every reconciliation receipt carries `resolution` (`adapter` or `operator`), and its `v: 2` receipt carries
`reconciliation`, whose `fromReceiptId` names the receipt it settled. Only a reconciliation leaves `outcome_unknown`. A
chain that fails verification cannot be resolved; it stays an integrity failure. A block held only in a process's
memory, because that process could not write the receipt, clears when the process exits and recovery settles the row.
AMC never promises exactly-once delivery: keys let a system of record refuse a duplicate, and reconciliation records what
that system says.

## Verification

Receipt verification requires monitor public key(s):
- signature valid,
- `event_hash` exists,
- `body_sha256` matches ledger payload hash,
- agent attribution matches expected route/header attribution.

## Anti-Cheat Impact

When correlation is weak or invalid:
- AMC emits `TRACE_RECEIPT_INVALID`, `TRACE_EVENT_HASH_NOT_FOUND`, `TRACE_BODY_HASH_MISMATCH`, `TRACE_AGENT_MISMATCH`, `TRACE_CORRELATION_LOW`.
- IntegrityIndex is penalized.
- No level changes: the findings show in the integrity index only.

## ToolHub consequential executions (P1-54)

Studio ToolHub uses the same action journal and reconciliation APIs for every consequential `EXECUTE` above `WRITE_LOW`, and for every `EXECUTE` an approval authorizes. Its deterministic execution ID binds one dispatch attempt to one workspace and intent. `requested` and `authorized` precede authority recheck/consumption and `started`; the effect runs only after start commits. Same-intent races are refused by the journal, whose existing atomic start guards also check unresolved executions and duplicate argument digests. This is at-most-once dispatch per intent, not exactly-once delivery to an external system.

`ToolExecutionResponse.action` carries the recorded state and evidence completeness. An ambiguous executor exception is `outcome_unknown`, returned as an admitted call with `result.outcomeUnknown: true`; an undeclared financial, export or identity effect remains unknown. A result that cannot be recorded, a failed heartbeat, or a post-effect journal failure is evidence incomplete and blocks further consequential calls. Existing reconciliation/operator resolution and startup recovery apply. A process-only block may require process exit as described above.

Read-only, low-impact and simulated calls keep their existing path. Journal unavailability refuses consequential effects; a denial with `evidenceComplete: false` must not be counted as a persisted receipt. Header keys are delivered only by the existing HTTP executor. Unsupported argument carriers are explicitly refused before consumption/start; no transport is invented. Ticket-only authorization records retain the shared helper's local OS principal attribution because the current contract has no ticket authority member.

**Qualification pending:** P1-54 source was implemented under the coding-only order. No tests, evaluations, builds, typechecks, lint, CI or effect/recovery checks were run, and no acceptance receipt is claimed.
