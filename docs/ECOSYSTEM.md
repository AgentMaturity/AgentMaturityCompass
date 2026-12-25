# Supported Models & Agent Frameworks

AMC records model traffic that passes through its gateway. An adapter can start your program and issue a lease.

## Models / Providers

Configured via gateway templates + route overrides:

- OpenAI (OpenAI-compatible)
- Azure OpenAI (OpenAI-compatible)
- xAI Grok
- Anthropic Claude
- Google Gemini
- Meta Llama (hosted/local via OpenAI-compatible endpoints)
- Mistral
- Cohere
- Groq
- OpenRouter
- Together AI
- Fireworks
- Perplexity
- DeepSeek (OpenAI-compatible endpoints)
- Qwen (OpenAI-compatible endpoints)
- Any local OpenAI-compatible server (vLLM, LM Studio, llama.cpp server, Ollama OpenAI mode)
- Any custom upstream HTTP API

## Agent Frameworks / Runtimes

[Run a sample client](../examples/frameworks/README.md) and compare the request count to the [framework checks](agent-framework-compatibility.md). The launcher observes a process. The gateway observes model traffic it receives. Hook coverage depends on the [harness version](adapters/SUPPORT_MATRIX.md).

## Typical Flow

```bash
amc up
amc adapters run --agent <agentId> --adapter generic-cli -- node agent.js
amc --agent <agentId> run --window 14d
amc verify
```

Replace `node agent.js` with your program. For a gateway running on its own, start `amc gateway start --config .amc/gateway.yaml` in a separate terminal instead of starting Studio. Use its printed **Gateway URL** with the route prefix. See [older scripts that use supervise](STUDIO.md#typical-workflow).

To run the program in Docker, use a gateway address the container can reach.

```bash
amc sandbox run --agent <agentId> --route <gateway-url>/openai -- node agent.js
```

## Environment Examples (No Secrets)

These examples assume the default gateway and clients that add their own API paths. Use them in the client terminal only. Get the actual route and lease instructions from `amc connect --agent <agentId>`. A base address alone does not authenticate the agent.

```bash
export OPENAI_BASE_URL=http://127.0.0.1:3210/openai
export ANTHROPIC_BASE_URL=http://127.0.0.1:3210/anthropic
export GEMINI_BASE_URL=http://127.0.0.1:3210/gemini
export AMC_AGENT_ID=my-bot
```

Gateway injects provider auth from configured env vars; keep keys out of committed files.
