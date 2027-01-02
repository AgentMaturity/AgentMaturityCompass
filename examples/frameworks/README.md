# Run one small task through AMC

If you want to try an agent without writing code, open **Build an agent** in Studio. Choose an industry example, read the exact request and approve one run. The desktop preview includes a local model. The steps below are for developers who want to use their own code.

## Check the connection

Run these commands with the CLI built from [this checkout](../../README.md#install). The sample files live in the repository. A published installer may contain a different CLI. Use a fresh folder so the next configuration changes only a test agent. Each `configure` command replaces the signed adapter profile for `default` in the current workspace.

Start in the repository root. These examples use a macOS or Linux shell, Node.js 22.23.1 and Python 3.12. Use fictional data. AMC records process output and the gateway can record model inputs and replies. Keep passwords, personal data and proprietary code out of commands and examples.

```bash
export AMC_EXAMPLES="$PWD/examples"
mkdir -m 700 "$HOME/amc-example-desk" && cd "$HOME/amc-example-desk"
```

If the folder already exists, pick a new name and check where you are before proceeding.

### Use a model on your computer

Start an OpenAI-compatible server bound to `127.0.0.1`. This example uses llama.cpp serving Qwen3 4B Instruct with the alias `qwen3-4b-instruct-2507`. Use your server's port and model name. Leave `/v1` off its base address. No provider API key is needed.

```bash
export LOCAL_OPENAI_BASE_URL=http://127.0.0.1:9931
amc up
amc adapters configure --agent default --adapter python-amc-sdk --route /local --model qwen3-4b-instruct-2507 --model-only
amc adapters run --agent default --adapter python-amc-sdk -- python3 "$AMC_EXAMPLES/python-amc-sdk/main.py"
```

The program asks which of two equipment boxes needs a date. Check that the answer identifies box B. In Studio open **Records** and look for a model request and response. If you only see the program start and stop, you have no gateway evidence of a model reply.

### Use a provider API

Set the provider credential for **the process that starts AMC** using your secret manager. Start `amc up` in this test workspace. If it is already running, stop this workspace with `amc down` before starting with new settings. Keep the API key out of the example shell, source files and command history. The launcher gives the child a short-lived credential. Provider charges and data handling terms can apply.

| Request | Route | Settings for the gateway |
| --- | --- | --- |
| OpenAI chat completions | `/openai` | `OPENAI_API_KEY` |
| Anthropic Messages | `/anthropic` | `ANTHROPIC_API_KEY` |
| Google GenerateContent | `/gemini` | `GEMINI_API_KEY` and `GEMINI_BASE_URL=https://generativelanguage.googleapis.com` |

The model IDs below were tested against local protocol fixtures. Check access to the model on your account. The Claude SDK example uses a temporary empty profile and API billing. For subscription options see [Connect ChatGPT or Claude](../../docs/SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md).

## Choose one program

Use the same test workspace. For an example with Python dependencies, activate a fresh virtual environment for that example. Some SDKs require different versions of the same dependency.

```bash
python3 -m venv .venv
source .venv/bin/activate
```

Node examples install dependencies in their own example folders. Review dependencies before installing. The profile flag `--model-only` grants `gateway:inference` for one POST path and one case-sensitive model name. Only use `--allow-reports` with this flag to add `bridge:report` when you want an app to send self-reported events. This excludes AMC tool execution and proxy connections. The supervised program remains a local process under your account. Only run code you trust. SDKs and local tools can have their own network and file access.

### Python standard library

[Read the program](../python-amc-sdk/main.py). The local protocol check recorded one model request and one response.

```bash
amc adapters configure --agent default --adapter python-amc-sdk --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter python-amc-sdk -- python3 "$AMC_EXAMPLES/python-amc-sdk/main.py"
```

### LangGraph

[Read the program](../langgraph-python/main.py). The local protocol check recorded two model requests and two responses.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/langgraph-python/requirements.txt"
amc adapters configure --agent default --adapter langgraph-python --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter langgraph-python -- python3 "$AMC_EXAMPLES/langgraph-python/main.py"
```

### LangChain for Python

[Read the program](../langchain-python/main.py). The local protocol check recorded two model requests and two responses.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/langchain-python/requirements.txt"
amc adapters configure --agent default --adapter langchain-python --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter langchain-python -- python3 "$AMC_EXAMPLES/langchain-python/main.py"
```

### LangChain for Node

[Read the program](../langchain-node/index.ts). The local protocol check recorded two model requests and two responses.

```bash
npm install --prefix "$AMC_EXAMPLES/langchain-node" --ignore-scripts --no-audit --no-fund --package-lock=false
amc adapters configure --agent default --adapter langchain-node --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter langchain-node -- node "$AMC_EXAMPLES/langchain-node/index.ts"
```

### OpenAI Agents for Python

[Read the program](../openai-agents-sdk/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/openai-agents-sdk/requirements.txt"
amc adapters configure --agent default --adapter generic-cli --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/openai-agents-sdk/main.py"
```

### OpenAI Agents for Node

[Read the program](../openai-agents-sdk/index.mjs). The local protocol check recorded one model request and one response.

```bash
npm install --prefix "$AMC_EXAMPLES/openai-agents-sdk" --ignore-scripts --no-audit --no-fund --package-lock=false
amc adapters configure --agent default --adapter openai-agents-sdk --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter openai-agents-sdk -- node "$AMC_EXAMPLES/openai-agents-sdk/index.mjs"
```

### Claude Agent SDK

[Read the program](../frameworks/claude_agent.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/frameworks/requirements-claude.txt"
amc adapters configure --agent default --adapter generic-cli --route /anthropic --model claude-sonnet-4-6 --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/frameworks/claude_agent.py"
```

### Google GenAI

[Read the program](../gemini/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/gemini/requirements.txt"
amc adapters configure --agent default --adapter generic-cli --route /gemini --model gemini-3.8-flash --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/gemini/main.py"
```

### CrewAI

[Read the program](../crewai/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/crewai/requirements.txt"
amc adapters configure --agent default --adapter crewai-cli --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter crewai-cli -- python3 "$AMC_EXAMPLES/crewai/main.py"
```

### LlamaIndex

[Read the program](../llamaindex-python/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/llamaindex-python/requirements.txt"
amc adapters configure --agent default --adapter llamaindex-python --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter llamaindex-python -- python3 "$AMC_EXAMPLES/llamaindex-python/main.py"
```

### OpenHands SDK

[Read the program](../openhands/main.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/openhands/requirements.txt"
amc adapters configure --agent default --adapter generic-cli --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/openhands/main.py"
```

### Microsoft Agent Framework

[Read the program](../frameworks/microsoft_agent.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/frameworks/requirements.txt"
amc adapters configure --agent default --adapter generic-cli --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/frameworks/microsoft_agent.py"
```

### PydanticAI

[Read the program](../frameworks/pydantic_agent.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/frameworks/requirements.txt"
amc adapters configure --agent default --adapter generic-cli --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/frameworks/pydantic_agent.py"
```

### Strands

[Read the program](../frameworks/strands_agent.py). The local protocol check recorded one model request and one response.

```bash
python3 -m pip install -r "$AMC_EXAMPLES/frameworks/requirements.txt"
amc adapters configure --agent default --adapter generic-cli --route /openai --model gpt-4o-mini --model-only
amc adapters run --agent default --adapter generic-cli -- python3 "$AMC_EXAMPLES/frameworks/strands_agent.py"
```

## Check what happened

1. Record the monitor fingerprint when you set up the workspace. Compare it with the key you trust. Save it somewhere you control. `amc trust pin-monitor --status` shows the current fingerprint and source.
2. Find the process session printed at exit. **Records** shows the program activity. Look for `llm_request` and `llm_response` for the same agent, provider and time. A successful process exit alone proves no model call.
3. Run `amc verify --expect-monitor <saved-fingerprint>` with the fingerprint you saved earlier. A successful check verifies the ledger against that key. Review the actual answer and any external effects separately.
4. Stop this test workspace with `amc down`. Use `deactivate` after a Python virtual environment.

Framework steps such as graph branches, delegation, retrieval or local tools need their own evidence. The OpenHands example uses its model client only. A generated callback is a self-report. For separate hook guarantees see the [versioned harness matrix](../../docs/adapters/SUPPORT_MATRIX.md).

### Reproduce the checks

[The integration tests](../../tests/integrationRecipes.test.ts) run local processes and check the signed launcher, gateway and ledger. The ordinary suite uses stand-in programs and a loopback server. Optional checks load the pinned libraries. No paid API, production data or provider account is needed for the qualification run.

To require **all 15 live-client cases across 14 programs**, use the qualification command below. It fails when an environment is missing, a test is skipped, the printed commands drift from the cases, or the recorded request and response do not match. The clients use a local test server with fixed answers. Passing these checks establishes protocol compatibility with the fixture. It does not verify a paid account, an answer’s quality or any framework’s internal tools.

Start at the repository root in a clean development environment with Node 22.23.1, pnpm, npm and uv. The dependency installation step needs access to package registries. The checks need only loopback access. Run them in a disposable environment with no private credentials and with external network access blocked. Third-party SDKs may have their own discovery and telemetry settings.

```bash
set -eu
pnpm install --frozen-lockfile
pnpm run build
kit=$(mktemp -d)
for group in py claude crew hands
do
  uv --no-config venv --python 3.12 "$kit/$group"
done
uv --no-config pip install --python "$kit/py/bin/python3" \
  -r examples/frameworks/requirements.txt \
  -r examples/langchain-python/requirements.txt \
  -r examples/langgraph-python/requirements.txt \
  -r examples/llamaindex-python/requirements.txt \
  -r examples/openai-agents-sdk/requirements.txt
uv --no-config pip install --python "$kit/claude/bin/python3" \
  -r examples/frameworks/requirements-claude.txt -r examples/gemini/requirements.txt
uv --no-config pip install --python "$kit/crew/bin/python3" -r examples/crewai/requirements.txt
uv --no-config pip install --python "$kit/hands/bin/python3" -r examples/openhands/requirements.txt
mkdir "$kit/node"
node - "$kit/node/package.json" <<'NODE'
const { writeFileSync } = require("node:fs");
const packages = ["langchain-node", "openai-agents-sdk"];
const dependencies = Object.assign({}, ...packages.map(name => require("./examples/" + name + "/package.json").dependencies));
writeFileSync(process.argv[2], JSON.stringify({private: true, type: "module", dependencies}), {flag: "wx"});
NODE
npm install --prefix "$kit/node" --ignore-scripts --no-audit --no-fund
node scripts/qualify-frameworks.mjs "$kit"
```

Keep the directory printed by the script if you need the test results. The same Python standard library client runs on both the local and OpenAI-compatible routes. The other programs each have one case.
