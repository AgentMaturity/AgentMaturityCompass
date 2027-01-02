# OpenHands SDK through AMC

This example uses the SDK’s model client for a fictional question. It does not start a coding agent, a terminal or a file editor.

First follow [the setup guide](../frameworks/README.md) to start AMC in a fresh workspace and set `AMC_EXAMPLES` to this checkout's `examples` folder. Use fictional data and keep provider credentials in the gateway process. Use a fresh Python environment for each dependency set.

## OpenHands SDK

[Read the program](../openhands/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/openhands/requirements.txt"
amc adapters configure --agent default --adapter generic-cli --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/openhands/main.py"
```

The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.
