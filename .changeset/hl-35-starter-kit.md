---
"agent-maturity-compass": minor
---

`amc init --coding --kit` writes five starter files next to `.amc`: `AGENTS.md` (headings, a Verify section that points to `amc tools checks suggest`, and an Escalate section), `PROGRESS.md`, `docs/decisions/0000-template.md`, `docs/decisions/declined/.gitkeep` and `docs/CLEAN_STATE.md`. Each is written only where no file is; an existing file is reported `kept` and left as it is. A symbolic link at one of these paths or on its folder path, or a directory where a file goes, refuses the kit before anything is written. The files are not signed. It also works in a folder that already has the coding setup, and `--kit` is refused without `--coding`. The templates hold no code span and no rule word, so `amc harness show` reports zero listed sentences for the new `AGENTS.md` and `amc rules propose` proposes nothing from it. The tools `amc init --coding` signs now also list `session.spill_read` (read-only).
