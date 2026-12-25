# Hermes Agent launcher

Start a test workspace with `amc up`. Install the executable only from a source you trust. Check which binary your shell will select. The launcher passes the arguments after `--` to that binary.

```bash
amc adapters run --agent default --adapter hermes-cli -- --help
```

The [launcher check](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/tests/integrationRecipes.test.ts) uses a stand-in executable on PATH. It checks the help arguments and process records without a provider call. The vendor CLI, login and tool permissions need their own checks. No internal tool execution, memory access or task outcome is established by this launcher check.

**What to check.** In Studio, open **Records**. Look for the program start and exit, captured output and any gateway request and response. AMC scrubs the lease from the two output streams and applies the workspace rules. Arguments and output can still carry private data. Run trusted code with fictional inputs.

[Check the capabilities of your installed version](../ADAPTER_COMPATIBILITY.md). Detection checks an executable or host runtime. It does not establish tool control or a working model connection.
