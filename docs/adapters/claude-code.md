# Claude Code launcher

Start a test workspace with `amc up`. Install the executable only from a source you trust. Check which binary your shell will select. The launcher passes the arguments after `--` to that binary.

```bash
amc adapters run --agent default --adapter claude-cli -- --help
```

The [launcher check](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/tests/integrationRecipes.test.ts) uses a stand-in executable on PATH. It checks the help arguments and process records without a provider call. The vendor CLI, login and tool permissions need their own checks. For a managed tool check, see [Claude Code hooks](claude-code-hooks.md) and check the supported version. The [Claude Agent SDK example](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md#claude-agent-sdk) uses the Anthropic API with a temporary profile. [Subscription options](../SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) are separate.

**What to check.** In Studio, open **Records**. Look for the program start and exit, captured output and any gateway request and response. AMC scrubs the lease from the two output streams and applies the workspace rules. Arguments and output can still carry private data. Run trusted code with fictional inputs.

[Check the capabilities of your installed version](../ADAPTER_COMPATIBILITY.md). Detection checks an executable or host runtime. It does not establish tool control or a working model connection.
