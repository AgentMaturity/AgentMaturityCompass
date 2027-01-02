---
"agent-maturity-compass": minor
---

A no can carry words now. **No, because …** in Chat, the field in Approvals and a second line in the terminal chat take one sentence, for example "Use pnpm here, not npm". The AI reads it in quotes and goes on without the step. A step that a person refused says so in the chat, with the words. AMC does not take words that look like a password or a key.

A yes can cover the same command for a whole chat. **Yes, for this chat** in Chat, and `a` in the terminal chat, let one command run again in the same folder without a question until the chat ends, 8 hours at most. Chat and Approvals list these steps, each with **End it now**; the terminal chat has `/allowed`. Every step keeps its own signed question and answer, and the answer names the yes it stands on. The last line of a terminal chat counts these steps apart from what a person answered. AMC still asks each time before a command that deletes, moves or sends, that it cannot read whole, that a rule always asks about, or that needs a second person.

Small changes to files can run without a question for one chat. An owner allows it once for the folder, in Chat with **Yes, and all small changes in this chat** or in House rules. Then everybody whose one yes is enough can say it, in the terminal chat with `s`. Commands, sending, deleting and moving still ask, and so do files that decide what programs start or what an AI is told. **Ask me again** above the message box ends it, and **End it** in House rules ends it for the whole folder. Where the rules let a kind of action run only after a yes and ask nobody for one, AMC now says that nothing changes, instead of "It runs on its own."

A question about a command says in plain words what the command does: "Runs the tests of this project", the line of `package.json` behind `npm test`, what to be careful about, and whether the command can reach the internet. The same words stand in Chat, in Approvals and in the terminal chat. A question about a web page shows the whole address. Commands of up to 2,000 characters in a line are shown whole now, so a person can answer them.

In House rules, an owner who changes how long a question waits changes nothing else. A new tick decides whether each yes must come from a different person. For spending money, accounts and the other kinds where AMC starts with different people, it stays on.

`amc approvals` shows what agents ask in this folder, one question after the other, and takes the answer with one letter. With `--watch` it stays open for the next one. The sign-in lives only in this program and ends with it.

**Ask me again** in Chat, and `/again` in the terminal chat, get the same question once more after a no by mistake or after the time ran out. The new question says who said no to this step before, and when.

`--approval-mode refuse` is for work without a person, from a script or at night. A step that needs a yes is refused at once, the AI goes on without it and says at the end what is missing. `dontAsk` means the same. No question stays open that somebody could answer later.

**Answer several at once** in Approvals: open and read each question, tick it, and one press answers up to 10. Each question gets its own signed answer, and each line says how it ended. Questions about money, accounts, security, data that leaves and going live are answered one by one.

**Runs without a question** in Approvals, and `amc approvals allowed` in a terminal, show in one list what no longer asks in this folder: the yeses for a chat, signed exceptions from a rule and notes that work was started with. Each line says until when and can be ended there; a note ends with its work.

**What a yes can do**, in House rules under Pro, shows for nine kinds of action whether a yes runs them for real or whether AMC only tries them out. An owner can let web pages and other calls to the network run after a yes, with a note why and a day to look again. AMC shows each change before the owner signs it.

A question says how it went before: "You allowed this same command 5 times in this folder in the last 30 days. The last time it ended without an error, 12 minutes ago." Approvals shows owners which commands always got a yes, and under Pro how answers were given: how many, how many a no, and how many came too fast to read the question.

House rules shows under Pro which acts need a signature: a yes with a password and a written meaning. An owner can ask for one more there. Taking one away still needs the terminal.

In an editor that speaks ACP, such as Zed, a question now shows the command or the changed lines and says what the step does. "No, go on" says no to the step and lets the AI continue. "No, and stop" ends the turn. "Yes, once" now lets the turn finish; before, AMC ended it although the answer was signed. In VS Code the list of what waits says in words what kind of step each is, and choosing one opens `amc approvals` in the terminal.

freeze-exception: SH-UI - `amc approvals` Answer what an agent asks, one question after the other.

freeze-exception: SH-UI - `amc approvals allowed` See what runs without a question in this folder, and end it.

freeze-exception: SH-UI - `amc approvals allowed end` Ask again before one line of that list.

**Small changes without a question** stands in the menu **Way of working** from the first message on, once an owner allowed it for the folder. In the terminal chat, `/mode small` does the same after your first question, and `/mode usual` ends it. Commands, sending, deleting and moving still ask, and Stop in the chat ends it too.

An owner who meets a question about a command can decide for every chat from there: **Always, in this folder** or **Never**. You read what changes and sign it with your password. **Runs without a question** lists the commands of signed rules as well.
