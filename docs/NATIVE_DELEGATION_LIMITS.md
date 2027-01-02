# Native delegation limits

AMC can bound a child delegation before authorizing it and keep that bound across
continuations. The operator chooses the conditions; the model cannot set or widen
them in a `delegate` tool call. These controls use AMC's own delegation and
cancellation path and require no DSH or Pi runtime.

Implementation is tracked in AMC-1545. Combined source, installed-runtime and
security-mutation qualification is pending. This guide defines the implemented
contract, not a completed acceptance receipt.

## Set a bound

After configuring the normal native workspace, provider and signed `delegate`
tool grant, add these options to a native `agent-loop run` or `agent-loop chat`
command:

```sh
--delegate --tools workspace \
  --delegate-stop max-turns:3 \
  --delegate-stop timeout-ms:60000
```

These are example operator limits, not observed timings or task results. A native
task still needs its usual provider/model and credential reference. See
[Your first native AMC workflow](NATIVE_AGENT_WORKFLOW.md).

| Condition | Runtime meaning |
| --- | --- |
| `max-turns:N` | At most N child executor invocations within one delegation, counting its initial goal and accepted continuations. It does not count individual model requests or tools, and does not combine separately authorized children into one quota. |
| `timeout-ms:N` | One elapsed-time deadline for the delegation, including initial execution, follow-ups and idle time while a child remains continuable. Follow-ups do not reset it. |

Values must be positive canonical decimal safe integers. Timeouts cannot exceed
2,147,483,647 milliseconds, the supported timer limit. Unknown names, prose such
as “stop when finished”, duplicates, fractional/exponent values and malformed
conditions are refused before a child is authorized or announced. The refusal
names the supported form. Natural-language completion criteria belong in the
goal; AMC does not turn a model's completion claim into a mechanical stop rule.

Omitting all stop conditions adds no extra delegation limit. It does not disable
the existing per-turn step limits, depth checks, signed budgets, approvals or
tool scopes. A model-facing `delegate` call is one-shot unless it asks
`keepOpen` (see [Continuing a delegate](#continuing-a-delegate)); the turn
ceiling counts every continuation of a kept-open delegate, as it does for
continuable children used through the native delegation API.

## Signed presets and continuation

A reviewed preset in `.amc/agents.yaml` may declare:

```yaml
delegate:
  enabled: true
  stopConditions:
    - max-turns:3
    - timeout-ms:60000
```

This is a configuration fragment, not a complete signed file. Preserve the
existing preset structure and use the normal reviewed signing process. Explicit
`--delegate-stop` arguments replace preset defaults. `--no-delegate-stop` is an
explicit operator reset of these additional conditions; the existing governance
controls still apply. Combining positive and reset flags is refused rather than
choosing silently by argument order. Stop flags require enabled delegation.

Native chat captures the resolved conditions in the commands it uses for later
turns and resume. It refuses an altered or unverifiable selected preset instead
of silently adopting a different declaration. Operator declarations are copied
before asynchronous composition; mutating an earlier array cannot widen a
capability already granted.

Each nested delegation receives the narrower inherited and configured condition
of each kind. Its own deadline is also enclosed by its parent's cancellation
signal, so starting a descendant cannot restart the parent's remaining lifetime.
The legacy foreign-process `delegate.timeoutMs` setting remains a separate
process-runner timeout; it is not silently reinterpreted as these native limits.

## Agent definitions

A `.amc/agents/<name>.md` file (in the workspace and each repository ancestor,
and `<credentials home>/agents/<name>.md` when `--credentials-home` is given)
defines a role a delegate can run under. The model names it with
`delegate({agent: "<name>", …})` or an `agent:` field on a workflow node; the
operator's file decides what the role does. A definition **only narrows**:

```markdown
---
name: reviewer
description: reviews a diff and reports defects
tools: fs.read, grep, glob
scope: READ_ONLY
timeoutMs: 120000
maxSteps: 6
model: inherit
permissionMode: untrusted
skills: review-checklist
fork: fresh
---
Read the change, list defects with file and line, and never edit anything.
```

| Field | Effect |
| --- | --- |
| `name` | Must equal the file name; lowercase letters, digits and dashes. |
| `description` | At most 512 characters; quoted in the `delegate` tool description as data. |
| `tools` | Allowlist intersected with the child's registry (fail closed: a tool mounted later stays hidden). A child under any definition is composed without the delegation capability, so `delegate` and `workflow` do not exist for it whether or not `tools` is given: a defined role is a leaf, and a list naming them is refused. |
| `scope` | Action classes, intersected with `--delegate-scope`; an empty intersection refuses the delegation. |
| `timeoutMs` | The child's lifetime, or the operator's `timeout-ms` when that is shorter. |
| `maxSteps` | Model steps per child turn, or the run's `--max-steps` when that is lower. |
| `model` | `inherit`, or a model name. A child always runs on its parent's model, provider and route, so a named model is a check: the delegation is refused when the run uses a different model. |
| `permissionMode` | An approval mode (`plan`, `default`, `accept-edits`, `untrusted`, `refuse`) for the child, equal to or stricter than the run's, added on top of the run's own questions. `plan` is always accepted (nothing outside reading runs). Any other mode is refused when it would ask about fewer kinds of call than the run does, when the run is in `plan` mode, when the run asks nobody (no approval gate), or when the run's approvals name particular tools (`--approve-tools`). The names other harnesses use for a bypass or automatic mode are refused. |
| `skills` | Skill names. The child's `skill.load` offers and loads only these; folder trust and AMC's skill scan still apply, so a name can only take skills away. |
| `fork` | Only `fresh`: a child starts from the parent's system prompt and its goal. It cannot inherit the parent's conversation, because a delegation runs inside the parent's unfinished turn and AMC copies only finished turns. |

**Scope.** A definition comes from your home (`<credentials home>/agents`, read only
with `--credentials-home`) or from the project (`.amc/agents`, read only from a folder
this machine trusts). When both define the same name, the project file wins, as it
always has; `--list-agents` and the start of a `--delegate` run say which home file it
replaced, and the child's `delegation/hook-control` row records `origin` and `shadows`.
`SubagentStart` and `SubagentStop` hooks receive the definition's name, scope and digest
([NATIVE_HOOKS.md](NATIVE_HOOKS.md)).

Any other field, a body over 16 KiB, a symlinked file or a malformed frontmatter
withholds the definition and reports why; `agent-loop run --list-agents [name]
[--json]` shows every definition, its narrowing, its sha256 and the problems.
A `--delegate --tools workspace` run prints the names it offers and their
catalog digest. Definitions are loaded only where the in-process workspace grant
carries them: not under `--delegate-provider` (a foreign child cannot be bound
to one, so `agent` is refused before any packet is minted), not under
`--goal-rounds` (round children get no definitions, and a `delegate({agent})`
from one is refused as naming nothing), and not without workspace tools.

The body is workspace text, so it is never put in a system prompt. It is framed
like a skill (name, source path, sha256, "not the operator's instructions") and
placed in front of the child's goal, which enters the child through its inbox.
The signed handoff packet carries that goal and the constraints
`agentDefinition=<name>` and `agentDefinitionSha256=<hex>`; the child's own
session records the binding in its `delegation/hook-control` row; and a workflow
resume is fenced on the definitions' digest. Foreign (`--delegate-provider`)
children refuse a definition, because nothing in another process enforces it.
No signed admission list exists yet: an unsigned definition can take capability
away from a child and cannot add any.

## Continuing a delegate

`delegate({runAs, goal, keepOpen: true})` keeps an in-process delegate after
its answer, so the caller can send it more work instead of explaining the task
again to a fresh one:

```text
delegate({runAs: "reviewer", goal: "Review src/a.ts and list defects.", keepOpen: true})
delegate_continue({runAs: "reviewer", text: "Now check the tests for the same defects."})
delegate_continue({runAs: "reviewer", release: true})
```

`delegate_continue` returns the delegate's own words, which come from its own
session; it keeps its earlier turns there and still sees none of the caller's
conversation. `delegate`, `delegate_continue` and `workflow` (each node's
answer in `outputs`) hand a delegate's reply to the caller's model inside AMC's
fence, with a new random id on each call. AMC markers in the reply are
rewritten, and a note outside the fence names the kinds of line that read like
instructions to a model: fenced and scanned as ACP delegate replies are. ACP
replies are also redacted for secrets; these are not. A delegate may have read
injected text in files or on the web, so its reply is data, not instructions.
Inside a workflow, nodes still pass each other, and a verify node reads, the
raw text. Both tools are granted twice, like `delegate` and `workflow`: the
run composes them, and the signed allowlist must list `delegate_continue`
(action class `READ_ONLY`, the same as `delegate`) before the model sees it.
Under an activated compiled plan, recompile and reactivate after adding it, as
for any tool (docs/catalog/COMPILER.md). Until both hold, `keepOpen` is refused
before any packet is signed.

- **Who can be kept open.** Only an in-process delegate. A
  `--delegate-provider` run offers neither `keepOpen` nor `delegate_continue`,
  because a foreign child answers once and exits. A child under an agent
  definition can be kept open; it is still a leaf.
- **Names.** A delegate is addressed by the `runAs` its caller chose, one open
  delegate per name per caller. A second `keepOpen` under a name that is open is
  refused; a delegate that settled on its own frees its name.
- **Bounds.** Each continuation is one more executor turn: `max-turns:N` counts
  it, and when the ceiling is reached the delegate reports and is released.
  `timeout-ms:N` covers the whole lifetime, idle time included. A kept-open
  delegate holds its `--max-active-children` slot until it is released, so
  while it is open a `delegate` call or `workflow` node over the cap is
  refused at admission rather than queued.
- **Lifetime.** A kept-open delegate lives no longer than its caller's toolset:
  at the end of the run (an `agent-loop run`, or one native chat message), and
  when a delegated caller is released, every delegate it kept open is released
  before the caller's session is sealed. The caller can release one earlier with
  `release: true`. Cancelling the caller's turn during a continuation stops the
  delegate.
- **Evidence.** `agent_delegation_started` is written when the delegate starts;
  `agent_delegation_completed` is deferred until it is released, naming why
  (`the caller released the delegate`, `the caller's run ended; the open
  delegate was released`, a cancellation, or the `max-turns` ceiling). Each
  continuation is recorded in the delegate's own signed session.

## Parallel delegation

`delegate` and `delegate_continue` are `READ_ONLY` tools, so several calls in
one model step run concurrently, up to the loop's `maxParallelToolCalls` (10 by
default); `tests/delegateParallelDispatch.test.ts` checks that two children are live
at once. `--max-active-children` (default 8) bounds every active, reserved or
kept-open child under one root session, across `delegate`, `workflow` and their
descendants. A call over the cap is refused at admission with
`maxActiveChildren=N reached`; it is not queued. A `workflow` plan queues its
own parallel nodes within the same cap instead (`docs/NATIVE_WORKFLOWS.md`).

Tools classed `NETWORK_EXTERNAL` or `DATA_EXPORT` may change state outside the
machine, so a call to one runs alone in its step unless the tool's author
declared it safe to overlap. `acp_delegate` (`DATA_EXPORT`) therefore waits
for the other calls in its step, and they wait for it; `web_fetch` and
`web_search` are declared read-only and still run in parallel. An MCP tool gets its class from the operator's grant and has no way
to declare this, so one granted either class also runs alone. Write-class tools
always run alone.

## What a stop shows

The signed handoff records the exact supported conditions. The native spawn
boundary enforces them; a packet created or verified independently is only a
signed declaration. Historical packets containing free text do not retroactively
become enforced execution evidence.

At the turn ceiling, the runtime admits no further child invocation and releases
the continuation. A timeout requests cancellation through the actual executor
signal, including when the child is idle. An active execution has the existing
bounded cancellation grace to return. A runner that ignores cancellation is
reported as abandoned or unconfirmed; an abort signal alone does not prove that
its process or side effects stopped. Late completion cannot create a second
settlement or reopen the child.

The parent's delegation settlement names the runtime stop cause. Child output
remains separate from that account. Limits cannot prove the answer correct,
make a failed task successful, or establish comparative performance. Check the
native signed session and independent verifier for the available execution
evidence; preserve incomplete and unknown outcomes.

### Output from a stopped native child

A native turn may record useful text before cancellation, a step/token ceiling,
or another failure. The native runner returns the newly recorded readable text
separately from its unsuccessful outcome and runtime reason. The first spawn's
failure may carry `childText`; a continuation failure carries `text`. Neither
field makes `ok: false` successful. Text already returned by an earlier
continuation is not returned again. A refusal before new work remains empty.

Missing or pruned text payloads are described in the runtime reason as incomplete
output, not replaced with diagnostic markers in the child's words. Available
fresh text may still be returned with that failure. The existing unsigned-row
refusal suppresses output. Reading text is not independent signature or chain
verification; use the normal verifier and preserve the original child session.

The model-facing `delegate` tool still reports the runtime failure account alone,
without concatenating a partial answer as though the child succeeded. Native
API callers must keep the text and settlement separate. Timeout/grace/abandonment,
turn limits, root-governed budgets, scopes and approvals are unchanged. A late
executor return still does not rewrite an already-unconfirmed settlement.

This correction is implementation-only under AMC-1545. Its scripted native
regressions in `tests/nativeChildStopOutput.test.ts` are **UNEXECUTED** pending
the consolidated final qualification; no provider, process-stop or release
acceptance is implied.
