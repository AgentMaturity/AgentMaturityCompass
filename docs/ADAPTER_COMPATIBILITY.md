# Adapter Compatibility and Capability Proof

AMC ships 16 built-in adapter definitions (`amc adapters list` prints them). A definition is not proof that its runtime is installed, that a framework package matches the host runtime, or that every provider event is visible.

Use the authoritative registry and a signed capability receipt instead of a static compatibility badge:

```bash
amc adapters init
amc adapters configure --agent my-agent --adapter claude-cli --route /anthropic --model claude-sonnet-4-6 --mode SUPERVISE
amc adapters capabilities --agent my-agent --adapter claude-cli --out adapter-capabilities.json --json
```

## Built-In Declarations

Each ID links to its setup guide. The table follows `listBuiltInAdapters()` in `src/adapters/registry.ts`
and the event and control declarations in `src/adapters/adapterCapabilities.ts`.
All launchers declare process start, output, errors and exit. Capture depends on the run mode.
Only requests through the gateway can produce model request and response records or use its route,
model, budget and freeze controls. A hook also needs the right program version and a loaded extension.
Check the [harness matrix](adapters/SUPPORT_MATRIX.md) and the receipt for your agent before relying on a control.

| Adapter ID | Runtime probe means | Provider-native hook control | Important lossiness |
| --- | --- | --- | --- |
| [`autogen-cli`](adapters/autogen.md) | AutoGen CLI when present, otherwise host Python only | No | Fallback Python version does not prove AutoGen |
| [`claude-cli`](adapters/claude-code.md) | Claude binary version | Allow, deny, ask and corrective steer when the qualified signed hook runs | Steer blocks the current call and returns bounded correction; it does not rewrite input or prove retry success |
| [`crewai-cli`](adapters/crewai.md) | CrewAI CLI when present, otherwise host Python only | No | Fallback Python version does not prove CrewAI |
| [`deepseek-harness`](adapters/deepseek-harness.md) | DeepSeek Harness binary version; launch requires a signed, hash-pinned config | No | Optional headless capture only ([deepseek-harness.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/adapters/deepseek-harness.md)) |
| [`gemini-cli`](adapters/gemini.md) | Gemini CLI binary version | Allow and deny when the signed control hook runs | Native ask and verified corrective steer are unavailable; both fail closed to deny |
| [`generic-cli`](adapters/generic-cli.md) | Shell runtime only | No | Shell version does not identify the wrapped agent |
| [`hermes-cli`](adapters/hermes.md) | Hermes binary version | No | Gateway/process evidence only ([hermes.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/adapters/hermes.md)) |
| [`langchain-node`](adapters/langchain-node.md) | Host Node.js only | No | Node version does not prove LangChain package/version |
| [`langchain-python`](adapters/langchain-python.md) | Host Python only | No | Python version does not prove LangChain package/version |
| [`langgraph-python`](adapters/langgraph-python.md) | Host Python only | No | Python version does not prove LangGraph package/version |
| [`llamaindex-python`](adapters/llamaindex.md) | Host Python only | No | Python version does not prove LlamaIndex package/version |
| [`openai-agents-sdk`](adapters/openai-agents-sdk.md) | Host Node.js only | No | Node version does not prove OpenAI Agents SDK package/version |
| [`openclaw-cli`](adapters/openclaw.md) | OpenClaw binary version | No AMC-managed native hook yet | Gateway/process evidence only |
| [`openhands-cli`](adapters/openhands.md) | OpenHands binary version | No AMC-managed native hook yet | Gateway/process evidence only |
| [`python-amc-sdk`](adapters/python-amc-sdk.md) | Installed AMC Python package version | No | SDK callbacks determine event depth |
| [`semantic-kernel`](adapters/semantic-kernel.md) | Host Node.js only | No | Node version does not prove Semantic Kernel package/version |

Two hook providers are not `amc adapters` ids and so are not in this table: Codex, observe mode only ([codex.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/adapters/codex.md)), and pi, through its own extension ([pi.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/adapters/pi.md)). Both are installed with `amc connect hooks install --provider codex|pi`.

Every declaration includes exact events, controls, activation conditions, definition version, known omissions, verification authority, and fixture evidence references. Plugin adapters that predate this contract still load, but receive an explicit `unverified` declaration with no advertised event or control capability. Publisher self-attestation is never upgraded to AMC verification; all plugin receipts remain fail closed until the separate partner-certification lane exists.

## Receipt States

| State | Meaning |
| --- | --- |
| `verified` | Declaration evidence, runtime/version probe, signed adapter selection, and any required control hook are valid for this receipt subject. |
| `partial` | The signed facts are valid, but the probe is host/shell-only or an optional native hook is absent/observe-only. |
| `fail_closed` | Runtime/version, signed configuration, declaration evidence, or hook integrity is missing or invalid. No green capability claim is allowed. |

Receipt validity and capability status are separate. A correctly signed `partial` or `fail_closed` receipt is valid proof of a limitation; tampered bytes, an untrusted signer, unknown schema fields, or an inconsistent effective projection make the receipt itself invalid.

## What The Base Adapter Path Can Show

When `amc adapters run` is active, the adapter process path can emit `process.started`, redacted `process.stdout`, redacted `process.stderr`, and `process.exited`. Model request/response evidence is effective only when the signed agent profile routes a compatible runtime through AMC's gateway. Provider-native requested, completed, and failed action evidence is effective only for a current signed Claude Code or Gemini CLI hook installation. Control mode also records the requested outcome, actual provider wire decision, effective outcome, capability mapping, and whether the mapping was lossy.

Inspect one action without opening raw provider data:

```bash
amc connect hooks lifecycle --agent my-agent --action <action-id>
```

The projection joins the recorded receipts by agent and stable action ID. A verified Claude steer means the current call was denied with bounded corrective context; any retry must use a new action ID and pass every AMC control again. Gemini maps a requested steer to a lossy hard deny and is never labeled steered. The projection fails closed on a missing or duplicate request, invalid decision mapping, ambiguous terminal correlation, conflicting decision or terminal state, execution after denial, cross-agent collision, impossible order, receipt mismatch, or ledger tamper. Gemini CLI exposes no general provider call ID, so AMC resolves an `AfterTool` event only when exactly one unmatched hash-only request correlation exists.

Supported shell calls also receive a compound-command blast-radius review. AMC parses a bounded quote-aware subset, maps every segment to an existing ToolHub tool, evaluates every segment against the same signed controls, and returns the most restrictive outcome. Substitution, redirection, grouping, background execution, unquoted pathname expansion, malformed separators, and exceeded bounds fail closed before partial policy output. The signed review excludes the raw command and argument values.

No adapter receipt claims AEP conformance. AMC does not copy AEP mappings, Agent Control SDKs, provider payloads, prompts, tool arguments, or upstream implementation details.

## Custom Adapters

Custom plugin adapters must declare the same capability block and pass plugin signature/integrity checks. See [Custom Adapter Authoring](CUSTOM_ADAPTER.md) for the schema and fail-closed migration behavior.
