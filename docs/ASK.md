# Ask one question

`amc ask` sends one question to an AI and prints only the answer. It works at a terminal, in a script and behind a pipe.

```
amc ask --ai ollama/llama3.2 "What does this error mean: ENOSPC?"
```

The answer goes to the output. Everything else goes to the error output, so `amc ask … > answer.txt` holds the answer
and nothing more. `amc -p "…"` is the short form.

You can run several questions at once in the same folder. If another program is writing records and AMC says it sent nothing, wait for it to finish and retry. Otherwise, check the record before asking again.

## The first day

**At a terminal.** Go to your folder and ask. AMC sets the folder up when it is new. In your home folder AMC makes a
folder `AMC` for itself and works there. To take a file along, put it into that folder and type `--file AMC/notes.md`.

If a folder above has AMC, `amc ask`, `amc review` and `amc pass` ask whether to work there.
In a script they stay here and write one line to the error output.
File names still start in the folder where you typed them.

**Through a pipe.** The text goes along with your question:

```
cat error.log | amc ask --ai ollama/llama3.2 "Why did this fail?"
```

Text from a pipe is only read. A `/name` in it starts no skill, and an `@name` takes no file along. To start a skill, type it
yourself: `amc ask "/name …"`.

Inside a loop (`while read line`), or in a script that is itself fed to a shell, the rest of that input belongs to somebody
else. AMC sees that when the input is a file, and sends nothing of it. Behind a pipe, and over `ssh`, it cannot see it and
would send the rest along. So end the command with `< /dev/null` there:

```
while read -r name; do amc ask --ai ollama/llama3.2 "Who is $name?" < /dev/null; done < names.txt
```

**On a server.** Set the folder up once, then ask as often as you like:

```
amc --yes
amc ask --ai ollama/llama3.2 "Your question" < report.txt
```

In a CI job every run starts with a new folder. There `--set-up` does it on the way, and prints one line on the error
output instead of a report. The key of the AI comes from the environment, for example `OPENAI_API_KEY`:

```
amc ask --set-up --ai openai/gpt-5.4-mini "What changed here?" < changes.diff
```

## The key of the folder

AMC signs every question and every answer, so it needs the key of the folder.

- A folder that `amc`, `amc chat`, `amc ask` or `amc --yes` set up opens by itself on the computer where that happened.
  It stays closed for another assistant, in agent mode (`amc mode`), and when the folder came from another computer.
- A folder made with `amc init` has a passphrase that you chose. At a terminal AMC asks for it. In a script, write it
  into a private file that only you can read, and name the file: `AMC_VAULT_PASSPHRASE_FILE=/full/path/to/file`.
  `amc vault passphrase` changes the passphrase of such a folder.

When nobody is at a terminal, two things are different. The record says so. And a step that needs a yes is refused at
once, because nobody is there to give it.

## Which AI answers

- `--ai <company>/<model>` names it, for example `--ai anthropic/claude-opus-4-5`. The part before the slash is one of
  the names that `amc agent-loop providers` lists. `Claude`, `LM-Studio` and `lm studio` count too. When AMC does not know
  a name, it says so. At a terminal you then choose from the list.
- `--also openai/gpt-5` asks a second AI the same question. Both answers come one below the other, each under the name of its
  AI and with a record of its own. With `--json` you get one object on a line for each. Each AI costs what one question costs.
- `--continue` and `--from` keep the AI of the earlier question, unless you name another one.
- Otherwise AMC takes your own first choice when there is one. At a terminal it asks you. In a script it says that it
  knows no AI, and stops.

Chat, `amc ask` and `amc review` follow the folder's signed list of AIs. If an AI moved, ask an owner to [check its address and renew the list](CONSOLE.md#which-ais-may-answer).

`--instructions "Answer in German, in one sentence."` says what holds for the answer. The words go out behind your question,
and they stand in the record like the question. `--append-system-prompt`, the name in Claude Code and pi, does the same.

`--set chat.effort=high` changes a chat setting for this one question. Repeat it for more settings. [Every setting](SETTINGS_LIST.md) has the names
in its part "Chat". Your own settings stay as they are, and what your organisation set stays too. `amc chat --set …` does the same for a new chat.
One of them is only for the page Chat: `chat.private`.

`amc ask` sends nothing that AMC knows about you, and it does not use the way of answering from your settings. Choose one for this question with
`--set chat.style=short`. Your own way of answering and `--set chat.about-me=on` work in a chat only.

Store a key once with `amc credentials set ANTHROPIC_API_KEY`. Never put a key into the command.

## Files

- `--file notes.md` takes a text file of this folder along. Repeat it for more files.
- `--file src/app.ts:10-24` takes only these lines along, and `--file src/app.ts:10` one line. Only the size of the
  lines counts then, up to a file of 32 MB.
- `@notes.md` inside the question you type does the same, also with lines. In text from a pipe an `@` means nothing.
- `src/` with its slash gives the AI the names in that folder, not the words of the files.
- A Word, Excel, PowerPoint or OpenDocument file goes along as its words, so `--file offer.docx` and `@prices.xlsx` work too.
  Its pictures, remarks and hidden parts stay out. The size of the words counts, up to a file of 20 MB.
- `--image picture.png` takes a picture along, and so do `@picture.png` and `--file picture.png`.
- `--file report.pdf` and `@report.pdf` take a PDF along, up to 7 MB. Claude, Gemini and OpenAI Responses get the whole file,
  also its author and title, and a page can cost 1,500 to 3,000 tokens. Every other AI gets its words, up to 200 pages and
  256 KB. A program of this computer reads them: PDFKit on a Mac, `pdftotext` on Linux when it and `bwrap` are
  installed. For a scan without text, send a page as a picture if your AI can read pictures.

Up to 100 KB for one file and 256 KB together. AMC never sends its own folder, `.env` files or keys in this way.

## What the AI may do

| `--tools` | What happens |
|---|---|
| `none` | The AI only answers. |
| `read` | The AI may look into the files of this folder. A change is only played through, and AMC says that nothing was changed. This is the start value in a folder with signed rules for tools. |
| `ask` | A change waits for your yes on the page Approvals. Only for a person at a terminal. |

## Go on

`amc ask --continue "And how do I repair it?"` goes on with the newest question of this folder. AMC makes a copy and
leaves the earlier record as it was. `--from 1f2e3d4c` goes on with one certain record. Its first letters are enough.

You can also take the command from the page. Choose "Pro" for the detail, open the menu of a chat and choose "Do this
from a script". The box shows two commands to copy: one asks the last question again, the other goes on with the chat
in a copy. The commands hold the words of your question.

## A message when it has ended

`amc ask --tell teams "…"` sends a message to the channel `teams` when the question has ended, so you can go away meanwhile. An owner adds
channels in AMC under Connections, Messages ([Connectors](CONNECTORS.md)). `--tell` without a name takes every channel that is switched on there for
"An answer is ready". Put the question last.

- The message holds the time, the agent, how it ended and the number of the record. It never holds words of the question or the answer.
- A name that AMC does not know is refused before the question goes out.
- A message that does not go out changes nothing about the answer or the end code. One line on the error output names it.
- In agent mode (`amc mode`) the channels of the page stay silent, and AMC says so.

To start a program of your own instead, use a hook at `Stop` ([Hooks](NATIVE_HOOKS.md)).

## The record

After the answer comes one line:

```
Record 1f2e3d4c, Ollama (llama3.2). Check it: amc session check 1f2e3d4c
```

Type that command. At first AMC says **Half checked**: it needs your yes to the key of the folder. Give it once with
`amc trust pin-monitor`, and check again. [Check the records](CHECK_RECORDS.md) explains the answers.

For a program, `--json` gives the command `amc agent-loop verify` with the whole number of the record. It wants the fingerprint
of the key from a place outside the folder: `shasum -a 256 .amc/keys/monitor_ed25519.pub` shows it. Put it into
`AMC_EXPECTED_MONITOR_FINGERPRINT`, and the command works without it.

`--quiet` leaves the line out. The record is written all the same.

## An object for a program

`--shape invoice.json` makes the answer an object with exactly the fields that you name. The file holds a
[JSON schema](https://json-schema.org/) that describes an object:

```json
{
  "type": "object",
  "properties": { "number": { "type": "string" }, "total": { "type": "number" } },
  "required": ["number", "total"],
  "additionalProperties": false
}
```

```
amc ask "Take out the number and the total" --shape invoice.json < invoice.txt
{"number":"A-17","total":12.5}
```

AMC checks the object on this computer. An AI that writes the object as its whole answer, alone or in one code block,
gave the right shape too. When it does not fit, AMC asks once more. After two wrong answers it prints
nothing and ends with 1. The check is about the shape: whether the values are right is for you to look at.

- The question uses no tools and starts a record of its own, so `--tools`, `--continue`, `--from`, `--stop` and `--events` do not go along.
- The file is one file on this computer, up to 64 KB. AMC fetches nothing from the web, also not for a `$ref` inside it.
- The AI has to be able to use functions. The stand-in cannot, and some small models on your own computer cannot either.
- The record holds the fingerprint of the file (`shasum -a 256 invoice.json`), both answers, the second try and the
  result. It holds the place of the file only when it lies inside the folder.

## For programs

`--json` prints one object, also when AMC refuses:

| Field | What it holds |
|---|---|
| `answer` | The answer, with `--shape` the object, or `null` when there is none |
| `ended` | How the turn ended, for example `complete` |
| `exitCode` | The end code |
| `record` | The record, or `null` |
| `check` | The command that checks the record: `amc session check` and its number |
| `ai` | The AI, as `--ai` takes it |
| `usage` | What the AI company reported, with an estimate of the cost where AMC knows the price |
| `note` | What a person has to know: why the answer stops early, or that nothing was changed. Otherwise `null` |
| `refusal` | Only when AMC refused, or when no answer had the shape: the reason in one sentence |

`--events` prints every event as one line of JSON, the same as `amc agent-loop run --output-format stream-json`
([Headless runs](NATIVE_HEADLESS.md)).

`--stop` sets a limit, for example `--stop timeout-ms:60000` or `--stop max-cost-usd:0.50`.

Your settings count here too: the steps for one answer, the price at which a chat stops, and your limit for a month
(`amc settings set limit.month-usd 20`). At the limit for a month AMC sends nothing and names the day on which it starts
again. An AI on this computer still answers.

| End code | Meaning |
|---|---|
| 0 | The answer is complete |
| 1 | There is no answer, or AMC refused. The error output says why |
| 3 | Somebody stopped it |
| 4 | It reached a limit. `amc ask --continue "Go on"` goes on |
| 5 | A rule of the folder stopped it |
| 6 | The answer is complete, but a step was refused or did not finish |

A program that starts `amc ask` with an open input that never says anything waits three seconds longer. Close the input,
or send the question through it: `amc ask -`.
