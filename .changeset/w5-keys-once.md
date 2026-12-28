---
"agent-maturity-compass": minor
---

**A key of an AI company that you save once works in every folder of yours on this computer.** That counts in the terminal, on the page and with `amc ask`. AMC remembers the key that opens your key store, beside the remembered passphrases. `amc vault forget` removes it. See "One key store, several workspaces" in `docs/VAULT.md`.

**An AI on this computer starts in any folder**, whatever stands in your key store. `amc models list` shows the AIs of this computer also while the saved keys stay closed.

**`amc` takes the address of an AI on this computer**, for example `http://127.0.0.1:1234`, and shows the AIs that answer there. The AI of your last chat stands first, with its address. `amc chat --base-url <address>` shows the same list when you name no AI.

**`amc credentials set openai` saves the key that a chat with OpenAI takes.** The name of an AI company stands for the name of its key, also in `ask`, `unset` and `describe`.

**A new vault passphrase also opens the saved keys.** `amc vault passphrase` in the workspace where you saved your first key gives the key store the new lock too, and AMC says so.

**`amc credentials` says why saved keys stay closed, and what to do.** It says so too when their file is damaged. `amc credentials agent <agent>` says when AMC does not know the agent.

**`amc chat` names the missing key in one sentence**, with the command that saves it. When AMC holds no passphrase, the page to sign in says so and names the way on.
