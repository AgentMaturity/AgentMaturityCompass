# Every setting of AMC

[Settings](SETTINGS.md) says how settings work, who may change them and where AMC keeps them. This list is written from the program itself.

## Look and reading

How AMC looks to you.

### Dark or light

Choose the colours of AMC.

- Name: `look.theme`
- Can be: `dark` (Dark), `light` (Light), `auto` (Like your computer)
- Without your choice: auto (Like your computer)
- Counts: at once

### How much you see

Simple shows what you need now. Pro adds tables, files, commands and more settings.

- Name: `look.depth`
- Can be: `simple` (Simple), `pro` (Pro)
- Without your choice: simple (Simple)
- Counts: at once

### See-through panels

Off makes the panels solid. Some people read that more easily.

- Name: `look.glass`
- Can be: on or off
- Without your choice: on
- Counts: at once

### Pictures may move

Off stops movement in AMC. Your computer can also turn movement off.

- Name: `look.motion`
- Can be: on or off
- Without your choice: on
- Counts: at once

## Chat

How your chats work.

### How hard the AI thinks

More thinking can help with hard questions. It takes longer and can cost more. An AI without the level you choose works as it does by itself.

- Name: `chat.effort`
- Can be: `auto` (The AI decides), `off` (No thinking), `low` (A little), `medium` (Medium), `high` (Hard), `max` (As hard as it can)
- Without your choice: auto (The AI decides)
- Counts: in new chats

### New chats begin with my folder

The AI may use the folder of this workspace from the first message. It asks you before it changes something. You can take the folder away in each chat.

- Name: `start.folder`
- Can be: on or off
- Without your choice: off
- Counts: in new chats

### Way of working in new chats

How the AI works in a new chat with a folder. You can choose another way for each message. A chat in the terminal takes Plan first and Ask before everything from here.

- Name: `start.way`
- Can be: `usual` (Ask as usual), `plan` (Plan first, change nothing), `read` (Only read), `ask-all` (Ask before everything)
- Without your choice: Ask as usual
- Counts: in new chats

### The AI may ask me questions

When an AI that works in a folder needs a decision, it asks you in the chat and waits for your next message. Off: it decides by itself or asks in its answer.

- Name: `chat.questions`
- Can be: on or off
- Without your choice: on
- Counts: in new chats

## Records and copies

Keep a copy of the workspace, and decide how long things stay.

### When a copy is too old

AMC says so when the last copy of this workspace is older than this.

- Name: `records.copy-warning`
- Can be: a number from 1 to 365 days
- Without your choice: 7 days
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.backups.maxBackupAgeDaysWarning`. Only an owner changes it.

### Copies need a password

AMC makes no copy that anybody could open.

Without the password nobody can open a copy, also not you.

- Name: `records.copy-locked`
- Can be: on or off
- Without your choice: on
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.backups.requireEncryptedBackups`. Only an owner changes it.

### Keep AMC's own logs

When you tidy up, AMC removes older logs about itself. The records of your agents stay.

- Name: `records.log-days`
- Can be: a number from 1 to 3650 days
- Without your choice: 14 days
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.maintenance.rotateLogsDays`. Only an owner changes it.

### Largest log

When you tidy up, AMC also removes logs about itself that are bigger.

- Name: `records.log-size`
- Can be: a number from 1 to 1024 MB
- Without your choice: 50 MB
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.maintenance.maxLogFileMb`. Only an owner changes it.
