# LangChain for Node through AMC

These instructions apply to the current source checkout. Follow [workspace and credential setup](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md) first. Each configuration replaces the adapter profile for the test agent.

**Evidence from 14 December 2026.** The optional [integration checks](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/tests/integrationRecipes.test.ts) used the installed library and a local model endpoint with a scripted response. The ordinary suite runs a small stand-in process. Neither test establishes access to your provider account.

This TypeScript example uses Node.js 22.23.1. The gateway does not observe a tool that only runs inside your program.

## Node.js

[Read the program](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/langchain-node/index.ts).

```bash
npm install --prefix "$AMC_EXAMPLES/langchain-node" --ignore-scripts --no-audit --no-fund --package-lock=false
amc adapters configure --agent default --adapter langchain-node --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter langchain-node -- node "$AMC_EXAMPLES/langchain-node/index.ts"
```

**What to check.** In Studio, open **Records**. Look for the program start and exit, captured output and any gateway request and response. AMC scrubs the lease from the two output streams and applies the workspace rules. Arguments and output can still carry private data. Run trusted code with fictional inputs.

[Check the capabilities of your installed version](../ADAPTER_COMPATIBILITY.md). Detection checks an executable or host runtime. It does not establish tool control or a working model connection.
