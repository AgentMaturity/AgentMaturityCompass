# Your chats

This page says how you sort your chats and find them again, what ends a chat, how you save or delete one, and where AMC keeps your order.

## Put a chat away and bring it back

Open the menu of a chat (the three dots) and choose **Put it away**. A chat with a helper such as Codex has this menu too. The chat leaves the list. Nothing in it changes, and it does not end. The next message brings it back by itself, also when you write it in another window or in the terminal. A chat that waits for your yes stays in the list, so that no question gets lost.

**Put away** at the end of the list shows these chats. **Bring it back** puts one into its old place.

**Close for good** ends a chat. Nobody can write in it again. You can still read it: it stands under **Put away**, below **Closed for good**. Under a finished chat stands **Go on in a new chat**. AMC then copies it into a new chat, and the old one stays as it is. The steps and pictures go along as under [Copy a whole chat](#copy-a-whole-chat). From a chat that was closed for good, the new one gets the words.

AMC takes 2,000 chats that are not closed, and 1,000 messages in one chat. A chat that you put away counts among the 2,000. To make room, close chats for good.

AMC can do it by itself. In **Settings**, under **Privacy and history**, **Put old chats away** moves a chat out of the list on the page when it had no new message for 30 days, 90 days or a year. At first it never does. A pinned chat, a chat that waits for you and the open one stay. Nothing is deleted or closed. **Bring it back** keeps such a chat in the list until its next message, and then the days count anew. In the terminal: `amc settings set list.put-away-after 90`.

## Pin a chat, sort the list and show less

A pinned chat stands at the top of the list, in every order. Point at a chat and press the pin, or open the menu of the chat and choose **Pin it to the top**. When another AI goes on in its place, or you ask the first question again, the pin goes along. A pinned chat that you put away stands under **Put away**, and keeps its pin.

With **Pro** a button above the list says what it shows. Press it to choose:

- the order: by day, by name, by AI, or copies below the chat they come from. A copy whose chat is not in the list stands by itself
- which chats: all, only what waits for a yes, only new answers, or only chats with a folder. **Show all chats** brings back the rest

AMC keeps the order as the setting `list.order` (`amc settings set list.order name`). Which chats you see counts until you load the page again.

## Give chats a project

Open the menu of a chat and choose **Project**. Type a name of up to 80 letters, or press one of your last ones. In Pro, **Show** above the list has **By project**: chats of one project stand together, and those without one stand last under **No project**. When another AI goes on with a chat, the project goes along. A copy that you make yourself starts without one.

`amc usage --by project` shows what each project used and cost, from the signed records. It counts the chats in your own list and the ones that you closed for good, with the helpers that they started. Chats of other people and deleted chats are not in it, and it says how many requests that leaves out. It looks at the last 7 days. For more, add `--since 30d`. The numbers are a view and not a bill: where a company reported no price, AMC estimates it or says that it does not know.

The project names are your own marks. The signed record does not hold them.

## Find the chats with your agents

The list shows the chats with your own agents too. The name of the agent stands below the name of the chat. A press opens the chat on the page of that agent, where its rules and its tools count. **All other chats** leads back. Only your own chats stand in your list.

## See which answers are new

You can ask a question and open another chat while the AI writes. When the answer is there, the chat gets a dot in the list, and **1 new answer** above the list opens it. The dot goes when you have the answer in front of you. **Mark all as read** beside it takes every dot away at once. To read an answer later, choose **Mark as unread** in the menu of the chat. With **Pro**, **Show** has **Only new answers**. Chats of the terminal and of helpers get no dot.

When you come back after your computer slept, or after the page was out of sight, AMC looks once at all chats and says in one line what you missed, for example "While you were away: 1 answer is ready. 1 chat waits for you." What a plan or one of your agents answered counts too. The Mac app sends its notices for that time too, if you have them on.

## See where the work stands

When you open a chat after more than three hours, a line above the message box says where it stands: when you asked last and what, how many files changed, how many steps of the AI's list are left, and what waits for you. AMC reads this in the record and asks no AI. A short chat without files, steps or open questions gets no such line.

Type `/recap` to see it at any time, on the page and in the terminal. **Ask the AI for more**, or `/recap more` in the terminal, sends a question to the AI.

The count holds the files that the AI changed itself. A file that is as it was before the chat does not count as changed. Commands and helpers can change files too. When one ran, AMC adds "not counting commands and helpers". In the terminal `/receipt` names the files, and the same line stands there when you leave the chat.

## Hide the list, or give it another width

The small arrow beside **New chat** hides the list, so the chat has the window for itself. **Chats** above the chat brings it back. AMC keeps that. In **Settings**, under **Chat**, you can also make the list narrow or wide. In the terminal: `amc settings set list.hidden on` and `amc settings set list.width wide`. In a small window the list always opens with **Chats**.

## Put two chats side by side

Ask several questions at once in the same folder by starting separate chats. If another program is writing records and AMC says that it sent nothing, wait and ask again. Otherwise your question may already have gone to the AI. Look on the page **Evidence** before you ask again.

Hold Cmd on a Mac, or Ctrl elsewhere, and press a chat in the list: it opens in a new window of the Mac app, or in a new tab of your browser. The middle button of a mouse does the same, and so does **Open in a new window** in the menu of the chat. Each window carries the name of its chat. The chat that you had open stays where it is.

## When the AI runs out of room

Open **What the AI remembers** in the chat menu to see how full the chat is. With automatic shortening on, AMC can replace older parts with a short form. **Read the last short form** shows what the AI wrote.

If Ollama, LM Studio or llama.cpp on this computer refuses a full chat, AMC can try a shorter request once. When there are no tool results to shorten, AMC leaves out older answers first and the short form last. Your words stay. The page and terminal say how many answers the AI no longer sees. Your screen and the record keep them all.

If it still cannot answer, choose **Shorten now** or type `/compact` in the terminal. Check the draft for details you need before you use it. If your words alone take too much room, start a new chat.

## Tidy many chats

Press **Tidy** above the list. Every chat gets a box to tick, with its name beside it. **Tick what is older than 30 days** ticks the chats that nobody used for that long, without the pinned ones. A line below the list says how many you ticked, and what you can do with them:

- **Put away** takes them out of the list. The next message brings each one back.
- **Close for good** ends them, after a question. This makes room when you have 2,000 chats. The message that says so has the button **Choose chats to close**: it ticks the oldest chats that you put away.
- **Delete the words** deletes them as [below](#delete-a-chat), after a question with the number.

When you close or delete more than one, the question lists their names.

AMC takes one chat after the other and says how far it is. You can stop in between, also by closing the box: what is done stays done, the rest stays as it was. A chat that AMC has to keep does not stop the others. At the end AMC names it, with the reason. After deleting it also names the chats of your list that can still hold the same words, because one was copied from the other, or says that there is one that you cannot tick.

Left out, and said in the question: chats that are writing or wait for a yes, and when you delete or close, the chats of the terminal and of a helper. The words of a chat that worked in a folder or on the web stay in the record.

In the terminal `amc session away --older-than 90d` puts away what nobody used for 90 days, without the pinned ones.

## Copy a whole chat

A chat can go on in a copy that has everything: your words, your pictures, the answers, and each step with its result. The old chat stays as it is.

- On the page: open the menu of the chat and choose **New chat from here**. A chat without a folder has **Start a new chat from here** behind **More** under an answer.
- When you change how the AI works in this chat, your next question goes on in a copy.
- When you change an earlier question, a new chat opens beside the old one. The changed question is its name. A name that you gave stays.
- When you allow commands, a web page or another folder that the AI asked for, the chat goes on by itself in a copy. The copy takes its place in the list.
- A chat can get too long for AMC to open. From half of that length on, a line above the box says so and offers **Go on in a copy**. The copy has all that was said, and its record is much shorter. A chat that is full already offers the same when you open it.
- When an owner changed which tools an AI may use in this folder, a chat that began before cannot go on. **Go on under the new rules** then stands in its message bar: at once when the change was made on a page, and within half a minute when it was made in the terminal. The copy takes the place of the old chat in the list and has the tools of a new chat. When a set-up or you left a tool out for the old chat, it stays out, and the chat says so. In a regulated folder the copy keeps the tools that the old chat had. A message that AMC did not send because of the new rules keeps its words and goes out in the copy. The signed record of the copy names both lists of tools.
- An open chat goes on by itself when an owner only closes more files. It keeps to the new names from its next step on. The same holds for a new rule about commands that never run, always ask or run without a question, and for a web site that opens for commands. When something that was closed opens again, the chat stops.
- In the terminal: `/fork` in a chat, `amc chat --fork-from <number>`, or `amc session open <number>` for a chat of the browser. `amc session open` alone shows a list, and so does `amc -r`.

When a step had a very long result, the AI saw its beginning and its end. The copy holds the same. The whole text stays in the old chat. When the AI of the copy asks for it, AMC says so. When you delete the words of the old chat, the whole text goes too.

What goes along depends on the AI that goes on:

- The same AI gets everything, except a picture that it opened itself with a tool. It can open that picture again.
- Another AI gets the words and the steps when the chat holds no picture. A picture goes only to the AI that answered after it.
- An AI in Ollama takes over no steps of another AI, and another AI takes over none of its steps. Two models in Ollama count as two AIs.
- Sound, the steps of Gemini, and a picture that got no answer stay in the old chat with every AI.
- When AMC stopped in the middle of the last answer, the steps stay as well. Send a message in the old chat first, and a copy takes them along. When the old chat is closed, **New chat from here** in its menu takes them along at once.

When something has to stay, the new chat gets your questions and the finished answers, with the text of the files that you added. The old chat then keeps all steps and pictures, and also an answer that you stopped or that broke off. A line at the beginning of the new chat says so for good, and **Open the old chat** stands beside it. When you choose another AI, AMC tells you before and asks. In the terminal, `/model` and `/fork` ask in the same way.

## Save a chat

Open the menu of a chat and choose **Save it as a file**:

- **Text (Markdown)** has every question and answer, with the AI and the time.
- **Print or save as PDF** shows the whole chat as a page. **Print** opens the print window of your browser, which can also save a PDF.
- **Save as a Word file** makes a `.docx` file, to go on writing in Word, Pages or another program. Headings, lists, tables, bold and slanted words come along. A formula stands there in one line, such as `10^6`.

For one answer, open **More** under it. **Save as a Word file** stands there too, and **Open as a page** prints the answer or saves it.

With **Pro** there are two more, for somebody who has to check that nothing was changed:

- **Every word, for somebody who checks it** saves the signed record together with your messages, the answers and the results of tools. In a browser it is a page that opens without AMC, in the Mac app a `.json` file. All words stand in it in clear, so whoever gets the file can read them. AMC hides keys and passwords that it recognizes. When the rules of the folder keep its record encrypted, AMC saves no such file.
- **The signed record without the words** lists each step with its time and its signature. It can still hold what a step wanted to do, an error text of an AI company, and parts of an answer of Gemini. Only an owner or an auditor can save it.

After that AMC shows the command that checks the file, `amc session verify-export`, with a fingerprint. Send that line another way than the file, for example by phone: somebody who changes the file could change the line too. The check says whether the file still is what this AMC signed. It does not say whether an answer is right.

You can save a chat that is still open. Later messages are not in the file. In the terminal `amc session export <number> --out chat.html --include-content --decrypt-content` does the same.

## Delete a chat

Open the menu of a chat and choose **Delete this chat**. AMC looks first whether it can, and asks. After your yes it closes the chat for good and deletes its words, the files with them, and its name. The chat leaves your list. In the terminal, type `amc session delete` with the number or the name. No option answers the question for you.

The record of the chat stays, without the words. AMC adds a signed note: the number of the chat, how many messages it had, when, and which account deleted it. `amc verify` still accepts the record. The record also keeps a fingerprint (SHA-256) of each message, and the file names of pictures and texts that you added. Somebody who guesses the exact words of a short message can check the guess against its fingerprint.

AMC cannot reach every copy. When the AI runs at a company, that company may still have your words, and so may a backup or a file that you saved. When one chat was copied from another, both hold the same words: the question names the other ones, or says that there is one that your list does not show, and you delete each of them by itself.

AMC keeps the words, and says so, when:

- the chat worked in a folder or on the web, because its words belong to the record of that work
- a legal hold counts for it, or the rules of the folder keep chats for some days and these are not over
- an answer is being written, or the last answer did not end
- it holds answers of Gemini, or readable notes that the AI of OpenAI wrote while it was thinking: they stand in the signed record itself
- it was written while the folder kept its words in files without a lock (`blobEncryptionEnabled: false` in the ops policy), also when that is over
- AMC cannot sign in this folder, for example because the vault is locked
- the folder keeps its chats in files (JSONL) or in a shared database (Postgres)

To delete the words of one chat, AMC moves the records up to its last one into the signed archive, as the usual clean-up does. The other chats keep their words and go on. A very long message or a large file stands in a locked file of its own, and AMC removes that file too.

**By itself.** In **Settings**, **Privacy and history**, choose after how many days the words of closed chats go: 7, 30 or 90 (`list.words-go-after`). AMC then deletes the words of a chat that long after you closed it for good, with the same rules as above. It asks you once, when you choose the days. From then on it does so while it runs, and does not ask again. Chats that you closed before count too. The question before you close a chat then names the days. An open chat stays, and so does every chat that AMC would refuse to delete. In a terminal the choice needs `--yes`: `amc settings set list.words-go-after 30 --yes`. Only for an account of this AMC. When a host keeps your account, or the account has ended, the setting deletes nothing. Chats of the terminal are not touched, and neither are chats without an account. The usual choice is Never.

## Have a private chat

Choose **New private chat** under **New chat**. The words of a private chat go when you end it. Press **End it** at the top of the chat or in its menu. AMC asks once, closes the chat for good and deletes its words, in the same way as **Delete this chat**. When you leave the page while it does so, AMC finishes it by itself some minutes later. What stays is the same too: a signed record that a chat took place, when, and with which AI, without the words.

Closing the window ends nothing, because AMC deletes only after your press. In the list, **Private** stands below the name of such a chat. The next time the page says **A private chat is still open**, with **End it now**. When you open the address of a private chat that has ended, AMC says that its words are gone. Only you read that. Everybody else reads that the chat was not found. Until you end it, the words stand sealed on this computer, as in every chat. When the AI runs at a company, that company still gets them and has its own rules.

The AI gets no lines from **About you** in a private chat, and AMC does not offer to remember a wish from it. A private chat with GPT has no summary of the thinking. When another AI goes on with a private chat, or you copy it on the page, the copy is private too. An ordinary chat cannot become private later. The terminal copies no private chat: `amc chat`, `/resume`, `amc session open` and `amc ask --from` say so and copy nothing.

AMC refuses before the chat begins where it could not delete the words:

- the chat uses a folder or the web, because AMC keeps the record of that work
- the AI is Gemini, because AMC keeps its answers in the signed record
- the rules of the folder keep every chat, a legal hold counts, or the folder is a regulated one
- the folder keeps its chats in files (JSONL) or in a shared database (Postgres), or AMC cannot sign in it

You need an account on this computer. A private chat is never the usual choice, so you choose it each time.

An owner can switch private chats off for everybody in the workspace: **Settings**, **What an AI may do**, **Private chats** (Pro), or `amc settings set rules.private-chats off`. AMC then refuses to begin one, on the page and through the API. A private chat that is already open stays private and can be ended.

## Find words that were said

Type in **Search your chats**. The list shows the chats whose name holds these letters. **Look in what was said too**, or Enter, looks in your messages and in the answers: also in chats that you put away or closed for good. You get each chat once, the newest first, with its day and the line around the words. A press opens it.

Capital letters and accents make no difference. When you type two words or more, all of them must stand in the same message or answer. AMC hides keys and passwords that it recognizes in the line.

A search looks for about three seconds. When there are more chats, press **Go on searching**. AMC keeps no list of the words in your chats, so it reads them anew each time. It writes down nowhere what you looked for, and no AI gets the words. Words that were deleted are not found. The page and the terminal look in the chats that their list shows.

## Chats of the terminal on the page

The list on the page also shows the chats that you began in the terminal, with **Terminal** in the second line. They come a moment after the others, because AMC reads and checks the whole record for them. A name that you gave in the terminal stands here too. Press one to read it, with its steps.

**Go on here** copies the chat into a new chat of the page, for the same AI. Steps and pictures go along as in every [copy](#copy-a-whole-chat). The one in the terminal stays as it is and leaves the list, and the pin goes along. **Copy the command for the terminal** gives you `amc session open` with the number, to go on there.

A chat that used tools goes on as a chat with a folder. It keeps the tools that it had in the terminal and that the rules of the folder allow on the page today, and asks before it changes something.

AMC copies nothing, and says why, when the chat is still open in a terminal, when its last answer was cut off, or when its AI works only in the terminal.

When you delete the words of the copy, the chat of the terminal comes back into the list: it holds the same words. Delete it with `amc session delete`.

In a workspace with several accounts the page shows no chats of the terminal, also not to an owner. Their record does not say who wrote them. When you give such a chat a name, the terminal says that it stands only there. An account that was switched off counts too. Without an account they stand only in the terminal too.

## Your chats in the terminal

`amc sessions list` shows your chats by name, newest first: the ones you began in the browser and the ones of the terminal. A name is the one you gave, or the first words of the chat. The letters in front are the start of the chat's number.

| Type this | What happens |
| --- | --- |
| `amc sessions list invoice march` | Shows the chats whose name holds these words, the put-away ones too |
| `amc session find tomatoes water` | Shows the chats in which these words were said, with the line |
| `amc sessions list --away` | Shows what you put away |
| `amc session open 3f2a` | Goes on with the chat |
| `amc session check 3f2a` | Checks the signed record of the chat and says in words what the check found. Without a chat it takes the newest one |
| `amc session rename 3f2a "The garden"` | Gives it another name. `""` brings back its first words. In an open chat, type `/rename The garden` or `/rename ""` |
| `amc session show 3f2a` | Shows what AMC recorded about the chat |
| `amc session project 3f2a "North Clinic"` | Gives it a project. `""` takes the project off |
| `amc usage --by project` | Shows what your projects cost |
| `amc session plan 3f2a` | Says which files that the chat changed stood in its plan, and which did not |
| `amc session delete 3f2a` | Deletes its words, after a question |
| `amc session away 3f2a`, `amc session back 3f2a` | Puts it away, brings it back |
| `amc session away --older-than 90d` | Puts away all that nobody used for 90 days |

`amc session check` gives the same verdict as `amc agent-loop verify`, in words. "Checked" means that the record is whole and that it is signed with the key that you confirmed for this folder with `amc trust pin-monitor`. "Half checked" means that the parts of the record fit together and nobody confirmed the key yet, and the command then ends with an error for scripts. "Not checked to the end" names what is open, for example another chat of the folder that is still open, and says how to close it. A chat on the page stays open while AMC runs, so stop AMC with `amc down` first and check again. A chat in a terminal waits while a question stands in it or an answer is being written. No such check shows whether an answer is right.

While the record of a folder does not check out, AMC starts no chat there. The chat, `amc ask` and the list of chats on the page say so. `amc session check` then says what is wrong and names one next step.

In place of the letters you can type the name, or words from it. When two chats fit, AMC asks for more letters and changes nothing.

The words of your chats are locked with the passphrase of the folder. When this computer does not remember it, AMC asks for it once at a terminal, before a command shows, checks or changes something of a chat. A script names a private file with it in `AMC_VAULT_PASSPHRASE_FILE`.

A chat that you began in the browser goes on in the terminal as a copy, because its settings belong to the browser. The chat in the browser stays as it is. When you chose only some tools for it, the copy has only these too. When this folder offers none of them any more, AMC says so and starts nothing. A closed chat goes on as a copy too. What does not fit into a copy stands under [Copy a whole chat](#copy-a-whole-chat). AMC says so and starts nothing.

`amc chat --continue` takes your newest chat of the terminal. When a chat of yours in the browser is newer, AMC names the command that copies it, or says why it does not show it here. A chat whose window was closed in the middle of an answer goes on too, and AMC says that this answer is not complete. While the AI writes in another window, AMC offers a copy up to the last finished answer, or the chat before it. When nothing is written there, both windows go on with the same chat. A chat with an AI on this computer goes on at the address where it was begun. For an address elsewhere that you typed, use the command that AMC prints when you leave the chat. A question of `amc ask` or `amc review` that still runs is no chat, so AMC passes over it.

With the name of another AI, for example `amc chat --continue --ai ollama/llama3.2` or `--model <name>`, the chat goes on in a copy at once, as after `/model`. One line names the chat and both AIs. The copy keeps the tools and the limits of its chat, and the chat until now stays as it is. `amc chat --session 3f2a` does the same for a chat of the list.

An AI on this computer costs nothing, so a limit in dollars does not count there. One line says so. When another AI has no price that AMC knows, AMC cannot keep such a limit. It then sends nothing and names the command for a copy without the limits.

AMC shows you the browser chats of the account that has the same name as your account on this computer. When yours has another name, AMC says so. You then go on with those chats in the browser, with `amc up`. The record of a terminal chat does not say who wrote it. In a folder with several accounts only an owner sees those. An AI that runs commands gets no list.

`--full` shows whole numbers for the other `amc session` commands. `--chats --json` gives the list to a program. `--json` alone gives the activity of other programs, as before.

## Take everything of yours with you

Open **Settings**, choose **Privacy and history**, then **Save my things**. AMC shows it to owners and operators, because only they can chat. In a terminal, type `amc me save` in the folder of the workspace. You get one zip with:

- each of your chats with every word, as a page that opens in a browser
- the list of your chats, with their names, AIs and projects
- the sentences that AMC keeps [about you](ABOUT_YOU.md), your text for every AI and your own way of answering, and the settings that you chose, with your name for commits and the words that you hide from an AI. Another AMC takes them with [Bring settings from a file](SETTINGS.md)

The file is not locked, so whoever gets it can read it. AMC puts no key and no password in it. When you typed one into a chat, AMC hid it where it recognized it. What agents recorded belongs to the workspace and stays there. `read-me.txt` in the zip names what is not in it, for example a chat whose record did not pass its checks, or your old chats from other programs. A private chat is left out, because a copy would stay when you end it. In a folder with several accounts the chats of the terminal are left out, because their records do not say who wrote them. A folder whose rules keep the record encrypted gives no words.

## Old chats from other programs

The page **Old chats** takes chats that you had in Claude Code, Codex or pi, and in ChatGPT or Claude on the web. You find it under **Bring your things**, and with **Find**.

1. Press **Choose a folder** or **Choose files**. The page says where each program keeps its chats. For ChatGPT and Claude, ask there for a copy of your data and choose the ZIP file that you get. AMC takes only the chats out of it, also when it holds a gigabyte of pictures. `conversations.json` alone works too.
2. AMC shows the chats that it found, the newest first. Take out the tick where you do not want a chat.
3. Press **Bring**. A chat that is here already has no tick. When it went on in the other program meanwhile, you can bring it again. The longer one then takes its place.

You can read each chat, find words in all of them, and delete one or all for good. **Go on in a new chat** puts the end of the old chat into the field of a new one, up to about 12,000 letters. You can change the words there. No AI gets them before you send them.

AMC did not record these chats. So they are no evidence, they do not stand among your own chats, and nothing about them is signed. AMC keeps what you and the AI wrote, and leaves out what the AI did with tools. It hides keys and passwords that it recognizes. It keeps up to 1,000 old chats, and of a very long one the newest part. The other program stays as it is.

In the terminal:

```text
amc sessions bring ~/.claude/projects    # shows the chats and brings them after your yes
amc sessions brought                     # lists them, with a number for each
amc sessions brought tomatoes            # finds words in them
amc sessions brought 1a2b3c4d            # shows one, and with --delete deletes it after your yes
```

They lie on this computer, in `state/old-chats` in the home folder of AMC, in clear words that only your computer account can open.

## Where AMC keeps your order

One file for each account, in the AMC home folder (`AMC_HOME`, or `~/.config/amc`): `state/chats/<account number>.json`. It holds the number of each chat that you put away and how many messages it had then, and which chats are pinned. While an answer waits to be read, the number of messages before it stands there too, and so does the number of messages of an old chat that you brought back. The name that you give a chat of the terminal stands there too, with secrets hidden. So do your project names. The name of a browser chat is locked in its own signed record, like its messages. No other words are in the file. It is not signed, because your order says nothing about the work. A signed record of a chat never changes when you sort your list.

The file holds 2,000 marks at most. Without an account on this computer, or when you open AMC from another computer, your browser keeps your order.

## For programs

| Request | What it does |
| --- | --- |
| `POST /api/v1/native-tasks` | With `"settings":{"chat.private":true}` it begins a private chat |
| `GET /api/v1/native-tasks?agentId=&everyAgent=true` | Your chats with every agent. Each one has its `agentId`, and you open it under that one |
| `GET /api/v1/chats/marks?agentId=` | Your marks, and how many chats with this agent are closed for good |
| `POST /api/v1/chats/marks` | Changes up to 200 chats: `{"chats":{"<number>":{"away":3}}}`. `away` is the number of messages the chat has now, `null` brings it back. `"pinned":true` pins, `null` takes the pin off. `seen` is the number of messages whose answer you have read, `null` says that there is nothing new. `back` is the number of messages when you brought back an old chat. `project` is the project name, `null` takes it off |
| `POST /api/v1/chats/search?agentId=` | Looks in what was said: `{"words":"tomatoes"}`. `after` in the answer is set when the time was over: send the same words with it to go on. `&everyAgent=true` looks in your chats with every agent |
| `GET /api/v1/chats/terminal?agentId=` | The chats that were begun in the terminal, and notes about those that are not there |
| `GET /api/v1/chats/terminal/<number>?agentId=` | One of them, with its words and steps |
| `POST /api/v1/chats/terminal/<number>/go-on?agentId=` | Copies it into a new chat: `{"clientRequestId":"<uuid>"}`. The same number gives the same copy |
| `GET /api/v1/chats/brought`, `GET /api/v1/chats/brought/<number>` | Your old chats from other programs, and one of them with its words |
| `POST /api/v1/chats/brought`, and with `/search` or `/delete` after it | Keeps old chats, finds words in them, or deletes some: `{"confirmed":true,"chats":["<number>"]}` |
| `GET /api/v1/chats/<number>/page?agentId=&as=html` | The whole chat with every word, as a page or with `as=json` as JSON, and the fingerprint for the check |
| `GET /api/v1/chats/take-out` | Everything of yours as one zip |
| `GET /api/v1/chats/<number>/delete-words?agentId=` | Says whether AMC can delete the words of the chat, and what you should know first. Changes nothing |
| `POST /api/v1/chats/<number>/delete-words?agentId=` | Deletes the words of a chat that is closed for good: `{"confirmed":true}` |

Only an owner or operator who signed in at this computer can use these addresses, and only for their own list. Changes need the proof of the open page, as all changes in Chat do.
