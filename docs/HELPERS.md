# Helpers and schedules

A helper is another AI that the AI of your chat sends out. Other programs call it a subagent. It gets one task, works on it with its own memory, and gives its answer back. Several helpers can work at the same time, so a long search does not fill your chat.

You can try helpers in your own chat. [Schedules](#ask-an-ai-at-set-times) need an owner who can sign a plan. In a shared folder, any step needing other people’s approval still waits for them.

## Let an AI use helpers

1. Start a new chat and choose **A folder** under **What may it use in this chat?**
2. Press the button with the sliders in the message bar.
3. Switch on **May use helpers**. **Use for all new chats** keeps the choice.

Then ask as usual, for example: "Send a helper through each part of this folder and tell me what is still open." The AI decides when it sends one out. The chat shows it as a step: **Asks a helper** while it works, then **Asked a helper** with its answer.

When you ask for a helper and the chat may not use one, a line under the answer says so. A button beside it leads to the switch.

Usually helpers only read. They list, find and read files, and they have no tool that the chat itself lacks. The [tool programs](NATIVE_MCP.md#on-and-off-in-a-folder) of the chat stay with the chat: a helper does not get them. A helper cannot send out more helpers. It works with the same AI and the same key as the chat. Each helper asks the AI by itself, and that costs extra. The tokens and the cost that a chat shows are its own, and it says so when it had helpers. `amc usage` counts them too.

Pro shows two limits: how many helpers of one chat work at the same time (3, at most 8), and how many minutes one helper has (5). A helper always has less time than the answer, so the AI can still use what the others found.

**How hard helpers think** in Pro gives helpers another level than the chat: less for a simple search, more for a check. **Like the chat** is the usual one. Only the levels that this AI has stand there, and the highest level that an owner allows holds for helpers too. In Pro, each helper names its level beside its record.

The limits of the chat in tokens and in dollars count its helpers too. When the chat and its helpers together reach one, all of them stop, and you can press **Go on**. A helper that you stop, or whose time is over, does not end the others. The company may still count its last question, and AMC cannot.

### Let helpers change files

In Pro, **Helpers may** has two choices:

- **Only read** is the usual one.
- **Do what this chat may do, with the same questions**: a helper can also change files, run commands and open web pages, as far as the chat itself can.

A helper asks you wherever the chat would ask. The question stands in the chat like any other, with the line "The helper reviewer asks for this." Your yes counts for this one step of this one helper. A no ends only that step. While you think, the time of the answer and the time of that helper stand still. A rule that lets a command run without a question counts for the chat, and so does **Yes, for this chat**. A helper still asks each time.

One helper at a time changes files. When a second one wants to, it hears that and gives back what should change. When you stop a helper or the answer, its open questions are taken back.

**What changed** under an answer lists the files that the chat itself changed. It says when helpers worked too, and does not list or put back their files. Open the helper to see each change that it made.

When the folder has signed checks, AMC runs them after an answer that used helpers that can change files. After helpers that only read it runs none. If a check needs a yes, the question shows its command.

## See them at work, and stop one

While helpers work, the chat shows a line such as **3 helpers work** under the running answer. Open it to see each helper with its name, its task, its last step and how long it has worked.

- **Open** shows its steps. A completed read in another folder names that folder while its rules still allow access.
- **Stop** ends this helper. The others and the answer go on. The AI of the chat reads "A person stopped this helper."

After the answer the line stays there and says how each helper ended. Pro also shows the number of its record and how many tokens it used.

When you stop the whole answer, its helpers stop too.

If the record of a helper does not check out, AMC says so and shows none of its steps.

## Make your own kinds of helper

A kind of helper is a name, a sentence that says when to use it, and your words that say how it works. An owner makes them under **Settings**, **Helpers and schedules**, **Kinds of helper**. They count for the workspace of this AMC.

- **Add a ready one** offers three that only read: `look-around` finds things in the files, `check-my-work` looks for mistakes, and `read-long-texts` reads long files and says what is in them. You see the words first and can change them.
- **New** starts with an empty one.
- **Open** shows the words again, so you can change them.
- **Switch off** keeps the file and adds `.off` to its name. Nothing is deleted.
- **Copy the words that call it** gives you "Use the helper reviewer for this:". Put it into a chat with helpers and write the task behind it. The AI can also choose a kind by itself.

In a chat with a folder and with helpers, type `@` in your message. Above the files the list shows **Your helpers**. A press writes the same words for you. Only an owner sees this part.

Pro also sets the tools, the most steps, the most minutes, when the helper asks a person, and the skills that it may load.

Every kind only takes rights away. A helper never gets a tool, more time or fewer questions than the run that sends it out. A kind that would ask less than its chat does not start, so **Asks before everything but files** works only for `amc agent-loop run`. A kind that **Asks before every step, also before reading** asks for each file that it reads, and each question needs the same yes as a bigger change. In a new workspace two other people have to say it, so this choice fits a team and not one person alone. In a chat, tools in the list that do more than read count only when **Helpers may** lets them, and for `amc agent-loop run`.

A chat uses these files only in a folder that you trust. When AMC does not use them yet, the page says so and leads to **Folders**, where an owner trusts it with a password. In a terminal, `amc trust workspace` does the same. A chat that is open keeps the kinds that it started with.

### The file

Each kind is a text file in `.amc/agents`, for example `.amc/agents/reviewer.md`. You can also write it in an editor.

```markdown
---
name: reviewer
description: Checks a text for mistakes before it goes out.
tools: ls, glob, grep, fs.read
maxSteps: 20
timeoutMs: 120000
skills: house-style
---
Read the text that the task names. List each mistake with the file, the line and the words. Do not rewrite the text.
```

Only `name` and `description` have to be there. The name must be the name of the file. AMC refuses a file with a field that it does not know, and the page says which file it cannot use.

Each saved change writes an entry in the audit log, with the fingerprint of the file.

## When the switch does not move

AMC shows the reason beside the switch:

| AMC says | What you can do |
| --- | --- |
| Helpers read the files of a folder. | Start a chat with a folder. |
| Helpers are not in the signed tool list of this folder. | A list that somebody changed stays as it is. An owner adds the two lines below to `.amc/tools.yaml` and runs `amc tools sign`. |
| This workspace keeps one record at a time. | Use the usual store. Helpers write their own records while the chat writes too. |
| This workspace controls the version of its agents. | Helpers cannot work there yet. |
| AMC runs without signatures. | Start AMC without `AMC_NO_SIGN`. |
| This agent has a fixed list of tools. | Start a chat with another agent. |

```yaml
    - name: delegate
      actionClass: READ_ONLY
```

New folders have these lines from the start. For an earlier folder, an owner can [review the working rules](GIVE_RULES.md#review-the-rules-after-an-update) first. AMC shows what changes before the owner signs. Without the switch in the chat, no AI gets helpers from this list alone.

## Bring your helpers over from Claude Code

An owner opens **Settings**, **Helpers and schedules**, **Kinds of helper** and presses **From Claude Code**. AMC then looks into `.claude/agents` of the folder and of the person who runs AMC. Before that press it reads none of these files.

You see each helper as AMC would save it: its words, its tools and what stays behind. **Save all** saves them together. To change one before you save it, press **Change it first**. The files in Claude Code stay as they are. In the terminal the same is `amc bring helpers`.

| In Claude Code | In AMC |
| --- | --- |
| `name`, `description` and the words | The same. A name that is taken gets a number, for example `critic-2`. |
| `Read`, `LS`, `Glob`, `Grep`, `Edit`, `Write`, `Bash`, `WebFetch`, `WebSearch`, `TodoWrite`, `Skill` | The tool of AMC that does the same. In a chat the helper only reads, unless **Helpers may** allows more. |
| `Bash(git log:*)` and other tools with a limit | Left out. AMC cannot keep the limit, so it does not give the whole tool. |
| `disallowedTools` | These tools are taken off the list. |
| `maxTurns` | The most steps, 256 at most. |
| `skills` | The same names. AMC needs a skill of that name. |
| A mode that never asks, or changes files without asking | Left out. The helper asks as the chat does. |
| `model`, `hooks`, `mcpServers`, `memory` | Left out. |

AMC does not copy a file that holds what looks like a key, and it follows no links. The audit log keeps the fingerprint of the old file and of the new one.

## Ask an AI at set times

An owner opens **Settings**, **Helpers and schedules**, **Open Schedules**. **Plan a question** asks for:

1. The question. The AI sees these words and not your other chats.
2. The AI that answers. It must be able to answer while nobody is there: an AI with a key, or one on this computer.
3. Whether it **May read the files of this folder**. [A plan that reads files](#a-plan-that-reads-files) says more.
4. When: once, every day, on working days, on one day of the week, or every few hours.
5. The last day, and how many times at most. 32 is the most. Then you decide whether it goes on.

Pro also sets the longest answer, the steps for one answer that reads files, the time zone and the agent whose limits count. **Look at it and sign** shows once more how often AMC asks and where your words go. Your password signs the plan. No AI can make, change or sign one.

There is a second way: under your last question in a chat, press **Ask this at a set time**. The form opens with the same words. If the chat works with the files of a folder, the tick for the files is there too. In a chat with one of your agents, the plan asks that agent and names it.

If the folder’s key still needs confirmation, begin with **Ask this at a set time** in a chat. **Schedules** then shows three steps. [Check the key](WORKSPACE_TRUST.md#on-the-page), keep the file AMC names somewhere safe, then choose the times and sign. Your question waits while you do this. You will need the file again in a year.

### A plan that reads files

With the tick, you can ask: "Look at this folder and tell me what is new." The AI then lists, searches and opens the files of this folder. It can see when each file last changed. It changes none of them. It runs no command, opens no web page and starts no helper. Files that a chat may not read stay closed for a plan too. An agent whose Setup leaves out file reading cannot read files on a schedule either.

Nobody is asked while it reads, because nobody sits beside it. Your password allows this once, for the whole plan. If you choose an online AI, its company receives the files it reads along with your question.

One answer then takes several requests, 24 at most. In Pro you choose from 2 to 64.

The plan counts for the tools that this folder has when you sign. If an owner changes them later, the plan does not ask and says so. Press **Change** and sign again. New rules for commands alone do not stop it, because a plan runs no commands.

### The list

Each plan shows its next time and its answers. **Open the chat** leads to the answer. The chat says "AMC asked this by itself, by your plan." In the list of chats stands **Your plan**. It stays as long as any other chat.

To go on from an answer, write below it. AMC begins a new chat with the question and the answer. The chat of the plan stays as it is. In the new chat AMC asks you before a step, as in every chat.

- **Pause** stops it until you press **Go on** and type your password. If a time passed meanwhile, it then asks once.
- **Start now** asks at once. That counts as one of the times.
- **Change** opens the form. A changed plan begins a new list of answers.
- **Remove** takes it off the list. The chats stay.

AMC must be running at that time. If it was not, it asks once, as soon as it runs again. More missed times are skipped. A question for one single time waits a week at most. A plan that counts hours asks for the first time right away.

Each question to an online AI can cost money. Check where your words go before signing.

### When a plan does not ask

| AMC says | What you can do |
| --- | --- |
| AMC cannot check the record of an answer yet. | Choose **Confirm the key** or run `amc trust pin-monitor` in this folder. Renew it before it expires. |
| This AI answers only while you are here. | Choose an AI with a key, or one on this computer. |
| It got no answer three times in a row. | Open the last chat to see why, then press **Try again**. |
| The tools of this folder changed after an owner signed this plan. | Press **Change**, look at the plan and sign it again. |
| The rules of this folder do not let an AI read files. | An owner changes that on the page **What an AI may do**. Or take the tick away. |
| Here each step of an AI needs a yes, also when it only reads. | Press **Change** and take the tick away. |
| AMC was updated since you signed this plan. | The new version knows other time zones. Look at the times and sign again. |
| Work is stopped here. | An owner stopped every agent. It goes on when the owner opens the work again. |
| Work under this name is stopped. | An owner opens the agent again on the page **Agents**. |
| The limit of the day or of the minute is reached, or the limit for a month of the person who signed the plan. | Nothing. The plan waits and asks later. |
| Commands run without a fence here. | Start AMC without `AMC_UNSAFE_UNCONFINED_SHELL`. |
| This workspace keeps one record at a time. | Use the usual store. |

In the terminal, `amc native-schedule list` shows the same plans. [Signed schedules](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_SCHEDULES.md) explains the file.

## Let AMC test an agent by itself

Open the page of the agent, **Tests by plan**, and press **Let AMC test it**. Choose **Every day at** a time, **After a change**, or both. After a change means that its AI connection, its tools, its rules or its instructions are not the ones of the last test. AMC waits until they stay the same for a minute.

| Which tests | What happens |
| --- | --- |
| Only the score | AMC reads the records of the agent and makes a new signed score. It asks no AI. |
| The score and three attack tests | AMC also asks the AI model that you name, and judges the answers. |
| The score and all attack tests | The same with every test AMC has. It can take an hour. |

**Attack tests ask the AI and can cost money.** So AMC shows this before you sign, and signs the plan only with your password. They use the connection and the key that the agent has. While its daily limit is used up, a plan with attack tests waits.

Then AMC compares with the run before. When an attack test fails, or the agent does worse, AMC writes one signed report. It stands on Home. The next failure adds no second one, and the first run without the failure closes it. A test that says nothing about an agent, for example because it uses no tools, is not a failure. The line under the plan says how many there were.

- Score the agent once yourself first. AMC needs a run to compare with, and refuses a plan before that.
- AMC has to run at that time. If it did not, it tests once when it runs again. It never tests twice for one hour, also not after a restart.
- One agent at a time. When AMC closes, the tests end and start again at the next time.
- A stopped agent waits, and the page says so. So does a plan whose owner is no owner any more, a locked vault, a daily limit that is used up, or the limit for a month of the person who signed it.
- **Pause the tests** needs no password. Tests that run at that moment go on to their end.

The plans of all agents stand in one signed file, `.amc/night-tests.yaml`. When its signature does not fit, no tests start, and the page says so. The audit log holds who signed or paused a plan, and when tests began and ended.

## Hand a task to another program

For people who work in Pro. Another AI program on your computer can do one task, when it speaks the Agent Client Protocol (ACP). An owner opens **Settings**, **Helpers and schedules**, and goes to **Other programs**.

1. Press **Add a program**. Give it a name, and say where it is, for example `/opt/example/agent`. The guide of the program names the words to start it with, for example `acp`.
2. Press **Look at it**. AMC reads the program and starts nothing. You see its place, what it is started with, how long one task may take, and in which folder it works.
3. Press **Sign the program** and type your password.

AMC knows the program by its fingerprint. After an update it does not start it, and the list says so. Press **Change**, look at it, and sign again. A script, or a program that starts other code such as `npx`, is refused. Name the program that it starts. For an agent in JavaScript that is `node`, with the file as the first word.

| Who starts it | What happens |
| --- | --- |
| You, with **Copy the command** | `amc acp delegate <name> --prompt "Your task"` starts it once and shows its answer. |
| The AI of a chat, with **Copy the words that call it** | A person has to say yes to the task. The rules of the workspace decide how many people, and whether a yes runs it at all. The list says what holds in your workspace. |

**With the usual rules of a new workspace, a chat only simulates this, also after a yes.** The command works. A chat also needs the tool `acp_delegate`. The page shows the lines for it.

**Such a program has your rights on this computer.** What it does with its own tools stands outside AMC's rules and records. It may use an account of yours that costs money. In a chat, everything it asks for itself is answered with no. AMC gives its answer to the AI as text, never as an order.

**Remove** takes it off the list. The program stays on your computer. AMC names no programs, loads none from the web, and signs in nowhere for you. The list is the signed file `.amc/hosts.yaml`, which [ACP delegates](ACP_DELEGATES.md) explains with everything else it can hold.

## Save a set-up under a name

A set-up is an AI with your words, its tools and its limits, for example "Careful reader". An owner makes one on the page **Agents** with **New set-up**: a name, what the AI should know and do, the AI, and whether it may use the folder. Pro also has a line about when to use it, the tools, when it asks, the most steps, how hard it thinks, and the helpers.

You look at the entry first, then **Sign and save** puts it into the signed file `.amc/agents.yaml`. Your words stand there too, so whoever can read the folder can read them. AMC does not save a line that looks like a key. Keep keys in Connections.

**Start a chat** on the page Agents begins one, and so does the list of AIs in a chat, under **Set-ups**. In a terminal, `amc chat --preset "Careful reader"` does the same.

- The values come from the signed file. One chat can be stricter than its set-up, for example with fewer steps or without helpers, and not looser. In the terminal the options that you type still count, as before.
- A set-up with its own list of tools cannot have helpers, and your [tool programs](NATIVE_MCP.md#on-and-off-in-a-folder) stay out of its chats. A set-up that uses the tools of the folder works with both.
- On the page, a set-up that uses the tools of the folder also works in [a copy of the folder](WORK_IN_A_FOLDER.md#work-in-a-copy-of-the-folder). Commands, tool programs and helpers stay out there.
- **Before every step** asks you each time. **Never: it only reads and plans** lets it change nothing.
- A chat keeps its set-up. When an owner changes or removes the set-up, that chat stays readable and cannot go on. Start a new one.
- When the signed list of tools changes, an owner opens a set-up with its own list of tools and signs it again.

The record of the chat holds the name and the fingerprint of the set-up. The audit log holds who saved or removed it. An entry that needs something that only the terminal has, for example a second AI to fall back on, works there and stands on the page in Pro.

The file has two optional fields for this: `approvalMode` (`default`, `untrusted` or `plan`) and `effort` (`off`, `low`, `medium`, `high`, `xhigh` or `max`). An entry without them keeps its fingerprint.

## Hear of a worse score

An owner opens the page of an agent, **Watch the score**, and presses **Warn me**. Three numbers say which drop counts:

| Number | What it means | Usual |
| --- | --- | --- |
| The score falls by | The whole score, from 0 to 5 | 0.5 |
| One area falls by | One of the areas behind it, from 0 to 5 | 0.7 |
| The evidence falls by | How much stands behind the score, in points of 100 | 15 |

Leave a field empty when it does not count. **Look at the limits** shows them as sentences, and Pro shows the text that you sign. **Sign the limits** switches them on, for all agents of the workspace.

AMC then compares after each score: one that you start on the page, one that you start with `amc run`, and one by plan. It takes the middle of the last five scores. With fewer than five earlier ones it compares with the last one and calls a drop unconfirmed.

A drop writes one signed record, and Home shows it, for example "The score of Default Agent fell from 3.2 to 2.4." The same score never warns twice. The first later score above the limits closes the warning. A warning pauses nothing.

**Tell me** also offers the message places of `.amc/alerts.yaml`, when an owner has set one up. Such a message holds the name of the agent, both scores and the time, and nothing from a chat. Channels under **Connections** that hear of new reports hear of this one too.

The limits are one rule in the signed file `.amc/alerts.yaml`. Other rules in it stay and come first. AMC writes the file anew, so notes that somebody typed into it by hand do not stay. **Stop watching** signs the file again without your limits.

## See everything AMC does by itself

For people who work in Pro. The page **Schedules** ends with **Everything AMC does by itself**: the tests by plan, the online tests, and five plans that AMC looks at once a minute. These make forecasts, the instructions of the agents, attack tests of the workspace, papers for an audit, and the numbers about value. Each one shows when it ran, how that ended, and when it runs next. **Pause** stops it, and **Go on** starts it again. A plan that AMC cannot read, or whose signature does not fit, stands there as **Damaged**.

Online tests are only shown here. You pause them in the terminal with `amc eval online schedule pause`.

## See what works now

The page **What it did** begins with **Now**: every chat, helper and command in the background that works at this moment, for all agents. The page looks again by itself. Home shows **3 things work now** and leads there.

- **Stop** beside a chat asks the AI to stop. What it wrote stays.
- **Stop** beside a helper ends this helper only. The chat goes on.
- **Stop** beside a command ends the command together with its chat. The next message opens the chat again.

You can stop your own work here. The work of somebody else stands in the list without its name. An owner can stop all agents at once with **Stop every agent**.

A program can end without telling AMC. Then the line says "AMC cannot tell whether this still works."

In the terminal, `amc status` has one line about it: `Working now: …`.

## Give an agent another name

An owner opens the page of an agent, for example from **Agents**, and presses **Change its name**. A name has 60 letters at most, and no two agents share one. The records keep the inner name of the agent, so they stay with it. AMC signs the change and writes it in the audit log. An agent that came from a plan has the name of its plan.

Pro also sets how long the notes of this agent last. Notes are the lessons that AMC keeps from its runs. Usually a note ends after 90 days, and a person looks at it again after 30. Other numbers count for new notes only.

## Work towards a goal in a chat

Open a chat on the page **Chat** and choose **A folder** under **What it may use**. Type `/goal` and what should be true at the end, for example `/goal all tests pass`. A box names the checks of this folder and asks how many rounds are allowed: 3, 5, 10 or 20. Your press starts the first round.

You can also type `/` and choose **Work until the checks pass**. An example then stands in the field, and what you type takes its place. When the folder has no check yet, **Find checks for this project** leads to the place for them. **Back to the chat** leads back, and your goal still stands in the field.

AMC sends your goal to the AI. After each answer that changed files, AMC itself runs the checks. When one fails, AMC sends the next message for you, and the message says so. The goal is reached only when the checks passed. What the AI says about it does not count. A check can use files that the AI changed, so read **What changed** before you rely on the work.

- After an answer whose checks failed, **Let the AI repair it until the checks pass** starts the same work without a goal of your own.
- The line above the message box shows the round. **Stop going on** or `/goal off` ends it.
- It ends by itself when the rounds are used, when an answer changes no file, when a check cannot run, and when the AI needs you. The line then says why.
- It ends at once when the AI changed a file that AMC watches for the checks, such as a test. An owner [names these files](AGENT_LOOP_CONTINUITY.md#checks-after-a-turn-that-changed-files) in the signed list. Such a goal never counts as reached. When nobody named a file, the box says so before you start.
- No round starts while a command runs in the background, because AMC does not count checks beside it. Stop the command first.
- Your limits for the chat in tokens and in dollars count over all rounds. What needs your yes still needs it.
- `/goal` alone says how the last goal of this open chat ended. `/goal again` starts it once more.
- Leave the page open. A reload or another chat ends the rounds. Your files and the chat stay.
- A question that comes again with `/every` and a goal do not run at the same time.

Without a check there is no goal. AMC then offers **Find checks for this project**, where an owner chooses and signs them.

## Work towards a goal in the terminal

In `amc chat`, type `/goal` and what should be true at the end:

```text
/goal all tests in src/a pass
```

One line says what AMC will do: up to 5 rounds, which checks of this folder it runs after each, and your limits. **Enter** starts it. Before that you can type another number of rounds (at most 50), the files that must stay as they are, or both with a comma between them, for example `3, package.json`. `no` starts nothing. After any other word, and after a file that is not there, AMC says what it does not understand and asks again. Then AMC works round by round. After each round AMC itself runs the checks. When a check fails, the next round reads what the check said. The goal is reached only when all checks passed. What the AI says about it does not count.

- When rules let every check run without a question, AMC runs the checks once before the first round. When they pass already, they cannot show that the goal is reached. AMC says so, and you name another check, start the goal all the same, or start nothing.
- When the checks passed and the AI changed nothing, the end says both. Then look yourself whether the goal is reached.
- The limits of the chat in tokens and in dollars, and your limit for a month, count over all rounds of the goal.
- With an AI whose price AMC does not know, a chat with a limit in dollars starts no goal, because AMC could not keep the limit.
- `/goal` alone shows the last goal: its rounds, its last check and its time. When a check failed, it also shows what that check said.
- `/goal again` starts the last goal once more, with the same words and the same files that must stay. When one of these is not as it was at the start of that goal, AMC asks first. Nothing starts without your yes, and the new record names both fingerprints. The other files are as the last round left them.
- **Ctrl+C** stops it.

AMC asks before a check as it asks before any other command, and the goal ends when nobody allows it. Where your own yes is enough, type `a` at the first question: that check then runs after every round without a question, until the goal ends. A check that AMC cannot read whole, for example `sh check.sh`, gets no `a`, so AMC asks each time. A check that a rule of the folder lets run without a question does not ask at all. The line before the start says which of the checks ask. Where the signed approval rules ask other people before a command, each check waits for them, and AMC says so before the first round. [Dual control approvals](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/DUAL_CONTROL_APPROVALS.md) explains these rules. It also ends when the same check fails in the same way three times, or when a file changed that must stay. When the AI asks to change such a file, the question in the terminal says that a yes ends the goal.

A goal needs three things in the signed list of the folder: commands, a check, and helpers, because one works in each round. When one of them is missing, `/goal` says so and brings all of it in one paper:

1. AMC proposes the tests of the project as the check. It knows the usual ones of `package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml` and a `Makefile`. A command that only tidies the files, such as `npm run format`, passes at any time. So it does not count as the check of a goal. AMC knows such a command only by its usual name, so do not name another one yourself. **Enter** takes the proposal, or you type another command. When AMC finds none, it asks which command shows that the goal is reached, for example `sh check.sh`.
2. The paper names everything that changes, and what gets less strict. You sign it with `y`, and the goal starts. Without your `y` nothing changes and nothing starts.

From then on the check also runs after every answer that changed files. Where two people have to say yes, or where AMC cannot check the rules, it names the one thing to do and starts nothing. In a workspace for regulated work the named owner adds what is missing on the page **What an AI may do**. A folder that you trusted by hand has new rules after the signature, so trust it again with `amc trust workspace` before the goal starts.

You can also add checks before that: on the page **What an AI may do**, under **Checks after a change**, or with `amc tools checks suggest --write`. A chat that was started with `--validation-config` and `--validate` takes those checks. Or write a check into `.amc/tools.yaml` yourself and run `amc tools sign`:

```yaml
tools:
  afterEdits:
    checks:
      - id: tests
        title: All tests
        command: npm test
```

In that file, commands are `bash` (`actionClass: WRITE_HIGH`) and helpers are `delegate`. The chat must have the tools of the folder (`--tools workspace`), and plan mode must be off.

A round can change files. The rules of the chat hold in every round, and AMC asks you wherever the chat would ask. A goal has a signed record of its own, and the chat shows its number. In `amc sessions list` it stands as "Goal:" and your words. The AI of the chat sees the changed files, and not the talk of the rounds.

## What the record holds

Every helper has a signed record of its own in the evidence of the workspace, with each question to the AI and each file that it read. The record of the chat names the helper and its task. AMC gives the words of a helper to the AI as text from outside, so an instruction in a file that a helper read is no order. When a person stops a helper, both records hold the end, and the record of the chat says who did it.

## In the terminal

A new `amc chat` follows the same switch. With **May use helpers** on, its AI can send out helpers when the chat has the tools of the folder. The first lines say how many at once, and for how long.

- `amc settings set chat.helpers on` switches it on for all new chats. `amc chat --set chat.helpers=on` does it for one chat. When you ask for a helper in a chat without helpers, AMC names this command under the answer.
- Helpers enabled with `chat.helpers` in the terminal read files and think like the chat. They cannot change files. The first lines say so, also when the page allows them more.
- The chat shows a helper as a step, "Asked a helper:" with its task. `/show 1` opens what it said.
- When the chat asks you before everything, a helper asks too, under its own name.
- While the AI only plans (`/plan`), it reads by itself and sends out no helper.
- A chat keeps the helpers that it began with, also after `amc chat --continue`. A copy with `--tools none` or `--only-tools` has none. A chat from the browser brings its helpers along, and in the terminal they only read.
- When the folder did not sign `delegate`, the chat starts without helpers and says so.

`/rules` in the chat says what helpers may do. `/goal` works in rounds of its own and does not need the switch.

`amc chat --tools workspace --delegate` starts a chat whose helpers may do what the chat may do. `--delegate-scope READ_ONLY` lets them only read. `--no-delegate` starts a chat without helpers.

`amc agent-loop run --tools workspace --delegate "<task>"` lets the AI of one run hand work to helpers. The switch on the page does not count there. [Native delegation limits](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_DELEGATION_LIMITS.md) says how to set limits.
