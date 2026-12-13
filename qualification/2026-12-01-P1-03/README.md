# P1-03: durable intent at dispatch

Native MCP allowed an operator-reviewed `WRITE_LOW` tool to send a `tools/call` and report an uncertain outcome without a durable action receipt. The default native authorization classes excluded `WRITE_LOW`. The stdio regression sent exactly one request to a local fixture that withheld its reply; before the fix the workspace had no blocking execution. The mount now marks non-read grants as journal-required without changing the reviewed class or widening grants. The pipeline binds authority, refuses a missing journal and writes `started` before dispatch.

| Surface | Dispatch and journal boundary |
| --- | --- |
| Native CLI and ACP/public native SDK | Workspace toolsets come from `agentToolset`, which supplies `openActionJournal`. Reviewed MCP mounts register on that toolset, not a second dispatcher. Delegated child toolsets use the same constructor. |
| Code Mode | The transport does not run actions itself. Its subcalls re-enter the same pipeline with a parent token. |
| Background jobs | `job_start` is a journaled native `WRITE_HIGH` call; its actual shell job separately re-enters the same pipeline as `bash`. Terminal effect calls use their existing native action classes. Owned cancellation and cleanup retain their existing semantics. |
| Lighthouse finance | The opt-in factory composes a journal and dispatches payment only in its `FINANCIAL` body. The qualification calls this compiled factory in fresh producer processes using an owned local provider. |
| Standalone kernel seam | The embedding host supplies `ToolServiceConfig`; no shipped host wiring for a consequential call through this seam was found. The ordinary class defaults are unchanged. Deployments embedding the seam are not qualified here. |

The finance test refuses an approved call when the journal's `start` is unavailable; the provider records zero POSTs and zero commits. A later approved call makes one local payment; the producer is killed after the provider reply but before AMC can append `completed`. A fresh process verifies the signed `requested → authorized → started → outcome_unknown` chain. A separately approved, different payment in the same workspace and agent is refused as `blocked_by_unreconciled`, with no additional POST or commit. Existing fault-matrix tests cover lost provider acknowledgment, recorder failure and durable evidence-incomplete blocking.

This is local dispatch qualification, not provider reconciliation. P1-04 owns replay/idempotency and provider versus operator resolution; G24 remains open. No real payment, public service, production keys, installed-tarball qualification, hosted CI, or release action was used.
