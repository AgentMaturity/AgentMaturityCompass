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

### Text size

Makes all of AMC larger or smaller. In a narrow window the text grows less, so that nothing is cut.

- Name: `look.text-size`
- Can be: `90` (90 per cent), `100` (100 per cent, the usual size), `110` (110 per cent), `125` (125 per cent), `150` (150 per cent)
- Without your choice: 100 (100 per cent, the usual size)
- Counts: at once

### Colour of AMC

Changes the green of buttons, light and marks. Amber still means wait, and red still means stop. Easy to tell apart uses blue for good, yellow for wait, and orange or brown for stop.

- Name: `look.accent`
- Can be: `green` (Green), `teal` (Teal), `blue` (Blue), `violet` (Violet), `pink` (Pink), `grey` (Grey), `tell-apart` (Easy to tell apart)
- Without your choice: green (Green)
- Counts: at once

### How much you see

Simple shows what you need now. Pro adds tables, files, commands and more settings.

- Name: `look.depth`
- Can be: `simple` (Simple), `pro` (Pro)
- Without your choice: simple (Simple)
- Counts: at once

### Letters

Letters with serifs have small feet, as in a printed book. Code keeps its own letters.

- Name: `look.letters`
- Can be: `auto` (Like your computer), `serif` (With serifs)
- Without your choice: auto (Like your computer)
- Counts: at once

### A font of your own

The name of a font on your computer, for example OpenDyslexic. AMC never loads a font from the web.

- Name: `look.own-letters`
- Can be: up to 60 characters
- Without your choice: nothing set
- Counts: at once

### Stronger contrast

Darker words on light, lighter words on dark, full lines and solid panels, in AMC alone.

- Name: `look.contrast`
- Can be: `auto` (Like your computer), `always` (Always)
- Without your choice: auto (Like your computer)
- Counts: at once

### Order of a date

How the pages write a day. The month is always a word, or the year stands first. Signed records keep their exact world time.

- Name: `look.date-order`
- Can be: `auto` (As on this computer), `day` (24 December 2026), `month` (December 24, 2026), `year` (2026-12-24)
- Without your choice: auto (As on this computer)
- Counts: at once

### Clock

How the pages write a time. They use the time zone of this computer.

- Name: `look.clock`
- Can be: `auto` (As on this computer), `24h` (24 hours, 18:13), `12h` (12 hours, 6:13 PM)
- Without your choice: auto (As on this computer)
- Counts: at once

### Width of an answer

How wide a chat is. Wide shows more of a table or of code at once. Narrow keeps lines short for the eye.

- Name: `look.line-width`
- Can be: `normal` (Normal), `narrow` (Narrow), `wide` (Wide)
- Without your choice: normal (Normal)
- Counts: at once

### Lists and tables

Tight shows more lines at once: records, runs, agents and every table. Buttons keep their size.

- Name: `look.density`
- Can be: `roomy` (Roomy), `tight` (Tight)
- Without your choice: roomy (Roomy)
- Counts: at once

### What a screen reader says of an answer

The whole answer when it is complete, each part as it comes, or one short sentence. Code is named and not spelled when you hear parts. A stop and a mistake are always said.

- Name: `look.read-out`
- Can be: `whole` (The whole answer), `parts` (Each part as it comes), `there` (Only that it is there)
- Without your choice: whole (The whole answer)
- Counts: at once

### See-through panels

Off makes the panels solid. Some people read that more easily.

- Name: `look.glass`
- Can be: on or off
- Without your choice: on
- Counts: at once

### Pictures may move

On follows your computer. Off stops all movement in AMC.

- Name: `look.motion`
- Can be: on or off
- Without your choice: on
- Counts: at once

### Tips

One small tip a day at the end of Home, when nothing needs you. And a line in a new chat, also in the terminal, when tool programs wait for you.

- Name: `start.tips`
- Can be: on or off
- Without your choice: on
- Counts: at once

### Ring for the memory of the AI

The ring under the message box shows how full the memory of the AI is. Press it to see what fills it.

- Name: `look.memory`
- Can be: `always` (Always), `half` (From half full), `never` (Never)
- Without your choice: half (From half full)
- Counts: at once

### Code in colours

Words, texts and numbers of a program get colours of their own.

- Name: `look.code-colours`
- Can be: on or off
- Without your choice: on
- Counts: at once

### Wrap long lines of code

On breaks a long line at the edge. Off lets you move the code sideways. Every block of code has its own tick for this.

- Name: `look.code-wrap`
- Can be: on or off
- Without your choice: off
- Counts: at once

### Size of code

How large the letters of code in an answer are.

- Name: `look.code-size`
- Can be: `small` (Small), `usual` (Usual), `large` (Large)
- Without your choice: usual (Usual)
- Counts: at once

### Letters of code

AMC brings letters for code. You can use the ones of your computer instead.

- Name: `look.code-letters`
- Can be: `amc` (The ones of AMC), `computer` (The ones of this computer)
- Without your choice: amc (The ones of AMC)
- Counts: at once

### Time an answer took

The line under an answer says how long it took, from your question to the end.

- Name: `look.line-time`
- Can be: on or off
- Without your choice: on
- Counts: at once

### Cost of an answer

The line under an answer says what it cost, when AMC knows the price.

- Name: `look.line-cost`
- Can be: on or off
- Without your choice: on
- Counts: at once

### How much of the work you see

What stands above an answer. A step that failed or was not allowed always stands there. The record always keeps every step.

- Name: `look.steps`
- Can be: `answer` (Only the answer), `short` (Short steps), `every` (Every step, and what the AI was thinking)
- Without your choice: short (Short steps)
- Counts: at once

### While an answer is written

What the page does when new words come. When you scroll up, it stays where you read.

- Name: `look.follow`
- Can be: `stay` (Stay at my question), `follow` (Follow the new words)
- Without your choice: stay (Stay at my question)
- Counts: at once

### Voice

The name of the voice that reads an answer aloud. Empty takes the usual one of this computer. More at an answer has the list.

- Name: `look.voice`
- Can be: up to 120 characters
- Without your choice: nothing set
- Counts: at once

### Speed of the voice

How fast an answer is read aloud. The usual speed is 1.

- Name: `look.voice-speed`
- Can be: a number from 0.5 to 2
- Without your choice: 1
- Counts: at once

## Your account

How long you stay signed in, and when AMC locks.

### Stay signed in

After this time AMC asks for your password again. A change counts from your next sign-in.

- Name: `account.sign-in-hours`
- Can be: `1` (1 hour), `4` (4 hours), `8` (8 hours), `24` (1 day), `168` (7 days), `720` (30 days)
- Without your choice: 8 (8 hours)
- Counts: at once

### Lock after

AMC locks this browser when nobody types or moves the mouse for this long. Your password opens it again. Your AIs go on working.

Somebody who can open the files of this computer can still read them. Use the lock of your computer too. Whoever types amc in a terminal here can still open the chats by a link.

- Name: `privacy.lock-after`
- Can be: `5` (5 minutes), `15` (15 minutes), `60` (1 hour), `never` (Never)
- Without your choice: never (Never)
- Counts: at once

### Your shown name

AMC greets you with this name. Only you see it. Other people and all records show your name for signing in.

- Name: `account.shown-name`
- Can be: up to 40 characters
- Without your choice: nothing set
- Counts: at once

### Your letters

One or two letters stand in your round sign at the top. Without them AMC takes the first letters of your name.

- Name: `account.letters`
- Can be: up to 2 characters
- Without your choice: nothing set
- Counts: at once

### Your colour

The colour of your round sign. Only you see it.

- Name: `account.colour`
- Can be: `name` (From your name), `green` (Green), `blue` (Blue), `violet` (Violet), `pink` (Pink), `orange` (Orange), `yellow` (Yellow)
- Without your choice: name (From your name)
- Counts: at once

## Chat

How your chats work.

### How hard the AI thinks

More thinking can help with hard questions. It takes longer and can cost more. An AI without the level you choose works as it does by itself.

- Name: `chat.effort`
- Can be: `auto` (The AI decides), `off` (No thinking), `low` (A little), `medium` (Medium), `high` (Hard), `xhigh` (Very hard), `max` (As hard as it can)
- Without your choice: auto (The AI decides)
- Counts: in new chats

### New chats begin with my folder

The AI may use the folder of this workspace from the first message. It asks you before it changes something. You can take the folder away in each chat.

- Name: `start.folder`
- Can be: on or off
- Without your choice: off
- Counts: in new chats

### Way of working in new chats

Choose how the AI works with a folder, or change it for one message. The terminal also uses Plan first and Ask before everything. Only the chat itself can ask you to allow small changes without a question.

- Name: `start.way`
- Can be: `usual` (Ask as usual), `plan` (Plan first, change nothing), `read` (Only read), `ask-all` (Ask before everything)
- Without your choice: usual (Ask as usual)
- Counts: in new chats

### The AI may ask me questions

An AI working in a folder can ask for a decision and wait for your next message. Turn this off to let it decide or ask in its answer.

- Name: `chat.questions`
- Can be: on or off
- Without your choice: on
- Counts: in new chats

### Steps for one answer

One step is one request to the AI, for example to read a file. At this number AMC stops, and you can press Go on.

More steps can cost more when you pay an AI by use.

- Name: `chat.steps`
- Can be: a number from 1 to 256
- Without your choice: 128
- Counts: in new chats

### Stop a chat at a price

AMC estimates the cost of this chat using the prices it knows. It stops after the step that reaches this amount. You can press Go on.

It is an estimate and not a bill. The last step can cost more than what was left.

- Name: `chat.stop-usd`
- Can be: a number from 0.1 to 1000 dollars
- Without your choice: nothing set
- Counts: in new chats

### Stop a chat at a number of tokens

AMC counts tokens sent and received over the whole chat. It stops after the step that reaches this number.

- Name: `chat.stop-tokens`
- Can be: a number from 10000 to 1000000000 tokens
- Without your choice: nothing set
- Counts: in new chats

### How long one answer may get

At this length the answer stops, and you can press Go on. The most that the AI can write counts when it is smaller.

Thinking counts too, so an AI that thinks hard can use up a short length before it answers. A long answer can cost more when you pay an AI by use.

- Name: `chat.max-tokens`
- Can be: `auto` (AMC chooses), `short` (About 3 pages), `medium` (About 10 pages), `longest` (As long as the AI can)
- Without your choice: auto (AMC chooses)
- Counts: in new chats

### When AMC shortens a long chat

Before the memory fills up, AMC asks the AI to shorten the older part of the chat. Your words and the record stay whole. Late keeps the last six steps word for word, other timings keep two.

Never: a long chat then ends when the memory is full. Early costs one more request sooner, and the AI forgets details sooner.

- Name: `chat.shorten`
- Can be: `early` (Early), `normal` (Normal), `late` (Late), `never` (Never)
- Without your choice: normal (Normal)
- Counts: in new chats

### Longest time of a command

AMC stops a command of the AI after this time. A command in the background, such as a server, has its own time.

With a short time, long tests or builds are stopped before they are done.

- Name: `chat.command-time`
- Can be: a number from 1 to 10 minutes
- Without your choice: 10 minutes
- Counts: in new chats

### How much of an output the AI sees

AMC leaves out the middle of a longer output. Less can cost less when you pay an AI by use.

The AI can miss an error in the part that is left out.

- Name: `chat.command-output`
- Can be: `16` (16 KB), `32` (32 KB), `64` (64 KB)
- Without your choice: 64 (64 KB)
- Counts: in new chats

### Your questions

Questions that you keep in the chat, one on each line. Type / in an empty message to use one. A word in square brackets is a blank.

- Name: `start.questions`
- Can be: up to 50 entries
- Without your choice: nothing set
- Counts: at once

### Order of your chats

How AMC sorts the list of your chats. Pinned chats stand at the top in every order.

- Name: `list.order`
- Can be: `days` (By day), `name` (By name), `ai` (By AI), `copies` (Copies below their chat), `project` (By project)
- Without your choice: days (By day)
- Counts: at once

### Hide the list of your chats

The chat has the window for itself. The button Chats above it brings the list back.

- Name: `list.hidden`
- Can be: on or off
- Without your choice: off
- Counts: at once

### Width of the list

How much room the list of your chats takes beside the chat.

- Name: `list.width`
- Can be: `narrow` (Narrow), `normal` (Normal), `wide` (Wide)
- Without your choice: normal (Normal)
- Counts: at once

### New chats may look things up on the web

The AI searches when a question needs it. You can switch it on or off in every chat too. This counts for chats in the browser.

The company of the AI chooses the search words from what you write. It takes money for each search.

- Name: `ai.web`
- Can be: on or off
- Without your choice: off
- Counts: in new chats

### Web searches for one answer

A chat that may look things up searches at most this often for each answer. An owner can set a lower number for everybody.

The company takes about one cent for each search.

- Name: `web.searches`
- Can be: a number from 1 to 10
- Without your choice: 3
- Counts: in new chats

### Search only on these sites

One name for each line, like example.org. The names below it count too, like www.example.org. Empty means every site.

The names go to the company of the AI with each question and stand in the record of the chat.

- Name: `web.only-sites`
- Can be: up to 12 entries
- Without your choice: nothing set
- Counts: in new chats

### Never search on these sites

One name for each line, like example.org. The names below it count too. The sites that an owner closed are closed anyway.

The names go to the company of the AI with each question and stand in the record of the chat.

- Name: `web.never-sites`
- Can be: up to 12 entries
- Without your choice: nothing set
- Counts: in new chats

### Read pages of these sites by itself

When you paste an address of one of these sites into a chat, AMC reads the page without a question. One name for each line, like example.org. You still see the page before you send.

The site gets a request from this computer as soon as you paste the address.

- Name: `ai.read-pages-from`
- Can be: up to 50 entries
- Without your choice: nothing set
- Counts: at once

## AIs and thinking

Which AI answers, and how hard it thinks.

### How much my own AIs can hold

AMC takes the size from the lists of OpenRouter and Gemini, and asks AIs on this computer. For another AI, enter its name and token count on one line. For example, enter qwen3:8b = 32000.

With a number that is too large, a long chat ends with an error. AMC asks Ollama to hold this number of tokens, and a larger one needs more memory.

- Name: `ai.memory-size`
- Can be: up to 50 entries with a name
- Without your choice: nothing set
- Counts: in new chats

### My limit for a month

AMC uses known prices to estimate monthly costs here for your chats, pictures and searches with a key. At this amount it stops new requests. Answers already running can finish.

It is an estimate and not a bill. It counts for your own chats, pictures and searches. The limits of the workspace stay.

- Name: `limit.month-usd`
- Can be: a number from 1 to 100000 dollars
- Without your choice: nothing set
- Counts: at once

### Ask for a summary of the thinking

Claude and Gemini write a few lines about what they thought. GPT does it only when you choose Always.

OpenAI gives summaries only to organisations that it has checked. Until then it refuses the question.

- Name: `chat.summary`
- Can be: `usual` (As usual), `always` (Always), `never` (Never)
- Without your choice: usual (As usual)
- Counts: in new chats

### How long AMC waits when an AI is silent

Some AIs say nothing for minutes. After this time AMC asks once more, so the longest wait is twice as long.

The time limit for the whole answer still counts.

- Name: `chat.patience`
- Can be: `5` (5 minutes), `15` (15 minutes), `60` (60 minutes), `auto` (AMC decides)
- Without your choice: auto (AMC decides)
- Counts: in new chats

### Try again when the service is busy

Choose how often AMC tries again, or choose zero for no retries. If the AI stays silent, AMC retries at most once.

Each try can cost money.

- Name: `chat.retries`
- Can be: a number from 0 to 10 times
- Without your choice: 5 times
- Counts: in new chats

### Longest pause before the next try

A busy service can say how long to wait. AMC waits that long, but never longer than this.

- Name: `chat.longest-pause`
- Can be: a number from 10 to 300 seconds
- Without your choice: 60 seconds
- Counts: in new chats

### Keep the beginning of a chat ready

Every question sends the whole chat again. Claude keeps the beginning ready for 5 minutes, or for an hour when you choose Longer. Some older GPT models keep it for a day.

Claude: keeping it for an hour costs twice the usual price once. Each further question then pays a tenth or less for these words.

- Name: `chat.cache`
- Can be: `usual` (As usual), `longer` (Longer)
- Without your choice: usual (As usual)
- Counts: in new chats

### A level of thinking for each AI

One line for each AI. In new chats with it, this level counts before your usual one. The last line for an AI wins.

A line looks like this: openai/gpt-6.3-astra high.

- Name: `ai.effort`
- Can be: up to 64 entries
- Without your choice: nothing set
- Counts: in new chats

### Temperature

Low makes answers more alike and exact, while high adds variety. Leave it empty to let the AI decide. Claude, Gemini and the newest GPT take no temperature.

- Name: `chat.temperature`
- Can be: a number from 0 to 2
- Without your choice: Automatic
- Counts: in new chats

### Top-p

The AI chooses only among its likeliest words, up to this share. Change this or the temperature, not both.

- Name: `chat.top-p`
- Can be: a number from 0.05 to 1
- Without your choice: Automatic
- Counts: in new chats

### Top-k

The AI chooses only among this many of its likeliest words.

- Name: `chat.top-k`
- Can be: a number from 1 to 100 words
- Without your choice: Automatic
- Counts: in new chats

### Seed

The same seed can give the same answer again. The company does not promise it.

- Name: `chat.seed`
- Can be: a number from 0 to 2147483647
- Without your choice: Automatic
- Counts: in new chats

### When my AI does not answer, go on with

The next AI in your order answers when its company is ticked here. This works while the chat is open. Without a tick AMC asks you.

These companies may get the whole chat, without a question.

- Name: `ai.fallback`
- Can be: up to 20 entries
- Without your choice: nothing set
- Counts: at once

### Ask what is left when I open an AI on Connections

OpenRouter and DeepSeek tell AMC how much money your key or your account has left. Without this you press a button there.

The company gets a small question with your key each time. It costs nothing.

- Name: `ai.show-left`
- Can be: on or off
- Without your choice: off
- Counts: at once

### Highest level of thinking

Nobody here can ask an AI to think harder than this. When nobody chooses a level, AMC asks for this one where the AI would think harder by itself.

AMC cannot limit how hard an AI thinks when it cannot set its level, for example with a ChatGPT plan. The list of allowed AIs decides whether such an AI may be used.

- Name: `ai.highest-thinking`
- Can be: `any` (Any level), `low` (A little), `medium` (Medium), `high` (Hard), `xhigh` (Very hard)
- Without your choice: any (Any level)
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.ais.highestThinking`. Only an owner changes it.

### Faster, for more money

Some companies answer faster for two times the usual price or more. While this is on, a person can choose that for one chat.

- Name: `ai.fast-way`
- Can be: on or off
- Without your choice: on
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.ais.fastWay`. Only an owner changes it.

### Other addresses for an AI

Questions for a company go to an address of your firm, with a key for that address. One line for each: anthropic=https://ai.example.org FIRM_AI_API_KEY

Your firm gets the words of every chat with this company. AMC says so wherever the name of the AI stands.

- Name: `ai.addresses`
- Can be: up to 20 entries with a name
- Without your choice: nothing set
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ais.yaml` under `ais.addresses`. Only an owner changes it.

### A key of its own for an agent

The AI company bills each key for itself, so you see there what an agent costs. One line for each agent and company: shop/anthropic=AGENT_SHOP_ANTHROPIC_API_KEY https://api.anthropic.com

The agent then never uses the usual key. When its own key is gone, its questions wait until an owner puts it right.

- Name: `ai.agent-keys`
- Can be: up to 200 entries with a name
- Without your choice: nothing set
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ais.yaml` under `ais.agentKeys`. Only an owner changes it.

## What every AI is told

What AMC tells each AI about you and the answers you like.

### How it answers

Choose the way of answering that you like, or write your own on the page About you. An agent that you built, Claude Code and Codex keep their own instruction.

- Name: `chat.style`
- Can be: `normal` (Normal), `short` (Short), `thorough` (Thorough), `explains` (Explains), `teaches` (Teaches me), `formal` (Formal), `asks` (Asks back), `own` (My own)
- Without your choice: normal (Normal)
- Counts: in new chats

### Use what AMC knows about me

Off: the AI gets no line, no text and no way of your own from About you. The rules of a folder and the way it answers stay. When you switch it off in a chat that goes on, older answers can still repeat your lines.

- Name: `chat.about-me`
- Can be: on or off
- Without your choice: on
- Counts: in new chats

## Keyboard

What the keys do.

### What Enter does

In the message field of a chat. When Enter sends only one line, longer text needs Cmd or Ctrl with Enter. Shift and Enter always starts a new line.

- Name: `keys.send`
- Can be: `enter` (Sends), `short` (Sends one line), `mod` (Starts a new line)
- Without your choice: enter (Sends)
- Counts: at once

### What Enter does while the AI works

Your message can wait for the answer, or go into the running work of a chat with a folder. Cmd or Ctrl with Enter does the other one once, with Shift too when that sends already.

- Name: `keys.while-busy`
- Can be: `after` (After this answer), `now` (Into the running work)
- Without your choice: after (After this answer)
- Counts: at once

### Mark spelling mistakes

Your browser marks spelling in the message field. Some browsers can send text away to check it. Your browser settings control this.

- Name: `keys.spelling`
- Can be: `computer` (Like your browser), `on` (On), `off` (Off)
- Without your choice: computer (Like your browser)
- Counts: at once

### Shortcuts

Choose other keys for an action or leave it without keys. Set all your keys at once in the terminal with a command like amc settings set keys.own new-chat=mod+shift+y.

- Name: `keys.own`
- Can be: up to 40 entries with a name
- Without your choice: nothing set
- Counts: at once

### Vim keys in the terminal

In the amc chat message box, Esc leaves writing mode and i returns to it. You can also type /keys vim in the chat.

- Name: `terminal.vim`
- Can be: on or off
- Without your choice: off
- Counts: at once

### Keys in the terminal

Choose other keys if your terminal uses the usual ones. Use line, search, editor, thinking, steps or picture, one per line, as in search=ctrl+f. Type /keys in the chat to see them.

- Name: `terminal.keys`
- Can be: up to 10 entries with a name
- Without your choice: nothing set
- Counts: at once

## Sounds and messages

When and how AMC calls you.

### Tell me when an answer is ready

Your browser or the Mac app shows a notice. AMC must stay open there.

- Name: `messages.answer-ready`
- Can be: `never` (Never), `away` (When I am away), `always` (Always)
- Without your choice: away (When I am away)
- Counts: at once

### Tell me when an agent needs me

When you leave AMC, your browser or Mac app can tell you an agent needs a decision.

- Name: `messages.needs-me`
- Can be: on or off
- Without your choice: on
- Counts: at once

### Show the name of the chat

Only a name that you gave the chat. What you wrote and what the AI answered never stands in a notice.

Your computer keeps notices in a list. Others can read them there.

- Name: `messages.show-names`
- Can be: on or off
- Without your choice: off
- Counts: at once

### News during long work

While you are away, a notice says how long the AI has worked and how many steps it took. It names no file or command and needs no AI request. No notice comes during quiet hours.

- Name: `messages.progress`
- Can be: `never` (Never), `10m` (Every 10 minutes), `30m` (Every 30 minutes), `60m` (Every hour)
- Without your choice: never (Never)
- Counts: at once

### A sound with each notice

Your computer makes the sound. So its volume counts, and its silent mode.

- Name: `messages.sound`
- Can be: on or off
- Without your choice: off
- Counts: at once

### Quiet hours

Notices wait until this time is over. Then one notice says how many there were. When somebody stops every agent, AMC still tells you.

A request that nobody answers in time ends without a yes.

- Name: `messages.quiet`
- Can be: up to 11 characters
- Without your choice: nothing set
- Counts: at once

### Send my news to Slack or a web address

Only about your own work, and only to the places that an owner opened for such news. AMC looks once a minute while it runs. A private chat brings no news.

Everybody who reads that place sees the name of the agent, the time and how it ended. It never holds your name, the name of the chat or a word of it.

- Name: `messages.outside`
- Can be: up to 4 entries
- Without your choice: nothing set
- Counts: at once

### Tell me before a limit

AMC warns you once a day as you approach a daily limit. It also warns you once when a chat nears its cost limit.

- Name: `limit.notice`
- Can be: `50` (At 50 percent), `80` (At 80 percent), `95` (At 95 percent), `never` (Never)
- Without your choice: 80 (At 80 percent)
- Counts: at once

## Privacy and history

What AMC keeps, and for how long.

### Put old chats away

A chat without a new message for so long leaves the list on the page and stands under Put away. AMC deletes nothing and closes nothing.

- Name: `list.put-away-after`
- Can be: `30` (After 30 days), `90` (After 90 days), `365` (After a year), `never` (Never)
- Without your choice: never (Never)
- Counts: at once

### Words of closed chats go

AMC deletes the words of a chat this long after you closed it for good. A signed line says that the chat took place. Only for an account of this AMC.

Nobody can bring those words back.

- Name: `list.words-go-after`
- Can be: `7` (After 7 days), `30` (After 30 days), `90` (After 90 days), `never` (Never)
- Without your choice: never (Never)
- Counts: at once

### Words that an AI does not see

Write names, places or numbers, one on each line. When a file, a web page or a command in your chats holds one, the AI sees a placeholder there.

Your messages, attachments and the folder name reach the AI unchanged. This applies to AMC chats only. The AI cannot rewrite a line containing a placeholder.

- Name: `code.hidden-words`
- Can be: up to 50 entries
- Without your choice: nothing set
- Counts: at once

### Reach only the AIs

AMC refuses sites, tool programs on other computers, messages, traces, add-ons from an address and the look for a newer version.

Agents cannot search or open the web then. Programs that run on this computer, such as a tool program or Claude Code, can still go out on their own. A second signer and your own database for records also stay open.

- Name: `privacy.only-ais`
- Can be: on or off
- Without your choice: off
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.onlyAis`. Only an owner changes it.

## What an AI may do

Where AMC asks you first, and what it refuses.

### Stop when the AI repeats the same step

After so many equal steps in one answer, AMC stops it. You can press Go on. AMC never waits longer than 5 steps.

- Name: `rules.repeats`
- Can be: a number from 2 to 5
- Without your choice: 5
- Counts: in new chats

### Stop after so many refusals

When you or a rule refused so many steps of one answer, AMC stops the answer. AMC never waits longer than 5 refusals.

- Name: `rules.refusals`
- Can be: a number from 1 to 5
- Without your choice: 5
- Counts: in new chats

### Private chats

Whether people may open a chat whose words AMC deletes when they end it.

- Name: `rules.private-chats`
- Can be: on or off
- Without your choice: on
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.retention.privateChats`. Only an owner changes it.

### Warn from this risk

Each text that goes to an AI or comes back gets a number for its risk, 0 to 100. From this number on AMC warns.

- Name: `filter.warn-from`
- Can be: a number from 1 to 100
- Without your choice: 30
- Counts: at once
- For everybody in the workspace. It stands in `.amc/firewall/policy.json` under `thresholds.warnAt`. Only an owner changes it.

### Refuse from this risk

From this number on AMC refuses the text, when the filter is set to Block. Otherwise it writes down that it would have.

- Name: `filter.refuse-from`
- Can be: a number from 1 to 100
- Without your choice: 70
- Counts: at once
- For everybody in the workspace. It stands in `.amc/firewall/policy.json` under `thresholds.blockAt`. Only an owner changes it.

### Look for hidden orders

Text that tells an AI to forget its rules.

- Name: `filter.injection`
- Can be: on or off
- Without your choice: on
- Counts: at once
- For everybody in the workspace. It stands in `.amc/firewall/policy.json` under `rules.promptInjection`. Only an owner changes it.

### Look for keys and passwords

Text that speaks of keys, passwords or tokens.

- Name: `filter.keys`
- Can be: on or off
- Without your choice: on
- Counts: at once
- For everybody in the workspace. It stands in `.amc/firewall/policy.json` under `rules.secretExposure`. Only an owner changes it.

### Look for orders to delete

Text that asks to delete, wipe or move something and names no approval.

- Name: `filter.destroy`
- Can be: on or off
- Without your choice: on
- Counts: at once
- For everybody in the workspace. It stands in `.amc/firewall/policy.json` under `rules.destructiveAction`. Only an owner changes it.

### Look for personal data in answers

Mail addresses and numbers of cards in what an AI answers.

- Name: `filter.personal`
- Can be: on or off
- Without your choice: on
- Counts: at once
- For everybody in the workspace. It stands in `.amc/firewall/policy.json` under `rules.piiLeakage`. Only an owner changes it.

### Look for very long text

Text that is much longer than usual.

- Name: `filter.long`
- Can be: on or off
- Without your choice: on
- Counts: at once
- For everybody in the workspace. It stands in `.amc/firewall/policy.json` under `rules.payloadAnomaly`. Only an owner changes it.

## Tools and connections

What an AI can use.

### Line in your commits

AMC puts this line at the end of every commit that you make here. It may say that an AI helped. Empty means no line.

- Name: `code.commit-line`
- Can be: up to 200 characters
- Without your choice: nothing set
- Counts: at once

### Number of the chat in your commits

On adds the number of the chat to every commit that you make here. With the number you find the signed record.

Everybody who can read the commit sees the number, but not the chat.

- Name: `code.commit-record`
- Can be: on or off
- Without your choice: off
- Counts: at once

### Your name in commits of an AI

Enter a name and address like Sam Fox <sam@example.org> for Git commits made by your chat. Leave it empty to give the chat no name. A folder with its own name keeps it.

The commands of your chats can read this name and this address.

- Name: `code.chat-name`
- Can be: up to 300 characters
- Without your choice: nothing set
- Counts: at once

## Helpers and schedules

More AIs for one task, and work at set times.

### May use helpers

The AI may send out other AIs that read and search in your folder, several at once.

Each one asks the AI by itself, and that costs extra.

- Name: `chat.helpers`
- Can be: on or off
- Without your choice: off
- Counts: in new chats

### Helpers may

What a helper can do in your folder.

A helper that may do more asks you wherever the chat asks. One helper at a time changes files.

- Name: `chat.helpers.may`
- Can be: `read` (Only read), `chat` (Do what this chat may do, with the same questions)
- Without your choice: read (Only read)
- Counts: in new chats

### How hard helpers think

Less is quicker and costs less. More can help when a helper checks something.

- Name: `chat.helpers.effort`
- Can be: `chat` (Like the chat), `off` (No thinking), `low` (A little), `medium` (Medium), `high` (Hard), `xhigh` (Very hard), `max` (As hard as it can)
- Without your choice: chat (Like the chat)
- Counts: in new chats

### Helpers at the same time

How many helpers of one chat may work at once.

- Name: `chat.helpers.at-once`
- Can be: a number from 1 to 8
- Without your choice: 3
- Counts: in new chats

### Minutes for each helper

A helper that takes longer is stopped. It always ends before the time for the answer is over.

- Name: `chat.helpers.minutes`
- Can be: a number from 1 to 59 minutes
- Without your choice: 5 minutes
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

### Keep the words

When you tidy up, AMC removes the words of older chats and calls. What happened, when and by whom stays signed.

Nobody can read those words afterwards, and AMC cannot bring them back.

- Name: `records.words-days`
- Can be: a number from 1 to 36500 days
- Without your choice: 14 days
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.retention.prunePayloadsAfterDays`. Only an owner changes it.

### Move records into the archive

When you tidy up, older records go into signed archive files in this workspace. AMC never deletes an archive file.

- Name: `records.archive-days`
- Can be: a number from 1 to 36500 days
- Without your choice: 7 days
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.retention.archivePayloadsAfterDays`. Only an owner changes it.

### Keep the notes of checks

AMC notes each check before an agent acts. When you tidy up, it removes older notes. Leave this empty to keep them all.

- Name: `records.checks-days`
- Can be: a number from 1 to 36500 days
- Without your choice: All of them
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.retention.pruneGuardEventsAfterDays`. Only an owner changes it.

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

## This computer

The version of AMC, a check of its set-up, and the chat in a terminal.

### The page AMC opens with

When you start AMC or sign in. A page that needs an account opens Home until you have one. Until you choose, it is a new chat, and Home stays one press away.

- Name: `start.page`
- Can be: `new-chat` (A new chat), `last-chat` (The last chat), `home` (Home), `approvals` (Approvals), `left` (The page I left)
- Without your choice: new-chat (A new chat)
- Counts: at once

### Tell me when an answer is done

For the chat in a terminal: after a long answer, and when AMC asks you something. Some terminals show no message.

- Name: `terminal.notice`
- Can be: `tone` (With a tone), `message` (With a message), `off` (Not at all)
- Without your choice: tone (With a tone)
- Counts: in new chats

### Plain lines for a screen reader

The chat in a terminal then writes only finished lines. No sign turns, no tone comes, and a change says added or removed.

- Name: `terminal.screen-reader`
- Can be: on or off
- Without your choice: off
- Counts: in new chats

### Colours in the terminal

With Never, AMC writes without colours. NO_COLOR and --no-color do the same for one command.

- Name: `terminal.colour`
- Can be: `terminal` (As the terminal does), `never` (Never)
- Without your choice: terminal (As the terminal does)
- Counts: at once

### Start with a chat

The command amc alone opens a chat. Off shows the score of the folder in its place.

- Name: `terminal.menu`
- Can be: on or off
- Without your choice: on
- Counts: at once

### Files open in

The page with the changes of a chat has a button for each file. Choose what it does. With more than one JetBrains program, AMC opens the first one that it finds.

- Name: `code.editor`
- Can be: `folder` (Show in folder), `code` (VS Code), `cursor` (Cursor), `zed` (Zed), `sublime` (Sublime Text), `xcode` (Xcode), `jetbrains` (JetBrains)
- Without your choice: folder (Show in folder)
- Counts: at once

### Tell me about a new version

For an owner. AMC looks at most once in seven days and says when a newer one is out. It installs nothing.

With Once a week, AMC asks github.com by itself. It says nothing about this computer.

- Name: `news.version`
- Can be: `ask` (Ask me once), `weekly` (Once a week), `never` (Never)
- Without your choice: ask (Ask me once)
- Counts: at once

## The workspace

What counts for everybody here. Each place says who may change it.

### AMC opens pages that people paste

When a message in a chat holds an address, AMC offers to read the page. The person sees its words before the AI gets them.

The site gets a request from this computer. The page is the text of a stranger, and AMC marks it so for the AI. AMC never opens an address in your own network.

- Name: `web.open-pages`
- Can be: on or off
- Without your choice: off
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ais.yaml` under `ais.pages`. Only an owner changes it.

### The most web searches for one answer

Nobody here can choose more for a chat with Claude or OpenAI. A person who chose more gets this number.

The company takes about one cent for each search.

- Name: `web.most-searches`
- Can be: a number from 1 to 10
- Without your choice: 3
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ais.yaml` under `ais.search.most`. Only an owner changes it.

### A search service for agents

anthropic or openai: this company searches, and your key pays. Or the address of a SearXNG server, like https://search.example.org. Every AI that uses tools can then search the web. Agents search only when What an AI may do names the same site.

Whoever runs this service sees the words that agents search for. Claude and OpenAI take about one cent for each search.

- Name: `web.search`
- Can be: up to 300 characters
- Without your choice: nothing set
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ais.yaml` under `ais.search.service`. Only an owner changes it.

### Results for one search of an agent

An agent gets at most this many from the search service. More results are more text for the AI to read.

- Name: `web.results`
- Can be: a number from 1 to 20
- Without your choice: 5
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ais.yaml` under `ais.search.results`. Only an owner changes it.

### How long a search of an agent may take

After this time AMC gives up, and the agent hears that the search service did not answer. Claude and OpenAI get up to one minute.

- Name: `web.wait`
- Can be: a number from 5 to 60 seconds
- Without your choice: 20 seconds
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ais.yaml` under `ais.search.wait`. Only an owner changes it.

### Sites that no web search reaches

One name for each line, like example.org. It closes every name below it too. It counts for the search of Claude and OpenAI in a chat, for what the search service finds for agents, and for pages that people paste.

The names go to the company of the AI with every question that may search. The tool rules decide which sites an agent opens in a folder.

- Name: `web.closed-sites`
- Can be: up to 50 entries
- Without your choice: nothing set
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ais.yaml` under `ais.search.never`. Only an owner changes it.

## Sets and moving

Change many settings with one press. You see each change before it counts.

### Suggested settings

Everybody who works here finds them as the set Usual here, sees each change, and decides.

- Name: `start.for-everybody`
- Can be: up to 100 entries with a name
- Without your choice: nothing set
- Counts: at once
- For everybody in the workspace. It stands in `.amc/ops-policy.yaml` under `opsPolicy.startSettings`. Only an owner changes it.
