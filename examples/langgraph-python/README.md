# LangGraph through AMC

The planner and executor make two model calls. Graph state, transitions and internal tools are outside this gateway record.

First follow [the setup guide](../frameworks/README.md) to start AMC in a fresh workspace and set `AMC_EXAMPLES` to this checkout's `examples` folder. Use fictional data and keep provider credentials in the gateway process. Use a fresh Python environment for each dependency set.

## LangGraph

[Read the program](../langgraph-python/main.py). The local protocol check recorded two model requests and two responses.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/langgraph-python/requirements.txt"
amc adapters configure --agent default --adapter langgraph-python --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter langgraph-python -- python3 "$AMC_EXAMPLES/langgraph-python/main.py"
```

The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.
