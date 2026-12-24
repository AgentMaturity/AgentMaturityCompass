# Use AMC from Visual Studio Code

With the AMC extension you ask an AI about marked lines, and you see session records, suite results and pending approvals in the editor. The extension package is in [`vscode-extension/`](../vscode-extension/README.md).

## Set up the extension

1. Build the extension using the instructions in its README.
2. Open a local AMC workspace and review the folder before granting [Workspace Trust](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust). The extension skips all command execution in Restricted Mode.
3. Use AMC installed in that workspace's `node_modules/.bin/amc`, or set `amc.cliPath` in your VS Code user settings to the absolute path of an executable AMC CLI. On Windows use a directly executable launcher as the setting. The standard npm `.cmd` shim requires a shell. If several local folders are open, commands ask which folder to use.

Use a CLI build that includes `amc harness show`, `amc session show`, `amc agent-loop verify`, `amc eval suite run`, and `amc approvals list`. Use the same workspace and vault environment as your terminal. Start VS Code from that environment if you need it to inherit vault or trust settings.

## Ask about marked lines

Mark some lines, press the right mouse button and choose **AMC: Ask about This**. Type your question. The answer opens
beside your file as a page of plain text, with the number of its signed record. Without a mark, the command takes the
whole file along. **AMC: Ask a Question** asks without a file. **Cancel** in the notice stops the AI.

- Save the file first. AMC reads the lines from the disk, under the rules of [`amc ask --file`](ASK.md#files): only files
  of the open folder, no `.env` files, no keys.
- AMC asks the AI that you put in first place. To name another one, set `amc.ai` in your VS Code settings, for example
  `ollama/llama3.2`.
- A folder that AMC set up by itself opens on this computer. For a folder with a passphrase that you chose, write the
  passphrase into a private file outside the folder and set `amc.passphraseFile` to its full path. VS Code takes both
  settings only from you, never from a project.
- The AI may read the files of the folder when it has signed rules for tools. It changes nothing.

Nobody has tried these two commands inside VS Code yet. They were tried with a program that takes its place.

## Inspect a harness and its sessions

- **AMC: Show Effective Harness** runs [`amc harness show --json`](HARNESS_RECORD.md) and opens the AMC output channel. The workspace digest represents the harness as a new session would see it.
- **AMC: List and Open Sessions** reads the native lifecycle inventory and opens the selected session through `amc session show --json`. It can list sessions from an intact but unanchored ledger, with that state named in the picker. If the ledger has a read or integrity failure, it reports that it cannot list sessions. Session JSON opens in an untitled plain-text editor.
- **AMC: Verify a Session** runs `amc agent-loop verify --json`. Enter a monitor fingerprint you recorded outside the workspace, or leave the field empty to use your configured AMC trust anchors. The status bar shows **Session verified** only when AMC reports successful integrity and anchored trust for that session. The AMC output channel shows the full report.

## Run a suite

Choose **AMC: Run a Suite** and select a local YAML file. Each task and attempt appear in the AMC output channel, with a line for each grader and its pass, fail, or error result. An unavailable attempt shows its reported reason when present. The command uses the stand-in model, so the results exercise the test and grading path. For the suite format and evidence limits, see [Eval suites](EVAL_SUITES.md).

## Review pending approvals

Use **AMC: Show Pending Approvals**, enter the agent ID, and select a request from the read-only list. Choose **Open approve command** or **Open deny command** to draft the corresponding command in the integrated terminal. The draft includes the request digest from the approval inbox. Review the request, complete the decision mode where required, give the reason and reviewer credentials, then submit the command yourself. See [approval commands](SHIELD_ENFORCE_REFERENCE.md#amc-approvals-listshowapprovedeny).

Quick Score and Dashboard also put their interactive commands in the terminal for you to submit. Lint and Doctor run directly and show their reports in the AMC output channel.

## Manual check in the Extension Development Host

1. Open a disposable AMC workspace with a signed stand-in session. Set `amc.cliPath` to the CLI executable used for the session. Run **Show Effective Harness** and check the displayed digest against `amc harness show --json` from the workspace terminal.
2. In Restricted Mode, invoke **Show Effective Harness** and **Show Pending Approvals**. Confirm that the commands report the trust requirement and open no terminal. Trust the reviewed disposable folder and rerun the harness command.
3. Run **List and Open Sessions**. Select the signed session and confirm that its ID and history appear in an untitled plain-text editor. Run **Verify a Session** with the independently recorded fingerprint. Check for **Session verified**, then repeat with a different fingerprint and check for **Session not verified**.
4. Run **Run a Suite** on a disposable suite with two text graders, one expected to pass and one expected to fail. Confirm the displayed verdict for each grader and the stand-in model label.
5. Use a disposable workspace with a pending approval. Open each draft and confirm that it stays at the terminal prompt without running. Check that the inbox still shows the request as pending.
6. Mark some lines of a saved file and run **Ask about This**. Confirm that the answer opens beside the file and that nobody can type into it. Change the file without saving and confirm the refusal. Press **Cancel** during a long answer.
7. Run **Lint Agent Config** and **Doctor (Health Check)**. Confirm that each opens its report in the AMC output channel. Open the Quick Score and Dashboard drafts and cancel them.
