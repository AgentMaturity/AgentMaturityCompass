# LangChain for Node through AMC

The TypeScript program runs under Node.js 22.23.1. AMC checks the model traffic. It cannot infer which local chain operations happened.

First follow [the setup guide](../frameworks/README.md) to start AMC in a fresh workspace and set `AMC_EXAMPLES` to this checkout's `examples` folder. Use fictional data and keep provider credentials in the gateway process. Use a fresh Python environment for each dependency set.

## LangChain for Node

[Read the program](../langchain-node/index.ts). The local protocol check recorded two model requests and two responses.

```bash
npm install --prefix "$AMC_EXAMPLES/langchain-node" --ignore-scripts --no-audit --no-fund --package-lock=false
amc adapters configure --agent default --adapter langchain-node --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter langchain-node -- node "$AMC_EXAMPLES/langchain-node/index.ts"
```

The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.
