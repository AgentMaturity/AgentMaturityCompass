# Agent Framework Compatibility Matrix

Checked on 14 December 2026 in a local source build. [Start a test workspace and install one example](../examples/frameworks/README.md). Each row uses a model-only profile. The optional checks run the SDKs against a local model protocol fixture. The standard Python and LangGraph examples also ran on a local Qwen3 4B Instruct model.

| Program | Adapter | Command after profile setup | Model requests in the fixture |
| --- | --- | --- | ---: |
| [Python standard library](../examples/frameworks/README.md#python-standard-library) | `python-amc-sdk` | `amc adapters run --agent default --adapter python-amc-sdk -- python3 "$AMC_EXAMPLES/python-amc-sdk/main.py"` | 1 |
| [LangGraph](../examples/frameworks/README.md#langgraph) | `langgraph-python` | `amc adapters run --agent default --adapter langgraph-python -- python3 "$AMC_EXAMPLES/langgraph-python/main.py"` | 2 |
| [LangChain for Python](../examples/frameworks/README.md#langchain-for-python) | `langchain-python` | `amc adapters run --agent default --adapter langchain-python -- python3 "$AMC_EXAMPLES/langchain-python/main.py"` | 2 |
| [LangChain for Node](../examples/frameworks/README.md#langchain-for-node) | `langchain-node` | `amc adapters run --agent default --adapter langchain-node -- node "$AMC_EXAMPLES/langchain-node/index.ts"` | 2 |
| [OpenAI Agents for Python](../examples/frameworks/README.md#openai-agents-for-python) | `generic-cli` | `amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/openai-agents-sdk/main.py"` | 1 |
| [OpenAI Agents for Node](../examples/frameworks/README.md#openai-agents-for-node) | `openai-agents-sdk` | `amc adapters run --agent default --adapter openai-agents-sdk -- node "$AMC_EXAMPLES/openai-agents-sdk/index.mjs"` | 1 |
| [Claude Agent SDK](../examples/frameworks/README.md#claude-agent-sdk) | `generic-cli` | `amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/frameworks/claude_agent.py"` | 1 |
| [Google GenAI](../examples/frameworks/README.md#google-genai) | `generic-cli` | `amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/gemini/main.py"` | 1 |
| [CrewAI](../examples/frameworks/README.md#crewai) | `crewai-cli` | `amc adapters run --agent default --adapter crewai-cli -- python3 "$AMC_EXAMPLES/crewai/main.py"` | 1 |
| [LlamaIndex](../examples/frameworks/README.md#llamaindex) | `llamaindex-python` | `amc adapters run --agent default --adapter llamaindex-python -- python3 "$AMC_EXAMPLES/llamaindex-python/main.py"` | 1 |
| [OpenHands SDK](../examples/frameworks/README.md#openhands-sdk) | `generic-cli` | `amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/openhands/main.py"` | 1 |
| [Microsoft Agent Framework](../examples/frameworks/README.md#microsoft-agent-framework) | `generic-cli` | `amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/frameworks/microsoft_agent.py"` | 1 |
| [PydanticAI](../examples/frameworks/README.md#pydanticai) | `generic-cli` | `amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/frameworks/pydantic_agent.py"` | 1 |
| [Strands](../examples/frameworks/README.md#strands) | `generic-cli` | `amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/frameworks/strands_agent.py"` | 1 |

The test checks the program’s start and exit and counts requests on the local gateway. It cannot verify local graph transitions, handoffs, searches or the effects of tools. Real providers can produce different replies and call counts. OpenHands uses only its SDK model client here. The [AutoGen](adapters/autogen.md) and [Semantic Kernel](adapters/semantic-kernel.md) entries are historical.

For CLI launchers see [adapter guides](adapters/README.md). For proof on a specific host see [signed capabilities](ADAPTER_COMPATIBILITY.md) and the [hook matrix](adapters/SUPPORT_MATRIX.md).
