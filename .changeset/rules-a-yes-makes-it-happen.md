---
"agent-maturity-compass": major
---

In a new workspace the last required approval can run the call. Check the result to see what happened.

- A new workspace starts with signed rules that work, whichever way it is made. An agent reads the folder on its own, asks one person before it changes a file and two before it sends something. Files that usually hold secrets stay closed. `amc init --coding` and `--regulated` sign what they always signed, and an existing workspace keeps its rules.
- `GET /api/v1/governor/outcomes` says for each kind of action what a yes does and why. The answers to an approval carry `afterYes`, `happened` and `sentence`, and `amc approvals` prints the sentence.
- An owner switches the working rules on in an existing workspace, and back, with `POST /api/v1/policy/working-rules`, after reading what changes.
- An owner makes the rules stricter for one agent with `/api/v1/policy/agent-rules`: a kind of action asks first or never runs, fewer actions a day, one folder. It holds for AMC's own agent, ToolHub, hooks and the gateway. When AMC cannot check these rules, or the store of the signed records is missing, was cut or is an older copy, nothing runs for the agent.
- A failed check of the records writes one entry into the list of problems and takes it back when the check passes again.
- The very first yes in a workspace, and a yes after the first score run, now run the call. ToolHub lets exactly the daily number of the workspace run. A program with hooks may not search the content of files unless the tool list offers `grep`.
