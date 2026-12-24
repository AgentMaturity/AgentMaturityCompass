---
"agent-maturity-compass": minor
---

Every change of a setting can be taken back. The page **Settings** shows the button **Undo** after a change, and **What I changed** keeps it for the last one. `amc settings undo` does the same in a terminal, one change after the other, also after everything was put back.

Ready sets change many settings with one press: Balanced, Careful, Quick, Thorough, Private, Programming and Easy to read. The page shows each change with a tick before anything counts. You can keep your own settings as a set under a name. In a terminal: `amc settings sets` and `amc settings use careful`.

You can take your settings along. **Save my settings as a file** and **Bring settings from a file** stand in the same part, and `amc settings export` and `amc settings import` do it in a terminal. The file holds no key. Before anything counts, AMC shows each change and says what stays behind and why. The same button reads the settings of Claude Code, Codex and pi, and so does `amc settings import --from codex`. Keys, sign-ins, rules that allow something and modes that ask less never come along.

freeze-exception: SH-UI - `amc settings export` Save your settings in a file, or show them.
freeze-exception: SH-UI - `amc settings import` Show what a file with settings changes, and use it.
freeze-exception: SH-UI - `amc settings sets` Show the ready sets of settings and your own.
freeze-exception: SH-UI - `amc settings use` Show what a set of settings changes, and use it.
freeze-exception: SH-UI - `amc settings undo` Take back the last change of your own settings.
