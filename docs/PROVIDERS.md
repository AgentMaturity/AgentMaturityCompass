# Providers

Native agent routes (`--provider` on `agent-loop run`, `acp`, schedules and the SDKs) are documented in [NATIVE_PROVIDERS.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_PROVIDERS.md); this page covers the gateway templates.

AMC provider coverage is config-driven via gateway routes and templates. Defaults are provided where stable, and all base URLs are overrideable.

## Supported Provider Templates

- OpenAI (OpenAI-compatible)
- Azure OpenAI (OpenAI-compatible)
- xAI Grok
- Anthropic Claude
- Google Gemini
- AWS Bedrock (user-supplied upstream template)
- Google Vertex AI (user-supplied upstream template)
- Mistral
- Cohere
- Groq
- OpenRouter
- Together AI
- Fireworks
- Perplexity
- DeepSeek (OpenAI-compatible)
- Qwen (OpenAI-compatible)
- Local OpenAI-compatible servers (vLLM, LM Studio, llama.cpp server, Ollama OpenAI mode)
- Other / Custom upstream HTTP endpoint

## Commands

```bash
amc provider list
amc provider add --agent <agentId>
```

`provider add` asks which AI the agent uses, with the same list as `amc agent add`: the one it has now, your usual AI,
the programs on this computer and the companies. AMC knows the address of most of them and fills in the rest. With
`--details` it also asks for the path on the AMC gateway and for the name of the key. It never asks for the key itself.
Save that with `amc credentials set <name>`.

The name of a key belongs to its address. An address that an owner named with `amc models address` brings the name of its
own key along. When you type the address of another host, AMC asks which key belongs to it, and Enter means none. The same
holds for `amc agent add`; in a script, name the key with `--key <name>` or write `--key none`. An AI that usually needs no
key, such as a program on your own computer, gets none when the script leaves the flag out.

Before it signs anything, `provider add` shows the address and the name of its key together, the path on the gateway, and
what stays as it was. Then it asks for your yes.

What other agents use stays as it is. In a new folder `/openai` and the other short paths belong to the agent `default`.
When another agent uses the path already, this agent gets a path of its own, for example `/openai-support`. When it asks at
another address or with another key, it gets an entry of its own under `upstreams` too. An agent whose path refuses fields
(`refuseRequestFields`) stays at its host: to move it, change `.amc/gateway.yaml` and the file of the agent yourself, then
sign them with `amc fix-signatures --agent <agentId>`.

A running AMC uses the new settings after a new start: `amc down`, then `amc up`. AMC sends a key to an address that only
this folder names when you trust the folder (`amc trust workspace`); the command says when that is needed. To start the
programs of the agent with its own path, type `amc connect --agent <agentId>`.

It updates and signs:

- `.amc/agents/<agentId>/agent.config.yaml`
- `.amc/agents/<agentId>/agent.config.yaml.sig`

It also updates `.amc/gateway.yaml` and re-signs `.amc/gateway.yaml.sig`. When one of these files is not signed, or somebody
changed it after it was signed, the command changes nothing and names the file. Read it, then sign it with
`amc fix-signatures --agent <agentId>`.

## Gateway Routing

```bash
amc gateway init --provider "OpenAI"
amc gateway start --config .amc/gateway.yaml
amc gateway bind-agent --agent <agentId> --route /openai
```

Supervise an app through the route:

```bash
amc supervise --agent <agentId> --route http://127.0.0.1:3210/openai -- <cmd...>
```

## OpenAI-Compatible Mode

For routes marked `openaiCompatible: true`, AMC logs model/usage/tool signals best-effort while still transparently proxying full request/response traffic.

For non-compatible APIs, AMC still captures signed request/response bytes and metadata (`model` may remain unknown).

## Native failed-tool replay

Native OpenAI Chat Completions and Responses runs preserve failed tool results in the next model request. AMC represents each result as canonical JSON text inside the protocol's normal tool-output string:

```json
{"isError":true,"output":"Tool denied by the signed policy.","type":"amc.tool-result","version":1}
```

Successful results use the same envelope with `isError:false`. Original output remains an escaped string; it is never parsed as envelope fields. Wrapping both states keeps successful output that happens to resemble a failure envelope distinct from an actual failed result. Provider call IDs and raw tool-call arguments remain unchanged. The envelope reports the native ledger's boolean error state; it does not invent a more specific outcome or grant permission to retry.

Chat uses `openai-chat@3` for new requests; Responses uses `openai-responses@2`. Both retain the result envelope and add the native tool-name binding below. Historical Chat versions 1 and 2 and Responses version 1 remain registered with their original byte encoding. Signed request headers select the exact encoder version during reconstruction.

Capability discovery reports `tool-result-error-text: supported` and `toolErrorRepresentation: amc-text-envelope-v1` for these native routes. `tool-result-error-flag` remains unsupported: the failure state is AMC text, not a dedicated OpenAI protocol field. Callers explicitly requiring that wire flag still receive a refusal. Anthropic keeps its existing `is_error` representation.

OpenAI documents function results as strings whose format may contain JSON or error information; AMC's envelope is an application convention within that output. [Official function-calling documentation](https://developers.openai.com/api/docs/guides/function-calling#formatting-results).

## Native tool identity and provider names

AMC owns this translation in its native Chat, Responses and Anthropic routes; no DSH or Pi runtime is involved. Configure permissions and tool choices using the original names, including `fs.read`, `fs.write`, `fs.edit` and generated MCP names.

New encoders (`openai-chat@3`, `openai-responses@2`, `anthropic-messages@3`) produce ASCII function names of at most 64 characters. Valid names are retained unless they start with the reserved `amc_` prefix. Other names receive a readable prefix plus a full SHA-256 digest. Exact Unicode identities remain distinct; punctuation replacement alone never decides identity. Duplicate declarations and detected collisions refuse before transport.

The runtime pins its return-name lookup when preparing the signed request. Only names offered in that request may resolve to tools. An unknown name, a historical-only name or a name changed midway through a stream produces a signed request failure before tool execution. Existing signed policy, path, budget and approval checks still govern every resolved call.

Signed tool schemas and `tool/call.toolName` retain the original permission identity. New call rows also carry versioned `providerName` provenance: the decoded provider name, request header and encoder version. Truncated or dropped calls retain that identity in a versioned dropped-content envelope. This records decoded provider names; it does not claim to retain original HTTP/SSE response bytes.

Replay and explicit tool choices receive the same deterministic translation. A historical tool can be replayed without being offered again; replay grants no present execution authority. Every previous encoder version remains available unchanged for cold reconstruction.

The strict local acceptance fixture enforces the documented Chat name grammar; paid provider acceptance remains separately qualified. [OpenAI Chat function definitions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create).
