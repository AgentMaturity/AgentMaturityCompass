# 024. Recovery before detached execution

Local decision record, 14 December 2026. The authenticated timeline and a detached execution preview are implemented. The preview is off by default pending qualification.

## Trace of an interrupted call

1. A committed `tool/call` may have no matching `tool/result`. A file tool can have recorded a change before that result. The absence of a result cannot distinguish a crash before dispatch from a crash after the effect.
2. Session resume (`src/session/sessionResume.ts`) checks the recorded identity, history and writer claim. Recovery (`src/session/sessionRecovery.ts`) closes an interrupted turn with a synthetic unknown result. An execution ID is available only if the journal can link the call to an execution.
3. Action recovery (`src/actions/actionRecovery.ts`) examines stale executions without dispatch. Resume rules (`src/session/resumeRules.ts`) can ask an adapter about a journaled outcome. If the journal contains no entry, they write a signed `tool/reconciled` row with result `not-found`. This says nothing about whether an external write occurred.
4. A read may repeat. A recorded workspace write whose current file still matches the before hash requires the same idempotency key for any repeat. A changed or unreadable file, or an MCP call, requires reconciliation first. Turn preparation (`src/kernel/agentLoopRunner.ts`) records the findings before the next model request. Recovery dispatches no call.
5. A later reconciliation can return an empty list because the earlier pass already wrote `not-found`. A supervisor that looks only at that list could lose sight of the effect. Crash tests (`tests/resumeReconciliation.test.ts`) kill an isolated writer, change the file, resume and reconcile twice. The timeline still reports one call and an effect to check.

## Inspect a run

An authenticated operator can read `GET /api/v1/native-tasks/{taskId}/timeline?agentId=default` under the same owner and agent checks as polling. The server selects the session from the descriptor. It checks the ordered history before returning up to 256 recent milestones with time, event hash and zero-based row position. The total counts all committed rows. A moving, invalid or unavailable history must be checked again before relying on it.

`check-effects` means there are pending or uncertain calls, including a missing journal entry for a write. Review the original evidence and check the system of record before retrying. `none-flagged` gives no authorization to replay work. `not-started` means there is no session yet. The timeline cannot approve, execute or retry a task.

## How the preview handles an interruption

The supervisor (`src/studio/nativeTaskSupervisor.ts`) runs inside Studio. A new request needs a local owner, signed workspace settings, a confined worker and a SQLite workspace. The operator enables it with `AMC_DETACHED_TASKS=1`. Use a fresh test workspace. Opening an existing SQLite ledger for writing advances its schema to 18. Older readers can refuse a newer schema.

The request is signed into the evidence ledger. A matching signed owner descriptor proves which task was admitted. The queue store (`src/studio/taskQueueStore.ts`) verifies each sealed audit session, transition, hash link, writer signature and payload. Claiming work checks the current signed head in the same write transaction. A missing or edited `task_queue` index can be reconstructed on startup. The index cannot approve, start, repeat or complete work on its own. A missing or inconsistent signed record requires investigation. Local storage cannot prove the absence of rollback of the entire workspace. Keep an independent checkpoint and a tested backup.

The ACP child holds the session writer lease. The queue claim only serializes dispatch. Studio waits for the lease to expire before taking over a dead local writer. An active process or unknown remote owner blocks automatic takeover. A replacement must pass the native resume checks. Each attempt rechecks permissions, the signed tool policy and stop controls. Every detached call admitted by the native pipeline goes through the action journal, including reads, small writes and reviewer denials. Malformed arguments and undispatched siblings can end earlier with a session result only. The worker runs one tool at a time. It stops on denial, expiry, error or uncertainty before another model request. Studio applies both the tool’s own signed approval policy and the workspace’s WRITE_HIGH rule. It requires at least one reviewer, the higher quorum, the shorter approval window, the intersection of reviewer roles and all applicable assurance requirements. Every terminal queue record reports whether the session was sealed, the writer was released, no session started, or cleanup could not be confirmed.

If Studio closes while starting an owner’s text-only task, it can record `START_DEFERRED` before dispatch. This requires the first claim, a released writer, a confirmed stop and signed history containing only setup. On restart a second claim may send the original text once in that same session after fresh access checks. A recorded turn, provider request, uncertain effect, cancellation or changed session prevents this continuation. It excludes tools, validation, scheduled work and drafts. Two worker claims in this case still mean one request. This path does not retry an interrupted model call.

A new session may start only before the initial prompt is dispatched. After interruption of an admitted turn, a replacement can ask the same model for a one-step summary. Recovery has no tool set and runs no validation command. Unknown or unresolved effects hold the task for inspection. Stopping work leaves earlier changes in place. An answer without selected checks is marked `NOT_CHECKABLE`. A `VERIFIED` outcome requires a signed verdict from the [separate checker](030-separate-reply-checker.md#files-in-background-tasks). Each selected file must have matched its reviewed digest on the first attempt with anchored evidence. The checks have only their stated scope. People still need to judge factual correctness and suitability.

## How a signed approval is checked

Collecting the required votes alone cannot grant permission. If the request names assurance packs, the execution check requires a valid, sealed diagnostic anchored in this agent's ledger. Its window length determines how far back to look from the time of execution. The diagnostic must still be inside that interval. Each required pack needs a measured, observed result backed by a verified session. The latest result must meet both the minimum score and the limit on successful violations. An invalid, ambiguous or unverifiable report blocks the check. Re-run assurance and the diagnostic before requesting a fresh decision.

Detached prompts use the verified agent context literally. They cannot load workspace instructions or expand slash commands. On restart Studio can restore a missing workflow descriptor only from the same signed, never-claimed admission and matching occurrence. An edited or lost descriptor after dispatch requires investigation.

## Local checks

After building, use `pnpm exec vitest run tests/nativeQueueStore.test.ts tests/nativeDetachedHttp.test.ts tests/nativeDetachedControl.test.ts`. The process-death check requires an unused loopback port 9931. Run `AMC_QUALIFY_DETACHED=1 pnpm exec vitest run tests/nativeDetachedCrash.test.ts`. The test verifies that the process it stops is its own child. It uses an isolated file write, a scripted provider and two automated reviewers. Its result covers local recovery. Keep automated retry of tools disabled, including after an apparently safe read.
