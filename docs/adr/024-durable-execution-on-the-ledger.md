# 024. Recovery before detached execution

Local decision record, 13 December 2026. The authenticated timeline is implemented. Automatic detached execution is pending qualification.

## Trace of an interrupted call

1. A committed `tool/call` may have no matching `tool/result`. A file tool can have recorded a change before that result. The absence of a result cannot distinguish a crash before dispatch from a crash after the effect.
2. [Session resume](../../src/session/sessionResume.ts) checks the recorded identity, history and writer claim. [Recovery](../../src/session/sessionRecovery.ts) closes an interrupted turn with a synthetic unknown result. An execution ID is available only if the journal can link the call to an execution.
3. [Action recovery](../../src/actions/actionRecovery.ts) examines stale executions without dispatch. [Resume rules](../../src/session/resumeRules.ts) can ask an adapter about a journaled outcome. If the journal contains no entry, they write a signed `tool/reconciled` row with result `not-found`. This says nothing about whether an external write occurred.
4. A read may repeat. A recorded workspace write whose current file still matches the before hash requires the same idempotency key for any repeat. A changed or unreadable file, or an MCP call, requires reconciliation first. [Turn preparation](../../src/kernel/agentLoopRunner.ts) records the findings before the next model request. Recovery dispatches no call.
5. A later reconciliation can return an empty list because the earlier pass already wrote `not-found`. A supervisor that looks only at that list could lose sight of the effect. [Crash tests](../../tests/resumeReconciliation.test.ts) kill an isolated writer, change the file, resume and reconcile twice. The timeline still reports one call and an effect to check.

## Inspect a run

An authenticated operator can read `GET /api/v1/native-tasks/{taskId}/timeline?agentId=default` under the same owner and agent checks as polling. The server selects the session from the descriptor. It checks the ordered history before returning up to 256 recent milestones with time, event hash and zero-based row position. The total counts all committed rows. A moving, invalid or unavailable history must be checked again before relying on it.

`check-effects` means there are pending or uncertain calls, including a missing journal entry for a write. Review the original evidence and check the system of record before retrying. `none-flagged` gives no authorization to replay work. `not-started` means there is no session yet. The timeline cannot approve, execute or retry a task.

## Conditions for the proposed queue

The ledger would index signed transitions in one `task_queue` table. Session rows retain the writer fence. A supervisor must authenticate each task, check the lease, authority, budget and kill switch again on takeover, retain approval waits, and record teardown in every terminal path. Unknown effects need reconciliation before a dependent action. A missing or edited index must be rebuilt from authenticated transitions before any dispatch.

Before enabling automatic restart, qualify the provider and CI prerequisites, then demonstrate process death, lease expiry with a competing worker, approval expiry, cancellation, no duplicate dispatch and signed cleanup on an isolated database. This change leaves schema 17 and explicit resume in place.
