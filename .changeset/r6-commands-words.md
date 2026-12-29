---
"agent-maturity-compass": minor
---

**The first command.** The paper that lets an AI run commands offers looking around too, also in the terminal: `l` signs both, and the paper names every line that this adds. Looking around now covers lines of a file (`sed -n 3,20p file`), names of files (`find src -name x`), commits (`git log -5`) and which files changed (`git diff --stat`, `git show --stat`).

**A yes for the commands of a chat** covers a line with several commands, such as `npm run lint && npm test`. A command in it that deletes, moves or sends still asks. When a rule changed, or a new chat began from this one, the next question says why AMC asks again. `/allowed` also names what the rules of the folder let run.

**AMC says what to do next.** The terminal says in words which rule or hook stopped a step. When a command fails and prints the name of a value that commands do not get, such as `DATABASE_URL`, or cannot start a server, the chat names the setting and leads there.

**Files that a hook keeps away** stay away from every tool that opens files, and from a file that you name with `@`, or in `amc ask` with `--file` or `--image`. AMC tells you which one it left out.

**Goals in the terminal.** When rules let the checks run without a question, `/goal` runs them once before the AI begins. If they pass already, you can name another check. At the end AMC says when the AI changed nothing. After an answer whose helpers could only read, no check runs.
