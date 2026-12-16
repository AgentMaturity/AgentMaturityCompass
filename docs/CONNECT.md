# Connect an agent you already use

Start with a fictional task. Choose the kind of connection you need before sharing any real data.

- **Watch tool calls.** In Studio, open **Other ways in** and choose **Watch an agent I already use**. Open **Connections** to check the provider and mode. An observe hook records events that reach it. It cannot stop the tool.
- **Run a task in AMC.** Follow [Sign in with ChatGPT or use Claude](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) for account, API and local model options. Signing in to a coding tool does not give AMC permission to reuse that tool’s private credentials.
- **Enforce a rule.** Check [which controls each connection supports](adapters/CONTROL_MATRIX.md). Test an allowed action and a harmless action your policy should block. Open **Records** and check who recorded each result. An action outside the controlled path can escape both checks and recording.

## Watch Claude Code or Codex from a terminal

Start Studio in the project folder with `amc up`. In another terminal in the same folder, run `amc connect`. If AMC finds a supported signed-in tool, choose it. Review the proposed change to `.claude/settings.local.json` or `.codex/hooks.json` before agreeing.

Ask the tool to read a fictional sample file. Look for that action in AMC. Check the hook again after changes to the project or tool.

```sh
amc connect hooks status --provider codex
```

## Route another runtime through the gateway

Choose **Another agent** or specify an adapter. If AMC finds no supported signed-in tool, it skips the watch menu. Replace the values in angle brackets with your agent and adapter names.

```sh
amc connect --agent <agentId> --adapter <adapterId>
amc connect --status --agent <agentId>
```

The first command prints the gateway address, a suggested command and examples for Node and Python. For a compatible shell, use the generated `source` line in the same shell that will start the agent. Use the address AMC shows for this workspace. The second command checks progress without issuing another lease.

**Keep the settings private.** The environment file contains a temporary gateway credential. Keep it out of source control, chat and screenshots. The `--print-env` option prints the credential in the terminal instead of writing that file.

For advanced setup, `--mode supervise` and `--mode sandbox` select the command AMC suggests. Check the platform and adapter support before relying on isolation.
