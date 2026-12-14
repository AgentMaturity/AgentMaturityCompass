# Google GenAI for Python through AMC

Use the Google GenAI SDK and AMC's Gemini route. The separate Gemini CLI launcher takes command arguments and does not run Python scripts.

First follow [the setup guide](../frameworks/README.md) to start AMC in a fresh workspace and set `AMC_EXAMPLES` to this checkout's `examples` folder. Use fictional data and keep provider credentials in the gateway process. Use a fresh Python environment for each dependency set.

## Google GenAI

[Read the program](../gemini/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/gemini/requirements.txt"
amc adapters configure --agent default --adapter generic-cli --route /gemini --model gemini-3.8-flash --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/gemini/main.py"
```

The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.
