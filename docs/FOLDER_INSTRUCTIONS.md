# What this folder tells the AI

A folder can hold files that every AI reads before your question, such as `AGENTS.md` or `CLAUDE.md`. This page shows them, says which ones count, and lets an owner change them.

- **On the page:** Settings, "What every AI is told", "This folder", "Open". The page "What shapes an agent" and "Find" lead there too.
- **In the terminal:** `amc instructions`, and `/instructions` in a chat. Both name the full path of each file. A chat with the tools for this folder also says at its start which files its AI gets, and which one does not count. To change a file there, use your own editor. `amc instructions --json` gives the same list to a program.

## The text of your organisation

An organisation that looks after this computer can give every AI here one text ([Organisation floor](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/MANAGED_POLICY.md#a-text-for-every-ai)). It stands above the files, word for word, and in `organisation` of `amc instructions --json`. An AI gets it in every folder, also in one that nobody trusted yet. Where a file says something else, this text counts. Nobody can change it here.

## The list

The files stand in the order in which an AI gets them. When two of them disagree, the lower one wins. [Memory files](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/AGENT_LOOP_CONTINUITY.md#memory-files-amcmd-local-overlays-path-imports) explains the names, the limits and the `@path` lines.

| It says | What it means |
|---|---|
| Counts | An AI gets the file. |
| Counts as soon as an AI opens a file like ... | A rule for some files. An AI gets it once it has read or changed a file that fits. |
| Left out | An owner switched the file off. |
| Too long | The file has more than 64 KB. An AI gets none of it. |
| No room | All files together may have 128 KB. The stronger files came first. |
| Same text | It is a link to another file of the list, or a copy of it. An AI gets the words once. |
| Cannot be read | It is a link to another place, a folder, or no text. Or AMC cannot tell for which files a rule counts. |
| Waits | Nobody trusted this folder on this computer yet, so no AI gets any of these files. Read them. Then an owner trusts the folder on the page Folders, types `/trust` in a terminal chat, or types `amc trust workspace` in the folder. |

Under a file stands what you should look at although it counts: an `@name` that leads nowhere, or a line that looks like planted text. An AI gets a file with such a line as information, not as an instruction.

"Pro" adds the checksum of each file, the names that AMC looks for, and what `amc harness audit` says about the files together.

The list shows the top folder. The same names count in a subfolder as soon as an AI opens a file there. Rule files count in the top folder only.

## Files of Claude Code and Codex

A folder that was made for Claude Code or Codex works here without a change. From the weakest file to the strongest, AMC reads:

1. `.cursorrules`, `GEMINI.md`, `CLAUDE.md`, `.claude/CLAUDE.md`
2. rule files: `.claude/rules/**/*.md`, then `.amc/rules/*.md`
3. `AMC.md`, `.claude/AGENTS.md`, `AGENTS.md`
4. the files for one copy of the folder: `CLAUDE.local.md`, `AMC.local.md`, `AGENTS.override.md`, `AGENTS.local.md`

In Codex, `AGENTS.override.md` replaces `AGENTS.md`. Here both go along, and the override wins where they disagree. AMC's own rules stand in `AGENTS.md`, so that one always goes along.

A rule file can say for which files it counts:

```markdown
---
paths:
  - "src/**/*.{ts,tsx}"
---
Write no default exports.
```

Without `paths:` it counts from the start. With it, an AI gets the rule after it has read or changed a file that fits. A file that an AI opened inside a program step does not count for this.

- `*` stands for any words in one folder name, `**` for any folders, `?` for one letter, and `{ts,tsx}` for one of the two.
- A file has at most 16 patterns, each with at most 256 letters and 8 wildcards. A pattern cannot lead out of the folder.
- At most 32 rule files count. AMC follows no link in these folders.
- When AMC cannot read the head of a rule file, the rule does not count, and the list says why. It never counts for all files instead.

## Files above this folder

When you open one part of a large Git repository, the files with these names at the top of the repository, and in the folders between, can count too. They come from outside the folder that you trusted, so each one is off until an owner reads it and switches it on.

- **On the page:** under "From above this folder". Press the file to read it, then use the switch.
- **In the terminal:** `amc instructions` lists them with their full path, and `amc instructions on ../AGENTS.md` switches one on.

The files of the folder itself win over them, and a nearer folder wins over the top. AMC keeps the checksum of the text that you agreed to. When the text changes, the file is off until somebody reads it again. Every new chat in the browser that works with the folder says so then. That a file above the folder exists and is off, a chat says once. When the signature of the list is not good, none of them count.

AMC never looks above the folder that holds `.git`, never in your home folder, and follows no link there. An `@name` line in such a file brings nothing along. Rule files count in the folder itself only.

## Leave a file out

An owner switches a file off with "Counts" beside its name, or with `amc instructions off CLAUDE.md` and `amc instructions on CLAUDE.md`. The choice holds for everybody in this folder, from the next step of an AI on. A file with AMC's own rules always counts.

AMC keeps the names in `.amc/instruction-files.yaml` and signs the file. When the signature is not good, every file counts, and the page says so.

## Change a file

An owner who signed in at the computer where AMC runs can open a file, change it and save it. When there is no `AGENTS.md` yet, the page offers one to begin with: it counts for everybody who works in the folder. `AGENTS.local.md` counts for this copy of the folder and wins over the shared files. A file that another one takes in with `@name` can be read here and not changed.

To add one line to `AGENTS.local.md`, write "Remember that ..." in a chat with the folder and press "Only in this folder", or type `amc instructions add "Use tabs."`.

A change counts from the next step of an AI on, in open chats too.

AMC saves nothing when:

- the file changed after you opened it. Copy your text, then open it again.
- it would have more than 64 KB.
- a line holds what looks like a key. AMC names the line and never repeats it.
- the part between the two marks `AMC-GUARDRAILS` would change. AMC wrote this part, and `amc guide` changes it.
- the file is a link, or has a second name on the disk.
- AMC runs in agent mode, or the signed records of the workspace do not verify.

Everybody else who may look around reads the list and opens no file. An AI, a session link and the admin token open and change nothing here.

### Let an AI write the first one

While there is no `AGENTS.md`, the page offers "Let an AI write AGENTS.md". It opens a new chat that works in this folder, with the task `/init` in the message field. Add what should stand in the file, choose an AI and send it. The AI looks around in the folder, and AMC asks you before it writes the file. In the terminal chat, type `/init`.

## What is recorded

Each save writes one signed row before the file changes: who, which file, and the checksum before and after. Leaving a file out writes one as well: who, which file, on or off. The words are not in the row. They stand in the record of each chat that got them.

## In a chat

When a file of the folder does not count, the page says it once, under the first answer of a chat with the folder: "GEMINI.md does not count here. It has 69 KB, and the limit is 64 KB." When a folder holds rule files or files of Claude Code and Codex, it also says once how many of them AMC reads now.

## For programs

`GET /api/v1/instructions` reads the list. `GET /api/v1/instructions/file?name=AGENTS.md` reads one file. `PUT /api/v1/instructions/file` saves one, and `POST /api/v1/instructions/lines` adds a line to `AGENTS.local.md`. `PUT /api/v1/instructions/counts` leaves a file out or takes it back; for a file above the folder it also takes `sha256`, the checksum of the text that was read. A file is asked for by its name in the list, never by a path of the computer.
