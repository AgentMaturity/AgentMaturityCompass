# Claude Code and AMC

For Claude API calls see [the Claude Agent SDK example](../frameworks/README.md#claude-agent-sdk). For a Claude account see [connection choices](../../docs/SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md).

To check the launcher, start AMC in a test workspace and run `./setup.sh` from this directory by its full path, or use the command below. The launcher invokes the executable for you.

```bash
amc adapters run --agent default --adapter claude-cli -- --help
```

This checks a process only. For tool controls, check [qualified Claude Code hooks](../../docs/adapters/claude-code-hooks.md) and the exact supported version.
