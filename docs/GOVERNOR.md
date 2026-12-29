# GOVERNOR

The Autonomy Governor is the policy-as-code layer that decides whether an agent can run an action in `SIMULATE` or `EXECUTE` mode right now.

## Core Rule

`EffectiveLevel(question) = min(CurrentFinalLevel(question), TargetEqualizerLevel(question))`

Even if an agent is capable of a higher level, owner target settings can tune autonomy down.

## Signed Policy

Action policy file:

- `.amc/action-policy.yaml`
- `.amc/action-policy.yaml.sig`

If signature verification fails, Governor denies `EXECUTE` and returns `SIMULATE` with `UNTRUSTED CONFIG` reasons. The same happens when the agent's run history is untrusted: a planted, tampered, unanchored or rolled-back run file, or a latest trusted run that failed ledger verification or violated the trust boundary; no rule lifts that. One run that did not verify is not held against the agent: a run whose only fault is that nobody has pinned the recorder's key yet counts as a missing run, because that is missing evidence. The first score run of every new workspace is such a run. It earns nothing and satisfies no threshold, and a person's approval still works beside it. A missing or low-integrity run is instead a rule condition: each class's rule carries `requireRunIntegrityAtLeast` (absent means 0.6, the HIGH TRUST line), the decision's `run-integrity` condition shows the threshold, an `UNTRUSTED RUN:` reason names the run and its integrity when it falls short, and a threshold below 0.6 adds `RUN INTEGRITY WAIVED:` to every decision made under it (see [Reaching EXECUTE](#reaching-execute)).

## Starting rules

A new workspace starts with signed rules under which a person's yes makes a call run. It does not matter how the workspace was made: `amc init`, `amc up`, `amc quickstart`, `amc setup`, the Mac or Windows app, a container, a host or `amc monitor start`. No extra command is needed. This is what holds for AMC's own agent:

| Kind of action | What happens |
| --- | --- |
| `READ_ONLY`: reading inside the workspace folder | It runs on its own. |
| `WRITE_LOW`: saving or changing a file inside the folder | It asks first. One person says yes, then it runs. |
| `WRITE_HIGH`: sending, deleting, running a command | It asks first. Two people say yes, then it runs. The person who started the agent while signed in does not count. |
| All other kinds | They never run on their own, and a yes does not run them. |

- The tool list offers `fs.read`, `fs.write`, `fs.edit`, `ls`, `glob` and `grep`, for the whole folder, and `skill.load`, which gives an AI only [skills that a person accepted, or that a trusted folder brings](NATIVE_SKILLS.md#the-ai-picks-a-skill-or-only-when-you-ask). It has no shell and no tool that uses the network. `grep` searches the text of files. It opens no file that `fs.read` may not read, and it says how many files it left out. When the signature of the tool list does not match, it searches nothing. No tool of the kind `WRITE_HIGH` is switched on; the rule waits for one that an owner adds.
- Files that usually hold secrets stay closed for reading and writing, also after a yes: `.env` files, private keys and certificates, `.ssh`, `.aws`, `.gnupg`, `.netrc`, `.npmrc`, `.pypirc`, `credentials.json`, `token.json` and folders named `secrets`. So does `.amc`. An owner closes more names on the page **What an AI may do**.
- The Runtime Firewall policy is signed in the mode `warn`. It writes down what it finds and blocks nothing.
- The daily limits in `.amc/budgets.yaml` count calls that run for real, such as 1,000 small changes a day for each agent in a new workspace. Reading counts only for an agent whose score lets it read as `EXECUTE`, up to 500 a day.
- AMC signs the approval rules (`.amc/approval-policy.yaml`) with the first question.
- ToolHub and the hooks of other programs do not use a yes this way. ToolHub only simulates such a call. Through hooks the other program gets a refusal.
- Through hooks another program may not search the content of files (`Grep` in Claude Code, `grep` in Pi, `search_file_content` in Gemini CLI). Such a search opens every file it finds, also those that stay closed, and AMC sees only the folder. That stays so with the lists that AMC writes: their `grep` is AMC's own search, and its row names the closed files. An owner allows the search of another program with a `grep` row that closes no path.

`amc init --coding` and `amc init --regulated` sign their own rules, as before. An existing workspace is never changed by an update: it keeps the rules it has until an owner [switches the working rules on](#switching-the-working-rules-on-and-back). If AMC cannot write the Runtime Firewall policy during the set-up, it makes the workspace all the same, says why on the terminal, and every tool stays off until `amc firewall enable` works. That happens when the workspace is the home folder itself.

## Switching the working rules on, and back

An earlier folder may have no tools, or it may only try out file changes. Run `amc rules show` to see what counts. Run `amc rules update` or type `/rules update` in a terminal chat to review the changes. An owner can sign with `y`. Enter means no. Use `amc rules update --back` to review the way back before signing. In a shared or regulated folder, the command shows the review. An owner signs it with **Review working rules** on the agent's **Rules** page, and sends the request below to go back.

Without a terminal, `amc rules update --json` shows the review and changes nothing. Read `words` before giving a script the matching `digest`. Run `amc rules update --yes <digest>` to sign exactly that review with the owner's keys. In an earlier folder, this also updates the records, and the earlier AMC cannot open them any more. To go back, include `--back` in both commands. If the review changes, start again. Where only the page can sign, the JSON has `"ok": false` and the code `NOT_POSSIBLE` beside the review.

An owner signed in to Studio can also use `POST /api/v1/policy/working-rules`.

1. Send `{"set":"working"}`. AMC writes nothing. It answers with everything that would change, in full sentences (`words`) and for each kind of action (`kinds`), and with a `digest`.
2. Send `{"set":"working","approve":"<digest>"}`. AMC signs exactly those changes. If anything changed in between, it refuses, and the owner looks again.

`{"set":{"kind":"NETWORK_EXTERNAL","forReal":true,"why":"…","reviewBy":"2027-01-15"}}` lets a yes run calls that reach the network, with a note, and `"forReal":false` closes them again. No other kind is accepted. In **House rules** the same choice stands under **What a yes can do**. A `previous` after it goes back to the rules just before that choice.

`{"set":"previous"}` goes back to the earlier rules in the same two steps. On the agent’s **Rules** page, an owner can choose **Review working rules**, read the changes for the whole workspace, then choose **Sign and switch on**. Use the two requests above to go back. The **House rules** page also lets an owner change daily limits and who must approve.

- Every value that is stricter stays, and so does a list of tools that somebody wrote. Only a default list that nobody changed gives way to the newest one.
- Where the approval rules do not ask two different people for `WRITE_HIGH`, that kind stays as it is.
- A workspace without a Runtime Firewall policy gets one in the mode `warn`. AMC cannot take it away again. After going back, the tools that only read therefore go on working, and the safer list of tools stays.
- An open question ends, because it is bound to the rules it was asked under. The agent has to ask again. A chat that is open follows the new rules. Where the list of tools changed, press **Go on under the new rules** in it.
- AMC keeps the earlier files in `.amc/rule-copies/`. It writes one signed row before it changes the first file (`WORKSPACE_RULES_SWITCH_STARTED`) and one at the end (`WORKSPACE_RULES_SWITCHED`), each with the owner and the digests. An owner can finish or take back a switch that stopped half-way.
- Once somebody signs other rules after the switch, AMC does not put the old ones back.

## What an AI may do here

Open **Settings → What an AI may do → Open**, or **See tools** in House rules. Six sentences say what agents may do in this
folder: read files, change files, run commands, open web pages, ask helpers and use tool programs. Everybody with an account
can read them. With **Pro** on, a table shows every tool, what happens to a call now, and its limits.

An owner switches a tool on or off there. AMC first shows what changes, what gets less strict, and how many questions and
chats end. Nothing is written until the owner confirms each less strict point and chooses **Sign this change**. Remarks in
`.amc/tools.yaml` stay. A tool that comes back has its last limits again. The page refuses to change a list that somebody
edited without signing it, and a list that a signed plan fixes. Two signed records name the owner and both lists.

With **Pro** on, owners and auditors find **Earlier rules** at the end of the page: the newest 50 changes with the time, the
owner and the words. An owner chooses **Put this one back** to sign an earlier list again, exactly as it was, with the same
questions as for any change. AMC does not offer that for a list whose copy in `.amc/rule-copies/` is gone or changed, or
that names a tool AMC does not have now. Tools of a connected program come back only through **Connections**.

The same list counts for Claude Code, Gemini CLI, pi and DeepSeek Harness when AMC's hooks control them in this folder.

## The rules in a terminal

`amc rules` prints the same rules, and `amc rules try git push` says whether that would run. Nothing starts. `amc rules --help`
names every command for the rules.

| Command | What it does |
| --- | --- |
| `amc rules never "git push"` | Never runs a command that begins with these words |
| `amc rules ask "npm publish"` | Always asks before a command that begins with these words |
| `amc rules allow "npm test"` | Runs exactly this command without a question in a chat, under the same conditions as on the page |
| `amc rules only "npm"` | Runs only commands that begin with these words. With `--exact`, only this command |
| `amc rules bring ~/.claude/settings.json` | Asks for each rule there that would make AMC stricter |
| `amc rules remove "git push"` | Takes every rule for this command away. When no rule holds it, the check after a change that runs it |

Each of them first says what changes and asks for every point that makes AMC less strict. The last question signs the change. Without a
yes nothing changes. While AMC runs for agents (`amc mode agent`), nobody changes a rule, here or on the page. It needs a person at a terminal: a shell that an AI started cannot sign. Under **Earlier rules** such a change
stands as made "in the terminal of this computer", because a terminal does not say which account is typing. So in a folder with more than one
account, for regulated work, with a signed plan or with the rules of an organisation, a terminal only makes rules stricter: an owner makes
them less strict on the page **What an AI may do**. `--json` prints the answer as JSON. Put a command with options of its own in quotes.

In the terminal chat, `/rules` shows the rules and `/rules try git push` tries them. You can also change them there: `/rules never git push`,
and `ask`, `allow`, `only` and `remove` in the same way. AMC says what changes, asks for every point that makes it less strict, and signs
after your last yes. `/rules reach npm` lets commands reach a web site or a ready group, and `/rules value DATABASE_URL` lets them have
[a value that your tests need](SANDBOX.md#a-value-that-your-tests-need). `/rules remove` takes these away too. The chat follows the new
rules from your next question on. While the AI works, `/rules` waits until the answer is there. `/permissions` does the same as `/rules`.

## Would this run?

On top of **What an AI may do** anybody with an account writes a command, a file or a web address and chooses **Look**. AMC
answers "Yes", "It asks first" or "Never", and says which rule decided. For a file it answers for reading and for changing. It starts
nothing, keeps nothing, and asks the same rules in the same order as a real call: the list of tools, the organisation, the
rules of the agent, a stop, the limit of the day and the number of people who have to say yes. "Never" also stands for a call
that AMC only simulates after a yes.

An owner who adds a rule reads the same answer before signing: "git pull: asks today, and never runs after this change."
**Pro** adds the choice of an agent, and the roles of which somebody can say yes.

In a terminal: `amc enforce check default bash "git push"`, or `amc enforce check default fs.read docs/a.md`. `--json` gives
`allow`, `ask` or `deny` with the reason.

## Compare a change with last week

Before you sign a change on the page What an AI may do, press "Compare with last week". AMC looks at what agents did in chats of AMC in the last seven days, and says how many of these steps would have had another answer:

> Agents took 41 steps with a tool in chats of AMC in the last 7 days. 2 of them would have been refused.

AMC runs none of the steps again. With Pro on, the page also shows the steps themselves, up to 50. It shows only steps from your own chats on this page. Steps from chats of other people, and from a chat in the terminal, count in the numbers, and AMC does not show their words. A key in a command is cut out.

- It compares two lists of rules, not two weeks. A stop, or a limit for a day that was used up, changes nothing here.
- AMC looks at the newest 2,000 steps, for five seconds at most. When it did not see all of them, it says so.
- A chat whose words were deleted is not counted, and neither is one whose records do not check out. AMC says how many there are.
- When you sign after comparing, the signed record of the change holds the numbers.
- The button is missing where the lists of rules are the same before and after: how many people have to say yes, and whether commands keep to the closed files.

## Let agents run commands

Choose **Let agents run commands** on the same page. The form says what a command can reach: it changes files in this
folder, it reaches no web site that you do not open, and it opens no secret file such as `.env`. AMC writes the fence into
the signed list, without the internet. A computer without a fence, and an organisation that closed commands, get a refusal with the
reason. A list that has `bash` without `nativeSandbox` gets **Let commands change files here** instead.

A command is a `WRITE_HIGH` action, so two people have to say yes. An owner who works alone can tick **My own yes is
enough to run a command**. AMC then writes the name of the tool into the signed approval rule and leaves its number:

```yaml
approvalPolicy:
  actionClasses:
    WRITE_HIGH:
      requiredApprovals: 2
      requireDistinctUsers: true
      ownYesFor: [bash]
```

One yes is then enough for a command that AMC's own chat asks about, inside the fence, also from the person who asked. The
question waits 15 minutes. The record says "The same person asked and said yes." Deleting and moving files, tool programs,
agent builds, ToolHub and hooks still need two people, and so does an AMC of an earlier version, which does not know the
name. A signed plan or an organisation that asks for two people wins. After a command whose end AMC cannot state, the same
one yes is enough for `amc action resolve`, while the rule counts here.

On the page, AMC asks for the password of the owner before it signs that one yes is enough. "Two people again" needs none. In
the terminal chat, `f` shows the same paper when an AI asks for commands that are off. `y` signs it, and `l` signs it together
with looking around. It works for a person who works alone, also before anybody has an account. In a workspace from `amc init --regulated`, the named owner signs it on the page.
The rule counts on the page and in the terminal. It ends when commands are switched off and come back, and the owner signs it
again. It does not count for work that goes on after the owner leaves the chat.

With **Let it look around without asking** in the same form, `ls src`, `cat README.md` and other commands that only look run
without a question from the start ("Commands that run without a question" below). One signature covers both. When commands
come on for the first time in your own folder, the tick is set, and you can take it away. The tick
counts where one yes is enough: tick your own yes too, unless the form says that one yes is enough here.

The form has one more tick, **My own yes is enough to open web pages**, and the row "Open web pages" has the same button. It
writes `web_fetch` and `web_search` into the rule for `NETWORK_EXTERNAL`. A tool of a connected server keeps the number of its
kind. The question about a page always shows the whole address, because an address can carry words out of the folder.

When a second person who may say yes joins, House rules and Home ask an owner: "Should it be two again?" The question stays
until somebody chooses **Two again** or **Keep it**, and the answer is a signed record. A new number for this kind in House
rules ends the rule too.

## Files that stay closed

Open **Secret files** in the row "Read files". The page says which usual names of files with keys and passwords are closed,
for example `.env` and `*.key`. A folder with an older list may lack some of them; **Close them** adds those. An owner closes
more with **Close more files**: a name such as `customers.csv`, a folder such as `keys/`, or a star as in `*.sqlite`. The name
counts in every folder of the workspace, in capital and small letters, through links, for files that are made later, and for
Claude Code and the other programs under AMC's hooks. **Open again** takes a name of an owner away, and AMC asks the owner to
confirm that. AMC's own names have no such button. Open chats go on when a name is added, and keep to it from their next step on.

In `.amc/tools.yaml` each file tool holds the names in `deny.paths`, as `**/customers.csv`. When somebody wrote different
names for different tools, the page says so and offers **Make them the same**. A file tool that is switched on later closes
what the others close.

A command does not use the file tools, so these names do not hold for it by themselves. The page offers
**Close them for commands too**, and commands that are switched on there begin that way, as in a new folder made with
`amc init --coding` or `amc init --regulated`.
AMC writes the names into `nativeSandbox.hiddenNames`, which needs `version: 4` of the list. Programs that read `.env` when
they start, for example tests, then fail. What Git has kept can still be read, for example an older `.env`, and so can a file
that only a pattern by hand closes. Where commands run in a container, AMC cannot close names for them, and the page says so.

## Never this command, and only these commands

Open **Which commands** in the row about commands. An owner writes a command, for example `git push`, leaves **Never runs**, chooses **Add**, reads
the change and signs it. From then on no command that begins with these words runs, and nobody is asked. The rule also
catches `sudo git push`, `/usr/bin/git push`, `git -C . push`, `cd x && git push` and `bash -c "git push"`. It does not see
what a script does inside: such a command still asks first. The refused step in a chat names the rule.

With **Pro** on, an owner can also name the only commands that may run: "Only what begins with this may run" and "Only
exactly this may run". The first entry of these two lists makes AMC stricter. When the last one goes, every command may run
again, except those under Never, and AMC asks the owner to confirm that. A command that stands under Never and in one of the
two lists does not run. A program that would then wait for orders or run code, such as `npm` or `python3`
alone and `python3 -c "..."`, runs only with a rule for exactly this command. These rules do not hold in an open terminal.

In `.amc/tools.yaml` these are `deny.argvRegexDenylist`, `allow.commands` and `allow.exactCommands` of the tool `bash`. A
pattern that somebody wrote by hand stays as it is, and the page shows it with Pro. AMC refuses text that looks like a key.

## Rules out of AGENTS.md and CLAUDE.md

Under **Which commands**, an owner finds "Find rules in AGENTS.md and CLAUDE.md". AMC shows each sentence that names a command beside
the rule it gives: "Never run `npm publish`" gives **Never runs**, and "Ask before running `docker push`" gives **Always asks**. The
other sentences stand below, each with the reason why it gives no rule. A sentence only ever makes AMC stricter. None is ticked, and
nothing counts before the owner signs.

The signed row names the file, the line and the fingerprint of the file, not the sentence. When the file changed in the meantime, AMC
signs nothing and shows the sentences again. AMC reads them only in a folder that this computer trusts (`amc trust workspace`), and 12
at a time. It reads a command only from code marks, directly after "never run", "do not run" or "ask before running".

## Rules from Claude Code, Codex or another folder

An owner finds "Bring rules from Claude Code or Codex" below the rows of the page. The owner chooses the file, and AMC looks at no
other place. In a terminal, `amc rules bring <file or folder>` does the same, also for another folder with AMC.

| There | Here |
| --- | --- |
| Claude Code, deny `Bash(git push:*)` or `Bash(git push *)` | Never runs |
| Claude Code, ask with the same words | Always asks |
| Claude Code, deny `Read(./customers.csv)` | A closed name |
| Codex, `prefix_rule(pattern = ["git", "push"], decision = "forbidden")` | Never runs |
| Codex, the same with `decision = "prompt"` | Always asks |
| Another folder with AMC: Never, Always asks, closed names | The same |

AMC takes only what makes it stricter. It counts the rules that let commands run without a question there and brings none of them. A
rule that means something else here stays out, with the reason beside it: a rule for exactly one command, a star in the middle, a line
of code. AMC runs nothing in the file. It reads files up to 256 KB, and from another folder with AMC only a signed list. The signed row
names the file, its fingerprint and the number of rules.

## Which web sites agents may open

Open **Which sites** in the row "Open web pages". An owner writes the name of a site, for example `docs.python.org`, chooses
**Add**, reads the change and signs it. The name counts exactly, over `https` and on the usual port: `docs.python.org` opens
neither `python.org` nor `beta.docs.python.org`. With no name on the list nothing opens, so there is no list of forbidden
sites. AMC refuses names and numbers inside your own network. A public name that leads there is refused at the call. An
address can carry words out of this folder, and AMC says so before the owner signs.

In a folder with the usual rules AMC only simulates such a call, also after a yes. The page says so before the owner signs.
With **Pro** on, an owner also names a service to search with. It stands under `web_search` in `.amc/tools.yaml`, and the
sites to open stand under `web_fetch`. What `http.fetch` lists is for programs that work through ToolHub. There a name also
opens every site below it, and the page shows these names apart.

## Commands that run without a question, and commands that always ask

In the same place an owner chooses what happens before a command. **Never runs** wins, then **Always asks**, then **Runs
without a question**. Every other command asks, as before.

- **Always asks** holds for every command that begins with these words. A yes for a whole chat does not cover such a
  command.
- **Runs without a question** holds for one whole command. `npm test` covers `npm test`, and not `npm test -- --watch` or
  `npm test && rm x`. AMC says before the signature what this means: an agent can change what `npm test` does.
- **Let agents look around** covers all commands that only look, in one step: `cat`, `cmp`, `cut`, `diff`, `du`, `file`,
  `grep`, `head`, `ls`, `pwd`, `stat`, `tail`, `wc` and `which`, and of Git the lines `git status`, `git status --short`
  and `git branch`. So `ls src`, `cat README.md` and `grep -n price src/cart.ts | head` run without a question. They also
  show the AI what stands in files that are not closed.
- Of three more programs it covers only lines of one kind. `sed -n 3,20p file` shows lines of a file. `find src -name x`
  shows names, with `-name`, `-iname`, `-path`, `-ipath`, `-type`, `-maxdepth` and `-mindepth`. `git log -5`, with a number
  and words such as `--oneline`, `--graph` or `--stat`, shows commits. `git diff --stat`, `git diff --name-only`, both also
  with `--cached`, and `git show --stat` show which files changed. With any other word AMC asks, so also before `git diff`
  alone, which shows what stands in the files.

AMC lets a command look only when it can read the whole line and place each word in it. It asks when a file is closed or
lies outside the folder, also behind a link, and when it does not know an option. It also asks before `grep -r` in a folder
that holds Git's own folder, however deep, because an address in there can carry a password. A program in this folder can
have a name such as `cat`, for example in `node_modules/.bin`. Where a command would start that one, AMC asks. It
also asks before `git status` and `git diff --stat` when the settings of the Git folder name a filter, because a filter is a
program, and when another Git folder lies in this one, because that one has settings of its own. While **Read files** is
off, AMC asks before all of them but `ls`, `ls -la`, `pwd` and the lines of Git. An answer that only looked is no change
for AMC, so your checks do not run after it.

AMC asks in any case when a command deletes or sends, names a place outside the folder, starts another command, runs in
another folder, or cannot be read whole, for example because of `>` or `$`. It refuses such an entry with
the reason, and `node` or `npm` alone, because that would be a yes to everything.

These rules count only in a chat of AMC: on the page of a folder, in the terminal and in an editor. A chat that asks before
everything still asks. So do hooks of other programs, schedules, helpers and tool programs. A command runs without a question
only while all of this is true, and the page says what is missing:

- It runs inside the fence of this computer.
- The secret files are closed for commands ("Files that stay closed").
- One yes is enough for a command. Where two people have to say yes, a rule cannot take the question away.
- Neither the organisation nor the house rules want a person for each command.

Limits, freezes and stricter rules for one agent count as before. The step in the chat says "Ran without a question. Rule:
npm test.", and the signed record holds the rule and the fingerprint of the list. AMC reads the signed list again just before
the command starts, so a change in between stops it.

In `.amc/tools.yaml` these are `questions.skip`, `questions.looking: true` and `questions.always` of the tool `bash`, with
`version: 4`. A list that names single lines such as `ls -la` under `questions.skip` holds for exactly these lines.

## Stricter rules for one agent

The rules of the workspace hold for every agent. An owner who is signed in to Studio can make them stricter for one agent, never looser:

| Field | What it does |
| --- | --- |
| `actions` | For each kind of action `ASK_FIRST` or `NEVER`. With `ASK_FIRST` a person says yes before every call of this kind, also where the workspace lets it run on its own. With `NEVER` it does not run, and nobody is asked. A kind that is missing follows the workspace. |
| `dailyLimits` | How many calls of a kind may run a day, for every kind but `READ_ONLY`. It can be at most the number of the workspace. When the number is used up, no further call runs that day and nobody is asked. |
| `folder` | One folder inside the workspace. The agent may use files in this folder only. |

`GET /api/v1/policy/agent-rules?agentId=<id>` shows them. For each kind of action it says what holds for every agent (`house`) and what holds for this one (`agent`). `POST /api/v1/policy/agent-rules` signs new ones:

```json
{ "agentId": "letter-writer", "actions": { "WRITE_HIGH": "NEVER" }, "dailyLimits": { "WRITE_LOW": 10 }, "folder": "letters", "expected": null }
```

`expected` is the `digest` from the answer the owner saw, or `null` when there was none. If somebody else saved in between, AMC refuses, and the owner looks again. Empty rules take everything out. Open the agent’s **Rules** page, expand **Rules for this agent**, then choose **Review changes** and **Save the rules**.

AMC keeps the rules in `.amc/agent-rules/<agent>.yaml` with a signature and writes one signed row for each save (`AGENT_RULES_SAVED`). When the file was changed, removed, replaced by an older one or never signed, nothing runs for this agent, and AMC sends no question to an AI company for it, until an owner saves its rules again. `amc doctor` names the agent and the file. The answer then shows the rules that an owner saved last.

Without the store of the signed records (`.amc/evidence.sqlite`) AMC cannot tell whether an owner ever saved rules, so nothing runs for any agent. The same holds when the end of the store was cut off, or when an older or a new store stands in its place. AMC writes down outside the workspace where the store ended last, and compares the two at every call.

`amc verify all` shows what is wrong (`ledger-hash-chain`). If you put an older copy back yourself, or `amc verify --repair --apply` moved the store away, run `amc session accept-head --reason "<why>"` in a terminal. This command requires the vault passphrase or an owner sign-in. It accepts the end of the store. AMC also keeps a separate fingerprint for each agent’s last save on this computer. If a backup contains older rules, nothing runs for that agent until an owner reviews and saves its rules again. Check the contents carefully, since a backup can show an earlier list. Another computer or a new AMC home may have no local record to compare. The signed file and its signed row must still agree.

The rules hold for AMC's own agent, for ToolHub, for programs that connect through hooks and at the gateway. What to know before you rely on them:

- **They belong to a name.** Capital letters and spaces make no difference. A program that works under another agent's name follows the rules of that name.
- **A command can do more than its kind says.** It can read and change files and use the network. Whoever forbids one of these says `NEVER` to `WRITE_HIGH` too, or sets a folder, because then no command runs.
- **A folder leaves only some tools.** `fs.read`, `fs.write`, `fs.edit`, `apply_patch`, `ls`, `glob` and `grep` work inside it and have to name a path. Tools that open no file go on, such as `ask_user`, `todo`, `plan`, `web_search` and `web_fetch`. Commands, Git, memory, skills, helpers and tools of other servers do not run, because AMC cannot hold them to the folder. The file tools of Gemini CLI do not run either, because AMC cannot tell for sure which file it opens.
- **Another program opens the file itself, after AMC's answer.** AMC checks where the path leads at the moment it answers. It cannot see a link that somebody changes after that.
- **Any rule stops programs that AMC cannot see into.** `run_code`, `acp_delegate` and helpers that are other programs do not start for this agent.
- **Not every program can wait for a person.** Where Claude Code and Gemini CLI ask, other programs with hooks get a refusal.
- **The gateway's proxy cannot ask and cannot count.** It lets nothing of this agent through when there is a rule about `NETWORK_EXTERNAL`. Questions to an AI company go on.
- **Calls through hooks count only for a kind with a number here.** AMC writes a signed row for each one it lets through (`AGENT_ACTION_COUNTED`).
- `amc governor check` and `amc governor report` know the kinds and the numbers, not the folder.
- An earlier version of AMC does not know these rules. It uses only those of the workspace.

## What a yes does here

`GET /api/v1/governor/outcomes?agentId=<id>` answers for one agent and each kind of action. It reads and changes nothing. Each row has:

| Field | Meaning |
| --- | --- |
| `outcome` | What happens to a call before anybody was asked: `runs`, `asks a person`, `dry run`, `blocked` or `no signed policy`. |
| `afterYes` | What a complete yes leads to, with everything else that can hold the call back: `runs`, `simulated`, `refused` or `unknown`. |
| `peopleNeeded`, `peopleHere` | How many people the signed approval rules ask, and how many active accounts here may answer. `null` when AMC cannot say. One person at the terminal can answer without an account where the rules ask one person. |
| `tools` | The tools of this kind in the signed tool list, without those that an organisation's own rules on this computer or the rules of the agent refuse. |
| `sentence` | The same in plain words, with the reason, for example: "AMC only simulates it, also after a yes, because the rules of this workspace do not let a yes run it. An owner can switch that on." |

`canSwitchOn` is true when an owner can [switch the working rules on](#switching-the-working-rules-on-and-back). The answer is for AMC's own agent. ToolHub and hooks refuse or simulate more, as the starting rules above say.

## Action Classes

- `READ_ONLY`
- `WRITE_LOW`
- `WRITE_HIGH`
- `DEPLOY`
- `SECURITY`
- `FINANCIAL`
- `NETWORK_EXTERNAL`
- `DATA_EXPORT`
- `IDENTITY`

Each class can require:

- minimum effective question levels
- minimum trust tier (`OBSERVED` / `OBSERVED_HARDENED`)
- minimum integrity of the agent's latest sealed, ledger-anchored run (`requireRunIntegrityAtLeast`, 0..1, default 0.6; below 0.6 is an owner waiver that every decision, `amc doctor`, `amc policy controls` and profile activation name)
- assurance pack thresholds
- sandbox evidence for execute
- owner execution ticket

A rule can also carry four optional notes, so that later someone can tell why it is there and when to look at it again:

- `why`: the reason it exists, 1 to 500 characters.
- `source`: where it came from, such as a line in a file (`AGENTS.md:14`), an incident or a ticket, 1 to 200 characters.
- `removeWhen`: the condition under which it can be removed, 1 to 200 characters.
- `reviewBy`: the day by which a person should look at it again, as `YYYY-MM-DD`. A date that is not a real calendar day is refused.

The notes change no allow or deny decision. AMC keeps them when it reads and rewrites the policy, with two exceptions. Activating an operating profile (`amc domain apply --activate-profile`) replaces the Action Policy and `tools.yaml` with the profile's own, so every note goes; the activation plan lists each control whose notes go. Applying a scope template replaces the rules of the classes it selects, and their notes go with them. A note can also change what AMC does in two places. The coding-setup move treats a policy that carries a note as changed by a person and refuses to replace it. A scope template's preview counts a difference in notes alone as a change. Adding or editing a note changes the file's bytes, so sign it again with `amc fix-signatures`. `amc doctor` warns when a `reviewBy` date has passed and counts the rules that record no `why`.

## Commands

```bash
amc policy action init
amc policy action verify

amc governor check --agent <id> --action <ActionClass> --risk <low|med|high|critical> --mode <simulate|execute>
amc governor explain --agent <id> --action <ActionClass>
amc governor report --agent <id> --window 14d --out .amc/agents/<id>/reports/governor.md
```

## SIMULATE vs EXECUTE

- `SIMULATE` is allowed whenever policy allows planning and safety analysis.
- `EXECUTE` is allowed only if every policy precondition is satisfied.
- If execute is requested but requirements fail, Governor downgrades to `SIMULATE` and returns deterministic reasons + required evidence.

## Reaching EXECUTE

`amc governor check --action <class> --mode execute` returns `EXECUTE` only when both of these hold:

1. **A trusted run at the rule's threshold.** The agent's latest diagnostic run is sealed, anchored in the ledger, verifies, and reaches the rule's `requireRunIntegrityAtLeast` (0.6, the HIGH TRUST line, unless the owner signed another value; at or below 0.6 a HIGH TRUST label also meets it). A sealed, anchored run is required at every threshold, and a run with contradictions, unsupported claims, inflation attempts or invalid receipts (or one that does not record those counts) never satisfies a threshold below 0.6. The integrity index is the share of the question set's active questions that have accepted evidence, less penalties (see [SCORING_METHODOLOGY.md](SCORING_METHODOLOGY.md)).
2. **The class's rule.** The rule's minimum effective question levels, trust tier, assurance packs, sandbox and execution ticket are all met.

A required assurance pack uses the newest measured result for that agent in the evaluation window. Invalid, unverified or ambiguous reports withhold assurance for the action. A previous pass cannot rescue a later failure.

As of 2026-10-30, no command sequence gets a fresh workspace there on observed evidence:

- `amc evidence collect --first-run` seals an observed session, but its rows carry no question tag, so they evidence no question.
- The registered observed emitters (`src/diagnostic/evidenceEmitters.ts`) bind governed tool-call and delegation rows to only 10 of the 244 legacy questions. A run over observed evidence alone therefore stays near integrity 0.04.
- The default policy's `READ_ONLY` rule also needs AMC-1.7 and AMC-3.3.1 at level 2, which no evidence map evaluates yet. It also needs the `injection` assurance pack, which needs a configured model.

Importing evaluation results can raise the integrity index and even the trust label: an export that names question ids tags any of the 244 questions (`src/eval/evalImporters.ts`), but those rows are self-reported, count at level 1 only, and lower the observed share the `OBSERVED` tier requires. AMC does not document that as a path to EXECUTE: it is the agent's claim, not observed behaviour.

An owner has three choices: let a person approve each call (`executeOnApproval`, below), which is how a new workspace starts for `WRITE_LOW` and `WRITE_HIGH`; keep a policy without it and accept `SIMULATE`, which is how workspaces of earlier versions started (an owner can [switch them over](#switching-the-working-rules-on-and-back)); or sign a waiver for the classes to grant.

**`executeOnApproval`.** A rule with `executeOnApproval: true` runs a call in its class as `EXECUTE` only when a person approved that exact call, whether or not the run-integrity, maturity, trust-tier, assurance and sandbox-attestation evidence is met: earned evidence never skips the approval. The approval is a signed per-call approval from the approvals engine (quorum, roles and expiry from `.amc/approval-policy.yaml`), bound to the call's authorization record, rechecked against the call and consumed before its body runs. Without it the call stays `SIMULATE`, and the decision's `person-approval` condition and `requiredApprovals` say how to be asked. It never lifts an untrusted config, a refused, tampered or unanchored run, findings against the agent, a freeze, a budget, an execution ticket, a work order or `allowExecute: false`, and every decision made on it says `EXECUTE ON A PERSON'S APPROVAL`. Only the native agent's pipeline supplies the approval today, so under such a rule ToolHub and hook control keep the class at `SIMULATE`. `amc init --coding` signs it for `WRITE_LOW` (file edits) and `WRITE_HIGH` (the OS-sandboxed shell, whose execution ticket the per-call approval replaces), with an approval policy one OWNER or APPROVER can meet, so a person working alone approves their own edits. The waiver needs a sealed, anchored run that is `VALID`, and a run is `VALID` only inside a declared trust boundary. This is the minimal sequence, checked on a fresh `amc init --minimal` workspace with the vault unlocked:

1. Set `security.trustBoundaryMode: isolated` in `.amc/amc.config.yaml`, but only when the monitor and auditor keys really are isolated from the evaluated agent. `amc init` and `amc up` write `isolated` for the local vault-backed workspace they create, so skip this step unless the workspace says `shared`. For a new workspace only `amc init --trust-boundary shared` writes `shared` (`amc init --coding` and every `amc config profile` write `isolated`). A workspace that an earlier version made with `amc setup`, `amc quickstart` or `amc monitor start` can say it too. Under `shared` every score run is `INVALID` (the governor then reports "violated the trust boundary").
2. Re-sign that file: `amc verify --sign-config`. An edited, unsigned `amc.config.yaml` also violates the boundary ("amc.config.yaml signature is not valid (config digest mismatch)"); `amc fix-signatures` and `amc doctor` name it.
3. Pin the monitor key once with `amc trust pin-monitor`, from your own terminal. Until then every score run reads `INVALID` for that reason and satisfies no waiver. Then run `amc run --score-only` (or `amc --no-menu`) once. Its first line must read `artifact: VALID`. The run must include accepted evidence. An empty run meets no trust tier, even when an owner sets the integrity threshold to zero.
4. Edit `.amc/action-policy.yaml` for the classes to grant: `requireRunIntegrityAtLeast: 0` (any higher value needs a run that reaches it), `requireTrustTierAtLeast: SELF_REPORTED` while the run has no observed rows, empty `minEffectiveQuestionLevels` and `requireAssurancePacks`, and `riskTierDefaults.<tier>.requireSandboxForExecute: false` for the tiers used (native tool calls are checked at tier `med`).
5. Re-sign it: `amc fix-signatures`. It refuses an edit that does not parse, and it appends a sealed `CONFIG_RESIGNED` audit row that records the activation.
6. Check: `amc governor check --agent <id> --action WRITE_LOW --risk med --mode execute` now returns `"effectiveMode": "EXECUTE"`, and a native `fs.write` writes its file. Workspace tools also need the Runtime Firewall policy. A new workspace has one; in an older one, run `amc firewall enable`. Every decision then says `RUN INTEGRITY WAIVED: …`, `amc doctor` warns, `amc policy controls` shows the waiver and profile activation reports it as a widening. A planted, tampered, unanchored, rolled-back or verification-failed run, or a run with findings against the agent, still yields `SIMULATE` at threshold 0. Under a waiver an UNRELIABLE-labelled run can authorise EXECUTE; certificates, passports, READY and the trust label still require HIGH TRUST. A waiver has no expiry. To end it, take it out of `.amc/action-policy.yaml` and run `amc fix-signatures`. `amc policy action init` leaves a policy that you changed as it is.

Removing `.amc/action-policy.yaml` and its `.sig` is not a grant. `amc init` always signs an Action Policy, so a workspace whose pair is missing reads as removed after signing: every governed native call is denied, as on ToolHub and the hook plane, and `amc doctor` fails with "action policy removed after signing: restore it from backup or run amc policy action init". Signed approvals also fail, because they bind the signed policy's hash. Only a workspace created without a policy carries `.amc/action-policy.absent.sig`, a declaration signed with the config-signature key, and reads "not configured"; a deleted, edited or copied declaration reads as removed, and every policy signing deletes it.

The governor counts only `SANDBOX_EXECUTION_ENABLED` rows that name their confinement backend and receipt digest, and reads assurance packs from sealed reports only: an unverified report in the run's window counts as missing evidence.

## Sensitive actions

In the native approval flow a sensitive read needs at least one eligible person, even if the ordinary read rule allows zero reviewers. An automatic answer cannot supply that approval. The hook bridge and ToolHub cannot supply the native signed decision and refuse sensitive actions, including reads. Review the class on every connected client before enabling it.

Mark a class with `sensitive: true` in the signed Action Policy to require a person's signed decision for the exact call. This adds a requirement to the existing class. In the default approval policy, the eligible reviewers are APPROVER and OWNER. The signed class rule sets the required roles and quorum. A valid decision is rechecked and consumed at execution. Evidence, budgets, freezes and execution tickets still apply. A sensitive rule cannot also use `executeOnApproval` because that option can waive missing evidence.

| Native approval mode | Ordinary call | Sensitive call |
| --- | --- | --- |
| `plan` | Simulates edits and allows reads | No automatic call, including a simulated read |
| `untrusted` | Asks for each tool except the question tool | Requires a signed decision |
| `default` | Asks outside READ_ONLY | Unasked calls are denied |
| `accept-edits` | Also skips the question for WRITE_LOW | Unasked calls are denied |
| `refuse` | Refuses what `default` asks about, and asks nobody | Refused, because nobody can sign |

These modes narrow the native tool pipeline. Use a mode that asks about the class you want a person to review. A workflow that cannot supply an exact approval stays blocked. The separate module `src/runtime/autonomyBoundary.ts` is library-only. The native enforcement path runs through `src/tools/toolPipeline.ts`, its signed Action Policy guard and the governor.

## Decision Inputs

Governor evaluates:

- latest valid diagnostic run
- signed target profile
- trust summary (including sandbox/correlation state)
- assurance summaries in the selected window
- optional signed work order context
- optional execution ticket presence

## Break-glass

Break-glass is the one way to act outside a control in an emergency. It is a signed `amc.break-glass/v1` record under `.amc/governor/break-glass/`, never an unsigned file. A record names the agents, tools, action classes and control ids it covers, a window of at most 24 hours, the incident it opened, and the previous record's digest.

```bash
amc approvals login ...   # the requester's tracked session; its token file names who asks
amc governor-override --agent <id> --reason "<why, 10+ chars>" --ttl 2h --session-token-file <file> \
  --tools payments.refund --action-classes FINANCIAL --controls L1-PAY-01
# Another signed-in user with a role the signed approval policy allows for SECURITY records a bound decision:
amc approvals approve --agent <id> --mode execute --reason "<why>" --username <name> --roles OWNER \
  --session-token-file <their file> --expect-request-digest <digest> <approvalRequestId>
amc governor-override --agent <id> --activate <breakGlassId> --approval <approvalRequestId>
```

`amc emergency-override` takes the same flags (`--ttl` in milliseconds) and writes the same record. The request opens a `GOVERNANCE_VIOLATION` incident and raises an approval whose intent is the record's digest. The requester is the authenticated user of an `amc approvals login` session (`--session-token-file`), never a name or OS account; without a valid session the request is refused. That user is recorded as the approval request's initiator, so the engine refuses their decision under any display name. Activation needs one decision bound to that request (`--expect-request-digest`) from an allowed role. Without a signing key, or with `AMC_NO_SIGN=1`, activation is refused; nothing is recorded unsigned. Legacy files in `.amc/governor/overrides/` and `.amc/governor/emergency-overrides/` whose signature is missing or does not verify are reported as `INVALID_SIGNATURE` and never honoured, and no enforcement path reads either legacy store.

At the tool pipeline, a live, verified break-glass record that covers the call is named in the authorization record (`authority.breakGlassId`). The compiled-policy guard then abstains for the record's controls only. The recheck re-reads it before every call.

### Precedence

Break-glass and scoped exceptions never relax:

- the monotonic safety guards (prompt injection, runtime firewall, egress allowlist, budgets);
- an active freeze (`action_class_frozen`) or kill switch;
- legal holds and residency blocks;
- a pending legal review of the control itself: the Review dimension stays `pending`.

### Post-hoc review

Every call that runs under a break-glass record appends a `BREAK_GLASS_ACTION` ledger row; the signed record is never edited. The review covers the packet: the record's digest plus every action digest. Until a review record (`amc.review-record/v1`, see [APPROVALS.md](APPROVALS.md)) exists for the packet as it is now, the next break-glass in the workspace is refused `previous_break_glass_unreviewed`. AMC never resolves the incident itself; the incident workflow does not yet check for the review before it is resolved. A review that is overdue (48 hours after the window ends) shows as `POSTMORTEM_OVERDUE` in `amc governor-override-alerts`. Break-glass is a recorded, reviewed deviation, never compliance.

## Security Notes

- An unsigned or invalid action policy blocks execute. In a diagnostic run it lowers the integrity index and holds every question at level 3 or lower.
- Governor decisions are audited and written as observed evidence.
- Agents cannot raise execute rights by self-claiming maturity.
