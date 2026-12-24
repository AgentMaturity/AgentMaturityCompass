---
"agent-maturity-compass": minor
---

The page What an AI may do says in six sentences what agents may do in this folder. An owner switches each tool on or off there, reads first what changes and what gets less strict, and signs it.

Commands have a button there too: an owner lets agents run commands inside the fence of this computer in one step. An owner who works alone can sign that the own yes is enough for a command, and AMC asks whether it should be two people again when a second person joins.

After somebody stops a command, the next one runs. When AMC does not know how a command ended, the chat shows the lines for the terminal, and `amc action resolve` prints the next ones filled in.

An owner names commands that never run, or the only commands that may run, in plain words on the same page. The refused step in a chat names the rule, and says when a file is closed.

Owners and auditors see who changed these rules when, and an owner puts an earlier list back.

An owner closes more files by their name, for example customers.csv or *.sqlite, for every tool that opens files at once. A folder with an older list gets the usual names that it lacks with one press.

An owner names commands that always ask. An owner can also name one whole command, such as npm test, that runs without a question in a chat of AMC. That counts only inside the fence, with the secret files closed for commands, and where one yes is enough. The fence cannot close secret files yet, so for now every command still asks, and the page says so.

"Would this run?" on the page What an AI may do answers for a command, a file or a web address: yes, it asks first, or never, and which rule decided. Nothing starts. A folder and a script such as ./build.sh get an answer too. Before an owner signs a rule, the page says what it changes for these words. `amc enforce check` asks the same rules now. Before, it said allow to everything.

An owner names the web sites that agents may open, for example docs.python.org, on the same page. The name counts exactly, and nothing else opens. An owner who works alone can sign that the own yes is enough to open web pages. AMC asks for the password before it signs that one yes is enough, for commands too, and a question about a page shows the whole address.

An owner can turn sentences such as "never run `npm publish`" in AGENTS.md and CLAUDE.md into rules. AMC shows each sentence beside its rule, and the owner ticks and signs.

The same rules stand in the terminal: `amc rules show`, `try`, `never`, `only`, `ask`, `allow` and `remove`. A change says first what it does and needs a yes from a person at the terminal. In the terminal chat, `/rules` and `/permissions` show the rules and try a command.

An owner can bring rules over from Claude Code, Codex or another folder with AMC: what never runs, what always asks, and files that stay closed. AMC shows each rule with what it becomes here, and the owner ticks and signs. In a terminal: `amc rules bring`.

Before an owner signs a change of these rules, "Compare with last week" says how many steps of agents in the last seven days would have been refused, or would have run without a question. AMC runs nothing again and shows only the words of the owner's own chats.

freeze-exception: SH-UI - `amc rules show` prints what an AI may do in this folder.
freeze-exception: SH-UI - `amc rules try` says whether a command, a file or a web address would run.
freeze-exception: SH-UI - `amc rules never` adds a command that never runs.
freeze-exception: SH-UI - `amc rules only` lets only commands run that begin with these words.
freeze-exception: SH-UI - `amc rules ask` adds a command that always asks.
freeze-exception: SH-UI - `amc rules allow` lets one exact command run without a question.
freeze-exception: SH-UI - `amc rules remove` takes the rules for a command away.
freeze-exception: SH-UI - `amc rules bring` brings stricter rules over from Claude Code, Codex or another AMC folder.
