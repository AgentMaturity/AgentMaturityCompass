---
"agent-maturity-compass": minor
---

AMC starts much sooner. With Node.js 22.15 or later a command such as `amc help`, `amc settings` or `amc models list` answers in about a quarter of a second instead of a full one, `amc up` opens the page sooner, and a new chat on the page begins to answer sooner, because each of its programs loads only the parts that it needs. Every check runs as before.

A tool call of Claude Code that AMC watches or decides about waits about a tenth of a second for AMC's hook instead of more than one second. The hook in Codex starts sooner too. Hooks that are installed already need no change. If a file of AMC is damaged, for example in the middle of an update, the hook that decides about tool calls refuses the step.

Long chats and full workspaces stay quicker. AMC still reads and checks every row of the records each time it shows a chat or sends a question, and it does so in about half the time. A new chat checks the signatures of these rows on the free cores of the computer while its program starts, so it does not wait for them later. A chat in the terminal does this while you type your next question, and in a folder with many chats the first words of the answer come about a third sooner. `amc verify` takes about half as long there, and `amc sessions list`, `amc session find`, `amc told`, `amc usage` and `amc status` take about a third less time, because all cores of the computer work out the signatures before the check reads the rows.

`node scripts/quality/start-speed.mjs` measures how long the commands take that people type most.
