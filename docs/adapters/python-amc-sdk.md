# Python standard library through AMC

These instructions apply to the current source checkout. Follow [workspace and credential setup](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md) first. Each configuration replaces the adapter profile for the test agent.

**Local check on 14 December 2026.** The standard library example ran against a local Qwen3 4B Instruct model. The [integration checks](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/tests/integrationRecipes.test.ts) also cover a simulated endpoint.

This historical adapter ID starts a Python process. The example uses the standard library. See the [native Python SDK](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/sdk/python/README.md) for building native agent tasks.

## Python

[Read the program](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/python-amc-sdk/main.py).

```bash
amc adapters configure --agent default --adapter python-amc-sdk --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter python-amc-sdk -- python3 "$AMC_EXAMPLES/python-amc-sdk/main.py"
```

**What to check.** In Studio, open **Records**. Look for the program start and exit, captured output and any gateway request and response. AMC scrubs the lease from the two output streams and applies the workspace rules. Arguments and output can still carry private data. Run trusted code with fictional inputs.

[Check the capabilities of your installed version](../ADAPTER_COMPATIBILITY.md). Detection checks an executable or host runtime. It does not establish tool control or a working model connection.
