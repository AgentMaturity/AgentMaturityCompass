# What this folder tells the AI

A folder can hold files that every AI reads before your question, such as `AGENTS.md` or `CLAUDE.md`. This page shows them, says which ones count, and lets an owner change them.

- **On the page:** Settings, "What every AI is told", "This folder", "Open". The page "What shapes an agent" and "Find" lead there too.
- **In the terminal:** `amc instructions`, and `/instructions` in a chat. Both name the full path of each file. To change a file there, use your own editor. `amc instructions --json` gives the same list to a program.

## The list

The files stand in the order in which an AI gets them. When two of them disagree, the lower one wins. [Memory files](AGENT_LOOP_CONTINUITY.md#memory-files-amcmd-local-overlays-path-imports) explains the names, the limits and the `@path` lines.

| It says | What it means |
|---|---|
| Counts | An AI gets the file. |
| Too long | The file has more than 64 KB. An AI gets none of it. |
| No room | All files together may have 128 KB. The stronger files came first. |
| Same text | It is a link to another file of the list, or a copy of it. An AI gets the words once. |
| Cannot be read | It is a link to another place, a folder, or no text. |
| Waits | Nobody trusted this folder on this computer yet, so no AI gets any of these files. Read them, then type `amc trust workspace` in the folder. |

Under a file stands what you should look at although it counts: an `@name` that leads nowhere, or a line that looks like planted text. An AI gets a file with such a line as information, not as an instruction.

"Pro" adds the checksum of each file, the names that AMC looks for, and what `amc harness audit` says about the files together.

The list shows the top folder. The same names count in a subfolder as soon as an AI opens a file there.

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

## What is recorded

Each save writes one signed row before the file changes: who, which file, and the checksum before and after. The words are not in the row. They stand in the record of each chat that got them.

## In a chat

When a file of the folder does not count, the page says it once, under the first answer of a chat with the folder: "GEMINI.md does not count here. It has 69 KB, and the limit is 64 KB."

## For programs

`GET /api/v1/instructions` reads the list. `GET /api/v1/instructions/file?name=AGENTS.md` reads one file. `PUT /api/v1/instructions/file` saves one, and `POST /api/v1/instructions/lines` adds a line to `AGENTS.local.md`. A file is asked for by its name in the list, never by a path of the computer.
