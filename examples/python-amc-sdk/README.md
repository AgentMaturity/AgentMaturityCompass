# Python without extra packages through AMC

This historical folder name is an adapter ID. The program uses Python’s standard library. For the native agent SDK see [the Python SDK guide](../../sdk/python/README.md). For a run without an API key use [a model on your computer](../frameworks/README.md#use-a-model-on-your-computer).

First follow [the setup guide](../frameworks/README.md) to start AMC in a fresh workspace and set `AMC_EXAMPLES` to this checkout's `examples` folder. Use fictional data and keep provider credentials in the gateway process. Use a fresh Python environment for each dependency set.

## Python standard library

[Read the program](../python-amc-sdk/main.py). The local protocol check recorded one model request and one response.

```bash
amc adapters configure --agent default --adapter python-amc-sdk --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter python-amc-sdk -- python3 "$AMC_EXAMPLES/python-amc-sdk/main.py"
```

The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.
