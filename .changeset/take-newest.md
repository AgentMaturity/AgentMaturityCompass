---
"agent-maturity-compass": minor
---

Get the newest version of a skill or a plugin, and make a hook once for all folders. AMC can ask your password program for a key each time.

- Get the newest version of a skill or a plugin from its address, look at what changed, and take it: `amc skills update`, `amc plugin update`, or "Look for a newer version" on its page.
- Make a hook once for all folders. It stands on the page Hooks under "Yours, in all folders", and one folder can switch it off for itself.
- Let AMC ask 1Password, Bitwarden, pass, the Keychain or a program of your own for the key of an AI company, and keep no key: Connections, "Ask my password program each time", or `amc credentials ask`. See `docs/KEY_PROGRAM.md`.
- Choose from a list with date and name where a tool page asks for an inner number, such as a plan, an approval, a pass or a record.
- Ask the same question again and again while a chat is open: `/every 10m how far is the build?`, on the page and in the terminal.
- Switch a tool program off in all folders: "In my folders" on its page, or `amc mcp off notes --everywhere`.

AMC does not hand `BW_SESSION`, `OP_SERVICE_ACCOUNT_TOKEN` and the other names that open a password store from its own environment to an agent that it starts, or to a command or a tool program that it starts for an AI. `docs/KEY_PROGRAM.md` names them all.

freeze-exception: SH-UI - `amc credentials ask` asks the person's own password program for a key each time and keeps none.
freeze-exception: SH-UI - `amc skills update` shows what is different in a newer version of a skill and takes it after a yes.
freeze-exception: SH-UI - `amc plugin update` does the same for an add-on that came from an address.
