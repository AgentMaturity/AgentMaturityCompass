# See what AMC can observe

Hello Agent echoes a short message. No model or external tool is involved. It is a useful comparison for an agent that makes a real request.

First follow [the setup guide](../frameworks/README.md) through workspace setup. Start AMC with `amc up`. No provider key is needed.

```bash
amc adapters run --agent default --adapter generic-cli -- node "$AMC_EXAMPLES/hello-agent/agent.js" "Hello"
```

Open **Records**. Expect process start, output and exit for this session. You should see no model request or model response from this program. The nearby example policy file describes intentions. The echo script does not implement its listed filters.
