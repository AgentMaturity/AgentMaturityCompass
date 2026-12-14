# Run the CrewAI example

[Start AMC in a fresh workspace](../frameworks/README.md), set `AMC_EXAMPLES` and choose your provider. Use Python 3.12. This command set installs dependencies and signs a model-only profile for OpenAI. A live model call can cost money.

```bash
python3 -m venv .venv
source .venv/bin/activate
bash "$AMC_EXAMPLES/crewai-amc-github-actions/setup.sh"
amc adapters configure --agent default --adapter crewai-cli --route /openai --model gpt-4o-mini --model-only
bash "$AMC_EXAMPLES/crewai-amc-github-actions/run.sh"
```

The script launches the [example](../crewai/README.md) in your current workspace. Any failure stops the script. Look in **Records** for the actual model traffic.

The [workflow example](github-actions-snippet.example.yml) exercises the AMC launcher in an AMC source checkout with a local fixture. It uses no provider keys. The optional Python SDK check is separate.
