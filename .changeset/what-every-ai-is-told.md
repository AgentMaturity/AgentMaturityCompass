---
"agent-maturity-compass": minor
---

A text that several tools share goes to the AI once. `CLAUDE.md` can be a link to `AGENTS.md` in the same folder, hold the line `@AGENTS.md`, or be a copy. The AI no longer hears that its instructions are incomplete because of such a link.

The rules of a folder stand in a chat once, not at every step, so a long task leaves more room for the work.

Write one text that every AI you chat with gets, up to 4,000 characters, on the page About you or with `amc me always`. The page "Bring your things" takes a CLAUDE.md or an AGENTS.md over as one text.

Choose how an AI answers: Normal, Short, Thorough, Explains, Teaches me, Formal or Asks back. The setting `chat.style` counts for new chats, "Tune" and `/style` for one chat, and `amc ask --set chat.style=short` for one question.

Start a chat in which the AI gets nothing that AMC knows about you: "Use what AMC knows about me" under "Tune", or the setting `chat.about-me` for all new chats.

See what a folder tells the AI: which of `AGENTS.md`, `CLAUDE.md` and the other instruction files count, why one does not, and change them or write the first one. The page is "What this folder tells the AI". The terminal has `amc instructions` and `/instructions`. While there is no `AGENTS.md`, "Let an AI write AGENTS.md" opens a chat with the task `/init`. A chat says once when a file of its folder does not count, and a terminal chat names at its start the files that its AI gets.

Write "Remember that ..." in a chat, or `/remember` in the terminal chat, and keep the sentence for every chat or only for this folder.

The instruction files of Claude Code and Codex count: `.claude/CLAUDE.md`, `.claude/AGENTS.md`, `AGENTS.override.md`, and rule files in `.claude/rules` and `.amc/rules`, also with `paths:`. An owner can leave a file out. A folder that you trusted before can bring more files to an AI after this update.

Ask "What was this AI told?" under an answer, with `amc told` or with `/told`. It shows every part that went to the AI for that answer, with who wrote it. An owner reads all of them word for word. For everybody else the files of the folder, the instruction of the agent and skills come with their name and length. AMC builds the request again from the signed record to compare it. You can save it as a file.

Pause what AMC knows about you, end the pause and switch an AI company off or on in the terminal too. The page About you offers ten languages, asks after six months whether a line is still true, and has a switch that stops the counting of buttons.

Write your own way of answering, give it a name, and choose it in a chat like the ready ones.

An older AMC cannot read what this one keeps about you: it calls the file damaged and offers to delete it. Do not delete it there. Update that AMC, and everything is back.

Tell one new chat what holds for all of it, in Pro above the first message: "For this whole chat".

freeze-exception: SH-UI - `amc me way` writes your own way of answering or takes it away.
freeze-exception: SH-UI - `amc me pause` pauses everything AMC keeps about you.
freeze-exception: SH-UI - `amc me on` ends the pause.
freeze-exception: SH-UI - `amc me company` switches an AI company off, so that none of its AIs gets your lines, or on again.
freeze-exception: SH-UI - `amc told` shows what an AI was told for one answer.
freeze-exception: SH-UI - `amc me always` writes the text for every AI in the terminal.
freeze-exception: SH-UI - `amc instructions` shows which instruction files of a folder count.
freeze-exception: SH-UI - `amc instructions add` adds one line to the file for this copy of the folder.
freeze-exception: SH-UI - `amc instructions off` leaves one instruction file out.
freeze-exception: SH-UI - `amc instructions on` lets it count again.
