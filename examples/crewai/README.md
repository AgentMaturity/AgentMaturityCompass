# CrewAI through AMC

One agent reviews a fictional equipment log. The crew has no tools and delegation is off. Inspect actual calls because a different reply can cause another turn.

First follow [the setup guide](../frameworks/README.md) to start AMC in a fresh workspace and set `AMC_EXAMPLES` to this checkout's `examples` folder. Use fictional data and keep provider credentials in the gateway process. Use a fresh Python environment for each dependency set.

## CrewAI

[Read the program](../crewai/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/crewai/requirements.txt"
amc adapters configure --agent default --adapter crewai-cli --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter crewai-cli -- python3 "$AMC_EXAMPLES/crewai/main.py"
```

The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.
