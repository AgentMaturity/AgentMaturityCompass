# A command you supply

These instructions apply to the current source checkout. Follow [workspace and credential setup](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md) first. Each configuration replaces the adapter profile for the test agent.

Run the echo program first. The command after `--` includes its executable. Supply arguments separately. The program only echoes a message.

```bash
amc adapters run --agent default --adapter generic-cli -- node "$AMC_EXAMPLES/hello-agent/agent.js" "Hello"
```

For a first model call, choose [one of the SDK examples](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md). Configure the model there before you run it. A program can ignore environment settings, switch endpoints or perform work on its own. Supervised mode does not isolate it from your computer.

**What to check.** In Studio, open **Records**. Look for the program start and exit, captured output and any gateway request and response. AMC scrubs the lease from the two output streams and applies the workspace rules. Arguments and output can still carry private data. Run trusted code with fictional inputs.

[Check the capabilities of your installed version](../ADAPTER_COMPATIBILITY.md). Detection checks an executable or host runtime. It does not establish tool control or a working model connection.
