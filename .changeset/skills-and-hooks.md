---
"agent-maturity-compass": minor
---

The AI can pick a fitting skill by itself, or start one only when you type its name. You choose it on the page **Skills**, for all skills or for one, or with `amc skills by-itself`. Closing needs no password and counts at once. A new folder can do it from the start. For an older folder, the button **Let it pick** adds the tool for it to the signed list of tools and keeps the comments in that list. New routes: `POST /api/v1/skills/by-itself` and `POST /api/v1/skills/{name}/by-itself`.

You can search and filter your skills, and take several into use with one password, on the page or with `amc skills accept`. That works only where AMC read every file and found nothing, and each signed row says that nobody opened the text. New route: `POST /api/v1/skills/decisions`.

The commands that you wrote for Claude Code, in `~/.claude/commands` and in a trusted project's `.claude/commands`, work where they are after one review. A skill of Claude Code that closes tools starts now, with the tools of AMC closed instead. `${CLAUDE_SKILL_DIR}` and `${CLAUDE_PROJECT_DIR}` are filled, also when no word follows the name. A link in Claude Code's skill folder to the same skill in `~/.agents/skills` no longer hides that skill.

The new page **Hooks** says every hook of a folder as a sentence and shows the programs behind it. After a change it shows the lines that are different. An owner at this computer trusts exactly this version there, takes the trust back, or tries one hook with a made-up action. New routes: `GET /api/v1/hooks`, `POST /api/v1/hooks/decision` and `POST /api/v1/hooks/try`. A switch on each hook, and one for all of them, turns hooks off for now without losing their text or your trust. A hook that listens to a name that no tool of AMC has, such as `Write`, says so and does not count as one that works. In a terminal that is `amc native-extension hooks off` and `hooks on`. New route: `POST /api/v1/hooks/switch`. `amc native-extension hooks untrust` now needs a person, as `hooks trust` does.

**New hook** on the page Hooks makes one by a form. Two are ready: one puts each file that an AI changed in order, with a program that you have, and one keeps the AI away from the files that you name. With Pro you can make one of your own. You read exactly what AMC writes before you type your password. New routes: `GET /api/v1/hooks/form`, `POST /api/v1/hooks/form` and `POST /api/v1/hooks/add`. A hook after a call now gets the input of that call, and `AMC_HOOK_FILES` names its files for a script in `sh`. Going back in a chat takes a file along that such a hook formatted.

**Take over hooks** on the page Hooks shows the hooks that you have in Claude Code and Codex, and for each one whether it fits, fits with a change, or does not fit and why. AMC copies the ones that you tick, with their scripts, after you read the files and type your password. The originals stay as they are, and **Take it back** restores the file from before. A copied hook gets the names that it knows, such as `Bash` and `file_path`, and a patch file by file. New routes: `GET /api/v1/hooks/import` and `POST /api/v1/hooks/import/undo`. A copied hook has the word `speaks` in the hooks file, and an older AMC refuses such a file.

**Change it** on the page of a skill opens its words in a form. The other lines at its top and its other files stay, and AMC keeps the version before. A skill that belongs to another program has **Make my own copy** instead. **Add a blank** puts a gap such as `$customer` into the text, and the form shows what the AI reads when you fill it. Under Pro, a table says which lines at the top AMC follows. New routes: `POST /api/v1/skills/{name}/text` and `POST /api/v1/skills/check`. `GET /api/v1/skills` says in `hint` which words belong after a name.

In the terminal chat, `/skills` lists your skills and starts one, `/skills waiting` names the ones that wait for you and why, and `/hooks` says whether your hooks run. Both pages say when a change counts and have the button **Read again**.

A chat shows a question that starts a skill as you typed it, with the name of the skill, and asks it again with the skill. When a hook stops a step, the chat says so and shows the words of the hook. An event of `GET /api/v1/native-tasks/{taskId}` has the new field `skill`.

The page **Add-ons** shows the plugins for Claude Code that you added: where each came from, its version, how many of its skills work or wait, and what AMC does not start. An owner switches one off or on, removes it, or takes another version. **Add a plugin** takes an address and an exact version, shows what is inside, and keeps it after a second password. The commands in a plugin's folder `commands` work now too. New routes: `GET /api/v1/addons`, `POST /api/v1/addons/look`, `POST /api/v1/addons/add` and `POST /api/v1/addons/decision`. AMC sets the copy of an older version aside now. An older version of AMC does not know the switch and would use the plugin again.

On the page Skills an owner gets skills from an address at an exact version, or takes one from a folder or a single file of this computer. Each copy waits until somebody reads it. **Save it as a file** gives one away as a `SKILL.md` or a ZIP; AMC refuses when it sees a key in it, and names places that look like a person's address first. New routes: `POST /api/v1/skills/look`, `/skills/take`, `/skills/folder` and `/skills/{name}/file`.

Under Pro, the page **Add-ons** also shows the add-ons for AMC itself as cards: maker, version, place, and what each one changes. **Look for new ones** asks your places and names one that does not answer. You press **Upgrade**, **Remove it** or **Ask to add it** instead of typing names, and **Finish it** appears when enough people said yes in Approvals. `GET /api/v1/addons` has them under `native`, and `GET /api/v1/marketplace/search` returns `unreachable`. `amc plugin registry publish --words` writes a name and a description into the list of a place; an older AMC refuses such a list.

AMC upgrades an add-on only from the place and the maker that it came from. `amc marketplace install` and `amc marketplace uninstall` go by the whole id or the short name of an add-on, ask for the whole id when several places have the same short name, and take the version that you give. `GET /api/v1/marketplace/search` returns the short name as `pluginId`, and `GET /api/v1/marketplace/packs/{name}` answers 409 when a short name is not enough.

Each add-on for AMC has a switch, on its card and as `amc plugin off` and `amc plugin on`. An owner stops one at once with the password when it brings no rules and no tests. Otherwise, and for on, it is a request in Approvals. AMC loads nothing of an add-on that is off and does not run its code, and another version of it stays off. New route: `POST /api/v1/addons/native/switch`. An older AMC does not know the switch and would use the add-on again.

freeze-exception: SH-UI - `amc skills accept` Accept several skills at once, only where AMC read every file and found nothing.
freeze-exception: SH-UI - `amc skills by-itself` Let an AI start skills by itself, or only when you type a name; for all skills, or for one.
freeze-exception: SH-UI - `amc skills get` Take skills from a repository at one exact version; each one waits until you read it.
freeze-exception: SH-UI - `amc skills save` Save a skill as one file in this folder, to give it to somebody; refused when it holds a key.
freeze-exception: SH-UI - `amc skills plugins` Show the added Claude Code plugins: where each came from, what works and what waits.
freeze-exception: SH-UI - `amc skills plugin` Switch an added Claude Code plugin off or on, or remove it.
freeze-exception: SH-UI - `amc plugin off` Switch an add-on for AMC off and keep it; one that brings rules or tests needs approval.
freeze-exception: SH-UI - `amc plugin on` Ask to switch an add-on for AMC on again (requires approval, as an install does).
freeze-exception: SH-UI - `amc native-extension hooks off` Switch one hook off, such as PreToolUse:1, or all of them for now.
freeze-exception: SH-UI - `amc native-extension hooks on` Switch one hook on again, or all of them.
