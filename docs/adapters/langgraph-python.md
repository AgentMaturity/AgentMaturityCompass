# LangGraph for Python through AMC

These instructions apply to the current source checkout. Follow [workspace and credential setup](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md) first. Each configuration replaces the adapter profile for the test agent.

**Evidence from 14 December 2026.** The optional [integration checks](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/tests/integrationRecipes.test.ts) used the installed library and a local model endpoint with a scripted response. The ordinary suite runs a small stand-in process. Neither test establishes access to your provider account.

The example makes two model calls. AMC also ran the planner and executor against a local Qwen model. The gateway cannot reconstruct the graph, state transitions or local tools from those requests.

## Python

[Read the program](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/langgraph-python/main.py).

```bash
python3 -m pip install -r "$AMC_EXAMPLES/langgraph-python/requirements.txt"
amc adapters configure --agent default --adapter langgraph-python --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter langgraph-python -- python3 "$AMC_EXAMPLES/langgraph-python/main.py"
```

**What to check.** In Studio, open **Records**. Look for the program start and exit, captured output and any gateway request and response. AMC scrubs the lease from the two output streams and applies the workspace rules. Arguments and output can still carry private data. Run trusted code with fictional inputs.

[Check the capabilities of your installed version](../ADAPTER_COMPATIBILITY.md). Detection checks an executable or host runtime. It does not establish tool control or a working model connection.
