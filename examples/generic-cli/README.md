# Record a local command

Use a program you trust. First follow [the setup guide](../frameworks/README.md) to start AMC in a fresh workspace and set `AMC_EXAMPLES` to this checkout's `examples` folder. Use fictional data and keep provider credentials in the gateway process. Use a fresh Python environment for each dependency set.

```bash
amc adapters run --agent default --adapter generic-cli -- node "$AMC_EXAMPLES/hello-agent/agent.js" "Hello"
```

The included echo example makes no model call. The helper `score-my-agent.sh` forwards the arguments to this same launcher and returns its exit code. It does not assign a maturity score.

For a model call, use [the Python example](../python-amc-sdk/README.md). The launcher records the program starting and stopping and can record output. Check **Records** for the request and response. AMC can observe traffic that crosses its gateway. A successful exit alone tells you only that the program finished.
