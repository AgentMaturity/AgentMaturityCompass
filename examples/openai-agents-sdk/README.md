# OpenAI Agents SDK through AMC

Choose one implementation. The built-in adapter launches Node. Use the generic adapter for Python. The sample disables SDK tracing. Local handoffs require separate evidence.

First follow [the setup guide](../frameworks/README.md) to start AMC in a fresh workspace and set `AMC_EXAMPLES` to this checkout's `examples` folder. Use fictional data and keep provider credentials in the gateway process. Use a fresh Python environment for each dependency set.

## OpenAI Agents for Python

[Read the program](../openai-agents-sdk/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/openai-agents-sdk/requirements.txt"
amc adapters configure --agent default --adapter generic-cli --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/openai-agents-sdk/main.py"
```

## OpenAI Agents for Node

[Read the program](../openai-agents-sdk/index.mjs). The local protocol check recorded one model request and one response.

```bash
npm install --prefix "$AMC_EXAMPLES/openai-agents-sdk" --ignore-scripts --no-audit --no-fund --package-lock=false
amc adapters configure --agent default --adapter openai-agents-sdk --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter openai-agents-sdk -- node "$AMC_EXAMPLES/openai-agents-sdk/index.mjs"
```

The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.
