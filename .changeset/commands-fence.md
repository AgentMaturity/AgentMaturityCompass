---
"agent-maturity-compass": minor
---

Commands that an AI runs inside AMC's fence now work in ordinary projects: with `node_modules`, in a copy made with `git clone`, beside a socket file of another program, and with up to 500,000 files. A command can read a file that shares its content with a file outside the folder, and cannot change it. A command that failed for this reason gets one line that says so. The signed record names closed folders and counts closed files.

On a Mac, tools such as `tsx` can use socket files in the temporary folder of their own command. On Linux, Node can read from a program that it started. Socket files and pipes of other programs stay closed.

Commands cannot change Git's hooks and settings, the folder of hooks and the files that `core.hooksPath` and `include.path` name, or the folders from which an editor or another assistant starts programs. They can still commit, branch, merge and stash. `git add -A` takes the files of the project and leaves `.amc` out. When a folder holds no name for commits, AMC says what to type. A rebase that a command left unfinished is named. A rule against `git push` also stops `git -C . push`.

An AI can start a command that runs on, such as a development server or a long build, while it goes on changing files. A folder made with `amc init --coding` has the tools for it. One question starts it, it may run for up to 2 hours, and the checks after a change run beside it.

Commands keep a home folder of their own for each workspace, so the second build is quick. AMC looks for Node from nvm or Volta, Python from pyenv, Ruby from rbenv, Rust from rustup, tools from asdf and mise, and the Java that `JAVA_HOME` names, and lets commands read them. `amc sandbox downloads` shows the space, `amc sandbox downloads empty` frees it, and Settings has both. New routes `GET /api/v1/fence/downloads` and `POST /api/v1/fence/downloads/empty`.

You choose how long one command of an AI may run in your chats, 1 to 10 minutes, and how much of its output the AI sees, 16, 32 or 64 KB. Both are under Settings, Chat, with Pro on. `amc chat`, `amc agent-loop run` and `amc acp` take `--command-minutes` and `--command-output-kb`, and `amc ask` takes `--set chat.command-time=5`.

In `amc chat`, a line that begins with `!` runs a command of your own inside the same fence, and its output goes along with your next message. With `!!` it stays out of the chat. `amc sandbox try -- npm test` does it from your shell. `amc sandbox try` and the button **Try the fence** under Settings run three harmless commands and show what the fence stopped. New route `POST /api/v1/fence/try`, which takes no command.

You see which web sites commands and web tools reached or wanted to reach: `amc sandbox reached`, with `--session` and `--json`, under Settings, and for one chat on the page Live runs. The list comes from the signed rows, and it says when a row was changed or is missing. On a Mac a command without an allowed site now reads which site AMC stopped and how an owner allows it. New route `GET /api/v1/fence/reached`.

In a new folder AMC refuses when an AI wants to write what looks like a key of a known service into a file, and the AI reads what to do. In an older folder an owner adds `contentGuard` to `.amc/tools.yaml` and signs it. `docs/TOOLHUB.md` says how. A folder with this rule cannot be opened by an AMC from before this rule.

You choose from which risk the filter warns and refuses, and which kinds of risk it looks for: on the page Firewall under Pro, or with `amc settings set filter.refuse-from 60`. Five example texts show what would happen before you save. Your levels stay when you change between Observe, Warn and Block.

On a Mac, commands in a new coding folder read this folder and your tools, and nothing else of your home folder. In an older folder an owner adds `homeReading: closed` under `nativeSandbox` in `.amc/tools.yaml` and signs it. In a new folder made with `amc init --coding` or `amc init --regulated`, commands cannot open secret files such as `.env` either. A program that reads `.env` when it starts, for example a test, then fails until an owner takes the name out on the page What an AI may do. In a new coding folder seven commands that only look, for example `ls` and `git status`, run without a question. The tool list of such a folder says version 4, and an earlier AMC refuses it. On both systems more places with keys are closed for commands, among them those of `gh`, Terraform, Okta and PyPI. Programs from uv, pipx and Poetry are found.

Settings, "After an AI read something from a stranger", switches the care for Claude Code and Gemini CLI: AMC asks again before the AI sends something or changes something bigger, only notes it, or works as usual. It was a terminal command before.

On a Mac, AMC ends a program that a command left running outside its process group, and the output names it. When AMC cannot tell whether a program came from the command, it leaves it alone and names it. Commands on a Mac cannot read your terminals.

freeze-exception: SH-UI - `amc sandbox try` Try the fence around commands: three fixed tries, or a command of your own after --.
freeze-exception: SH-UI - `amc sandbox downloads` Show how much space the downloads of commands take, such as packages of a build.
freeze-exception: SH-UI - `amc sandbox downloads empty` Delete the downloads of commands of this folder. The next build downloads what it needs again.
freeze-exception: SH-UI - `amc sandbox reached` Show which web sites commands and web tools reached or wanted to reach in the last 7 days.
