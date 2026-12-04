---
"agent-maturity-compass": minor
---

A new session can start from a handoff note. `amc agent-loop run --continue-from <id> --note <file>` opens a child of session `<id>` that copies none of its conversation; the note, fenced as untrusted text, is the child's first conversation row, and a signed `HANDOFF_NOTE_ATTACHED` row records the note's sha256 and the parent. Later turns resume the child without the file. Under the default ops policy a note may be at most 65283 bytes. A note that is too long, a symbolic link, a hard-linked file, not valid UTF-8, holding a NUL byte or not a regular file is refused before any session is opened, and so are the flags together with `--session`, `--fork-from` or `--continue`; a parent a hook or parent stopped is refused as a conversation fork refuses it, and a parent whose writer is still running as resume refuses it. `amc session show` now prints a child's parent session. New command `amc session note-draft <id> --provider <id>` checks its output path, then runs one model turn in a new fork of the session, never in the session itself, and writes the reply with mode 0600 to `.amc/handoff/<id>.md` by default; the fork session is kept, and a session the fork refuses needs a note written by hand.

freeze-exception: SH-LOOP — `amc session note-draft` is the one new command path HL-22 adds; it drafts in a fork and writes only the note file.
