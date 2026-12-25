# Try AMC with an agent

**New to agents?** In Studio, choose **Build an agent** and try a fictional industry task. You can review the request before a model sees it.

**Already writing code?** [Run one small task through AMC](frameworks/README.md). Start with the standard Python example and a model on your computer. Then choose LangGraph, LangChain, OpenAI Agents, Claude Agent SDK, Google GenAI, LlamaIndex, CrewAI, OpenHands, Strands, PydanticAI or Microsoft Agent Framework.

The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.

## Other starting points

- [Echo a message](hello-agent/README.md) to see what a program with no model call leaves behind.
- [Run a trusted command](generic-cli/README.md) with process capture.
- Use the native task SDK in [Node](sdk/quickstart.mjs) or [Python](../sdk/python/README.md).
- [Inspect a browser and a demo database](mcp-browser-and-database/README.md) with separate grants.
- [Read about Claude Code](claude-code/README.md) or [the OpenClaw launcher](openclaw/README.md).
- See the [LangChain shell example](langchain-rag-amc/README.md), [CrewAI shell and CI example](crewai-amc-github-actions/README.md), [OpenClaw shell example](openclaw-amc-baseline/README.md) or [chatbot comparison](openai-compatible-lite-score/README.md).

## Older examples

[AutoGen](autogen/README.md) and [Semantic Kernel](semantic-kernel/README.md) are retained for reference. Neither historical program was qualified in this check. The standalone moderation, pipeline and legal bots illustrate older modules. Keep them away from production data.

See [adapter capabilities](../docs/ADAPTER_COMPATIBILITY.md) for the difference between detecting a runtime, observing a request and enforcing a control.
