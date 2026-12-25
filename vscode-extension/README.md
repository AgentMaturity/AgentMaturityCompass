# AMC for Visual Studio Code

Mark some lines and ask an AI about them, or use the Command Palette to inspect an AMC workspace. See the [editor guide](../docs/EDITOR_EXTENSION.md) for setup, command details, and manual checks.

The extension requires a trusted local workspace and an installed AMC CLI that supports the commands below. It uses the selected folder's `node_modules/.bin/amc` or the absolute executable path you set in your user settings under `amc.cliPath`. The Windows npm `.cmd` shim requires a shell, so on Windows set the path to a directly executable launcher.

| Command | Result |
| --- | --- |
| **AMC: Ask about This** (also in the menu of the right mouse button) | Asks your AI about the marked lines and shows the answer beside the file. |
| **AMC: Ask a Question** | Asks your AI without a file. |
| **AMC: Show Effective Harness** | The current harness and its workspace digest in the AMC output channel. |
| **AMC: List and Open Sessions** | Native session IDs and lifecycle states. Opens the selected session as a plain-text JSON document. |
| **AMC: Verify a Session** | Runs the session verifier. The status bar and AMC output show its result. |
| **AMC: Run a Suite** | Runs a selected YAML suite with the stand-in model and shows each criterion in the AMC output channel. |
| **AMC: Show Pending Approvals** | Lists what waits for an answer: the kind of each step and when it was asked. Choosing one drafts `amc approvals` in the terminal, where you read the whole question and answer it. |
| **AMC: Quick Score**, **AMC: Open Dashboard** | Draft the existing interactive Quick Score and Dashboard commands in the terminal. |
| **AMC: Lint Agent Config**, **AMC: Doctor (Health Check)** | Show the configuration checks and health report in the AMC output channel. |

For development, install the repository's locked developer dependencies and the extension's locked development dependencies. From the repository root, run `npm --prefix vscode-extension run compile`. Open `vscode-extension/` in VS Code and use **Run Extension** to start an Extension Development Host.
