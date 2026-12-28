# What was this AI told?

More than your question goes to an AI: AMC's own rules, the instruction of the agent, the files of the folder, what AMC keeps about you, the tools, the date. This page of a chat shows all of it for one answer, with who wrote it. An owner reads every part word for word.

- **On the page:** press "More" under an answer, then "What was this AI told?". The box behind "Used:" leads there too.
- **In the terminal:** `amc told` shows the last answer of your newest chat, and `/told` the last one of the chat that you are in.

```bash
amc told                         # the parts for the last answer of the newest chat
amc told <chat> --turn 3         # for your third question; amc sessions list shows the chats
amc told <chat> --turn 3 --words # the words of every part
amc told <chat> --out told.md    # saves everything as a file
```

## What it shows

AMC reads the signed record of the chat, not the files and settings of today. For each part you see its name, who wrote it, and the words as they went out.

- Words that a set-up adds to the instruction of the agent are a part of their own, "Words added to the instruction".
- The text that an organisation gives every AI on this computer is a part of its own. Everybody can read it.
- The job and the rules of an agent are a part of their own in a terminal chat. On the page they stand in the first instructions.
- The files of a folder stand one by one. AMC's own sentences about them are a part of their own.
- A part that went out with an earlier question, and only counts as unchanged since then, is shown in full. It says since which question the AI has it.
- What came while the AI worked, for example a rule for a file that it opened, says with which request it came.
- A part that AMC cannot name is shown as "Other", with the names that the record has for it.
- Of the tools you see the names and what AMC says about them. The AI also got the exact form of each one.
- The chat so far, and results of tools, are counted and not repeated. They stand in the chat and in its record.

"Pro" adds the number of the signed row that holds the words, and its checksum.

## What the first sentence means

| It says | It means |
|---|---|
| AMC built this request again from the record, and it is the same. | The record gives exactly the request that was signed when it went out. When AMC asked the AI several times for one answer, this is about the first time. |
| ... and it is not the same. | Something in the record does not fit. The list can be wrong. |
| The words of this message were deleted. | AMC still knows which parts there were, and shows their names. |
| AMC could not build this request again. | Nothing checked the list. |

It shows what went to the AI. It does not say that the AI followed it, or that the answer is right.

When the record of a chat does not verify, AMC shows nothing and says so.

## Save it as a file

"Save as a file" writes everything as Markdown: the parts, the chat, the question, the signed rows with their checksums, and the command that checks an exported chat. The file is not signed. When what AMC keeps about you stands in it, AMC says so before it saves it.

A text that looks like a key is shown with a mark in its place, on the page and in the file.

## Who can see it

In the browser you see your own chats and nobody else's, whatever your role is. You need an account.

Some words come only for an owner who signed in on the computer where AMC runs: the files of the folder, the instruction of the agent with its job and its rules, skills, texts that somebody else wrote for every AI, and parts that AMC cannot name. Everybody else sees that these parts went to the AI, with who wrote them, how long they are and the signed row, and the sentence "An owner of this AMC can read these words." The saved file holds the same.

In the terminal it works alike. In a folder without accounts you see everything. In a folder with accounts you see everything when the vault opens for you. Otherwise the words of these parts stay away.

A chat with Claude Code or Codex has no such page. Those programs put their request together themselves, and AMC does not see it.

Reading it writes nothing.

## For programs

`GET /api/v1/told?chat=<id>&question=3` gives the same with the parts, their rows and the file. A part without words has `text: null`, and `missing` says why: `deleted` or `owner-only`. `amc told --json` gives the parts in the terminal.
