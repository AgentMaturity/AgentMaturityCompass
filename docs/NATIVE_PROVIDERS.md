# Native provider routes

The native agent harness (`amc agent-loop run`, `amc agent-loop chat` and `guide`, `amc acp`, the schedules runner, `amc wire`, and the TypeScript and Python SDKs, which spawn `acp` and take the same reasoning, retention and retry options: `thinkingBudget`, `cacheRetention`, `maxRetries`, `retryMaxDelayMs`, `retryMaxProviderDelayMs` in TypeScript, `thinking_budget`, `cache_retention`, `max_retries`, `retry_max_delay_ms`, `retry_max_provider_delay_ms` in Python) sends model requests through AMC's own adapter seam: a route is pinned once per call, the request is committed in a signed `request/header` before any bytes leave, the credential is resolved per request by reference, the egress gate runs, and the settlement is signed. This page lists the routes `--provider` accepts, what each one sends, and the limits that hold in the current source build. Gateway templates (`docs/PROVIDERS.md`) are a different surface: they configure the recording proxy, not these routes.

`amc agent-loop providers --json` prints the bundled adapter contracts, explicit unknowns and the reporting rules. It never probes a server, a model, a credential or a cache. `docs/providers/CAPABILITY_MATRIX.md` lists, for every route here except the stub, what a contract test proved against a local fixture of that wire.

## An AI at its own address

An owner can sign an address and key name in **Connections** for this folder. Chat, `amc ask` and `amc review` use them together. When a signed list limits which AIs may answer, it must also allow that destination.

If the AI moves to another server, port or path, an owner must [renew the list under House rules](CONSOLE.md#which-ais-may-answer). Check where the words go and who may approve the change. The list names the host, the port and the path. For a company at its usual address and for an AI on this computer it names only the host, so another port on this computer needs no new list. AMC cannot see where a program on this computer sends the words next. If it passes them on to a company, check that company yourself before you allow the AI.

## Installed programs in Chat

[Codex as a personal helper](ACP_DELEGATES.md#a-helper-in-a-personal-chat) runs on macOS through Studio. The label `helper-codex` identifies the program in the record. The `helper-text` version 1 encoder reconstructs the text handed to Codex on standard input. Codex chooses its own model and controls the network request. AMC cannot reconstruct that network request or check what Codex did internally. There is no helper option for `--provider`, scheduled work or fallback.

## Preview a local preset

In an initialized owner workspace, open **My agent** in Studio and enter a new preset ID and a description. Choose **Preview preset** and check the model, limits and digest. Choose **Approve preset** only for the settings you reviewed. The server verifies the signed preset file again when it publishes. A changed input requires another preview.

You can do the same at a terminal. Copy the 64 characters shown in the preview when prompted.

```sh
amc agent add --preset notes --description "Draft meeting notes"
read -r digest
amc agent add --preset notes --description "Draft meeting notes" --approve-preset "$digest"
amc agent-loop run "Hello" --preset notes
```

Omit the description to enter it at the interactive prompt. The description labels the preset. It does not grant tools or instruct a model. Previewing leaves the workspace unchanged. The separate approval signs the preset with the workspace auditor key. You can clone one of these signed presets with `amc agent add --preset copy --clone-preset notes` and repeat it with `--approve-preset <digest>`. A name already in use is refused.

These presets use the offline stub with no tools or delegation. The authoring flow cannot clone a custom policy, persona, provider, fallback or tool grant. Explicit run flags can still change how you run an approved preset. The preset signature authenticates its saved settings.

The Studio form uses `POST /api/v1/agents/proposals` with an owner session and browser intent proof. The first request contains `id` and either `description` or `clone`. A second request includes the same fields plus `approve` set to the reviewed digest. The response includes `approved`, `preset` and `digest`.

## Routes

| `--provider` | Wire and adapter | Default origin | Default credential reference | Notes |
| --- | --- | --- | --- | --- |
| `anthropic` | Messages API, `anthropic-messages@6` (`@7` with `--cache-retention`) | `https://api.anthropic.com` | `ANTHROPIC_API_KEY` | Cache breakpoints on system, last tool and last message block; thinking blocks are sent back within a tool-use turn (below). |
| `openai` | Chat Completions, `openai-chat@6` (`@7` with retention) | `https://api.openai.com` | `OPENAI_API_KEY` | `cached_tokens` recorded as cache reads. |
| `openai-responses` | Responses API, `openai-responses@5` (`@6` with retention) | `https://api.openai.com` | `OPENAI_API_KEY` | Stateless (`store: false`); supports reasoning items and message phases. |
| `azure-openai` | Chat Completions on Azure's v1 surface, `azure-openai-chat@2` | none: `--base-url https://<resource>.openai.azure.com/openai` | none: `--credential` required (a default reference is admitted only against a provider's own documented origin, and Azure has none) | Authenticates with the `api-key` header, no bearer, no `api-version` query (the registry refuses a query string). |
| `gemini`, `gemini-audio` | `generateContent` SSE, `gemini-generate-content@1`/`@2` | `https://generativelanguage.googleapis.com` | `GEMINI_API_KEY` | Implicit caching reported; explicit `cachedContent` refused. |
| `deepseek` | native Chat wire, `deepseek-chat@3` | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` | Thinking with full-text replay beside tools; cache hit/miss partition. |
| `ollama` | `/api/chat` NDJSON, `ollama-chat@2` | `http://127.0.0.1:11434` | none | Credential optional; `think` supported. |
| `groq` | Chat Completions dialect, `openai-compatible-chat@2` | `https://api.groq.com/openai` | `GROQ_API_KEY` | |
| `mistral` | same | `https://api.mistral.ai` | `MISTRAL_API_KEY` | |
| `xai` | same | `https://api.grok.com` | `XAI_API_KEY` | xAI's documentation names this address since it moved from `https://api.x.ai`. To keep the old one, pass `--base-url https://api.x.ai --credential XAI_API_KEY`. |
| `openrouter` | same | `https://openrouter.ai/api` | `OPENROUTER_API_KEY` | |
| `together` | same | `https://api.together.ai` | `TOGETHER_API_KEY` | The pi-ai catalog still uses `api.together.xyz`; Together's current reference documents `api.together.ai`. |
| `fireworks` | same | `https://api.fireworks.ai/inference` | `FIREWORKS_API_KEY` | |
| `lmstudio` | same | `http://127.0.0.1:1234` | none on loopback | |
| `vllm` | same | `http://127.0.0.1:8000` | none on loopback | |
| `llamacpp` | same (llama.cpp `llama-server`) | `http://127.0.0.1:9931` | none on loopback | `llama-server` listens on `127.0.0.1:9931` by default at the time of writing (older builds used 8080; pass `--base-url`). |
| `stub` | local recording demonstration | — | none | Synthetic usage; `--fail-first` injects 429s. |
| `pi-ai:groq`, `pi-ai:huggingface`, `pi-ai:together` | bytes built by the optional `@earendil-works/pi-ai@1.3.0` peer | pi-ai catalog | `GROQ_API_KEY`, `HF_TOKEN`, `TOGETHER_API_KEY` | `agent-loop run` only; see ADR-016. `--max-retries`, `--retry-max-delay` and `--retry-max-provider-delay` apply to these routes; `--cache-retention` is refused (pi-ai pins retention to none). The native `groq` and `together` routes above are the default; the pi-ai routes stay for operators who want pi-ai's catalog limits checked at prepare. |

New requests on the Chat-style encoders (`openai-chat@6`/`@7`, `deepseek-chat@2`/`@3`) separate a text-only user message's text parts (the prompt and the runtime-context snapshot) with a blank line; `openai-chat@1`–`@5` and `deepseek-chat@1` concatenated them with no separator and stay registered unchanged, so requests recorded under them still reconstruct byte-identically. A signed `nativeUsdBounds` record names one exact `encoderVersion`, so a bound written for `openai-chat@4` or `deepseek-chat@1` needs a reviewed record for the new version (see [BUDGETS.md](BUDGETS.md)).

The OpenAI-compatible routes post to `<origin>/v1/chat/completions` with the unchanged `openai-chat@6` bytes, so a recorded request on any of them is reconstructable by the existing encoder. Their identity is honest: the signed header names the real provider id and the `openai-compatible-chat` adapter, whose capability contract marks `cache-read-usage` and `cache-write-usage` **unknown** for a generic endpoint (a reported `cached_tokens` is still recorded), pictures as supported, thinking as output that is never sent back, and audio, `image-output`, `video-input`, `prompt-cache-control` and the tool-result error flag **unsupported**. No catalog pricing attaches to them, so cost stays `unavailable` rather than borrowing OpenAI's price list. The thinking of a model becomes a block of its own in the signed record. Servers send it in different fields, and AMC reads three of them (pages read on 2026-12-24): `reasoning_content` ([Fireworks](https://docs.fireworks.ai/guides/reasoning), llama.cpp, Together), `reasoning` ([Groq](https://console.groq.com/docs/reasoning), OpenRouter, vLLM, Together) and the lists in `content` of [Mistral](https://docs.mistral.ai/inference/conversations/reasoning). It is never part of the answer and never goes along with a later question. When the whole length of an answer went into thinking, the request fails and says so. Some models at Groq (Qwen 3, MiniMax M, Muse Spark) write their thinking into the answer, so AMC asks for it apart with `reasoning_format: "parsed"`. A picture goes along as an `image_url` part with its bytes, the form that Groq, Mistral, OpenRouter, Together, Fireworks, vLLM and llama.cpp describe (pages read on 2026-12-25; xAI's pages show pictures only for another interface). The console and `amc ask` send PNG and JPEG there, and the page turns other kinds into JPEG. A model that sees no pictures refuses the request, and AMC says so. None of this was verified with a key. A server that streams output the shared Chat decoder does not decode (audio, annotations, a legacy `function_call`, or a piece of a list that AMC does not know) fails the request as `INVALID_REQUEST`, which is not retried, on these routes and on `openai`: the same request would fail the same way. Perplexity and DashScope (Qwen) are not listed: their endpoints do not follow the `/v1/chat/completions` path convention and would need their own route; use the gateway templates or `--provider openai --base-url` (which signs `providerId: "openai"`, a known limit).

Origins were read from each provider's reference on 2026-11-07: Groq `https://api.groq.com/openai/v1` ([console.groq.com/docs/openai](https://console.groq.com/docs/openai)); Mistral `https://api.mistral.ai/v1/chat/completions` ([docs.mistral.ai/api](https://docs.mistral.ai/api/)); xAI `https://api.grok.com/v1` ([docs.grok.com/developers/quickstart](https://docs.grok.com/developers/quickstart), read on 2026-12-23); OpenRouter `https://openrouter.ai/api/v1/chat/completions` ([openrouter.ai/docs/api-reference/overview](https://openrouter.ai/docs/api-reference/overview)); Together `https://api.together.ai/v1/chat/completions` ([docs.together.ai/reference/chat-completions-1](https://docs.together.ai/reference/chat-completions-1)); Fireworks `https://api.fireworks.ai/inference/v1/chat/completions` ([docs.fireworks.ai/api-reference/post-chatcompletions](https://docs.fireworks.ai/api-reference/post-chatcompletions)); LM Studio `http://localhost:1234/v1` ([lmstudio.ai/docs/app/api/endpoints/openai](https://lmstudio.ai/docs/app/api/endpoints/openai)); vLLM `/v1/chat/completions` on `vllm serve`'s default port 8000 ([docs.vllm.ai online serving](https://docs.vllm.ai/en/latest/serving/online_serving/)); llama.cpp `127.0.0.1:9931`, `POST /v1/chat/completions` ([tools/server/README.md](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)); Azure `https://<resource>.openai.azure.com/openai/v1/chat/completions` with the `api-key` header and no `api-version` ([Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)). `--base-url` always overrides, and AMC never probes an origin to pick one. Default credential references are used only against the provider's own documented origin; a different origin needs an explicit `--credential`, on `agent-loop run` and `acp` and equally in `agent-loop guide` and `chat`, which never carry a default reference to an `--base-url` override (`src/llm/nativeRouteDefaults.ts`). The guide accepts a path in `--base-url` only for the OpenAI-compatible routes, whose documented bases carry one. A local route without a credential is admitted only on a plain-http loopback origin (`127.x` or `[::1]`; `localhost` is not loopback).

Studio's native tasks (and A4 Forge builds, which run through them) offer their own reviewed set (`STUDIO_NATIVE_PROVIDERS` in `src/llm/studioProviders.ts`): `stub`, `openai`, `openai-responses`, `anthropic`, `deepseek`, `gemini`, `gemini-audio`, `groq`, `mistral`, `xai`, `openrouter`, `together`, `fireworks`, and the model servers on this computer `ollama`, `lmstudio`, `vllm` and `llamacpp`. Each uses its default origin from the table above. Azure is not offered there: a browser-started task may not supply an origin, and Azure needs one. Use it through `agent-loop run` or `chat`, `amc acp` or either SDK.

- **AWS Bedrock** — gateway template only. Supply the upstream and authentication. The native harness has no SigV4 or Converse event stream adapter.
- **Google Vertex AI** — gateway template only. Supply the upstream and authentication. The native harness has no Vertex OAuth2 adapter for Anthropic or Gemini.

## Search in a Studio chat

A signed, interactive web chat with an operator key has two routes. Both use the ordinary company origin and streaming transport. The company may restrict models, keys or organisations. AMC never silently repeats a refused search as a plain request.

- Claude uses [basic web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool) with `anthropic-messages@8`, `web_search_20250305` and at most three uses. The Messages version header stays unchanged. A result can contain an error even on HTTP 200. A `pause_turn` can start up to two more signed requests within the same search allowance. Only a complete continuation that fits in 128 KiB and 256 blocks can be sent. Its signed request parameters include the original blocks with opaque encrypted data. AMC stops with a partial answer when the allowance is exhausted, the count is missing or a continuation would retain a cited excerpt. The next question uses the conversation text without the search blocks.
- [OpenAI Responses](https://developers.openai.com/api/docs/guides/tools-web-search) uses `openai-responses@7`, `web_search`, `max_tool_calls: 3`, `store: false` and `web_search_call.action.sources`. Sources come from completed item and response snapshots. Citation offsets count Unicode code points. ChatGPT plans and other routes, including Gemini, do not offer this level.

AMC reserves the maximum searches before dispatch. Each reported search counts as one `NETWORK_EXTERNAL` action and USD 0.01 in the daily budget. A missing count uses the remaining maximum. Text costs are separate. A signed native dollar bound must cover the exact encoder version for the text charge. Earlier requests still use their original encoders. The source list contains titles, addresses and citations. AMC does not fetch the listed pages.

## Reasoning controls

`--thinking enabled|disabled`, `--reasoning-effort <value>` and `--thinking-budget <tokens>` (TypeScript SDK: `thinking`, `reasoningEffort`, `thinkingBudget`; Python SDK: `thinking`, `reasoning_effort`, `thinking_budget`) are mapped by `src/llm/reasoningParams.ts`, then validated by each provider's contract. Values are sent verbatim; AMC never remaps an effort name from one provider's vocabulary to another's, so the signed header only ever carries what the operator wrote.

| Provider | `--thinking` | `--reasoning-effort` | `--thinking-budget` |
| --- | --- | --- | --- |
| `deepseek` | `thinking: {type}` | `reasoning_effort` low, high, max | refused |
| `anthropic` | enabled: `thinking: {type: "adaptive"}` (Claude 4.6 and later), or manual `{type: "enabled", budget_tokens}` when a budget is given (Claude 4.5/4.6); disabled: `{type: "disabled"}` | `output_config.effort` low, medium, high, xhigh, max (only on models Anthropic documents effort for; see below) | manual `budget_tokens`: at least 1024 and below `--max-tokens` |
| `gemini`, `gemini-audio` | `thinkingConfig.includeThoughts` (disabled also sets `thinkingBudget: 0`) | `thinkingConfig.thinkingLevel` MINIMAL, LOW, MEDIUM, HIGH, XHIGH | `thinkingConfig.thinkingBudget` (not with a level) |
| `ollama` | `think: true` or `think: false` | `think` low, medium, high, max (not with `--thinking`) | refused |
| `openai` | disabled: `reasoning_effort: "none"`; enabled is refused | `reasoning_effort` none, minimal, low, medium, high, xhigh | refused |
| `openai-responses` | disabled: `reasoning: {effort: "none"}`; enabled is refused | `reasoning.effort` none, minimal, low, medium, high, xhigh, max | refused |
| `groq`, `mistral`, `xai`, `together`, `fireworks`, `vllm`, `llamacpp` | disabled: `reasoning_effort: "none"`; enabled is refused | `reasoning_effort` none, minimal, low, medium, high, xhigh, max (only what the model takes; see below) | refused |
| `openrouter` | disabled: `reasoning: {effort: "none"}`; enabled is refused | `reasoning.effort`, the same words | refused |
| `lmstudio`, `azure-openai`, `stub` | refused | refused | refused |

Limits:

- Anthropic models differ in what they accept, and AMC sends what the operator wrote. Anthropic's extended-thinking reference (read 2026-11-08) lists manual thinking (`thinking: {type: "enabled", budget_tokens}`, which `--thinking-budget` selects) as available on Claude Haiku 4.5, Sonnet 4.5 and Opus 4.5, deprecated but accepted on Opus 4.6 and Sonnet 4.6, and rejected with a 400 by Claude 4.7 and later, which take adaptive thinking (`--thinking enabled` without a budget) and `output_config.effort` (`--reasoning-effort`; Opus 4.5 accepts low, medium and high only, and Sonnet 4.5 and Haiku 4.5 reject effort). Claude Opus 5.5 and Sonnet 5.5 also reject `{type: "disabled"}`, and on Opus 5.5 thinking is always on. A model that rejects what was sent fails closed (`INVALID_REQUEST`, not retried) with the provider's message. Current models default thinking `display` to `omitted`, so adaptive thinking blocks usually arrive without text. AMC records such a block as a thinking row with empty text and, when the block carries one, its signature (that it does is assumed here, not verified against the live API). AMC does not add a `display` value the operator did not write.
- A `redacted_thinking` content block (Anthropic's encrypted thinking, valid whenever thinking is enabled) is decoded as a thinking block with no text; its opaque `data` is recorded in the row's signed metadata so it can be sent back unchanged. A truncated or malformed stream still fails as `TRANSPORT` and is retried; the partial usage it leaves can make budget admission refuse the retry (pre-existing budgets behaviour).
- Thinking and tools (HP-53). Each thinking block is recorded exactly as received: its text as the row's payload, and its `signature` (or a redacted block's `data`) in the row's signed metadata, with the request that produced it. Within a tool-use turn, `anthropic-messages@6` sends the current turn's thinking blocks back unchanged and in their original position, beside the `tool_use` and `tool_result` blocks; thinking blocks of earlier turns are omitted (AMC relies on Anthropic accepting that; not verified against the live API). A thinking block is never sent to another provider (the fallback route is passed over with the recorded reason `reasoning-in-history`) or to another Claude model (the fallback route is passed over with the recorded reason `history-replay`). A session recorded before this change keeps its old behaviour: if its history holds thinking, the next request is refused at prepare before any spend, as before. Forks copy thinking without its signature or the request that produced it, so a fork whose history holds Anthropic thinking in any turn is refused the same way. **This behaviour is not verified against the live Anthropic API**, in particular with the always-on thinking models and tools.
- Models that think by default. Anthropic's "Troubleshooting thinking" page (read 2026-11-23) lists Claude Fable 5, 5.1 and 5.2, Mythos 5, 5.1, 5.2 and Preview, and Opus 5.5 as thinking "Always on"; Opus 5, Sonnet 5, Sonnet 5.5 and Haiku 5.5 as "On" by default; Opus 4.6 to 4.8, Sonnet 4.6 and the 4.5 models as off by default. AMC adds nothing to such a request. It refuses, before any request, only settings the page documents as a 400: `--effort off` or `--thinking disabled` on every Claude except Haiku 5.5, Sonnet 5, Opus 5 and the ones before them, and thinking disabled beside effort `xhigh` or `max` on Opus 5 and Haiku 5.5. Thinking blocks these models return are recorded with their signature and sent back within a tool-use turn, as above, because Anthropic's "Thinking" page (as read for the earlier note) says thinking blocks are required within a tool-use turn. Tool use on these models is not verified against the live API.
- `output_config.effort` (from `--effort` or `--reasoning-effort`) follows Anthropic's "Effort" page (read 2026-12-25). Claude 4.7 and later take low, medium, high, xhigh and max. Mythos Preview, Opus 4.6 and Sonnet 4.6 have no xhigh. Opus 4.5 has neither xhigh nor max. Haiku 4.5, Sonnet 4.5, Opus 4.1 and older models take no effort. AMC keeps lists of these older models only, so a new Claude takes every level on its first day. When AMC has read Anthropic's own list of models, the levels in it count. AMC refuses a level that a model is known to lack before any request.
- OpenAI Chat uses `max_completion_tokens` at `https://api.openai.com` and `max_tokens` at other origins. Responses uses `max_output_tokens`. Thinking counts toward the answer length. The levels of a GPT follow [OpenAI's reasoning guide](https://developers.openai.com/api/docs/guides/reasoning) (read 2026-12-25). The guide names all levels for GPT-6.3 Astra only, so for other GPT models the chat offers "No thinking", "Very hard" and "As hard as it can" as levels to try. AMC refuses "No thinking" for GPT-6 Astra, 6.1 Sol, 6.2 Astra, 6.2 Sol and 6.3 Astra, and every level for GPT-4 and older. A GPT newer than 6.3 gets low, medium and high to try. Not verified with a key.
- OpenAI has two ways in: Responses, the newer one, and Chat Completions. A new chat with GPT 5.4 or later takes the newer one by itself, on the page and in `amc chat`. An open chat keeps its way, and so does a chat that starts with `--provider openai`. When the signed list of allowed AIs or the signed price in dollars names only the older way, AMC stays with it and says so. OpenAI does not let GPT-6 Astra and GPT-6.1 Sol use tools in Chat Completions, so AMC refuses a folder there before it sends anything.
- Responses records reasoning items with empty visible text and preserves message phases. Only the same model on the same route can receive these items during subsequent tool steps of that turn. A new question leaves them out. With `store: false`, OpenAI supplies encrypted reasoning by default. See [OpenAI’s reasoning guide](https://developers.openai.com/api/docs/guides/reasoning).
- Requests recorded under Responses versions 1 through 4 retain their original bytes. If a signed spending limit names an older version, check it and run `amc budgets sign` before sending another request.
- In local Studio the [ChatGPT plan](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) uses Responses version 5 with no tools, output length setting or automatic retry. A reviewed example keeps version 3. The plan is unavailable for scheduled work, terminal commands, SDK routes and fallbacks.
- The optional Mac model accepts text. It keeps the instructions, newest question and newest complete pairs that fit. The signed header counts omitted messages in `leftOutMessages`. Its `sourceEventIds` still lists every row read, including messages left out. The answer limit is 1,024 tokens.

- `agent-loop chat` applies the same mapping before its first turn and forwards the flags to each turn's run. A DeepSeek chat without tools may think: DeepSeek takes earlier thinking back only beside tools, so AMC leaves it out of later questions there, and it stays in the signed record. With tools DeepSeek wants its own thinking back with every earlier answer. Where one has none, for example because another AI began the chat, AMC asks DeepSeek without thinking, and the signed request says so. Anthropic `--thinking enabled` may continue a chat, because each later turn omits earlier turns' thinking blocks (not verified against the live API). The mappings reach run, chat, acp, schedules and both SDKs; the Python SDK applies the same provider gate before it spawns `acp`, which checks each provider's exact values at startup.

### One effort scale

`--effort off|low|medium|high|xhigh|max` (on `agent-loop run` and chat; forwarded to each chat turn and saved for `chat --continue`) is one scale for every provider that has reasoning controls. Each level becomes the provider's own setting of the same name, and only that: a level a provider has no setting for is refused before any request, with the levels it does have, and never moved to a nearby one. `--effort` replaces the three flags above; giving both is refused.

| Provider | off | low | medium | high | xhigh | max |
| --- | --- | --- | --- | --- | --- | --- |
| `deepseek` | `thinking: {type: "disabled"}` | `reasoning_effort` low | refused | high | refused | max |
| `anthropic` | `thinking: {type: "disabled"}` | `output_config.effort` low | medium | high | xhigh | max |
| `gemini`, `gemini-audio` | thinking disabled (`thinkingBudget: 0`) | `thinkingLevel` LOW | MEDIUM | HIGH | XHIGH | refused |
| `ollama` | `think: false` | `think` low | medium | high | refused | max |
| `openai` | `reasoning_effort` none | low | medium | high | xhigh | refused |
| `openai-responses` | `reasoning.effort` none | low | medium | high | xhigh | max |
| `groq`, `mistral`, `xai`, `together`, `fireworks`, `vllm`, `llamacpp` | `reasoning_effort` none | low | medium | high | xhigh | max |
| `openrouter` | `reasoning.effort` none | low | medium | high | xhigh | max |
| `lmstudio`, `azure-openai`, `stub`, pi-ai routes | refused | refused | refused | refused | refused | refused |

In the chat these levels are called "No thinking", "A little", "Medium", "Hard", "Very hard" and "As hard as it can". Google names "Very hard" for Gemini 4 Neon, Gemini 4 Hydrogen and Gemini Helium on the page of its newer interface. AMC uses the older one, so the chat offers the level for these three as one to try. It was not verified against the live API.

### Which levels a model has

The table above says what a company can be asked for. Not every model takes every level. AMC goes by the first of these that says something:

1. What the company's own list of models says. xAI, OpenRouter, DeepSeek and Anthropic name the levels there.
2. What the program on your computer says about the model. AMC asks Ollama at the address you chose (`POST /api/show`). For llama.cpp it uses `GET /props`.
3. The pages of the companies, read on 2026-12-25: [xAI](https://docs.grok.com), [Mistral](https://docs.mistral.ai), [Groq](https://console.groq.com/docs/reasoning), [OpenAI](https://developers.openai.com/api/docs/guides/reasoning), Anthropic and Google.

Where nothing names a level, the chat offers a few to try, and your usual choice does not count for that model. This is so for Together, Fireworks and vLLM. AMC refuses a level that a model is known to lack before it sends anything. "Very hard" is offered from Grok 4.6 on, because Grok 4.5 takes it as "Hard" without a word. Only Grok 4.3 can answer without thinking. LM Studio names no way to set the level, so the AI decides there. None of this was verified with a key.

The first line of "How hard the AI thinks" names the level that the AI takes by itself, for example "The AI decides (Medium)", where its company says which. The button that opens the box says the level that you chose.

In `amc chat`, `/effort high` changes the level from the next question on, and `/effort auto` lets the AI decide again. When you go to another model of the same company with `/model` and it does not have your level, AMC leaves the level out and says so.

### The same question once more, with more thinking

Under the last answer of a chat with only words, choose **More**, **Ask another AI**, **The same AI, thinking harder**. AMC asks the same question at the next level that the model has, up to the highest one allowed here. Both answers stand side by side with their levels, and you take one. The chat goes on with the level of the answer that you took. The line is missing when the AI thinks as hard as it can already, or when AMC does not know its levels. The second question costs about as much again, or more.

**Record details** shows how many tokens went into thinking for Claude too, when Anthropic reports it.

### The highest level that an owner allows

An owner can set the highest level for everybody in a workspace: Settings, **AIs and thinking**, Pro, "Highest level of thinking", or in a terminal:

```bash
amc settings set ai.highest-thinking medium
```

The value stands in the signed `.amc/ops-policy.yaml` under `opsPolicy.ais.highestThinking`. A higher one needs `--yes`. An organisation sets one for a whole computer with `thinking.highest` in its [managed policy](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/MANAGED_POLICY.md). The lower one of the two counts.

- The chat offers only the levels up to this one and says who set it.
- AMC checks every request of a model again before it records one. A higher `--effort` or `--reasoning-effort` is refused, and so is `--thinking-budget`, because a number of tokens cannot be compared with a level.
- When nobody chooses a level, AMC asks for the highest one allowed, unless the AI stays below it by itself.
- A chat that began with a higher level goes on with the highest one allowed. The signed request holds the level that was sent.
- An AI whose lowest level is higher is refused.
- AMC cannot limit an AI whose level it cannot set, for example with a ChatGPT plan, LM Studio or Azure. For a model of Ollama, vLLM or llama.cpp that says nothing about its levels, AMC sends none either. The list of allowed AIs decides whether such an AI may be used.
- When the signature of the file does not check out and a level stands in it, AMC asks no AI whose level it can set until an owner signs the file again.

### A summary of the thinking

In a chat AMC can ask for a few lines about what the AI thought, on the page Chat and in `amc chat`. The setting `chat.summary` says when: as usual, always or never. `--thinking-summary usual|always|never` says it for one start of `amc chat` or `amc agent-loop run`. Without that switch `amc agent-loop run` asks for none, and `amc ask` asks only with `--set chat.summary=always`.

| AI | What AMC sends | As usual |
| --- | --- | --- |
| Claude 4.6 and later | `thinking: {type: "adaptive", display: "summarized"}`, only when this Claude thinks anyway or you chose a level | yes |
| Gemini 2.5 and later | `thinkingConfig.includeThoughts: true`, not when thinking is off | yes |
| GPT 5 and later, OpenAI's newer way | `reasoning.summary: "auto"` | no, only with "Always" |
| Other AIs | nothing | |

Asking does not switch the thinking on. Anthropic and Google count the whole thinking, with or without a summary. OpenAI wants to check some organisations before it gives summaries, and refuses the whole question until then. AMC then says so and offers one button that asks again without a summary. It does not do that by itself.

The company writes the summary. It says what the AI thought about, and the signed record keeps it as a part of the thinking. What the AI did stands in the steps. **What it was thinking** above an answer opens it, with Pro, or when the settings show every step. In `amc chat`, Ctrl+T shows it while the AI works, and `/show thinking` shows it afterwards. A chat that you open again asks as it did when it began. A private chat has no summary from GPT, because AMC could not delete it with the chat. When OpenAI refuses in the terminal, AMC names the way: `amc chat --thinking-summary never`. Other editors get no summary from this setting. Read on the pages of the companies on 2026-12-25, not verified with a key.

### Room for thinking and the answer

Thinking counts toward the length of an answer, so a chat gets more room when the AI thinks harder. A length that you chose (`chat.max-tokens`) counts first. Without one, an answer may take 16,384 tokens, 32,768 from "Hard" on, and 64,000 at "As hard as it can". AMC takes the smallest of three numbers: this one, the longest answer of the model, and what the signed numbers of the folder leave. The longest answer comes from the company's own list of models when AMC has read it, else from AMC's catalog. A model that nobody describes gets 8,192. When the company's list says how much a model reads at once, one answer takes at most a quarter of that, so the chat has room too. Ollama, LM Studio and llama.cpp end an answer where their memory ends, so there it may take half. In a folder, one answer takes at most a quarter of the tokens for one minute, but never less than 16,384 for that reason, and at most the longest answer in a signed price. The number stands in the signed record of each request. An open chat keeps its number. A copy of a chat with a new level gets the room for that level. One text of an answer also has to fit into one signed record (`retention.maxPayloadBytesPerEvent` in `.amc/ops-policy.yaml`, 64 KiB by default). A longer text ends there, and AMC says that the answer reached its limit, so you can go on. A longer thinking text keeps its beginning. A tool call that is too long does not run, and the AI is asked for a shorter one.

What a company's list, or a program on your computer, says about its models (levels, the usual level, whether a model can answer without thinking, the longest answer, how much it reads at once, and the day on which it ends) stays in `state/model-abilities.json` in the AMC home. The file holds names of models, levels, numbers and days. It holds no key. Without it AMC uses its own tables.

AMC shortens a long chat before the memory of the AI is full, so it needs the size of that memory. It looks in its own list of models first, then at the size that you typed (`ai.memory-size`), then in the company's list. OpenRouter and Gemini name the size there. For a model outside AMC's own list, AMC shortens at 80 percent. It shortens sooner when the next answer would no longer fit, because most companies count the room for the answer as part of that size. A new chat keeps the size that it starts with.

For an AI on your computer AMC asks its program:

- **Ollama** gets the size as `num_ctx` when AMC knows it. For a local model AMC allows 1,024 tokens per GB of memory, for example 16,384 with 16 GB. This estimate ranges from 8,192 to 65,536. A `num_ctx` of 8,192 or more in the model's own file takes precedence over that estimate. AMC caps both at the size the model reports. Your own `ai.memory-size` takes precedence even when automatic shortening is off. A larger number needs more memory.
- **LM Studio** and **llama.cpp** say for how many tokens they loaded the model, and **vLLM** says it in its list. AMC shortens a chat by that number. When it is below 8,192, AMC does not shorten the chat, because its own words and tools take about 3,000 tokens and it would have to do so after every answer. `amc chat` then says so at the start and names the way to more.
- When a program does not say it, you type the size.

New Ollama requests use `ollama-chat@2` and send `truncate: false`. This asks Ollama to refuse an overfull chat. A server that ignores this setting may drop the beginning. AMC can still check requests recorded with version 1.

With automatic shortening on, AMC can [try a shorter request once](AGENT_LOOP_CONTINUITY.md#when-a-request-is-too-large-for-the-model). A local chat can leave out earlier answers first and the short form last. Your words stay, and the screen and record keep every answer.

The limits above still hold: on Anthropic, `off` is `thinking: {type: "disabled"}` and the other levels are `output_config.effort`, both subject to the per-model rules above (a level that a model lacks is refused; `off` is refused on models that cannot turn thinking off). Ollama documents that some models ignore `think: false` and that `max` needs a recent server; AMC sends what the table says and the server's answer stands.

## Prompt caching

- Anthropic: `cache_control` breakpoints on the system text, the last tool and the last block of the last message since `anthropic-messages@2`; `--cache-retention long` pins `anthropic-messages@7` (`@5` before HP-53), which marks those breakpoints `ttl: "1h"`. Usage records `cache_read_input_tokens` and `cache_creation_input_tokens` as disjoint counts; the 5m/1h `cache_creation` detail is not recorded yet.
- OpenAI Chat and Responses: automatic caching; `cached_tokens` becomes `cacheReadTokens` (subtracted from `prompt_tokens`, refused when inconsistent); Responses also reports cache writes. `--cache-retention` pins `openai-chat@5` / `openai-responses@6`, which send a deterministic `prompt_cache_key` for the stable prefix and `prompt_cache_retention` `in_memory` (short) or `24h` (long).
- DeepSeek `prompt_cache_hit_tokens`/`miss`, Gemini `cachedContentTokenCount` and Ollama's optional count are recorded as reported; a missing count stays unknown, never zero.
- `--cache-retention` is refused for every other route, including the pi-ai routes and the OpenAI-compatible and Azure routes that share the OpenAI encoder: admission is keyed by adapter id (`anthropic-messages`, `openai-chat`, `openai-responses`), so the named compat and Azure routes never receive retention keys under a signed header that claims a retention they may ignore. The exception is deliberate and operator-made: `--provider openai --base-url <foreign origin> --credential <ref>` keeps OpenAI's adapter id, so it keeps retention too (and OpenAI's catalog identity); pointing the `openai` route at a server that is not OpenAI's wire is the operator's claim, and the signed header records the origin.
- For chats the setting `chat.cache` says the same: `longer` keeps the beginning of a chat ready for an hour with Claude, and for a day with the GPT models that take `24h` (GPT 4.1 and GPT 5 to 5.5). In `amc chat` it stands in for `--cache-retention long` when nobody typed that flag. An hour with Claude costs twice the usual price once, and each further question then pays a tenth or less for these words. GPT 5.6 and later keep 30 minutes by themselves, and AMC does not ask them for more yet. A chat with the web, work in the background and a workspace with a signed limit in dollars keep the usual time.

Per-request cache reads, the request hit rate and the token read share are reported by the run report, `amc session show` and chat (`docs/NATIVE_PROVIDER_CACHE_REPORT.md`).

## Faster answers for more money

Two companies sell a faster way of the same model. In a new chat choose "Faster, for more money" (the button with the sliders, Pro), or start with `amc chat --fast` or `amc agent-loop run --fast`. It counts for that one chat, it cannot be kept for all new chats, and a copy of the chat answers at the usual speed. A program that an AI runs cannot choose it.

| Company | Models | What AMC sends | Price |
| --- | --- | --- | --- |
| Anthropic | Claude Opus 5.5, Fable 5.2, Mythos 5.2 | `speed: "fast"` | 2 times the usual price |
| OpenAI | GPT 5.1, 5.2, 5.4, 5.4 mini, 5.6, 6, 6.1, 6.2 and 6.3 | `service_tier: "fast"` | 2 times the usual price |
| OpenAI | GPT 5.5 | `service_tier: "fast"` | 2.5 times the usual price |

The models and prices come from the pages of both companies ([Anthropic](https://platform.claude.com/docs/en/build-with-claude/fast-mode), [OpenAI](https://developers.openai.com/api/docs/guides/fast-mode)), read on 2026-12-25. AMC has not tried either way with a real key.

The answer says at which speed it ran, and the signed record keeps that as `usage.speed`. The estimated cost is multiplied only when the company says that the faster way ran. When it says nothing, the cost stays unknown. When the company has no room for faster answers, AMC says so and offers the usual speed. It never changes the speed by itself, except where a rule of the workspace came after the chat: then the chat goes on at the usual speed.

An owner can switch it off for everybody with `amc settings set ai.fast-way off`. The value stands in the signed `.amc/ops-policy.yaml` under `opsPolicy.ais.fastWay`. A workspace with a signed limit in dollars does not use it, because AMC does not know the price well enough for that.

## Fine values: temperature, top-p, top-k and seed

These numbers say how freely an AI chooses its words. In a chat open the button with the sliders and then "Fine values" (Pro). It is there only for an AI that uses them, with the fields that it uses. `amc settings set chat.temperature 0.2` sets the usual value for new chats (`chat.top-p`, `chat.top-k` and `chat.seed` work the same way), and `--temperature`, `--top-p`, `--top-k` and `--seed` set one run of `amc agent-loop run` or one `amc chat`. Without a value AMC sends none, and the AI decides.

| AI | Temperature | Top-p | Top-k | Seed |
| --- | --- | --- | --- | --- |
| Ollama, LM Studio, vLLM, llama.cpp | 0 to 2 | yes | yes | yes |
| Fireworks | 0 to 2 | yes | yes | yes |
| Together | 0 to 1 | yes | yes | yes |
| Groq | 0 to 2 | yes | no | yes |
| Mistral | 0 to 1 | yes | no | yes, sent as `random_seed` |
| DeepSeek, only with "No thinking" | 0 to 2 | only the Pro model | no | no |
| GPT 4, 4.1 and 4o | 0 to 2 | yes | no | only in OpenAI's older way |
| Claude, Gemini, GPT from 5 on, xAI, OpenRouter | no | no | no | no |

Google says that Gemini from 3.5 on ignores these numbers, and asks to leave them alone for Gemini 3. The newest models of Anthropic and the thinking models of OpenAI refuse them. For xAI and OpenRouter AMC does not know which model uses them, so it offers none. Mistral recommends a temperature of 0 to 0.7, and AMC lets you go up to 1. The table was read on the pages of the companies on 2026-12-25. AMC has not tried it with a real key.

A usual value that an AI does not use stays out of its chats. A flag that an AI does not use is refused before anything is sent. The signed record of a chat keeps each value, and the signed request shows it as it was sent. The same seed can give the same answer again, but the company does not promise it.

## Retries and provider delays

A reply the provider's own field marks as refused or filtered fails the request with code `REFUSAL`, which the default retry policy does not retry (HL-49): Anthropic `stop_reason: "refusal"`; on the `openai-chat` decoder a `content_filter` finish or a `refusal` delta; DeepSeek `content_filter` and a `refusal` delta; Gemini finishes `SAFETY`, `RECITATION`, `BLOCKLIST`, `PROHIBITED_CONTENT`, `SPII` and `IMAGE_SAFETY`, a blocked prompt and a blocked safety rating; Responses ended incomplete with reason `content_filter`, and a Responses refusal content part. Other unsupported finishes keep `INVALID_REQUEST`. On the Anthropic route, `agent-loop run` with such a reply now ends the turn as an error, prints the `REFUSAL` guidance and exits 1; before, the reply counted as a normal answer and the run exited 0. A 404 is `MODEL_UNAVAILABLE`, also not retried, when its body is the provider's missing-model error: OpenAI (chat and Responses) `error.code` `model_not_found`; Anthropic `not_found_error` whose message is `model: <id>`; Gemini `error.status` `NOT_FOUND` with a message starting `models/<id> is not found`; DeepSeek `error.message` `Model Not Exist`. A 404 that only mentions a model stays `HTTP_404`. These wordings are taken from the providers' documented fields and were not checked against live replies.

Each route freezes a retry policy at registration (`normal`: 5 retries of `EMPTY_RESPONSE`, `RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT` with 500 ms to 10 s jittered backoff; or `always`). The loop retries at the request boundary inside one step and writes a signed `loop/retry` row before each wait.

- `--max-retries <n>`, `--retry-max-delay <ms>` and `--retry-max-provider-delay <ms>` (TypeScript SDK: `maxRetries`, `retryMaxDelayMs`, `retryMaxProviderDelayMs`; Python SDK: `max_retries`, `retry_max_delay_ms`, `retry_max_provider_delay_ms`) set that policy from the command line on run, chat (forwarded to each turn), acp, schedules and the pi-ai routes; `--max-retries 0` gives up on the first failure. Each flag is bounded where it is parsed and the refusal names the flag: `--max-retries` 0 or more, `--retry-max-delay` 500 (the initial delay) through 2147483647, `--retry-max-provider-delay` from the local ceiling (`--retry-max-delay`, default 10000) through 2147483647.
- A provider's `Retry-After` (delta seconds or HTTP date) is honoured verbatim up to the route's provider ceiling, `backoff.maxProviderDelayMs` (`--retry-max-provider-delay`; default max(60 s, `maxDelayMs`)), which is separate from and never below the local backoff ceiling. A longer hint is clamped to the provider ceiling and the signed reason says so (`asked for 86400000ms, clamped to the route's 60000ms provider ceiling`). The loop has no turn deadline of its own, so the 60 s default applies where nothing else waits on the run: `agent-loop run` and the schedules runner, where the worst-case wait per step is 5 × 60 s with the default 5 retries. `amc acp` defaults the provider ceiling to the local one instead (`--retry-max-delay`, 10 s unless set), because every ACP client has a prompt deadline the child cannot see: the TypeScript SDK's `timeoutMs` and the Python SDK's `timeout` are each 120 s by default, and a client that times out fails and ends the child. Studio knows how long its answers may take, so a chat on the page raises the ceiling to 60 s. The default keeps the worst case at about 50 s of waiting inside those deadlines. An ACP client raises it with `--retry-max-provider-delay` (TypeScript SDK: `retryMaxProviderDelayMs`, which the SDK always forwards, defaulting to `retryMaxDelayMs`, else 10 s), and should raise its own timeout with it. A clamped wait retries early and may meet the same 429, so the typed `RATE_LIMIT` ending after the retry budget is the bound, not a client timeout.
- On a 429 without `Retry-After`, the wait is read from the rate-limit reset header whose remaining counter the provider reports as 0: `x-ratelimit-reset-requests` / `x-ratelimit-reset-tokens` (durations such as `6m0s`, `1.5s`, `20ms`) or `anthropic-ratelimit-{requests,input-tokens,output-tokens}-reset` (RFC 3339). When several counters are exhausted the longest wait is taken; when none is, nothing is inferred and local backoff applies. The recorded failure names the header in `providerDelayHeader` beside `providerRetryAfterMs`, so a derived wait is never signed as a `Retry-After` the provider never sent; the `loop/retry` reason repeats the header name.
- A terminal condition that arrives as a 429 (a spend cap) still retries up to the budget with waits bounded by the provider ceiling; quota wording in the body is classified `QUOTA` and not retried.

Without a fallback list, a step retries on the exact route it pinned, and an exhausted budget ends the turn with the typed error and a provider-outage incident when the session journaled actions.

For chats two settings say the same: `chat.retries` (0 to 10 tries more, 5 to start with, 0 means never) and `chat.longest-pause` (10 to 300 seconds, 60 to start with). In `amc chat` they stand in for `--max-retries` and `--retry-max-provider-delay` when nobody typed those, and a chat that goes on keeps what it had. AMC's own pauses stay at 10 seconds or less. The number counts for a busy service: a silent AI is asked again once at most, and never when you chose 0. A chat that searches the web and work in the background ask once, so that nothing is paid twice. For a ChatGPT plan and the AI of this Mac, AMC decides. Each try can cost money.

### A silent AI

AMC waits this long for an AI that sends nothing, before its first word and between two words:

| Where | When AMC decides |
| --- | --- |
| A chat, `amc chat` and `amc agent-loop run` | 5 minutes |
| The same from "Hard" (`--effort high`) on, or with an AI on this computer | 15 minutes |
| A chat that searches the web | 2 minutes for the connection, 3 for the first word, 5 between two words |

`chat.patience` changes this for chats: 5, 15 or 60 minutes. In the terminal `--patience <minutes>` takes any number from 1 to 60. A chat of the console asks a silent AI once more, so the longest wait is twice the time. A chat that searches the web asks once. The time limit for the whole answer still counts. The signed record of a failed request says how long AMC waited. Other editors that use `amc acp` keep the shorter times of 30 and 60 seconds, because AMC cannot see how long they wait.

## History sent back with a request

Every model request is rebuilt from signed rows, and `agent-loop verify` rebuilds it again later and compares the bytes with the digest the signed `request/header` row commits to. Which rows become history is therefore versioned as a history rule, recorded in each `request/header` row as `historyRule` (absent means rule 1). A session keeps the rule of its first request for its whole life: a new session starts on rule 2, a session recorded before rule 2 existed stays on rule 1 when a newer build resumes it, and verification reports a session whose requests record different rules. Each request is rebuilt under the rule it recorded, so a session recorded under rule 1 still rebuilds byte for byte.

Under both rules, thinking from a Chat Completions server is never history, and neither is DeepSeek's thinking in a request without tools. Rule 2 differs from rule 1 in three ways:

- A reply that a failed request left behind (cut off by a transport error, a cancel or a timeout) is not sent as history when the loop asks the same request again (a signed `loop/retry` row with decision `retry`, or a context-window recovery decision `retry`, naming that failure). The retry is built from the history before the failed attempt (HP-54). The partial reply stays in the signed record, and `amc session show` labels it as cut off and not sent back. Under rule 1 it was sent back as history, which is why the change is versioned. A tool call that a failed request left behind is never sent as history, whether or not the loop asks again: it never ran, so it has no result, and a request holding a tool call without its result is refused by the provider.
- A thinking block from an Anthropic request is history only within the current turn, where it goes back with its recorded signature; thinking blocks of earlier turns are omitted (HP-53, above).
- When a chat is copied (`--fork-from`), the thinking of its AI is copied too, and a signed row with `copiedThought` marks it as part of an earlier answer. The next request holds it only when the same provider answers in a format that takes the whole text back: DeepSeek when tools are offered, and Ollama. Every other AI gets the conversation without it, and no provider gets the thinking of another provider's AI. A copy made before this mark existed is read as before: AMC refuses to send its thinking and sends no request.
- A copied step of Ollama has a signed row with `copiedCall` beside it: the model that took the step, and the name of the function as that model wrote it. AMC reads both in the old chat, with the checks of a request, before the new chat exists. The step goes back only to that model.
- A copied picture or text that belongs to the question before it says `sameMessage` in its own signed row. So the questions of a copy keep their numbers.

## Fallback routes

A signed preset in `.amc/agents.yaml` may list fallback routes, in order (at most four, each a provider the preset does not already name; `baseUrl` and `credential` are optional and default as `--provider` defaults them; `credential` is a reference name, never a value). An example (the model names are examples):

```yaml
fallbacks:
  - providerId: openai
    model: gpt-5.1
  - providerId: ollama
    model: llama3.3
```

`agent-loop run --preset <id>` (and chat, which runs it per turn) builds every listed route before any session opens, with the same `--max-tokens`, reasoning and `--effort` flags and the same credential check as the first route; one that cannot be built refuses the run in words. A `--provider` or `--model` that changes the first route, or a `--base-url` other than the provider's default, refuses a preset with a list. The stand-in model and the pi-ai routes cannot be on a list. The list is part of the session's composition digest, so a resume runs under the same list or is refused. The list is also part of the model in the agent's version manifest, so session-open admission (lifecycle reassessment and change envelopes) covers every listed route: adding or changing a list is a model change, and an envelope that admits one model never admits a list. A workspace under an active compiled plan refuses a list before any session opens, because no plan names fallback routes yet.

The session moves to the next route only when the route in use clearly did not take the step's request, after its retry policy gave up: no attempt of the step on that route got an HTTP 2xx status line or produced any output, and the attempt given up on never opened a connection (the same "connection never opened" fact budgets use to count a request as costing nothing), or was answered 503 or 529 (unavailable, overloaded), or 429 classified as a rate limit (never quota). Not 500, 502 or 504, and not a timeout after the request was sent: the provider may already have processed or billed the request, and a gateway may map a refusal to 502. Never on a refusal: a credential, quota, invalid-request, context-window, data-flow, residency, budget or content refusal ends the turn as before. A cost or token run limit is checked before a move sends its new request; a limit already reached (or a cost the limit cannot see) stops the run instead.

The move is sticky for the session. Every later request goes to the route moved to: the next turn, a resumed or continued session, compaction summaries, validation repair (which never moves itself), and sub-agent, workflow and schedule children spawned later, which are given that route. A person starts a new session to go back to the first route. Forking a session that moved is refused, because the fork would have to replay two providers' history on its first route. Every move is a signed `NATIVE_ROUTE_FAILOVER` switch row naming the route it leaves, the route it takes, the failure class and the failed request; each run's signed `NATIVE_ROUTE_PLAN` row names the list and the route the run starts on. The live output and `amc session show` say it in words, and the session verifier refuses: requests on two routes without a declared list, a request on any route other than the one in use, a later list that differs, a switch that cites anything but the latest failure on the route it leaves, a failure the rule does not allow or a step that route took, a switch that jumps a route without a skip row for it, a skip row citing a failure the session did not record, and a move backwards.

Each candidate passes the same admission as a first request. The residency check of its destination runs before it is chosen. Data flow, capability and history replay are checked when its first request is prepared: an encoder never receives reasoning another provider produced (every reasoning and tool-call part carries the provider that produced it), and another provider's tool call ids go only to the Anthropic encoder, which checks them against the pattern its Messages API reference gives (`^[a-zA-Z0-9_-]+$`); the OpenAI Chat reference documents no id format, so OpenAI, compatible, DeepSeek, Ollama and Gemini routes refuse them. A candidate refused by any of these is passed over with a signed `skip` row and never sent anything; a budget or credential refusal at dispatch ends the turn. A kill switch ends the step. With the `normal` retry mode a step sends at most (1 + fallbacks) x (max retries + 1) requests, and a session moves at most as many times as it has fallbacks (four). After a move, compaction measures against the new route's context window when its catalog entry has one, and keeps the window in use otherwise.

Prompt cache: the provider cache stays with the route the session left. The first request on the new route pays for its whole prompt, and the cached prefix of the first route is not used again in that session.

## Model catalog and cost

In Studio, **Review this run** shows an example cost before you enter a one-time API key. The example uses 1,000 tokens sent and 250 returned. The provider counts your actual text, reasoning, cache and other services. Check the bill in your account. A ChatGPT plan, a local server and a pasted answer have no API quote in this flow.

We reviewed these standard text listings on 14 December 2026, those of `claude-sonnet-5-6`, `claude-opus-5-6` and `claude-fable-5-2` on 24 December 2026, and those of the GPT-6 and Gemini 4 models and `gemini-3.5-flash-lite` on 25 December 2026. AMC matches the provider, protocol and model. An account may have a different rate or lack access to a listed model.

| Provider | Exact model names | Sources and limits |
|---|---|---|
| OpenAI | `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`, `gpt-5.4-mini`, `gpt-4o`, `gpt-4o-mini` | [API prices](https://developers.openai.com/api/docs/pricing). A GPT-6 question with more than 272,000 input tokens uses the higher rates for all of its tokens. The rate for writing to the cache is the one for 30 minutes. [5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini), [4o](https://developers.openai.com/api/docs/models/gpt-4o) and [4o mini](https://developers.openai.com/api/docs/models/gpt-4o-mini). Both 4o listings end before the [announced shutdown](https://developers.openai.com/api/docs/deprecations) on 14 January 2027. |
| Anthropic | `claude-haiku-5-5`, `claude-sonnet-4-6`, `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-sonnet-5-6`, `claude-opus-5-6`, `claude-fable-5-2` | [Claude API prices](https://platform.claude.com/docs/en/about-claude/pricing). Haiku uses the lower band through 100,000 input tokens including cache reads and writes. A cache write without a known rate leaves the cost incomplete. |
| Google | `gemini-4-carbon`, `gemini-4-neon`, `gemini-helium`, `gemini-3.8-flash`, `gemini-3.5-flash-lite` | [Standard paid prices](https://aistudio.google.com/docs/pricing). The second listing of `gemini-3.8-flash` starts on 1 January 2027. From 12 January 2027 Google charges for writing to the cache of the Gemini 4 models. From then on AMC leaves their cost incomplete when an answer does not say how much was written. |
| DeepSeek | `deepseek-flash`, `deepseek-v4-pro` | [Peak and off-peak prices](https://api-docs.deepseek.com/quick_start/pricing/). When the API reports [cache hits and misses](https://api-docs.deepseek.com/guides/kv_cache) for the whole prompt, AMC can give a range. The provider determines the billing period. |

A matching request header records the model metadata, date, source and digest. Replay uses the saved rates. Older models may retain context hints for compaction. A missing, future, expired or over-90-day listing has no price for a new request. Review again if the quote or task changes.

For [OpenAI models before GPT-5.6](https://developers.openai.com/api/docs/guides/prompt-caching) and [Gemini 3.8 implicit caching](https://aistudio.google.com/docs/caching?generate-content=true), the reviewed token prices have no separate write surcharge. A pinned listing can use the native decoder’s full split between ordinary input and cache reads. A missing cache read count still leaves an estimate incomplete.

A complete charge from the provider takes precedence. AMC labels estimates separately. Missing counts stay unknown. A partial subtotal never becomes the price for a whole request. Estimates grant no spending authority. Use signed budget policy and provider limits. Offline routing helpers skip unknown latency or quality when they need those values. A live session follows the signed fallback rules above.

`src/product/modelPricing.catalog.json` supplies the rates. After building, run `node scripts/check-model-pricing.mjs` with an external Ed25519 signature in `AMC_PRICING_SIGNATURE_FILE` and a separately trusted public key in `AMC_PRICING_PUBLIC_KEY_FILE`. The signature covers the catalogue’s canonical data. It cannot establish what the provider charged. Library integrations can attach operator-reviewed facts through `LlmRouteConfig.reviewedModels`.

## Listing a provider's models

`amc models list` shows the AIs this computer can use: the models of every company whose key AMC has, and of the model servers that run here (Ollama, LM Studio, vLLM and llama.cpp). Behind each name stand the price for a million tokens, how much the model reads at once, whether it looks at pictures, and the day its company switches it off, when a company announced one. Words narrow the list (`amc models list opus`), and `--provider <company>` asks one company or program only. A company without a key is not asked. A company that does not answer, and one that AMC has no list for (Together, Fireworks), is named with the reason. The prices come from AMC's own list, with the day AMC checked them and the page where they stand. AMC shows no price that it does not know, and none that it checked more than 90 days ago. `--json` prints the whole list for a program. Nothing is kept, pinned or routed.

With `--protocol`, `--base-url` or `--credential`, or with `--provider` and `--json` together, the command prints one provider's own list as it is, for `anthropic`, `openai`, `openai-responses`, `gemini`, `deepseek`, `groq`, `mistral`, `xai` and `openrouter`. AMC reads up to ten pages, for ten seconds together. The result is advisory: it is labelled `trust advisory, model support not-probed`. Another provider, such as `together` or `fireworks`, is refused before a request is sent.

`amc chat --ai <company>/<model>` begins a chat with one of them, for example `amc chat --ai ollama/llama3.2`. In a chat, `/model` shows the same list: your own order first, then the AIs of your last chats, then the rest.

The Studio page gets its lists through `POST /api/v1/a4/connections/keys` with `{"action":"models","provider":"<id>"}`, also for the model servers on this computer. That list leaves out models that cannot chat (embeddings, speech, pictures only) and names one model to start with, by a rule per company in `src/llm/companyModels.ts`: the newest model of the company's strongest general line that is no preview and whose end is not announced. A model of a server on this computer also has `leaves`: `true` when the server says that the model runs elsewhere, as Ollama does for its cloud models; `false` when it says that the model runs here; `null` when it does not say.

## Structured output and token counting

Tool schemas are the only schema-constrained channel. `response_format`, Responses `text.format` and Gemini `responseSchema` have no surface (deferred, D-03). There is no local or remote token counting; context pressure for compaction uses the previous request's reported prompt tokens (deferred, D-04).

## Credentials

Routes hold credential references, never values (`src/credentials/credentialRef.ts`); `amc credentials list|describe|set|unset` manage the layered local store. A reference appears in route config, argv and signed rows; its value is resolved per request and never recorded.
