# Have a change reviewed

`amc review` lets an AI look for mistakes in the changes of this folder. Each remark names a file, a line and the words that it is about.

```
$ amc review --ai ollama/llama3.2
AMC asks Ollama (llama3.2) about 3 files, in 1 question.
src/api.ts:42 (high)
  The loop ends one element too early, so the last order is never sent. Use <= here.
  > for (let i = 0; i < last; i++) {

1 remark about 3 files. This is advice; it approves nothing.
```

AMC changes no file, and the AI gets no tools. It reads only the lines of the change and three lines around each place.

## What it looks at

Without a name, AMC reviews the folder where you typed the command, even when you choose a folder above. The folder above then brings the AI and the key, and keeps the records. This also holds for a project with its own Git.

| Command | What the AI gets |
|---|---|
| `amc review` | Everything that changed since the last commit |
| `amc review --against main` | Everything since this branch left `main`, with the changes that are not in a commit yet |
| `amc review -- src/api` | Only this folder or file. Repeat names for more |
| `amc review --diff change.diff` | A file that `git diff` wrote |
| `git diff \| amc review -` | A change from a pipe |

- Git does not know a new file before `git add`. AMC names such files and does not read them.
- A file whose name says that it may hold keys stays here, for example `.env` or `server.key`. AMC names it. A key inside another file is part of the
  change and goes to the AI, so look at the change before you send it to a company.
- For a picture there are no lines to read, so AMC only names it.

A long change is cut into parts of 16,384 characters, and the AI gets one question for each part. AMC says beforehand how many. Twelve is the limit.
A longer change is refused, and nothing is sent. AMC never leaves lines out without saying so.

## Which remarks you see

The AI has to copy the words that a remark is about. AMC compares them with the line that it named, and leaves the remark out when they do not
stand there. It says how many it left out. That shows that a remark is about this change. Whether it is right is for you to judge.

For each part the AI gives at most eight remarks. When an answer cannot be read, its files count as not reviewed, and the end code is 1.

## Which AI, and the key of the folder

`--ai <company>/<model>` names the AI, as with [`amc ask`](ASK.md). Without it AMC takes your own first choice, or asks you.

For an AI with its own address, AMC uses the address and key name saved for this folder. The [signed list of AIs](CONSOLE.md#which-ais-may-answer) applies to reviews too.

AMC signs every review with the key of the folder. At a terminal it opens the key as `amc ask` does. A script needs a private file with the
passphrase: `AMC_VAULT_PASSPHRASE_FILE=/full/path/to/file`. A folder that AMC set up by itself does not open for a script here.

Git runs inside AMC's fence: it can write nothing and reach no network. On a computer without the fence, type `git diff > change.diff` and then
`amc review --diff change.diff`.

## The record

Each question has a signed record of its own, with the question, the answer and the AI. A second record names the parts, their fingerprints and
the remarks. Keys in a remark are blacked out.

Below the remarks AMC prints the command that checks a record, for example `amc session check df8e8f22`. At first it says **Half checked**: confirm the
key of the folder once with `amc trust pin-monitor`. `amc session export` writes a record into a file.

## For programs

`--json` prints one object, also when AMC refuses:

| Field | What it holds |
|---|---|
| `remarks` | A list: `file`, `line`, `side` (`new`, or `old` for a line that was removed), `severity` (`low`, `medium`, `high`), `quote`, `description`. `null` when AMC refused |
| `reviewed`, `notReviewed`, `unsure` | Names of files. `unsure` are those about which the AI could not tell |
| `leftOut`, `noLines`, `unknownToGit` | Files with names of keys, files without lines, and new files that Git does not know |
| `droppedRemarks` | How many remarks had a quote that does not stand on their line |
| `parts` | For each question its `record`, its `files`, the fingerprint of the part and `verdict` |
| `ai`, `usage`, `advice` | The AI, what its company reported, and the sentence that this is advice |
| `exitCode` | The end code |
| `refusal`, `problem` | Only when there is one: why AMC refused, or why some files were not reviewed |

| End code | Meaning |
|---|---|
| 0 | The AI read every file that AMC sent, with or without remarks |
| 1 | AMC refused, a name on the command line fits nothing, or at least one file was not reviewed |
| 3 | You stopped it with Ctrl+C at the question about the folder above |

To let an AI of another company look at the work of an agent, see `amc eval cross-review` in [ACP delegates](ACP_DELEGATES.md).
