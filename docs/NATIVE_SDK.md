# Native runtime client

For persisted signed evidence after restart, use the exported
[`loadSessionEventHistory`](SESSION_EVENT_HISTORY.md), not the resumed
conversation's projected `history` updates. It is available from both the package
root and `agent-maturity-compass/sdk/native` without starting a runtime child.

Use the Node SDK when your application owns a local AMC runtime process. It launches the CLI from the same installed package and uses ACP over standard input/output. It does not grant execution rights through a gateway lease.

```ts
import { AMCNativeClient } from "agent-maturity-compass/sdk/native";

const agent = await AMCNativeClient.start({
  workspace: process.cwd(),
  provider: "stub", // Explicit local recording demonstration.
});
try {
  const session = await agent.newSession();
  const turn = session.prompt("Check the recording path");
  for await (const event of turn) {
    // Committed response blocks, not unverified provider token deltas.
    console.log(event.update);
  }
  const first = await turn.result;
  console.log(first.stopReason, first.text, first.verification);

  const second = await session.prompt("Continue the same conversation").result;
  console.log(second.text);

  // Closes/reaps this agent, seals its sessions, then starts a fresh verifier.
  const receipt = await session.closeAndVerify();
  console.log(receipt.scope, receipt.report);
} finally {
  await agent.close();
}
```

For a real provider, select `provider: "openai"`, `"openai-responses"` or `"anthropic"`, supply an accessible `model`, and configure a credential reference. Secrets remain in the local credential environment or store; `credential` names a reference, not a value. No provider failure falls back to the stub.

For a custom Responses server, supply its origin as `baseUrl`, for example `"http://127.0.0.1:8080"`. AMC appends `/v1/responses`; omit `/v1` and `/responses` from the supplied value. Python uses the equivalent `base_url` option.

The process startup options include `tools: "workspace"`, `approveTools`, `approveRisk`, `mcpConfig`, `mcpConfigSha256`, `credentialsHome`, `credentialsFile`, `maxTokens`, `maxSteps` and `inputBytes` (the longest line to the agent, 262,144 to 12,582,912 bytes). These are explicit operator choices for the spawned runtime; a later session request cannot silently widen them. Workspace tools still require signed policy and exact recorder binding. MCP uses the same [reviewed native configuration](NATIVE_MCP.md); server connections are owned and disposed by the runtime. Installed TypeScript acceptance exercised actual workspace tools and separately qualified stdio/HTTP MCP through this ACP child, including authenticated approvals, cancellation and cold verification.

An explicit `expectedToolsDigest` also gates model-facing tool schemas at each
native step. Changed or unverifiable signed policy refuses the step before another
model request, rather than advertising newly granted tools or silently switching
to no-tools. Review the current scope and start a newly pinned session. This does
not replace execution-time digest, approval or budget checks, and it does not
undo a request or side effect already dispatched. This schema-admission correction
landed on 2026-09-10. Its source regressions (`tests/nativePinnedToolSchemas.test.ts`)
were executed from a source checkout of commit 8f57ce63 on 2026-10-03 (macOS arm64,
Node 25.5.0; receipt: `qualification/2026-10-06-P0-13/README.md`, S7 section). That is source
qualification only; installed-package qualification remains unexecuted.

`newSession()` establishes an accepted conversation. A turn starts `submitted`, becomes `receiving` if committed updates arrive, and produces a `completed` result or a failure. Submission is not an acknowledgement that a model request has started. ACP `end_turn` is not a task-success verdict: read metadata for lossy mappings. Every response remains `not-verified` until a separate cold verifier returns a consistent receipt. That verifier refuses an unpinned ledger (P0-09), so pin the monitor key before calling `closeAndVerify()`: set `AMC_EXPECTED_MONITOR_FINGERPRINT` (the fingerprint recorded when the workspace was created) in the client's environment, or keep a trust list in the AMC home. A receipt is then `externally-anchored`; an unpinned or mismatched key rejects with `AMCNativeRefusedError`, and this package does not return `workspace-key-consistency`. A receipt does not prove the answer correct. The public API and semver policy are in [TypeScript SDK](sdk/TYPESCRIPT_SDK.md).

A failed or rejected prompt does not publish its remaining output tail. Its
authenticated rows are consumed by that prompt's update cursor, so a later prompt
cannot receive them as a new answer. Blocks already delivered while the prompt
ran remain distinct from the failure result; cancellation retains its signed-tail
flush behavior. If committed-row authentication, payload projection or an output
bound fails, that loaded session refuses further prompts before execution. Close
the client and inspect its persisted evidence; a new prompt does not reset that
failure. This failure-boundary correction landed on 2026-09-10. Its source
regressions (`tests/acpFailedTurnUpdates.test.ts`) were executed under the same
boundary as above; installed-package qualification remains unexecuted.

`timeoutMs` (default 120 seconds) bounds the work of each turn, not a wait for a person. While the turn waits on a signed approval request, the runtime sends `_amc/session/person_wait` notices (negotiated as `personWaits: amc-person-wait-v1`), and the client stops the turn's clock until the wait ends; the approval's own expiry bounds that wait. The runtime repeats the notice every quarter of `timeoutMs` (at most 15 seconds); three missed notices, or a turn that uses up `timeoutMs` of work, stop the runtime with `AMCNativeUnresponsiveError` (`during` is `person-wait` or `work`). The client stops its clock only for a notice it can trust: the runtime must have advertised `personWaits` at initialize; a notice that is malformed, names another session, is more than 60 seconds past its approval's expiry, or names a different approval with no `wait: null` in between is not a heartbeat, and the work clock runs again at once (also when the approval's expiry passes). All waits of one turn together are capped at the longest approval lifetime the workspace's signed approval policy allows (raised by its `a4.maxTtlMinutes`, cut by an organisation floor's `approvalQuorum.maxTtlMinutes`) plus 60 seconds, and never more than 24 hours; past that the turn ends with `during: "person-wait-limit"`. An unsigned approval policy allows no wait. While a tool call runs beside a call that waits on a person, the runtime stops confirming the wait, so the work clock times the running call. Studio also checks each notice against the signed approval store: the request must be one of the task's own session's pending requests, with the expiry the notice claims. A steer has no timer of its own: it is answered when the turn reads it or ends.

Call `turn.cancel()` or pass an `AbortSignal` to `session.prompt()`. Cancellation is a request until the result confirms its outcome. Breaking out of the update iterator also requests cancellation. `close()` closes the pipe, waits for the child, and escalates termination if the process does not exit. Forced termination can leave incomplete evidence; the verifier must refuse it.

Call `await turn.steer("Use the staging configuration.")` while that turn is running. Use the turn returned by your own SDK client, which holds the native session writer through its private ACP connection. The runtime screens the text with its prompt-submit hooks and admits up to four submissions per turn, each up to 16 KiB in UTF-8.

For requests that reach the session writer, AMC records up to ten individual admission refusals by surface and reason class. It records the number of further refusals at close. Refusal evidence contains no submitted text. With `AMC_NO_SIGN=1`, the runtime refuses steering and reports that it cannot record a signed refusal.
When the runtime supports prompt identifiers for steering, the SDK sends the original prompt's request ID so a late message cannot land in a later turn.

The returned `status` is `consumed`, `not-consumed`, or `refused`. A consumed result includes the signed request event ID and the turn number. The other results include a reason. A turn that ends before the text reaches a request returns `not-consumed`. The text expires with that turn. Handle `AMCNativeRefusedError` if the runtime has not advertised the extension, and verify the signed session separately with `verifySession()`.

The client validates protocol identity, reply IDs, frame and output limits, stop reasons and verifier structure. It rejects loading or writer release when the installed runtime does not advertise support. `resumeSession()` never silently creates a different session.

The SDK canonicalizes the fixed workspace directory before starting its native child. Filesystem aliases for that same directory, including macOS temporary-directory aliases, share one workspace identity. A session request for a genuinely different directory is still refused.

For a resumable handoff, finish the prompt and call `await session.release()` before closing the first client. This explicitly releases the signed writer without sealing the session. A later client can call `await nextAgent.resumeSession(sessionId)`; its `history` contains the committed replay separately from new turn updates. Ordinary `close()` retains sealing behavior, so a sealed session cannot be resumed as if it were still open. Existing ownership, signature and recovery rules decide admission. Python exposes the same local-process lifecycle in the canonical `amc_sdk` package.

When a successful resume isolated unrelated sessions with incomplete records, the TypeScript handle's `orphanSessions` field reports their count and IDs. Use `amc session verify --orphans` to see why those sessions failed their checks.

Native continuation checks the recorded ledger prefix and the selected native session while other workspace services may still be running. It validates row hashes, signatures, payloads, receipts and any existing seals, then applies native identity and writer-ownership rules. Missing final seals on unrelated legacy sessions are incomplete evidence for continuation, not a complete archive verdict. The normal cold verifier still requires those final seals; stop and release the relevant writers before requesting a complete archive result.

The packaged TypeScript and Python lifecycle paths have separate local installed-consumer receipts. Python acceptance used a clean wheel with tools disabled; it does not imply Python tool/MCP coverage from the TypeScript result. These exercises cover macOS ARM64 with Node 22 and scripted local providers. Other platforms, real-provider quality and performance are separate qualification scopes.

## One question, one answer

`ask()` asks one question through [`amc ask`](ASK.md) of the same installation. It has the same rules and writes the same signed record.

```ts
import { ask } from "agent-maturity-compass";

const { answer, record } = await ask("Why did this fail?", { ai: "ollama/llama3.2", files: ["error.log"] });

const invoice = await ask("Take out the number and the total.", {
  ai: "ollama/llama3.2",
  files: ["invoice.txt"],
  shape: { type: "object", properties: { number: { type: "string" }, total: { type: "number" } }, required: ["number", "total"] },
});
console.log(invoice.value);
```

```python
from amc_sdk import ask

print(ask("Why did this fail?", ai="ollama/llama3.2", files=["error.log"]).answer)
```

| Option | What it does |
|---|---|
| `workspace` | The folder where AMC works and keeps the record. Usually the folder of your program |
| `ai` | Company and model |
| `shape` | A JSON schema that describes an object, or the name of a file with one. `value` holds the answer |
| `files`, `images` | Go along with the question |
| `tools` | `none` or `read`. A program cannot say yes, so the AI changes nothing |
| `stop` | Limits, for example `max-cost-usd:0.50`. When one ends the answer, `problem` says so |
| `from` (Python: `continue_from`) | Go on with this record, in a copy |
| `baseUrl`, `credential` (Python: `base_url`) | The address of your own AI server, and the name of a key. Never the key itself |
| `timeoutMs` (Python: `timeout`, in seconds) | After this time AMC is stopped at once. Usually ten minutes |

When there is no answer, `ask()` throws `AMCNativeRefusedError` (Python: `AmcRefusedError`) with one sentence that says why and what you can do.
The TypeScript kit does not hand on keys that stand in the environment of your program. Save them with `amc credentials set`, or pass
`inheritEnv: true`.

## When a step waits for a person

`watchApprovals()` starts a client like `AMCNativeClient.start` and calls your function once for each step that waits for a yes.

```ts
import { watchApprovals, denyApproval } from "agent-maturity-compass";

const agent = await watchApprovals({ workspace: process.cwd(), provider: "anthropic", model, tools: "workspace", approveTools: "WRITE_LOW" },
  question => showToAPerson(question)); // what it shows: see below

// Later, with what the person entered:
await agent.approve({ approvalRequestId, reason, username, roles: ["APPROVER"] });
await denyApproval(agent, { approvalRequestId, reason, username, roles: ["APPROVER"] });
```

```python
from amc_sdk import watch_approvals

with watch_approvals(show_to_a_person, provider="anthropic", model=model, tools="workspace", approve_tools="WRITE_LOW", timeout=900) as agent:
    agent.new_session().prompt("Tidy up the notes")  # agent.approve(...) or agent.deny(...) from another thread
```

Your program shows the question. A person answers it. What your function returns counts for nothing, and no option says yes by itself:
a yes and a no each need the name of the person, a role and a reason, and AMC signs them under that name. `question.step` names the kind of
the step and its risk, not the tool or its files. So let your program say where the person sees those before a yes: on the page Approvals, or
with `amc approvals show <id> --agent <agent>`. `question.step` is empty when AMC
could not read its list of open questions; the question waits all the same. In Python the function runs in a thread of its own, and `timeout`
also counts the time that a person needs.

A question waits only when a passphrase opened the folder. A folder that AMC set up by itself opens without one, and there AMC refuses the step
at once and your function is not called. So start your program with `AMC_VAULT_PASSPHRASE_FILE`, the full path of a private file with the passphrase.
