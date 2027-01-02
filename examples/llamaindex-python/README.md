# LlamaIndex through AMC

The example looks up fictional notes in memory. You can inspect the model request with its supplied context. The gateway cannot independently confirm how that context was selected.

First follow [the setup guide](../frameworks/README.md) to start AMC in a fresh workspace and set `AMC_EXAMPLES` to this checkout's `examples` folder. Use fictional data and keep provider credentials in the gateway process. Use a fresh Python environment for each dependency set.

## LlamaIndex

[Read the program](../llamaindex-python/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/llamaindex-python/requirements.txt"
amc adapters configure --agent default --adapter llamaindex-python --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter llamaindex-python -- python3 "$AMC_EXAMPLES/llamaindex-python/main.py"
```

The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.
