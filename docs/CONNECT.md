# Connect an agent you already use

Start with a fictional task. Choose the kind of connection you need before sharing any real data.

- **Watch tool calls.** On Home, open **More** and expand **Watch an agent I already use**. Run the connection command in the workspace terminal. Choose **Open connections** to check the program and mode. An observe hook records events that reach it. It cannot stop the tool.
- **Run a task in AMC.** Follow [Sign in with ChatGPT or use Claude](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) for account, API and local model options. Signing in to a coding tool does not give AMC permission to reuse that tool’s private credentials.
- **Enforce a rule.** Check [which controls each connection supports](adapters/CONTROL_MATRIX.md). Test an allowed action and a harmless action your policy should block. Open **Evidence** and check who recorded each result. An action outside the controlled path can escape both checks and recording.

## Watch Claude Code or Codex from a terminal

Start Studio in the project folder with `amc up`. In another terminal in the same folder, run `amc connect`. If AMC finds a supported signed-in tool, choose it. Review the proposed change to `.claude/settings.local.json` or `.codex/hooks.json` before agreeing.

Ask the tool to read a fictional sample file. Look for that action in AMC. Check the hook again after changes to the project or tool.

```sh
amc connect hooks status --provider codex
```

### Watch a different folder

Start Studio in the AMC workspace. Open a terminal in the folder where the coding program works. Replace the sample path with the absolute path to the running AMC workspace. Use `claude-code` or `codex` for the provider.

```sh
amc connect hooks install --provider claude-code --mode observe --agent default --workspace '/absolute/path/to/AMC'
amc connect hooks status --provider claude-code --workspace '/absolute/path/to/AMC'
amc connect hooks health --provider claude-code --workspace '/absolute/path/to/AMC'
amc connect hooks remove --provider claude-code --workspace '/absolute/path/to/AMC'
```

Review both folders, the files and the seven-day pass before typing `yes`. Repeating install renews the pass. Each provider can watch one folder per AMC workspace. Codex can only observe. Claude Code control requires a supported release and the same trusted folder for AMC and Claude Code. Remove an older installation before switching it to this workflow.

Removal restores the original settings when they still match AMC’s installation. If the program edited them, AMC cancels the pass and keeps your changes. Check the listed files by hand and remove the AMC handlers. Leave other program settings intact.

## Route another runtime through the gateway

Choose **Another agent** or specify an adapter. If AMC finds no supported signed-in tool, it skips the watch menu. Replace the values in angle brackets with your agent and adapter names.

```sh
amc connect --agent <agentId> --adapter <adapterId>
amc connect --status --agent <agentId>
```

The first command prints the gateway address, a suggested command and examples for Node and Python. For a compatible shell, use the generated `source` line in the same shell that will start the agent. Use the address AMC shows for this workspace. The second command checks progress without issuing another lease.

**Keep the settings private.** The environment file contains a temporary gateway credential. Keep it out of source control, chat and screenshots. The `--print-env` option prints the credential in the terminal instead of writing that file.

For advanced setup, `--mode supervise` and `--mode sandbox` select the command AMC suggests. Check the platform and adapter support before relying on isolation.
