# AMC Adapter Guides

Use [one small task](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md) first. The [framework matrix](../agent-framework-compatibility.md) lists the model calls checked with installed SDKs and a local endpoint. Each guide describes the limits of its check.

## Launcher registry

| # | Adapter | Framework | Guide |
|---|---------|-----------|-------|
| 1 | `langchain-python` | LangChain (Python) | [langchain-python.md](langchain-python.md) |
| 2 | `langchain-node` | LangChain (Node.js) | [langchain-node.md](langchain-node.md) |
| 3 | `langgraph-python` | LangGraph | [langgraph-python.md](langgraph-python.md) |
| 4 | `crewai-cli` | CrewAI | [crewai.md](crewai.md) |
| 5 | `autogen-cli` | AutoGen (historical) | [autogen.md](autogen.md) |
| 6 | `openai-agents-sdk` | OpenAI Agents SDK | [openai-agents-sdk.md](openai-agents-sdk.md) |
| 7 | `llamaindex-python` | LlamaIndex | [llamaindex.md](llamaindex.md) |
| 8 | `semantic-kernel` | Semantic Kernel (historical) | [semantic-kernel.md](semantic-kernel.md) |
| 9 | `claude-cli` | Claude Code | [claude-code.md](claude-code.md) |
| 10 | `gemini-cli` | Gemini CLI | [gemini.md](gemini.md) |
| 11 | `openclaw-cli` | OpenClaw | [openclaw.md](openclaw.md) |
| 12 | `openhands-cli` | OpenHands | [openhands.md](openhands.md) |
| 13 | `python-amc-sdk` | Python launcher | [python-amc-sdk.md](python-amc-sdk.md) |
| 14 | `generic-cli` | Any CLI Agent | [generic-cli.md](generic-cli.md) |
| 15 | `deepseek-harness` | DeepSeek Harness headless capture (qualification pending) | [deepseek-harness.md](deepseek-harness.md) |
| 16 | `hermes-cli` | Hermes Agent | [hermes.md](hermes.md) |

Pi is connected through its `tool_call` hook rather than an adapter id: `amc connect hooks install --provider pi`. See [pi.md](pi.md) for what is enforced, for which Pi versions, and what is not covered.

## Harness support matrix

What AMC claims for Pi, Claude Code, DeepSeek Harness and Codex, hook by hook and version by version, is in the generated [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md), rendered from the adapter claim manifests in [manifests/](https://github.com/AgentMaturity/AgentMaturityCompass/tree/main/docs/adapters/manifests). The draft support policy is [SUPPORT_POLICY.md](SUPPORT_POLICY.md).

| Harness | Status | Guide |
|---|---|---|
| Pi | Supported at the qualified versions: enforced at `tool_call` | [pi.md](pi.md) |
| Claude Code | Supported at the qualified version: enforced at `PreToolUse`, admission at `UserPromptSubmit` | [claude-code-hooks.md](claude-code-hooks.md) |
| DeepSeek Harness | Launch capture observed; the tool-call control plugin is installed but no DSH version is qualified, so every call is denied and nothing is claimed | [deepseek-harness.md](deepseek-harness.md) |
| Codex | No control: Codex 0.165.0's PreToolUse hook lets a call run when the hook fails. Observe mode records what Codex reports (no qualified version) | [codex.md](codex.md) |

"Supported" means listed in the harness's manifest and backed by its qualification record; the matrix lists the versions.

## Quick Start

Start AMC with `amc up` in a test workspace. These commands list the launchers and check the programs on PATH.

```bash
amc adapters list
amc adapters detect
```

A version probe says little about what a program can do. Check the [capability receipt](../ADAPTER_COMPATIBILITY.md) before you rely on any hook or tool control.

## How Adapters Work

The launcher can record start, output and exit in a local ledger. A signed profile can issue a short-lived credential for the gateway. Model traffic is observable when it passes through that gateway. The program may also act outside AMC. Keep credentials, customer data and confidential details out of its arguments and output.

See [ADAPTERS.md](../ADAPTERS.md) for the architecture overview.

## Write a Custom Adapter

For unsupported frameworks, see [CUSTOM_ADAPTER.md](../CUSTOM_ADAPTER.md). It covers declarative plugin adapters, SDK wrapper adapters, required schema fields, evidence emitted by adapter runs, and the verification checklist before publishing.
