---
"agent-maturity-compass": minor
---

**When somebody changed a record, AMC says where and what to do.** `amc session check` names the chat, says in one sentence what is wrong, and gives one next step. `amc verify --repair` asks for the passphrase at a terminal and ends with your two ways out. Bring back a copy from before, or move this record aside and begin a new one. When another chat keeps the check waiting, AMC names it and says how to end the wait. While a record does not check out, AMC starts no chat in that folder. The chat, `amc ask` and the list of chats on the page say so and name `amc session check`.

**You confirm the key of a folder with your own yes.** `amc trust pin-monitor` shows the number of the key and asks for a typed yes. `amc init` asks at its end too when you chose the passphrase yourself. Otherwise it names the command. AMC says what a yes means, what a different number means, and the day on which your yes ends. Press Enter to do it later. `amc trust pin-monitor` also renews a yes that ended. From that day on, `amc`, `amc ask`, `amc up` and `amc init` say so before they ask for anything, and `amc doctor` names it first. When AMC remembers the passphrase of the folder, the command says where it stands.

**Every line about a chat says the same.** `/recap`, `/receipt` and `/exit` count the changed files in the same way. They also say when a file is as it was before the chat. `/status` says when commands are off in the folder. `/rules` says whether this chat may ask helpers. A goal stands in the list of chats under its own words, such as "Goal: all prices stand in the list".

**The help speaks plain words.** `amc help` lists the everyday commands and what you get from each. `amc init --coding` ends with `amc chat`. `amc chat --provider stub` lets you try the chat with made-up answers first. `amc down` says that AMC closes, and how to open it again.
