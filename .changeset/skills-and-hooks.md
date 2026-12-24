---
"agent-maturity-compass": minor
---

The AI can pick a fitting skill by itself, or start one only when you type its name. You choose it on the page **Skills**, for all skills or for one, or with `amc skills by-itself`. Closing needs no password and counts at once. A new folder can do it from the start. For an older folder, the button **Let it pick** adds the tool for it to the signed list of tools and keeps the comments in that list. New routes: `POST /api/v1/skills/by-itself` and `POST /api/v1/skills/{name}/by-itself`.

You can search and filter your skills, and take several into use with one password, on the page or with `amc skills accept`. That works only where AMC read every file and found nothing, and each signed row says that nobody opened the text. New route: `POST /api/v1/skills/decisions`.

The commands that you wrote for Claude Code, in `~/.claude/commands` and in a trusted project's `.claude/commands`, work where they are after one review. A skill of Claude Code that closes tools starts now, with the tools of AMC closed instead. `${CLAUDE_SKILL_DIR}` and `${CLAUDE_PROJECT_DIR}` are filled, also when no word follows the name. A link in Claude Code's skill folder to the same skill in `~/.agents/skills` no longer hides that skill.

freeze-exception: SH-UI - `amc skills accept` Accept several skills at once, only where AMC read every file and found nothing.
freeze-exception: SH-UI - `amc skills by-itself` Let an AI start skills by itself, or only when you type a name; for all skills, or for one.
