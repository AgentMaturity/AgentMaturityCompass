---
"agent-maturity-compass": minor
---

`amc chat --continue` opens your newest chat, also when its window was closed in the middle of an answer. AMC then says that this answer is not complete, and your next question goes on. While another window has the chat open, you can take a copy of it, or the chat before it. A copy names the chat that it comes from, so `/rewind` and `/fork` lead you to earlier answers too.

The terminal chat shows the commands that fit while you type `/`. The arrow keys choose one, Tab takes it, Enter sends it, and Esc closes the list. `exit` and `quit` alone leave the chat. The line in which you write names the way of working, for example `you (plan)>`.

When the program of an AI on this computer does not run, the chat and `amc ask` say so after a few seconds and name how to start it. When there is no AI with the name that you typed, they say who does not know it and how to choose another one. `amc chat --ai claude` and other everyday names work, and `amc chat --model <name>` alone finds the company among your usual AIs or in your newest chat.

After "Remember that we use pnpm." the terminal chat offers to keep the sentence: `/remember e` for every chat, `/remember f` only in this folder. When you ask for a helper in a chat without helpers, it names the command that begins one with them. When a command cannot reach a web site, it names `/rules reach`.

`/help` lists the skills that start and says how many wait for you. The line under a command begins with its output, and a command that only looks leaves nothing to check. Ctrl+O pressed again shows only what is new. `/compact parts` and `/context` tell AMC's own notes from your messages and show how each part begins. A chat that goes on from a short form keeps its name in every list. `/diff` says when a goal ran after the last answer.

`/pr` and `/pr send` work before the first question too. `/browser` makes your account in the same window when you have none.

`amc ask --shape` takes an object that the AI wrote in words or in a code block. `--json` has the command that checks the record, and `amc ask --help` names the end codes. `amc session show` takes the short number from the list of chats, and `amc session find` names the command that opens a chat. `amc usage` writes long numbers in groups of three. After a mistyped command AMC names at most two near ones, everyday commands first.
