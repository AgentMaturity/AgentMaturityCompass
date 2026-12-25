# Check OpenClaw process capture

[Start AMC and set the example directory](../frameworks/README.md) in a test workspace. No model key is needed for help.

```bash
bash "$AMC_EXAMPLES/openclaw-amc-baseline/setup.sh"
bash "$AMC_EXAMPLES/openclaw-amc-baseline/run.sh"
```

The first script checks that AMC and OpenClaw are on PATH. The second launches the [help check](../openclaw/README.md). Both return failures to the caller. This example does not exercise a live OpenClaw agent.
