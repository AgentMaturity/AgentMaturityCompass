---
"agent-maturity-compass": minor
---

Every change of a setting can be taken back. The page **Settings** shows the button **Undo** after a change, and **What I changed** keeps it for the last one. `amc settings undo` does the same in a terminal, one change after the other, also after everything was put back.

Ready sets change many settings with one press: Balanced, Careful, Quick, Thorough, Private, Programming and Easy to read. The page shows each change with a tick before anything counts. You can keep your own settings as a set under a name. In a terminal: `amc settings sets` and `amc settings use careful`.

An owner can suggest settings to everybody in the workspace. Colleagues find them as the set **Usual here**, on the page Settings, in the four first steps and with `amc settings use usual-here`. They see each change and decide.

An organisation can choose what settings begin with on its computers: `person.startSettings` in the managed policy. A person can change each one, and the page and `amc settings` say where the value comes from. Such a value never makes AMC less careful, and `amc doctor` names the ones that do not count. An older AMC refuses a managed policy with this part, so update AMC everywhere before you use it.

You can take your settings along. **Save my settings as a file** and **Bring settings from a file** stand in the same part, and `amc settings export` and `amc settings import` do it in a terminal. The file holds no key. Before anything counts, AMC shows each change and says what stays behind and why. The same button reads the settings of Claude Code, Codex and pi, and so does `amc settings import --from codex`. Keys, sign-ins, rules that allow something and modes that ask less never come along.

`amc settings edit` opens all your settings as text in your own editor, names a line that does not fit, and shows the changes before they count. `amc settings path` says where the file is. A mistyped name gets the nearest one.

"Set AMC up in four steps" on Home puts the first decisions on one page: how AMC looks, how you work, the first AI, and what comes along from other programs. Each step can be left out.

The page **Settings** says at the top what in the set-up is worth a look, for example that there is no copy of the records or that nobody else can say yes. Each line has one button.

The new page "Old chats" takes chats from Claude Code, Codex, pi, ChatGPT and Claude. You can read them, find words in them, go on with one in a new chat, and delete them. AMC did not record them, so they are no evidence and stand apart from your own chats. The same in the terminal: `amc sessions bring <path>` and `amc sessions brought`.

freeze-exception: SH-UI - `amc settings export` Save your settings in a file, or show them.
freeze-exception: SH-UI - `amc settings import` Show what a file with settings changes, and use it.
freeze-exception: SH-UI - `amc settings sets` Show the ready sets of settings and your own.
freeze-exception: SH-UI - `amc settings use` Show what a set of settings changes, and use it.
freeze-exception: SH-UI - `amc settings undo` Take back the last change of your own settings.
freeze-exception: SH-UI - `amc sessions bring` Bring old chats over from Claude Code, Codex, pi, ChatGPT or Claude.
freeze-exception: SH-UI - `amc sessions brought` List the old chats that you brought over, find words in them, or read one by its number.
freeze-exception: SH-UI - `amc settings edit` Change all your settings as text in your own editor.
freeze-exception: SH-UI - `amc settings path` Show the file with your settings.
