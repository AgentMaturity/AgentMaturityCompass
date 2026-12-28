---
"agent-maturity-compass": minor
---

**A key of an AI company that you save once works in every folder of yours on this computer.** That counts in the terminal, on the page and with `amc ask`. AMC remembers the key that opens your key store, beside the remembered passphrases. `amc vault forget` removes it. See "One key store, several workspaces" in `docs/VAULT.md`.

**An AI on this computer starts in any folder**, whatever stands in your key store.

**`amc` takes the address of an AI on this computer**, for example `http://127.0.0.1:1234`, and shows the AIs that answer there. The AI of your last chat stands first, with its address. `amc chat --base-url <address>` shows the same list when you name no AI.

**`amc credentials` says why saved keys stay closed, and what to do.** `amc credentials agent <agent>` says when AMC does not know the agent.
