---
"agent-maturity-compass": minor
---

A chat in a folder brings you to what the AI needs at the moment it needs it.

When the AI needs a command and commands are off in the folder, it shows the command in the chat. An owner presses **Let agents run commands here…**, reads what changes and signs. The chat goes on, and AMC asks before the command runs.

When the AI needs a web page of a closed site, it shows the whole address. **Open this site here…** signs one paper with everything that a page needs: the site on the list, the House rule for reaching the network, and your own yes when you tick it. A question for a page also says when AMC only tries the step out in this folder, and offers the same paper. The form for a site under **What an AI may do** signs it too.

At the first commit, **Commit under your name…** offers the name and the address from your own Git settings and keeps them as **Your name in commits of an AI**.

In the terminal chat, `f` opens commands or a site where one yes is enough, and `c` takes your name from Git.

New in the API: `GET /api/v1/settings/commit-name`, the change `pages` of `POST /api/v1/policy/ai-rules`, `asked` for `fork`, and `needsName` in the answer about one request. `docs/WORK_IN_A_FOLDER.md` describes all of it.
