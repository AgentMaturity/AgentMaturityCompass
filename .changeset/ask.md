---
"agent-maturity-compass": minor
---

A question takes a pipe along now. `cat error.log | amc agent-loop run "Why did this fail?"` sends the question first and the text from the pipe after it. Before, AMC left the text out. A program that starts AMC with an open input that never says anything waits three seconds, and AMC then asks only the question.

`amc ask "Your question"` sends one question to an AI and prints only the answer, at a terminal, in a script or behind a pipe. `--ai` names the AI, `--file` takes a file along, `--json` prints one object for a program and `--continue` goes on in a copy. `amc -p` is the short form. A folder that AMC set up by itself answers without a passphrase, and the signed record says that nobody was at a terminal. A step that needs a yes is refused at once then.

`amc ask --shape invoice.json` makes the answer an object with the fields that a JSON schema names. AMC checks it on this computer, asks once more when it does not fit, and prints nothing after two wrong answers.

`amc editor zed` and `amc editor jetbrains` print the text that puts AMC into the editor, with one entry for each of your AIs. An editor that sends its own tool servers can start a chat now: AMC starts none of them and names them in the chat and in the signed record. The editor lists the chats of the folder and can go on with one the next day (`amc acp --keep-chats`). When the key of the folder is locked, `amc acp` says so. Before, it said that the records had failed their check.

`amc review` lets an AI look for mistakes in the changes of this folder. Each remark names a file, a line and a quote, and AMC leaves out a remark whose quote does not stand there. `--against main` takes everything since the branch began, and `--diff` a file. AMC cuts a long change into parts and says beforehand how many questions it asks. Files with names of keys are not sent. `amc eval cross-review` says now how much of a long text the reviewer read.

`amc ask --file src/app.ts:10-24` takes only these lines of a file along, and `@src/app.ts:10-24` in a question does the same. In Visual Studio Code you mark lines, choose "AMC: Ask about This" and read the answer beside the file. Nobody has tried this inside Visual Studio Code yet. `amc ask --json` has a new field `note`: why an answer stops early, or that nothing was changed.

A ready workflow in `amc-action/review` lets an AI review each new pull request on GitHub. The remarks stand on the lines, and the signed records lie in the run as files. One job reads and holds the key; the other one writes comments and never sees it. It approves nothing. Nobody has tried it on GitHub yet.

Programs can ask one question: `ask()` in TypeScript and in Python gives back the answer, an object with `shape`, and the signed record. `watchApprovals()` and `watch_approvals()` start an agent and call a function when a step waits for the yes of a person. The function only tells. `denyApproval()` and `agent.deny()` record the no of a person.

A chat in the page has the line "Do this from a script" with Pro. It shows the last question as a command to copy, and a second one that goes on with the chat in a copy.

`amc ask --tell teams` sends a message to one of your channels when the question has ended. The message holds the time, the end and the number of the record, and no words of the question or the answer.

`amc ask --set chat.effort=high` and `amc chat --set chat.effort=high` change a chat setting for this one start. Your own settings stay as they are.

`amc pass make` gives a small program of yours a pass that can only read: scores, records and what runs now, for up to 90 days. AMC shows it once and keeps its fingerprint. A web page can use it when the pass names the page. With Pro, "Let my program read" on the page Connections does the same.

With Pro, the page that connects things shows the line that gives Claude Code, Codex, Cursor and four more assistants AMC's tools. `amc mcp config --ide codex` and `--ide zed` are new.

freeze-exception: SH-UI - `amc ask` Ask one question and get only the answer.
freeze-exception: SH-UI - `amc editor` Show the text that puts AMC into Zed or JetBrains.
freeze-exception: SH-UI - `amc pass` Give a program of yours a pass that can only read.
freeze-exception: SH-UI - `amc review` Let an AI look for mistakes in the changes of this folder.

The line below an answer of `amc ask` and `amc review` names a short check: `amc session check` with the first letters of the record.
