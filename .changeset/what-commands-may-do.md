---
"agent-maturity-compass": minor
---

An owner can let the commands of an AI load packages. The page What an AI may do has **Web sites for commands** now, with ready groups for npm, Python, Rust and GitHub, one site by its name, and the sites that commands wanted to reach. `amc sandbox sites` does the same in a terminal. When a command could not reach a site, the chat says so and shows the way. The form **Let agents run commands** and `amc init --coding` name the groups that the folder uses. Every change is signed, and an agent cannot make one. pip and Git work through AMC's filter on a Mac.

On a Mac an owner can also let commands start servers on this computer, for example for a test, with **Test servers** on the same page or `amc sandbox servers on`. The ports of other programs and of AMC stay closed, and AMC tries that before each command.

**Checks after a change**, on the same page, keeps the commands that AMC runs after an answer that changed files, for example `npm test`. AMC finds the ones of the project, and an owner adds, changes or removes them. AMC can also run them before the first change, and say when an AI changed the test files.

The same page now has switches for what stood only in the file before: whether commands on a Mac may read the rest of your home folder, how long a command runs and how many programs it starts, and whether AMC refuses to write a key into a file.

When a chat read something from the web or from another program, commands that a rule lets run without a question ask again in it, and the question says why. A yes that somebody gave for the whole chat ends then too, and a new one counts until the next such text. An owner can switch that off, or also close the web sites for commands then. A question about one of your own checks now shows its command on the page **Approvals**, so you can say yes to it there.

Commits that an AI makes in your chats can carry your name. Write it into the setting **Your name in commits of an AI**, or let AMC take it from your own Git settings. It is empty at first.

An owner can open one more folder outside the workspace for reading, for one agent, with **More folders** on the same page or `amc rules folders add`. The agent lists, reads and searches there and changes nothing. Files that usually hold keys stay closed.

A person can write a list of names, places or numbers that an AI does not see (**Settings**, **Privacy and history**). The tools of their chats then return a placeholder in place of each one. A file with your settings leaves this list and your name for commits out, unless you save it with **About you**.

freeze-exception: SH-UI - `amc rules folders` Show which folders outside this one an agent may read.
freeze-exception: SH-UI - `amc rules folders add` Let an agent read one more folder.
freeze-exception: SH-UI - `amc rules folders remove` Close this folder for the agent again.
freeze-exception: SH-UI - `amc sandbox servers` Show whether commands may start servers on this computer.
freeze-exception: SH-UI - `amc sandbox servers on` Let commands start servers on this computer.
freeze-exception: SH-UI - `amc sandbox servers off` Let commands start no servers.
freeze-exception: SH-UI - `amc sandbox servers add` Let commands use a program that listens on this computer already.
freeze-exception: SH-UI - `amc sandbox servers remove` Close this port for commands again.
freeze-exception: SH-UI - `amc sandbox sites` Show which web sites commands may reach.
freeze-exception: SH-UI - `amc sandbox sites add` Let commands reach a web site, or a ready group.
freeze-exception: SH-UI - `amc sandbox sites remove` Close a web site or a ready group for commands again.
