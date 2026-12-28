# Settings

AMC works without a change to any setting. When you want something else, open your picture menu and choose **Settings** (`/console/settings`), or type `amc settings` in a terminal. The [list of all settings](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SETTINGS_LIST.md) shows each one with its values.

## The page

Look for a word, or choose a part at the left. A change counts at once, unless the setting says **In new chats**. **What I changed** shows only the settings that you changed. After each change a note has the button **Undo**, which brings back what you had before. **What I changed** keeps that button for your last change. **Put back** gives one setting its first value again, and **Put everything back** does this for all of them. **Simple** shows the sixteen settings that most people change. **Pro** shows all of them, and the page says how many stand behind it. The search also finds the pages that change something else, and it says so when AMC has no such switch, with the reason.

Every setting has an address. `/console/settings#chat` opens a part, and `/console/settings#chat.effort` opens one setting.

## The first four steps

**Home** shows "Set AMC up in four steps" until you have started something. The page asks for no more than how AMC looks, how you work, your first AI, and what you bring from other programs. You can leave out each step, and nothing on the page waits for the others. Later it is under **Settings**, **Sets and moving**, or at `./settings#start`.

## What AMC would look at

A line at the top of the page says how many things in your set-up are worth a look. Open it to see at most five, the most important first, each with one button. AMC looks if:

- it can use the rules of this folder, and you trust the folder
- an AI is connected
- your rules want a yes from two people while only one can give it
- there is a copy of your records from the last 30 days
- it asks you again after an AI read something from a stranger
- an agent has a daily limit in money

Without the role of an owner you see only the lines about AIs, and as an operator also the one about copies. AMC only reads for this. It gives no grade, and "Nothing needs you" means that these points are fine, not that nothing can go wrong. `amc doctor` checks AMC itself.

## Many settings at once

The part **Sets and moving** has ready sets: Balanced, Careful, Quick, Thorough, Private, Programming and Easy to read. **See the changes** shows each change with a tick, what you have now and what you get. Nothing counts before you press **Use what is ticked**, and **Undo** takes all of it back. Balanced puts back everything that the other sets change.

**Keep my settings as a set** keeps your settings as they are now under a name. When you use that set later, everything that you changed since then goes back too. AMC keeps 20 sets for you.

A set changes only your own settings. It never changes a rule of the workspace, an agent, or a value that your organisation set. When a change costs something or sends words to a company, its line says so.

### Usual here: what an owner suggests

An owner can give everybody in the workspace a start. **Suggest my settings to everybody here** in the same part shows the settings that the owner changed, each with a tick. What stays ticked becomes the set **Usual here**. Everybody who signs in finds it first among the sets, also in the four first steps, sees each change, and decides. Nobody's settings change before they press.

- Only a value that AMC names can stand there: on or off, a number, or one of the choices. Words that a person wrote stay with that person.
- A setting that costs something or sends words to a company starts without its tick, for the owner and for each colleague. The terminal leaves it out and names it.
- The suggestion stands in `.amc/ops-policy.yaml` under `startSettings`. AMC signs the change and leaves a signed note, as for the other settings of the workspace.
- **Suggest nothing** takes it away. Who has used the set keeps the settings.

In a terminal, in the folder of the workspace: `amc settings use usual-here`. An owner suggests with `amc settings set start.for-everybody look.theme=dark chat.effort=high`. This takes the place of what was suggested before. AMC signs it, so the terminal needs the passphrase of the key store, as for every setting of the workspace.

A value that nobody may change is something else: the organisation sets it in its managed policy, see below.

## Your settings in a file

**Save my settings as a file** in the same part writes what you changed into `amc-settings.json`, for another computer or to keep. The file holds no key, no password and no rule of the workspace. It can hold words that you wrote in a setting. With **Save it with About you** it also holds your lines from the page About you, your name for commits, and the words that an AI does not see. Without that, these two stay behind, because you may want to hand the file on.

**Bring settings from a file** shows what the file would change, each line with a tick. A setting that costs something or sends words to a company starts without its tick, and lines about you do too. Below the table AMC says what stays behind and why: a setting that this AMC does not have, a value that does not fit, or one that your organisation set. You need an account for this, because AMC keeps your settings there.

### From Claude Code, Codex or pi

**Bring settings from a file** also reads the settings file of another program: `.claude/settings.json` of Claude Code, `.codex/config.toml` of Codex, or `.pi/agent/settings.json` of pi, all in your home folder. In a terminal, `amc settings import --from claude` finds the file itself. The same works with `codex` and `pi`.

AMC takes over how things look, how hard the AI thinks, notices, your editor, and the line in your commits. Other areas have their own way: skills, helpers and tool programs on **Bring your things**, and stricter rules with `amc rules bring`. The other program stays as it is.

Some things never come along: keys and sign-ins, a rule that allows something, and a mode that asks less. AMC names each line that stays behind and says why. It does not show the value.

## Where AMC keeps your settings

AMC keeps only what you changed, in one file for each person. The file is in the AMC home folder (`AMC_HOME`, or `~/.config/amc`) and never in a project:

| You are | File |
| --- | --- |
| signed in with your account | `state/settings/<account number>.json` |
| at a terminal, in a folder without an account of your name | `state/settings/this-computer.json` |
| at a terminal or signed in, with the account that you made for yourself in a new folder, with the name of your computer account, as `amc init --coding` does, while nobody else has an account there | `state/settings/this-computer.json`: what you choose counts in every folder |
| in a browser without an account | none: the browser keeps your settings until you have an account |

This file is not signed, and nothing in it gives a right. It holds no key and no password. Rules for agents, approvals and limits stay in the signed files of the workspace. A setting of yours can make AMC stricter than these rules, never looser.

Your own sets are in `state/settings-sets/<the same name>.json`. A third file, `state/settings-before/<the same name>.json`, holds what your last ten changes replaced. Undo reads it. When you delete it, only the way back is gone.

AMC does not change these files for a program that an AI agent started. When AMC cannot read the file, it works with its own values and says so. Only the chats stop there: their AI sees no output of a tool until AMC can read the file, because [the words that it must not see](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/TOOL_OUTPUT_REDACTION.md#your-own-words) may stand in it. **Put everything back** then starts a new file.

## Which value counts

A later line wins over the lines before it:

1. what AMC came with, or what your organisation chose to begin with
2. what you changed
3. what you chose for one chat
4. what your organisation set for this computer

An organisation sets values in its [managed policy](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/MANAGED_POLICY.md) with `person.settings`. The page says so beside the setting, and nobody can change it there. With `person.startSettings` it only chooses what a setting begins with. The page and `amc settings` say so, and you can change it. In a browser without an account these start values do not count.

## Settings of the workspace

Some settings count for everybody in a workspace, for example when a copy is too old, or how hard an AI may think at most. They stand in the signed files of the workspace, and the list of all settings names the file for each one. Everybody who signed in can read them. Only an owner can change them, on the settings page or in a terminal in the folder of the workspace.

- AMC signs the changed file and leaves a signed note in the evidence. The note says who changed what, and when.
- A change that makes AMC less strict needs a second yes. The page asks for it, and the terminal wants `--yes`.
- When somebody else changed the same file while you looked at it, AMC changes nothing and asks you to look again.
- AMC changes nothing for a program that an AI agent started, while its key store is locked, or in a file whose signature it cannot check.
- Your own comments in the file stay.
- **What changed here**, under **Records and copies**, lists these changes, and so does `amc settings history`. AMC checks each note before it shows it. Everybody who signed in sees what changed, and owners and auditors also see who did it. Your own settings are not signed, so they have no history.

The filter that reads what goes to an AI and what comes back has two levels and five kinds of risk. Each text gets a number from 0 to 100. AMC warns from the first level and refuses from the second, when the filter is set to Block. The page Firewall shows both levels under Pro, and it says what the filter would do with five example texts before you save. In a terminal: `amc settings set filter.refuse-from 60`. When you change between Observe, Warn and Block, your levels stay.

A few things need more than one owner, or have a page that explains them better. The settings page shows the way to them: which AIs may work here, who has to approve what, the tools and actions of agents, people and roles, budgets and leases.

## In a chat

**New chats begin with my folder** and **Way of working in new chats** press the two buttons of the message box for you when a chat begins. You can take both back in the chat. When the folder is not ready, or the AI cannot use one, the chat begins without it and says why. The rules of the folder stay as they are. When new chats may also look things up on the web, the folder goes first, because one chat has the folder or the web. In a terminal: `amc settings set start.way plan`. `amc chat` takes **Plan first** and **Ask before everything** from there. **Only read** counts in the browser alone.

The button with the sliders in the message bar shows the settings of this chat. A change there counts for this chat only. **Use for all new chats** makes it your usual choice.

**Always with GPT** (or the AI that answers in this chat) keeps only the level of "How hard the AI thinks", and only for this AI. AMC writes it into the list `ai.effort`, one line for each AI: company, `/`, model, a space and the level, for example `openai/gpt-6.3-astra high`. Both ways of OpenAI count as one company. In a new chat this level counts before your usual one, also when a chat goes on with that AI. What your organisation set stands above both. `amc chat` reads the list too:

```bash
amc settings set ai.effort "openai/gpt-6.3-astra low" "anthropic/claude-opus-5-6 high"
```

This writes the whole list. To take an AI out, take its line out.

Not every AI takes every value. The box shows what the AI of this chat takes. When your usual choice does not work with an AI, AMC leaves it out for that chat and says so. It never puts another value in its place. When you chose a value for this one chat and the AI does not take it, AMC refuses and says why.

The signed record of a chat holds the settings it started with. AMC does not change that record, with one exception: when a chat reached the price or the number of tokens that you chose, **Go on for 5.00 dollars more** writes the larger number into it. When you change a setting in a running chat, your next message goes on in a new chat with everything before it, and the old one stays in the records. When AMC cannot copy the steps or the pictures, the new chat gets the words. The panel says so before you choose.

**May use helpers** lets the AI send out other AIs that read in your folder. [Helpers](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/HELPERS.md) says what they may do and why the switch sometimes does not move. It counts for new chats in the browser and for `amc chat`.

## In the terminal

```bash
amc settings                          # shows what you changed
amc settings list                     # shows all settings
amc settings list thinking            # shows the ones with this word
amc settings list --weaker            # shows the workspace's that are less strict than at the start
amc settings list --at 2026-12-01     # shows how the workspace's stood at the end of a day
amc settings get chat.effort          # shows one with everything it can be
amc settings set chat.effort high     # changes one
amc settings reset chat.effort        # puts one back
amc settings reset --all              # puts all of yours back
amc settings history                  # shows who changed the workspace's
amc settings edit                     # opens all of yours as text in your editor
amc settings path                     # says where the file with them is
amc settings sets                     # shows the ready sets and your own
amc settings sets --keep evening      # keeps your settings as they are now as a set
amc settings use careful              # shows what a set changes, asks, and changes it
amc settings export mine.json         # saves your settings in a file, and never writes over one
amc settings import mine.json         # shows what a file changes, asks, and changes it
amc settings import --from codex      # does the same with the settings of Codex here, or of claude or pi
amc settings undo                     # takes back your last change, and after it the one before
```

`amc settings edit` starts the editor that `VISUAL` or `EDITOR` names, or nano. Each setting stands on a line of its own, with what it can be above it. When a line does not fit, AMC names it and opens your text again. Then it shows what would change and asks you. Until your yes the old settings stay.

`--at` starts from the signed files of now and goes back through the signed notes. Where somebody changed a file without a note, AMC writes **not known** and does not guess. Your own settings have no history, because AMC does not sign them.

When you mistype a name, AMC says which setting you can have meant.

The terminal uses the account of the folder that has the name of your computer account. Without one, the terminal has settings of its own, and the browser does not show them. `amc chat` takes the settings of the part **Chat** for a new session. A flag that you type wins over them. A session that you open again keeps the way it worked. `--about-me` takes your lines of About you along, with `export` and with `import`. `import` leaves out a setting that costs something or sends words to a company, and it names each one.

`amc settings undo` is for your own settings. A setting of the workspace goes back with `amc settings set`, because AMC signs it.

`amc settings --json` and `amc settings get <name> --json` print data for a script.

## For programs that use the API

The routes under `/api/v1/settings` work on the file of the signed-in person. No role opens the file of somebody else.

| Route | Does |
| --- | --- |
| `GET /api/v1/settings` | Every setting with its words, its value, where the value comes from and what it can be. `before` holds what your last change replaced: send it as `values` to take that change back |
| `PATCH /api/v1/settings` | Changes some: `{"values":{"chat.effort":"high","look.glass":null}}`. `null` puts one back. When one value does not fit, nothing changes |
| `DELETE /api/v1/settings` | Puts everything back. The body is `{"confirmed":true}` |
| `POST /api/v1/settings/sets` | Keeps the settings as a set: `{"name":"evening"}`. `sets` in the answer of the first route holds all of them, with the values |
| `DELETE /api/v1/settings/sets` | Removes a set of the person: `{"name":"evening"}` |
| `GET /api/v1/settings/file?aboutMe=yes` | The words of the file. Without `aboutMe` it has no lines about the person |
| `POST /api/v1/settings/file` | Reads such a file, or one of Claude Code, Codex or pi: `{"text":"…"}`. It changes nothing. The answer has `values`, `lines` and what is `left` with the reason |
| `GET /api/v1/settings/chat?provider=&model=&tools=` | What a new chat with this AI can choose, and what it starts with |
| `GET /api/v1/policy/settings` | The settings of the workspace, with the signed file each one stands in. `start` holds the set Usual here, or `null` |
| `GET /api/v1/setting-changes` | Who changed which setting of the workspace, from the signed notes, newest first |
| `POST /api/v1/policy/settings` | An owner changes some of one file: `{"values":{"records.copy-warning":3},"seen":"<digest from the answer above>"}`. AMC answers 409 `WEAKER_NEEDS_YES` with a sentence when the change makes it less strict. `"confirmed":true` does it |

`POST /api/v1/native-tasks` and its `fork` take `settings` for one chat. An unknown name gets 404 `SETTING_UNKNOWN`, a value that does not fit 400 `VALUE_REFUSED`, a value that the AI does not take 409 `AI_LACKS_VALUE`, and a setting of the organisation 403 `SET_BY_ORGANISATION`.

The administrator key and the demo have no account. They read the values that AMC came with and can change nothing. Studio's `/openapi.yaml` gives the exact form of each request.
