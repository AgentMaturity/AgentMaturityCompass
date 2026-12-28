---
"agent-maturity-compass": minor
---

When you work alone in a folder, one yes can cover the commands of a chat. At a question about a command, press **Yes, and commands without asking in this chat**, read what it covers and press **Let commands run**. In `amc chat` and `amc approvals`, type `r`. It ends with the chat, after 8 hours at most, and as soon as the chat reads a text from the web or from another program. Commands that delete, move or send still ask, and so do several commands in one line, commands in the background, places outside the folder and everything that AMC cannot read. The question then says why it comes. AMC reads the command and not the program that it starts, so such a program can change or delete files in the folder.

**Yes, for this chat** also stands at a question about a tool of a tool program (MCP server). The agent can then use this one tool without a question until the chat ends. The question names the program that gets what the agent asks. AMC offers this for tools that a person reviewed as a small change.

"Small changes without a question" stays on when you stop an answer.

You see what runs without a question above the message box, with **End it now** beside it, on **Approvals**, and with `/allowed` in the terminal. `/mode usual` and **Ask as usual** end small changes and commands together. Every step keeps its own signed question and answer.

For programs: `lasts: "commands"` in `POST /approvals/requests/{id}/decide` when the request says `chatCommands: true`. `GET /api/v1/approvals/standing` gives `covers: "commands"` and, for a tool, the field `tool`.
