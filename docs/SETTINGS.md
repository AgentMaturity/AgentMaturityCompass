# Settings

AMC works without a change to any setting. When you want something else, open your picture menu and choose **Settings** (`/console/settings`), or type `amc settings` in a terminal. The [list of all settings](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SETTINGS_LIST.md) shows each one with its values.

## The page

Look for a word, or choose a part at the left. A change counts at once, unless the setting says **In new chats**. **What I changed** shows only the settings that you changed. After each change a note has the button **Undo**, which brings back what you had before. **What I changed** keeps that button for your last change. **Put back** gives one setting its first value again, and **Put everything back** does this for all of them. Pro shows more settings than Simple. The search also finds the pages that change something else, and it says so when AMC has no such switch, with the reason.

Every setting has an address. `/console/settings#chat` opens a part, and `/console/settings#chat.effort` opens one setting.

## Many settings at once

The part **Sets and moving** has ready sets: Balanced, Careful, Quick, Thorough, Private, Programming and Easy to read. **See the changes** shows each change with a tick, what you have now and what you get. Nothing counts before you press **Use what is ticked**, and **Undo** takes all of it back. Balanced puts back everything that the other sets change.

**Keep my settings as a set** keeps your settings as they are now under a name. When you use that set later, everything that you changed since then goes back too. AMC keeps 20 sets for you.

A set changes only your own settings. It never changes a rule of the workspace, an agent, or a value that your organisation set. When a change costs something or sends words to a company, its line says so.

## Where AMC keeps your settings

AMC keeps only what you changed, in one file for each person. The file is in the AMC home folder (`AMC_HOME`, or `~/.config/amc`) and never in a project:

| You are | File |
| --- | --- |
| signed in with your account | `state/settings/<account number>.json` |
| at a terminal, in a folder without an account of your name | `state/settings/this-computer.json` |
| in a browser without an account | none: the browser keeps your settings until you have an account |

This file is not signed, and nothing in it gives a right. It holds no key and no password. Rules for agents, approvals and limits stay in the signed files of the workspace. A setting of yours can make AMC stricter than these rules, never looser.

Your own sets are in `state/settings-sets/<the same name>.json`. A third file, `state/settings-before/<the same name>.json`, holds what your last ten changes replaced. Undo reads it. When you delete it, only the way back is gone.

AMC does not change these files for a program that an AI agent started. When AMC cannot read the file, it works with its own values and says so. **Put everything back** then starts a new file.

## Which value counts

A later line wins over the lines before it:

1. what AMC came with
2. what you changed
3. what you chose for one chat
4. what your organisation set for this computer

An organisation sets values in its [managed policy](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/MANAGED_POLICY.md) with `person.settings`. The page says so beside the setting, and nobody can change it there.

## Settings of the workspace

Some settings count for everybody in a workspace, for example when a copy is too old. They stand in the signed files of the workspace, and the list of all settings names the file for each one. Everybody who signed in can read them. Only an owner can change them, on the settings page or in a terminal in the folder of the workspace.

- AMC signs the changed file and leaves a signed note in the evidence. The note says who changed what, and when.
- A change that makes AMC less strict needs a second yes. The page asks for it, and the terminal wants `--yes`.
- When somebody else changed the same file while you looked at it, AMC changes nothing and asks you to look again.
- AMC changes nothing for a program that an AI agent started, while its key store is locked, or in a file whose signature it cannot check.
- Your own comments in the file stay.

The filter that reads what goes to an AI and what comes back has two levels and five kinds of risk. Each text gets a number from 0 to 100. AMC warns from the first level and refuses from the second, when the filter is set to Block. The page Firewall shows both levels under Pro, and it says what the filter would do with five example texts before you save. In a terminal: `amc settings set filter.refuse-from 60`. When you change between Observe, Warn and Block, your levels stay.

A few things need more than one owner, or have a page that explains them better. The settings page shows the way to them: which AIs may work here, who has to approve what, the tools and actions of agents, people and roles, budgets and leases.

## In a chat

The button with the sliders in the message bar shows the settings of this chat. A change there counts for this chat only. **Use for all new chats** makes it your usual choice.

Not every AI takes every value. The box shows what the AI of this chat takes. When your usual choice does not work with an AI, AMC leaves it out for that chat and says so. It never puts another value in its place. When you chose a value for this one chat and the AI does not take it, AMC refuses and says why.

The signed record of a chat holds the settings it started with. AMC does not change that record. When you change a setting in a running chat, your next message goes on in a new chat with the same words, and the old one stays in the records. A chat that uses a folder, or that holds a picture, a sound or a file, keeps its settings to the end.

## In the terminal

```bash
amc settings                          # shows what you changed
amc settings list                     # shows all settings
amc settings list thinking            # shows the ones with this word
amc settings get chat.effort          # shows one with everything it can be
amc settings set chat.effort high     # changes one
amc settings reset chat.effort        # puts one back
amc settings reset --all              # puts all of yours back
amc settings sets                     # shows the ready sets and your own
amc settings sets --keep evening      # keeps your settings as they are now as a set
amc settings use careful              # shows what a set changes, asks, and changes it
amc settings undo                     # takes back your last change, and after it the one before
```

The terminal uses the account of the folder that has the name of your computer account. Without one, the terminal has settings of its own, and the browser does not show them. `amc chat` takes the settings of the part **Chat** for a new session. A flag that you type wins over them. A session that you open again keeps the way it worked. `amc settings undo` is for your own settings. A setting of the workspace goes back with `amc settings set`, because AMC signs it.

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
| `GET /api/v1/settings/chat?provider=&model=&tools=` | What a new chat with this AI can choose, and what it starts with |
| `GET /api/v1/policy/settings` | The settings of the workspace, with the signed file each one stands in |
| `POST /api/v1/policy/settings` | An owner changes some of one file: `{"values":{"records.copy-warning":3},"seen":"<digest from the answer above>"}`. AMC answers 409 `WEAKER_NEEDS_YES` with a sentence when the change makes it less strict. `"confirmed":true` does it |

`POST /api/v1/native-tasks` and its `fork` take `settings` for one chat. An unknown name gets 404 `SETTING_UNKNOWN`, a value that does not fit 400 `VALUE_REFUSED`, a value that the AI does not take 409 `AI_LACKS_VALUE`, and a setting of the organisation 403 `SET_BY_ORGANISATION`.

The administrator key and the demo have no account. They read the values that AMC came with and can change nothing. Studio's `/openapi.yaml` gives the exact form of each request.
