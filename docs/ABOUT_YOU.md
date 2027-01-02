# About you

You can tell AMC a few things about yourself, for example "Short answers first." or "Answer in German." The AIs you chat with in AMC then get these lines, so you say them once. This page says what AMC keeps, which AI gets it, and what deleting does.

## What AMC keeps

One file for each person, in the AMC home folder (`AMC_HOME`, or `~/.config/amc`) and never in a project:

| You are | File |
| --- | --- |
| signed in with your account | `state/about-you/<account number>.json` |
| at this computer without an account of your own: at a terminal, or in the browser that `amc` or the Mac app opened | `state/about-you/this-computer.json` |
| signed in with the account that you made for yourself in a new folder, with the name of your computer account, as `amc init --coding` does, while nobody else has an account there | `state/about-you/this-computer.json` |

So the page About you, the terminal, every folder where you made no account and every folder that you set up for yourself show the same lines. A new folder does not begin with an empty page. The page opens this file only in a browser on the computer where AMC runs.

When you give yourself an account with another name in a folder, AMC copies the file once to your account, with the companies that you switched off. It never writes over a file that the account has. From then on the account has its own lines, and the other file stays for the terminal and for other folders. An account that already has a file keeps using it. AMC remembers which accounts are you in `state/this-person/this-computer.json`, as numbers without a name. It writes a number there only when you make the account on this computer, never because of what stands in a folder. When you add somebody to such a folder, your account there gets copies first, with your settings and your list of old chats, and has files of its own from then on. Chats from the time before go on with your account. When AMC could not copy the file, it says so where it runs.

It holds:

- your lines: at most 24, each up to 160 characters. The lines that go along with a message have at most 1,500 characters together. AMC notes for each line a number, what it is about, the day, and where it came from: you wrote it, you said yes to a question from AMC, or you brought it from another assistant. When you change the words of a line, AMC notes that you wrote it on that day.
- your text for every AI: one text with up to 4,000 characters and its own line breaks. See below.
- your own way of answering: a name with up to 40 characters and a text with up to 1,000. See "How an AI answers" below.
- your AIs in the order you like them, the AI you want first for a kind of work, and the AI companies that get no lines.
- which buttons under an answer you pressed, how often and in which chats, and what you answered when AMC asked about them. No word of a chat is in it. AMC shows a button only while it has a question about it.

AMC does not keep a line, or a text with a line, in which it finds an email address, a phone number, an ID number, a card number, a key, a password or another long number. It says what it found, and you use other words. It can miss one, so do not write such things here.

Only the computer account that runs AMC, and an administrator of that computer, can read the file. It is not encrypted and not signed. AMC does not change it for a program that an AI agent started. It knows such a program by the marks that agents leave in its environment, and AMC leaves one in the commands and hooks that it runs for an AI. A program of that computer account without such a mark can still change the file. An outside agent or a tool server that you connect gets no mark from AMC.

## One text for every AI

"What every AI should know" is the place for a longer text, as Claude Code, Codex and ChatGPT have it. Write it at the top of the page About you, or open Settings, "What every AI is told", and press "Write". In the terminal, type `amc me always "Use metric units."` or `amc me always --file notes.md`. The page "Bring your things" can take a `CLAUDE.md` or an `AGENTS.md` over as one text.

It counts wherever your lines count (see the table above), and everything on this page about lines holds for it too: who gets it, the pause, a company that you switch off, a regulated project, a chat that stops, and a copy of a chat. When a line of it looks like a key, a password or an address, AMC keeps nothing and names the number of that line.

The whole text goes along with the first message of a chat, and again after you change it, after you ask another AI, or after a long chat was shortened. The messages between only name it by a random number. An AI on this computer gets the whole text with each message, because it can lose the beginning of a long chat. When you switch the text off or delete it, your next message no longer names it, and AMC has told the AI that it then no longer holds.

## "Remember that ..."

Write "Remember that I work in Hamburg." in a chat. Under your question AMC asks whether to keep it. You can change the words first.

- "Keep it for every chat" makes it a line about you. More than 160 characters go to the end of your text for every AI.
- "Only in this folder" adds one line to `AGENTS.local.md`, the file for this copy of the folder. An owner sees it, in a chat with a folder. [What this folder tells the AI](FOLDER_INSTRUCTIONS.md) explains the file.
- "No" keeps nothing. AMC does not ask again for this message.

The question waits for you. It is still there after you load the page again or come back from another page in the same window.

For this, the page looks at the first words of the message that you typed: "Remember that", "Remember:", "From now on", "Merk dir:", "Merk dir, dass", "Ab jetzt" and words like them. It looks at no answer, no file and no message from a helper, no AI decides about it, and nothing goes out for it.

The terminal chat offers it under the answer: `/remember e` keeps the sentence for every chat, and `/remember f` only in this folder. You can also type `/remember I work in Hamburg.`, and AMC asks the same. When AMC keeps the sentence already, it says so and writes nothing.

While About you is paused, AMC keeps no such line for every chat, because no AI would get it.

## How an AI answers

Choose how an AI answers: Normal, Short, Thorough, Explains, Teaches me, Formal or Asks back.

- For one chat: press "Tune" in the chat and choose under "How it answers". In the terminal chat, type `/style short`. `/style` alone says what counts now.
- For all new chats: open Settings, "What every AI is told". In the terminal, type `amc settings set chat.style short`.

"Read the words" shows exactly what the AI gets. "Normal" adds nothing. The words speak of length and tone. They do not change what an AI may do, or where AMC asks you first. Your message always wins. The signed record of the chat names the way that you chose, and the line "Used:" under the last answer names it too.

An agent that you built in a project keeps its own instruction, and so do an agent with an approved version, an example of AMC, work in the background, Claude Code and Codex. There your choice does not count, and "Used:" names none. In the terminal, a signed preset with its own persona keeps that one.

### Your own way

Write one way of answering yourself: on the page About you, under "My own way of answering", press "Write it". You can start from a ready one. Give it a name, save it, and choose "My own" in a chat or for all new chats like any other way. In the terminal:

```
amc me way "Dry" "Facts only. No small talk."
amc me way "Dry" --file way.md
amc me way --delete
```

Then type `/style own` in a chat, or `amc settings set chat.style own`. AMC refuses this while you have not written one.

These words are yours, so they go the way of your lines and not the way of a ready style: only to an AI that may get your lines, never during a pause, and not into a chat in which "Use what AMC knows about me" is off. In all these cases, and after you delete the words, the answer comes in the normal way. The settings say so when they know the reason. The signed record of the chat says "own" and never the name. The words stand in the record of each chat that got them.

## For one chat only

What holds for one chat, for example "You are my editor. Answer with the changed text only.", belongs to that chat and not to you. In Pro, open "For this whole chat" above the first message and write it there. AMC puts these words at the end of your first message, under the line "For this whole chat:". They stay in the chat, where everybody who can read it sees them, and AMC records them like your question. They are not part of the name of the chat, and the field is empty again for the next new chat.

The terminal has `amc agent-loop chat --persona "You are my editor."` for this.

## Which AI gets it

The AI of a chat that you start yourself gets the lines that are on, with every message you send. That is a chat in the browser, or `amc agent-loop chat` in the terminal. AMC tells the AI that these are wishes and not permissions. A line never allows an action: tools, approvals and limits work as they do without it. Whether an AI follows a line is up to the AI.

A line about tools stays with AMC, for example "For code, ask Claude first." No AI gets it.

No AI gets the lines

- while you paused them, or when AMC cannot read the file;
- in the examples you review while you build an agent, in background tasks, in a helper that an AI starts, in a chat with an agent that a project built, in a chat from another program through `amc acp`, and in `amc agent-loop run`;
- in a folder whose rules AMC cannot check. Your home folder is one, because AMC keeps files of its own there. AMC keeps no new lines in such a folder;
- in a regulated project, until your organisation sets `person.aboutYou: true` in its [managed policy](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/MANAGED_POLICY.md). With `false` it is off in every project on the computer. You can still read, switch off and delete your lines there. AMC keeps no new ones.

`amc me --json` shows word for word what goes along with a message, in `goesAlong`. [What was this AI told?](WHAT_AN_AI_WAS_TOLD.md) shows what went along with one of your questions. When no line goes along, AMC sends exactly what it would send without this feature.

## A chat without what AMC knows about you

Press "Tune" before your first message and switch "Use what AMC knows about me" off. This chat then gets no line, no text and no way of your own from this page, and AMC keeps the chat like every other one. The rules of a folder and the way an AI answers stay. The signed record of the chat says that the switch was off.

You can also switch it off in a chat that goes on. AMC then goes on in a copy without your lines, but the older answers in the copy can still repeat them. A chat with a folder keeps the choice it started with. In Settings, "What every AI is told", the same switch counts for all new chats, and so does `amc settings set chat.about-me off` in the terminal. For one chat in the terminal, start it with `AMC_CHAT_ABOUT_YOU=none amc agent-loop chat`.

## Which AI answers first

Every new chat begins with the first AI of your order that can answer now: in every browser, in the Mac app and in `amc chat`. On the page, a new chat with an agent begins with the AI of [its finished Setup](BUILD_AN_AGENT.md) instead. Put your AIs in order on the page Connections with "Earlier" and "Later". In a chat, open the menu that shows who answers and press "Make this my usual AI". In the terminal:

```bash
amc models first anthropic claude-opus-5-6
```

The order is also the beginning of the menu "Which AI should answer?" in Chat, and it can hold several AIs of one company. Open an AI on Connections to put it there, to take it out, or to give it your own name, such as "Quick one". Its real name always stands below. Only you see your names: no AI gets them, and the record of a chat keeps the real name. Behind the AIs of your order the menu shows the ones that answered in this browser before, up to six in all.

Another AI that you choose in an open chat, or whose answer you take there, counts for that chat. A new chat begins with your usual AI. Without one it begins with the AI that you chose last for a new chat.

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
- when it goes on for somebody else: another account, another program through `amc acp`, or a terminal that uses another file than the browser;
- when AMC cannot read your file, or the file is gone.

AMC checks this before each message. An answer that is already on its way goes on to its end. When a chat stops, AMC says so. Start a new chat. A copy of the chat leaves the lines out, but earlier answers can still repeat them. A pause, and a line that you delete or switch off, stop no chat.

## When AMC asks

AMC counts when you press a button such as Shorter under an answer. When you pressed the same one in two chats, AMC asks once: "Do this every time?" For the AI you want first for a kind of work it asks after three chats. The question waits until you answer it. The sentence it proposes is written in the program; no AI writes it, and AMC reads no message for this. It asks at most one question in a chat. After a no, it does not ask that again until you delete everything.

Switch "Notice what I press often" off on the page About you, and AMC counts nothing more. What it counted before stays, and so does a question that waits. Deleting everything switches it on again.

## When a line gets old

After six months the page asks at the line: "Still true?" Press "Yes", "Change" or "Forget". When you do nothing, the line stays as it is. AMC asks this on the page only, never in a chat.

## What deleting does

- AMC does not add a line to your next message when you deleted it or switched it off. A changed line goes along with its new words.
- Deleting everything removes your lines, your text, your own way of answering, your choices and what AMC counted. The list of the companies that you switched off stays, so none of them gets lines again without your yes. When AMC cannot read that list, it deletes the whole file. Then check which companies are switched off.
- Old chats keep the words. The signed record of a chat holds what the AI was given, and AMC does not change records. For each line it also names a random number and what the line is about, and it holds a mark of you: the first 16 characters of a checksum of your account number, or of `this-computer`, and the number of the chat. When you go on with an old chat, its AI still sees the earlier messages, with the lines that came with them. Start a new chat to leave them behind.
- AMC signs which answer you took when two AIs answered. That record holds the two chats and the names of the AIs, and no words. It stays when you delete everything.
- A copy of a chat, for example to ask another AI, leaves the lines out. Earlier answers in it can still repeat them. The next message in it brings the lines of that day.
- When AMC shortened a long chat, the short version was written by an AI and can repeat a wish.
- An AI company keeps what it was sent under its own rules. Your own backups of the AMC home folder hold older versions of the file.

## In the terminal

```bash
amc me                              # shows your lines with their numbers
amc me add "Short answers first."   # keeps a line
amc me always "Use metric units."   # keeps one text for every AI; --file notes.md takes it from a file
amc me always --off                 # switches the text off; --on switches it on again
amc me off 2                        # switches line 2 off; add the same sentence again to switch it on
amc me way "Dry" "Facts only."       # your own way of answering, for /style own
amc me pause                        # no AI gets anything until you end the pause
amc me on                           # ends the pause
amc me company Anthropic off        # no AI of this company gets your lines
amc me company Anthropic on         # it gets them again, after AMC asked you
amc me forget 2                     # deletes line 2
amc me forget --all                 # deletes everything; companies you switched off stay switched off
```

A line keeps its number, and no other line gets it until you delete everything. So the list has gaps when you deleted one.

`--kind name|answers|language|work|tools` says what a new line is about. Without it, it is about how you like answers. A line about tools stays with AMC.

The terminal uses the account of the folder that has the name of your computer account. Without one, it uses the lines of this computer, and so does the browser while the folder has no account with a name. Accounts belong to a folder, so in another folder you can be another account with other lines. A company counts by its name or by the name of one of its AIs, so `amc me company claude off` works too.

## For programs that use the API

Every route works on the file of the signed-in person. No role opens the file of somebody else. While a folder has no account with a name, the browser that a start link opened works on the file of this computer, and only from the same computer (403 otherwise). When the folder has an account with a name, a start link opens no About you (403 `ACCOUNT_NEEDED`).

| Route | Does |
| --- | --- |
| `GET /api/v1/about-you` | Your lines, your text and your choices, the exact words that go along with a message, the questions that wait for an answer, and whether this project lets an AI get the lines |
| `PATCH /api/v1/about-you` | `on`, `notice`, `hiddenFrom`, `order`, `work` |
| `DELETE /api/v1/about-you` | Deletes everything but the list of companies that are switched off. The body is `{"confirmed":true}` |
| `PUT /api/v1/about-you/always` | Keeps your text for every AI with `text`, or switches it with `on`. An empty text takes it away |
| `POST /api/v1/about-you/lines` | Keeps one line, or up to 24 together |
| `PUT /api/v1/about-you/way` | Writes your own way of answering, or takes it away with an empty text |
| `PATCH`, `DELETE /api/v1/about-you/lines/{id}` | Changes, switches or deletes one line, or says with `stillTrue` that it is still true |
| `POST /api/v1/about-you/signals` | Counts one press and answers with a question or `null` |
| `POST /api/v1/about-you/asked/{id}` | Answers a question with yes or no |
| `GET /api/v1/about-you/ais` | How each AI did in your own chats, counted from signed records |
| `POST /api/v1/about-you/ais` | Records which of two answers you took: `{"took":"<chat>","left":"<chat>"}`. Both must be your chats |
| `GET /api/v1/about-you/used?chat={id}` | The lines AMC added for each answer of one chat, read from its signed record |

`hiddenFrom` and `order` are changed with the list you read and the list you want: `{"hiddenFrom":{"was":[],"is":["openai"]}}`. When the list changed in between, nothing changes and the answer is 409 `LIST_CHANGED`.

The administrator key and the demo have no account. They read an empty page and can change nothing. Studio's `/openapi.yaml` gives the exact form of each request.
