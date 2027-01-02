---
"agent-maturity-compass": minor
---

A person can tell AMC a few things about themselves, and every AI they use in an ordinary chat gets them, in the browser and in `amc agent-loop chat`. The person sees every line, where it came from and which answers had it, and can change it, switch it off or delete it. When the person pressed the same button under an answer in two chats (in three for the choice of an AI), AMC asks once whether to do this every time. AMC does not read messages to learn, and no AI writes a line. A line never allows an action. AMC does not send the lines to an AI company that the person hides them from. A chat that was given lines sends nothing more when one of its AIs may not get them now, or when it goes on for somebody else (`AMC_ABOUT_YOU_REFUSED`). In a regulated project AMC neither sends nor keeps lines until the organisation allows it with `person.aboutYou`. While no line is on, every request to an AI stays as it was.

The shell, `git.*`, `process.spawn` and hooks that AMC runs for an AI now set `AMC_STARTED_BY_AI=1`. An `amc` command there no longer counts as typed by a person: it does not change these lines, and it is refused wherever AMC asks for a person, as inside Claude Code or Codex. The mark is not a lock: a command that takes it away first is not refused.

New routes under `/api/v1/about-you` for the signed-in person's own file. New commands `amc me`, `amc me add`, `amc me off` and `amc me forget`. `docs/ABOUT_YOU.md` says what AMC keeps and what deleting does.

freeze-exception: SH-UI - `amc me` Show what AMC keeps about you and gives to the AIs in your chats.
freeze-exception: SH-UI - `amc me add` Keep one sentence about you, for every AI you chat with.
freeze-exception: SH-UI - `amc me off` Switch one line off. amc me shows the numbers.
freeze-exception: SH-UI - `amc me forget` Delete one line, or everything.
