# AMC Adapters Guide

[Try the standard Python example with a local model](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md). For a particular library or CLI, see the [launcher guides](adapters/README.md) and [SDK examples](agent-framework-compatibility.md).

Check the [adapter capabilities](ADAPTER_COMPATIBILITY.md#built-in-declarations) for the full list, version probes and limits.

## How Adapters Work

1. Choose a trusted program. Use `amc adapters list` to see available IDs. A runtime probe with `amc adapters detect` can find a language interpreter even when the library is missing.
2. Sign a profile in your test workspace with `amc adapters configure`. Use `--model-only` to grant `gateway:inference` for one exact POST path and one case-sensitive model name. Add `--allow-reports` only if the app also needs `bridge:report` for self-reported events. Both profiles exclude AMC tools and proxy connections. A standard profile can grant more access.
3. The local CLI accepts an explicit Python or Node program after `--` for matching library adapters. With `generic-cli` supply the command and its arguments. For an executable adapter such as `claude-cli` supply just the arguments.
4. The launcher refuses unsigned or changed configurations. A signed sandbox cannot be downgraded to supervised mode at launch. In supervised mode, after the operating system starts a child, the launcher records `agent_process_started`, captured `agent_stdout` and `agent_stderr`, and `agent_process_exited`. A refusal at the final launch check or a failed spawn produces a sealed `ADAPTER_LAUNCH_REFUSED` audit event with `spawnObserved: false`. Supervised output is scrubbed for the exact lease and scanned with the configured text rules. Lines over 1 MiB are omitted with a marker. DeepSeek Harness uses the [separate capture policy](adapters/deepseek-harness.md).
5. For sandbox runs, look for the Docker wrapper’s `gateway` event with `stage: "process_start"`. That records an attempt before launch. Check the wrapper result, available output and exit status to see how far the run got.
6. Look in **Records** for `llm_request` and `llm_response`. Only calls routed through the gateway create these records here. A self-report cannot prove a tool ran.

## Setup

Start in a fresh test folder with `amc up`. The [setup guide](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md) shows the signed commands, package versions and how to check the ledger. If the adapter configuration is missing or fails verification, AMC refuses to launch the program. Use only trusted code and review any separate credentials already on that computer.

For a custom launcher, see [the adapter extension guide](CUSTOM_ADAPTER.md).

## Signed Capability Receipt

Do not infer adapter coverage from its name or from a detected host runtime. Issue a signed receipt for the exact agent and adapter instead:

```bash
amc adapters capabilities \
  --agent my-agent \
  --adapter claude-cli \
  --out adapter-capabilities.json \
  --json
```

The receipt separates:

- **declared** events and controls in the authoritative adapter registry;
- **effective** events and controls for the current signed configuration and hook mode;
- the adapter definition version from the detected runtime version;
- adapter-binary/package probes from weaker host-runtime or shell probes;
- known normalization and redaction lossiness;
- `verified`, `partial`, or `fail_closed` status with machine-readable reasons.

The canonical bytes are SHA-256 hashed and signed by AMC's existing auditor trust path. Receipts exclude prompts, tool arguments, stdout/stderr content, cwd, transcript paths, lease tokens, and secrets. A missing runtime, missing version, invalid adapter-config signature, drifted hook, untrusted signer, metadata-only plugin, or publisher self-attestation cannot produce a green capability result. Plugin receipts stay fail closed until AMC's separate partner-certification lane exists.

The same contract is available from `POST /api/v1/adapters/capability-receipts` and from the TypeScript exports `issueAdapterCapabilityReceipt` and `verifyAdapterCapabilityReceipt`.

## Claude CLI (Anthropic)

```bash
amc adapters run --agent default --adapter claude-cli -- --help
```

The gateway can observe model requests/responses when Claude honors the configured route. A verified `amc connect hooks` installation records requested actions plus completed or failed terminal events; control mode also records allow, deny, and corrective steer outcomes; a Claude Code ask is denied, because it is not AMC approval. Steer is available only for a trusted ToolHub argument rejection: AMC blocks the current call, returns bounded corrective context, performs no input rewrite, and requires a new fully governed action for retry. Use the signed capability receipt to see what is effective now.

```bash
amc connect hooks lifecycle --agent my-agent --action <action-id>
```

This Watch projection verifies the recorded request, optional decision, and terminal receipts under one action ID. It separates the requested outcome, provider wire decision, effective outcome, and capability mapping. A steered action is still blocked; execution under that same action ID fails closed. Missing, duplicate, conflicting, cross-agent, out-of-order, or tampered evidence fails closed. Raw tool input, output, and provider error messages are not retained.

For supported shell input, control mode performs one compound-command blast-radius review over every bounded segment through the existing signed ToolHub, Action Policy, Approval Policy, budget, freeze, maturity, and assurance controls. The most restrictive segment determines the provider outcome. Unsupported shell expansion, malformed syntax, excess bounds, or untrusted signed authority fails closed with no partial step decisions. Receipts retain only canonical tool names, action classes, connectors, outcomes, reason codes, and aggregate counts; the raw command and argument values are never stored.

Control is enforced at the Claude Code `PreToolUse` hook only, and only while Claude Code runs that hook; the `PostToolUse` and `PostToolUseFailure` hooks record outcomes and cannot stop a call that already ran. Each installed handler runs the absolute Node binary that ran the install with AMC's forwarder entry `dist/adapters/hookForwarder.js` (no CLI start-up), in exec form with no shell, with `--event` naming the hook it serves and `onFailure: "block"`, so a handler that cannot start or times out blocks the call (Claude Code 2.1.295 or later). AMC only restricts: the forwarder lets a call through (exit 0, empty answer, no permission decision, so Claude Code's own permissions still decide) only through one function, for AMC's signed, sealed decision bound to the exact payload bytes, a fresh nonce and the action derived from `session_id` and `tool_use_id`; every other outcome, a missing or unknown `--event`, invalid input, a Bridge error, a thrown error and the forwarder deadline deny with exit 2, the deny JSON and a redacted reason on stderr. The deadline is at most 5 s and is shortened by the time the process spent starting, so the hook ends at least 1 s before the 10 s hook timeout. A failed `PostToolUse` or `PostToolUseFailure` delivery exits 2 with `{}` and says the outcome was not recorded and the action already ran. Control mode also installs SessionStart (a session registration: a lease-holder attestation measured against the signed installation), UserPromptSubmit (admission) and Stop (turn end, never blocked) hooks; a session without a registration is not governed and its tool calls are denied. The live lane ran Claude Code 2.1.296 on macOS arm64 against these handlers; [claude-code-hooks.md](adapters/claude-code-hooks.md) states the claim per hook.

Claude Code still runs the tool when the hook cannot start, when it is cancelled at its timeout, and when `disableAllHooks` or managed `allowManagedHooksOnly` switches hooks off. So `amc connect hooks status --provider claude-code` runs the installed handler with a probe payload the forwarder rejects before policy, Bridge or the ledger, and prints `Control: verified (probe denied in <n> ms)` only when the handler exits 2 with a deny. The probe runs only while the provider config still matches the signed installation manifest; a drifted or tampered handler prints `Control: NOT VERIFIED (drifted)` and is never run. The probe also runs only the exact handler this AMC would install for that manifest: its own Node executable, its own forwarder entry and the arguments built from the manifest's agent, Bridge URL, token file and event, with the `*` matcher, the 10 s timeout and `onFailure: "block"`; a handler with a narrower matcher reads as drifted. A signed manifest only shows that the workspace's keys wrote it, and a cloned or shared workspace can carry its own keys, so any other handler, even one in a manifest re-signed with those keys, prints `Control: NOT VERIFIED (stale)` with the re-install command and is never run; AMC does not look at the paths such a handler names. AMC's own handler whose Node or forwarder entry no longer exists prints `Control: NOT VERIFIED (command_missing)`. A failed probe or `disableAllHooks` in the user, project or local settings prints `Control: NOT VERIFIED (<reason>)` and `status` exits 1; `hooks health` runs the same probe and exits 1, or 2 when its signed-evidence projection already fails closed. Re-install after upgrading or moving AMC or switching Node (nvm, Volta): the absolute paths go stale, and `status` reports `stale` with the re-install command. A control install from the npx cache is refused. Managed settings are read from the platform's file-based paths (`managed-settings.json` and `managed-settings.d/`), verified against the 2.1.296 settings documentation; MDM, registry and server-managed settings are not checked, and when no managed file is readable `status` says so. Windows is not verified.

Configure as default for an agent:

```bash
amc adapters configure --agent my-claude --adapter claude-cli --route /anthropic --model claude-sonnet-4-6
```

## Gemini CLI (Google)

```bash
amc adapters run --agent default --adapter gemini-cli -- --help
```

The gateway can observe model requests/responses when Gemini honors the configured route. A verified `amc connect hooks` installation records requested actions and completed or failed terminal events; control mode also records native allow/deny decisions. Gemini has no verified native ask or corrective-steer outcome in the pinned contract. AMC fails either request closed to deny, marks the mapping lossy, never reports effective steer, and accepts a terminal event only when one unmatched hash-only request correlation exists.

## OpenClaw

```bash
amc adapters run --agent default --adapter openclaw-cli -- --help
```

The help command checks the launcher. Further work requires configuration in the tool itself.

## Generic CLI (Any Agent)

Follow [the echo example](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/generic-cli/README.md) to check simple process capture. For a model call use its provider route with a client that reads the gateway location and lease.

## OpenAI SDK (Node.js)

[Run the OpenAI Agents example](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/openai-agents-sdk/README.md). It constructs its client explicitly. The setup applies only to calls through that client.

## Mobile Apps (React Native / Flutter)

Mobile apps should use AMC Bridge over HTTPS, not the Node `wrapFetch` runtime:

- React Native: use `createReactNativeAMCFetch` from `agent-maturity-compass/sdk/mobile-fetch` when your package manager can consume the mobile-safe subpath, or vendor `src/sdk/mobileFetch.ts`.
- Flutter: call `https://<bridge-host>/bridge/<provider>/...` directly with `authorization: Bearer <AMC bridge token>`, `x-amc-agent-id`, and `x-amc-correlation-id`.
- Keep provider API keys on your backend or in AMC Bridge; do not embed provider keys in mobile apps.

See `docs/SDK.md#mobile-react-native--flutter` for full examples.

## Custom SDK Integration

For programmatic evidence capture:

```typescript
import { wrapFetch, logTrace } from "agent-maturity-compass";

// Option 1: Wrap fetch for automatic capture
const fetch = wrapFetch(globalThis.fetch, {
  agentId: "my-agent",
  gatewayBaseUrl: "http://localhost:3210/openai",
});

// Option 2: Manual trace logging
logTrace({ agentId: "my-agent", type: "tool_call", data: { tool: "read_file" } });
```

## Bridge (Connect Remote Agent)

For agents running on a different machine:

```bash
# On owner machine — create a one-time pairing code
amc pair create --agent-name "remote-agent" --ttl-min 10

# On agent machine — redeem the code
amc pair redeem AMC-XXXX-XXXX --out ./agent.token --bridge-url http://owner-ip:3212

# Connect and verify
amc connect --token-file ./agent.token --bridge-url http://owner-ip:3212

# Wrap and run with evidence capture
amc wrap --agent-token ./agent.token --provider auto -- node agent.js
```

## Legacy Wrap Commands

Use `amc wrap --help` for wrapper runtimes. Pass registry IDs to `amc adapters run --adapter`. These commands accept different arguments.

## Supervised Mode (Gateway Injection)

For agents that need explicit gateway routing:

```bash
amc supervise --agent my-agent --route http://127.0.0.1:3210/openai -- node agent.js
```

## Sandboxed Execution

Run agents in a hardened Docker sandbox:

```bash
amc sandbox run --agent my-agent --route http://127.0.0.1:3210/openai -- node agent.js
```

## Provider Routes

The gateway supports these route prefixes:

| Route | Provider |
|-------|----------|
| `/openai` | OpenAI (GPT-4o, o3, etc.) |
| `/anthropic` | Anthropic (Claude) |
| `/gemini` | Google Gemini |
| `/grok` | xAI Grok |
| `/openrouter` | OpenRouter (multi-model) |
| `/local` | Local models (Ollama, etc.) |

## Adapter Environment Variables

View what env vars an adapter injects (without a lease):

```bash
amc adapters env --agent my-agent --adapter claude-cli
```

## Generate Sample Projects

Create a runnable local sample for library-based frameworks:

```bash
amc adapters init-project --agent my-agent --adapter openai-agents-sdk
```

For a framework not covered by a built-in sample, use `docs/CUSTOM_ADAPTER.md` to choose between a declarative plugin adapter and an SDK wrapper adapter.

## Lease Compatibility

AMC accepts leases via these headers:
- `x-amc-lease`
- `Authorization: Bearer <lease>`
- `x-api-key`
- `x-goog-api-key`
- `api-key`

Real provider API keys never leave the vault. Agents receive dummy keys (`amc_dummy`).

## Review imported records

File import is optional interoperability; it does not run a source harness or verify its claims. Use `amc import /path/to/export --dry-run --json` to review the existing normalization receipt before applying. `plan.normalization.recordMapping` adds a versioned, deterministic record map with its own SHA-256 tied to the source semantic digest. CLI JSON, the import API and the console's Records page (Imports) review expose the same map; `amc imports show <import-id> --json` retains it after import.

The map separates records projected into traces, retained source context, malformed records and unsupported values. Source-relative JSON pointers refer to the redacted parsed artifact; JSONL source lines are recorded where available. These locators are not execution identities or verified evidence. Original source digests and recognized format versions are listed separately; an unversioned format stays unknown. Records in skipped files are not counted as zero when the parser could not inspect them.

Each trace link shows its source time separately from `plan.detectedAt` (ingestion/review time). A retained duration is source-reported, not independently measured by AMC. Missing or invalid duration remains null; no inter-event latency, successful outcome, monetary cost or maturity result is inferred. Fields retained only in the source artifact and partially projected content/metadata are listed without payload excerpts. Redaction markers include nested values; the complete redacted source remains in `normalized.json` when applied.

Presentation detail is bounded to 2,000 records and 2 MB, with up to 80 top-level fields and 32 trace links per record. Accounting still includes omitted records, and the receipt reports every detail limit and omission explicitly. Studio initially displays up to 100 retained record details; the JSON receipt contains the remaining retained detail. Source files with parser errors are listed with actionable reasons. Follow-up argv is copy/review data, never executed by the view. Import application still checks the reviewed semantic digest and writes the same parsed snapshot.
