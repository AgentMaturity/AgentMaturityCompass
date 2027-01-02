# Semantic Kernel compatibility entry

The `semantic-kernel` launcher uses Node. A JavaScript stand-in exercises the launcher. The [older C# program](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/semantic-kernel/README.md) and the library itself have no current qualification. For an installed SDK check see [Microsoft Agent Framework](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md#microsoft-agent-framework).

**What to check.** In Studio, open **Records**. Look for the program start and exit, captured output and any gateway request and response. AMC scrubs the lease from the two output streams and applies the workspace rules. Arguments and output can still carry private data. Run trusted code with fictional inputs.

[Check the capabilities of your installed version](../ADAPTER_COMPATIBILITY.md). Detection checks an executable or host runtime. It does not establish tool control or a working model connection.
