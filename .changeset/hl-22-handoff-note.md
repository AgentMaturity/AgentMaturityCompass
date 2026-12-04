---
"agent-maturity-compass": minor
---

A new session can start from a handoff note. `amc agent-loop chat --continue-from <id> --note <file>` (also on `amc agent-loop run`) opens a child of session `<id>` that copies none of its conversation; the note, fenced as untrusted text, is the child's first conversation row, and a signed `HANDOFF_NOTE_ATTACHED` row records the note's sha256 and the parent. Later turns resume the child without the file. A note over 64 KiB, a symbolic link, a hard-linked file or text that is not valid UTF-8 is refused, and so are the flags together with `--session`, `--fork-from` or `--continue`. `amc session show` now prints a child's parent session. New command `amc session note-draft <id> [--out <file>] [--force]` drafts a note in a new fork of the session, never in the session itself, and writes it with mode 0600 to `.amc/handoff/<id>.md` by default; a session the fork refuses needs a note written by hand.

freeze-exception: SH-LOOP — `amc session note-draft` is the one new command path HL-22 adds; it drafts in a fork and writes only the note file.
