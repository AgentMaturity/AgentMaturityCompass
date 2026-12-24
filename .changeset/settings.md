---
"agent-maturity-compass": minor
---

Every person has settings now, on one page and in the terminal. The page **Settings** has a search, a list of what you changed, and a way back for one setting or for all of them. AMC keeps them for your account, so they are the same in every browser and in the Mac app. `amc settings` shows and changes them in a terminal. An organisation can fix values with `person.settings` in its managed policy.

You can choose how hard the AI thinks, for one chat or for all new chats, in the browser and in `amc chat`. AMC shows only the levels that the chosen AI takes. The signed record of a chat holds the settings it started with. A chat with DeepSeek that uses no folder starts without thinking, because DeepSeek takes earlier thinking back only beside tools.

The settings page and `amc settings` also show settings that count for everybody in a workspace, for example when a copy is too old and whether every copy needs a password. An owner can change them there. AMC signs the file, keeps the owner's comments in it, and leaves a signed note that says who changed what. A change that makes AMC less strict needs a second yes, or `--yes` in the terminal.

New routes under `/api/v1/settings` for the signed-in person's own settings, and `/api/v1/policy/settings` for the ones of the workspace. `POST /api/v1/native-tasks` and `fork` take `settings` for one chat. `docs/SETTINGS.md` says where AMC keeps settings and which value counts, and `docs/SETTINGS_LIST.md` lists them all.

freeze-exception: SH-UI - `amc settings` Show and change how AMC looks and works for you.
freeze-exception: SH-UI - `amc settings list` Show all settings, or the ones with these words.
freeze-exception: SH-UI - `amc settings get` Show one setting with everything it can be.
freeze-exception: SH-UI - `amc settings set` Change one setting.
freeze-exception: SH-UI - `amc settings reset` Put one setting back, or all of your own.
