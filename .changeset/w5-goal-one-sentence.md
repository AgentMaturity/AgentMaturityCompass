---
"agent-maturity-compass": minor
---

In the terminal chat, `/goal` and one sentence are enough to let the AI work until your checks pass.

When the folder lacks something for that, AMC says what. It proposes the tests of your project as the check, or asks which command shows that the goal is reached. One paper names everything that changes. You sign it once with `y`, and the goal starts. Without your `y` nothing changes and nothing starts. In a workspace for regulated work the named owner adds what is missing on the page.

Before the first round you can change the number of rounds and name files that must stay as they are. AMC names a word that it does not understand and a file that is not there, and asks again. The line before the start says which checks ask you each time, which take one yes for all rounds, and which run by a rule of the folder.

When a check of your project fails after a change, one sentence says so and the answer stays on the screen. `/show` opens what the check said. When a goal is not reached, `/goal` alone shows what its failed check said.

`amc rules` shows what an AI may do in the folder. `amc credentials`, `amc skills`, `amc mcp`, `amc pass`, `amc backup` and `amc session` show their lists in the same way. Add `--help` for the other commands of a group. In a folder without AMC, the commands for chats say how to start.

`amc rules show` and `/rules` also list the checks that run after a change. `/rules remove npm test` takes such a check away when no rule holds these words.
