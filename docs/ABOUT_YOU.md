# About you

You can tell AMC a few things about yourself, for example "Short answers first." or "Answer in German." The AIs you chat with in AMC then get these lines, so you say them once. This page says what AMC keeps, which AI gets it, and what deleting does.

## What AMC keeps

One file for each person, in the AMC home folder (`AMC_HOME`, or `~/.config/amc`) and never in a project:

| You are | File |
| --- | --- |
| signed in with your account | `state/about-you/<account number>.json` |
| at a terminal, in a folder without an account of your name | `state/about-you/this-computer.json` |

It holds:

- your lines: at most 24, each up to 160 characters. The lines that go along with a message have at most 1,500 characters together. AMC notes for each line a number, what it is about, the day, and where it came from: you wrote it, you said yes to a question from AMC, or you brought it from another assistant. When you change the words of a line, AMC notes that you wrote it on that day.
- your AIs in the order you like them, the AI you want first for a kind of work, and the AI companies that get no lines.
- which buttons under an answer you pressed, how often and in which chats, and what you answered when AMC asked about them. No word of a chat is in it. AMC shows a button only while it has a question about it.

AMC does not keep a line in which it finds an email address, a phone number, an ID number, a card number, a key, a password or another long number. It says what it found, and you use other words. It can miss one, so do not write such things here.

Only the computer account that runs AMC, and an administrator of that computer, can read the file. It is not encrypted and not signed. AMC does not change it for a program that an AI agent started. It knows such a program by the marks that agents leave in its environment, and AMC leaves one in the commands and hooks that it runs for an AI. A program of that computer account without such a mark can still change the file. An outside agent or a tool server that you connect gets no mark from AMC.

## Which AI gets it

The AI of a chat that you start yourself gets the lines that are on, with every message you send. That is a chat in the browser, signed in with your account, or `amc agent-loop chat` in the terminal. AMC tells the AI that these are wishes and not permissions. A line never allows an action: tools, approvals and limits work as they do without it. Whether an AI follows a line is up to the AI.

A line about tools stays with AMC, for example "For code, ask Claude first." No AI gets it.

No AI gets the lines

- while you paused them, or when AMC cannot read the file;
- in the examples you review while you build an agent, in background tasks, in a helper that an AI starts, in a chat with an agent that a project built, in a chat from another program through `amc acp`, and in `amc agent-loop run`;
- in a folder whose rules AMC cannot check. Your home folder is one, because AMC keeps files of its own there. AMC keeps no new lines in such a folder;
- in a regulated project, until your organisation sets `person.aboutYou: true` in its [managed policy](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/MANAGED_POLICY.md). With `false` it is off in every project on the computer. You can still read, switch off and delete your lines there. AMC keeps no new ones.

`amc me --json` shows word for word what goes along with a message, in `goesAlong`. When no line goes along, AMC sends exactly what it would send without this feature.

## Which AI answers first

Every new chat begins with the first AI of your order that can answer now: in every browser, in the Mac app and in `amc chat`. Put your AIs in order on the page Connections with "Earlier" and "Later". In a chat, open the menu that shows who answers and press "Make this my usual AI". In the terminal:

```bash
amc models first anthropic claude-opus-5-6
```

The order is also the menu "Which AI should answer?" in Chat, and it can hold several AIs of one company. Open an AI on Connections to put it there, to take it out, or to give it your own name, such as "Quick one". Its real name always stands below. Only you see your names: no AI gets them, and the record of a chat keeps the real name. Without an order the menu shows the last six AIs that this browser knows.

On Connections, "Who does what" keeps an AI for texts, research, code, data or plans. Each one gets a button above the first question of a new chat, and a press on it takes that AI. AMC never guesses the kind of work from your words.

An AI without a key, or one that the rules of the workspace do not allow, is passed over, and the new chat says so. You can still choose another AI for one chat. That choice counts for this chat only. `amc chat` uses the order when you name no provider, model, address or key. A chat that you open again keeps its own AI.

`amc models first` changes the order that the terminal uses. The section "In the terminal" says when that is the same one as in your browser. `amc me` shows it.

## When you switch off an AI company

No AI of that company gets the lines. ChatGPT, Codex and OpenAI are one company. As soon as one company is off, an AI gets no lines either when AMC cannot tell who reads them:

- OpenRouter, because it hands the words on to others.
- An AI at another address than the usual one of its company. For Azure OpenAI that is `https://<name>.openai.azure.com`.
- An AI for your own computer, such as Ollama, at an address elsewhere. AMC takes only `[::1]` and addresses that begin with `127.` for this computer, not the name `localhost`.

When your list holds a company that this version of AMC does not know, only an AI on your own computer gets the lines. In the terminal, a chat with stand-in AIs gets the lines only when all of them may see them.

## When a chat stops

Every message sends the earlier messages of its chat again, with the lines that came with them. So a chat that was given lines sends nothing more

- when one of its AIs may not get them now, because you switched off its company or because the project does not allow it;
- when it goes on for somebody else: another account, another program through `amc acp`, or a terminal that has lines of its own;
- when AMC cannot read your file, or the file is gone.

AMC checks this before each message. An answer that is already on its way goes on to its end. When a chat stops, AMC says so. Start a new chat. A copy of the chat leaves the lines out, but earlier answers can still repeat them. A pause, and a line that you delete or switch off, stop no chat.

## When AMC asks

AMC counts when you press a button such as Shorter under an answer. When you pressed the same one in two chats, AMC asks once: "Do this every time?" For the AI you want first for a kind of work it asks after three chats. The question waits until you answer it. The sentence it proposes is written in the program; no AI writes it, and AMC reads no message for this. It asks at most one question in a chat. After a no, it does not ask that again until you delete everything.

## What deleting does

- AMC does not add a line to your next message when you deleted it or switched it off. A changed line goes along with its new words.
- Deleting everything removes your lines, your choices and what AMC counted. The list of the companies that you switched off stays, so none of them gets lines again without your yes. When AMC cannot read that list, it deletes the whole file. Then check which companies are switched off.
- Old chats keep the words. The signed record of a chat holds what the AI was given, and AMC does not change records. For each line it also names a random number and what the line is about, and it holds a mark of you: the first 16 characters of a checksum of your account number, or of `this-computer`, and the number of the chat. When you go on with an old chat, its AI still sees the earlier messages, with the lines that came with them. Start a new chat to leave them behind.
- AMC signs which answer you took when two AIs answered. That record holds the two chats and the names of the AIs, and no words. It stays when you delete everything.
- A copy of a chat, for example to ask another AI, leaves the lines out. Earlier answers in it can still repeat them. The next message in it brings the lines of that day.
- When AMC shortened a long chat, the short version was written by an AI and can repeat a wish.
- An AI company keeps what it was sent under its own rules. Your own backups of the AMC home folder hold older versions of the file.

## In the terminal

```bash
amc me                              # shows your lines with their numbers
amc me add "Short answers first."   # keeps a line
amc me off 2                        # switches line 2 off; add the same sentence again to switch it on
amc me forget 2                     # deletes line 2
amc me forget --all                 # deletes everything; companies you switched off stay switched off
```

A line keeps its number, and no other line gets it until you delete everything. So the list has gaps when you deleted one.

`--kind name|answers|language|work|tools` says what a new line is about. Without it, it is about how you like answers. A line about tools stays with AMC.

The terminal uses the account of the folder that has the name of your computer account. Without one, the terminal has lines of its own, and the browser does not show them. Accounts belong to a folder, so in another folder you can be another account with other lines. The terminal cannot pause everything and cannot switch off a company. The routes below can.

## For programs that use the API

Every route works on the file of the signed-in person. No role opens the file of somebody else.

| Route | Does |
| --- | --- |
| `GET /api/v1/about-you` | Your lines and choices, the exact words that go along with a message, the questions that wait for an answer, and whether this project lets an AI get the lines |
| `PATCH /api/v1/about-you` | `on`, `hiddenFrom`, `order`, `work` |
| `DELETE /api/v1/about-you` | Deletes everything but the list of companies that are switched off. The body is `{"confirmed":true}` |
| `POST /api/v1/about-you/lines` | Keeps one line, or up to 24 together |
| `PATCH`, `DELETE /api/v1/about-you/lines/{id}` | Changes, switches or deletes one line |
| `POST /api/v1/about-you/signals` | Counts one press and answers with a question or `null` |
| `POST /api/v1/about-you/asked/{id}` | Answers a question with yes or no |
| `GET /api/v1/about-you/ais` | How each AI did in your own chats, counted from signed records |
| `POST /api/v1/about-you/ais` | Records which of two answers you took: `{"took":"<chat>","left":"<chat>"}`. Both must be your chats |
| `GET /api/v1/about-you/used?chat={id}` | The lines AMC added for each answer of one chat, read from its signed record |

`hiddenFrom` and `order` are changed with the list you read and the list you want: `{"hiddenFrom":{"was":[],"is":["openai"]}}`. When the list changed in between, nothing changes and the answer is 409 `LIST_CHANGED`.

The administrator key and the demo have no account. They read an empty page and can change nothing. Studio's `/openapi.yaml` gives the exact form of each request.
