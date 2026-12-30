---
"agent-maturity-compass": minor
---

When you first allow commands, you can also allow commands that just look around. In a terminal, read the list and type `l` to sign for both.

Examples include `sed -n 3,20p file`, `find src -name x`, `git log -5` and `git diff --stat`. Use `/allowed` to see which commands the folder’s rules allow.

An approval for commands in one chat can cover `npm run lint && npm test`. Commands that delete, move or send still need a separate decision. AMC says when a new chat or a rule change means you must decide again.

If a rule or hook stops a step, the terminal tells you why. A hook can also keep files out of `@` attachments and `amc ask --file` or `--image`. AMC names the files it left out.

When a command needs a server or a missing setting, Chat directs you to the setting. If a command cannot reach a website, `/rules` shows what the rules allow. `/rules reach <site>` opens one more.
