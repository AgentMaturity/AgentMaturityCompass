# Approvals

AMC approvals are signed, quorum-aware human authorization for high-impact actions. The canonical approval inbox is projected from one per-agent chain:

- `.amc/agents/<agentId>/approvals/requests/<requestId>.json`
- `.amc/agents/<agentId>/approvals/decisions/<decisionId>.json`
- `.amc/agents/<agentId>/approvals/consumed/<requestId>.json`
- a detached auditor signature beside every artifact

The CLI, Dashboard, diagnostics, and Studio all read this chain. There is no separate notification authority or second approval store.

## Review a request in AMC

Open **Approvals** and choose **For you**. Open a request and read the exact action, the agent and who asked. For a tool call, choose **Yes, approve** or **No**. You can add a reason. Choose **Record decision**. If the action needs a signature, use **Sign to decide** and check the statement before signing. In **Pro**, **Dry run only** cannot authorize a real action. Check **Decided** for your answer. Other reviewers may still need to act.

In a terminal, start with `amc approvals list --agent <agentId> --status pending`. Follow the [CLI steps](#cli) to inspect the request and sign in as the reviewer.

### What a question tells you

A question about a command says first what the command does, in plain words, for example "Runs the tests of this project." The words are AMC's own. AMC makes them from the signed call each time. They stand in Chat, in Approvals and in the terminal chat.

- For `npm test` and `npm run build`, the line of `package.json` follows, as text. When the command changes the folder first, AMC says that it did not look the line up.
- A line that begins with "Careful:" names a word that deletes, overwrites, sends or skips a check, such as `-r`, `--force`, `--hard` or `--no-verify`.
- The last line says what the command can reach: the internet, or only the sites that an owner allowed, and which files it can change. It comes from the signed rules that AMC reads when the command starts.
- "The AI wrote:" marks what the AI says about its own command. AMC does not check it.

AMC never says that a command is safe. When it has no words for a program, or cannot read the whole command, it says so. For a web page, the question shows the whole address, because an address can carry words out of the folder.

### Say no, and what the AI should do instead

In **Chat**, **No, because …** stands beside **Yes, once** and **No**. Write one sentence, for example "Use pnpm here, not npm", and press Enter. In **Approvals**, choose **No** and write into the same field. In the terminal chat, type `n` and Enter; the next line asks for your words, and Enter alone adds none.

The AI reads the sentence in quotes and goes on without the step. The words stand in your signed answer and in the answer that the AI got, both in the record of the chat. The AI does not get your name. Programs that ask through AMC's hooks get the words with the refusal.

### Say yes, and tell the AI something

**Yes, and tell it …** in **Chat** allows this one step and hands your sentence to the AI, for example "Use the short form next time". The AI reads it above the result of the step. In the terminal chat, type `t` and Enter, then your words. A note that you write with a yes in **Approvals** reaches the AI too. The words stand in your signed answer. AMC takes no password and no key into them.

AMC does not take words that look like a password or a key, and no more than 1,000 characters. The AI gets no words from an answer that nobody signed in for outside the chat's own terminal. Work that goes on after you left stops at a no, and your words stand in the record.

### Answer several questions at once

When two or more questions about calls wait for you, **Approvals** shows **Answer several at once**. Open a question and read it in its place. Only then it gets a tick, **Answer it with the others**. **Yes to 3** or **No to 3, because …** answers all that you ticked, 10 at most. The sentence of a no goes to each of the AIs that asked.

AMC records one signed answer for each question, bound to what the page showed you. Each line says how it ended: "Recorded.", "Somebody was faster." or "It changed. Open it again." When AMC does not answer, the page stops and leaves the other ticks as they are.

These have no tick, and you answer them by themselves: a question that needs a signature or a password, a new list of allowed AIs, and each step that puts something live, changes security or accounts, spends money or sends data out. There is no way to tick everything at once, because each question deserves a look.

### Get the same question once more

A no by mistake, or a question that ran out, is not the end of the step. In **Chat**, the last answer shows **Ask me again** at a step that a person refused or that nobody answered. In the terminal chat, type `/again`.

Both send a message for you, for example "Please try this step again, exactly as before: `npm test`." The message ends with "(AMC wrote this line for you.)", and it is no yes. The AI sends the step again and AMC asks as before. When a person said no, the new question says so, for example "You said no to this same step at 14:02." The first no stays in the record.

A step that a rule stopped has no button, because a yes would not change that. When AMC cannot show the step in one line, or it holds something that looks like a key, the message names it without its words.

### Say yes for the whole chat

An agent often runs the same command again and again, for example `npm test`. In **Chat**, **Yes, for this chat** stands beside **Yes, once**. The same command in the same folder then runs without a question until this chat ends, 8 hours at most. In the terminal chat, type `a` and Enter.

**What it covers.** One command, word for word, in one folder and one chat. Another command, folder, chat or agent asks. A copy of the chat begins without it. What the agent says about the command and its time limit do not count.

**When AMC asks each time.** The button is not there, and AMC refuses it as well, when:

- the step needs more than one person, a signature or a password;
- AMC cannot read the command whole, for example because it holds `$(…)`;
- the command deletes, moves or sends, such as `rm`, `mv`, `git push`, `git reset --hard` or `npm publish`;
- the command would run without AMC's fence;
- the chat asks before every step, or a rule wants a person for it, such as **Always asks** for a command.

**One tool of a tool program.** At a question about such a tool, for example `add_note of notes`, the same button lets the agent use this one tool without a question in this chat. What the agent asks there goes to that program, whatever the words are, and the question names it. Another tool of the program asks. AMC offers this only for a tool that a person reviewed as a small change (`WRITE_LOW`), where one yes is enough. AMC still asks when it cannot show the step whole, when something in it looks like a key, and in a folder for regulated work.

**See it and end it.** Above the message box, Chat says "2 steps run without a question in this chat." Open that line to see them and choose **End it now**. **Approvals** shows the same list to the person who said yes, to the person whose chat it is and to owners. In the terminal chat, `/allowed` lists them and `/allowed end 1` ends the first one. The yes also ends when the chat reads something from the web (see [below](#when-a-yes-for-the-chat-ends-early)), when the rules or the version of AMC change, and when the person who gave it loses the role.

**For every chat.** At a question about one command in the main folder, an owner also sees **Always, in this folder**. It lets exactly this command run without a question from then on. AMC first shows the rule and signs nothing before you press **Sign this change**. Then the step that waited runs, in the same answer. **Never run this command here**, below the buttons, refuses every command that begins with these words, and the AI goes on without the step. In the terminal chat, type `f` for a command that always runs. Both change the signed rules on **What an AI may do**, where an owner takes them back. The other chats of the folder follow the new rule as well. A yes for a whole chat ends with such a change, so AMC may ask there once more.

**Let the AI look around.** At the first question about `ls src`, `cat README.md`, `git status` or another command that only looks, the button says **Let it look around without asking**. One signature covers all commands that only look at this folder, also when they show what stands in files that are not closed. Where commands could still open secret files such as `.env`, the same signature closes these files for commands first.

**Web sites for a command.** When `npm install`, `pip install`, `cargo build` or a `git fetch` from GitHub asks and its web sites are closed, the question says so. An owner presses **Open these sites**, or types `w` in the terminal chat, and signs. AMC then asks about the same step again and names the sites that it can reach.

**In the records.** Every step still gets its own signed question and its own signed answer. The answer names the yes that it stands on, for example "On the yes of Ada from 14:02". It does not count as the answer of a person who signed in, so it is no vote for anything else. Two signed records, one for the yes and one for its end, stand in `.amc/governor/standing-yes/`. They hold a fingerprint of the step and not its words.

Programs can use `lasts: "chat"` in `POST /approvals/requests/{id}/decide`, `GET /api/v1/approvals/standing` and `POST /api/v1/approvals/standing/{id}/end`.

### Let small changes run without a question

An agent that writes code changes one file after another. With **Yes, and all small changes in this chat**, it changes files in this folder without asking until the chat ends, 8 hours at most. Every change still gets its own signed question and its own signed answer. **Put my files back** in the menu of the chat brings back what the files held before.

**You are the only owner here.** Press the button once, and it counts for this chat. The record names you and the chat, and nothing changes for anybody else. It ends as soon as the folder has a second owner.

**With more owners, one of them allows it first, once for the folder.** Chat shows what it means and one tick: "People may do this in this folder. Yes, make it weaker." An owner can do the same ahead of time in **House rules**, under **Small changes without a question**. After that, everybody whose one yes is enough sees the button.

**In a folder for regulated work, AMC asks before each change.** Nobody can allow small changes there, and a yes from before does not count.

In the terminal chat, type `s` and Enter.

**What it covers.** New and changed files that the agent writes with AMC's own file tools, inside this folder and this chat. In a chat that works in a [copy of the folder](WORK_IN_A_FOLDER.md#work-in-a-copy-of-the-folder) it covers the files of that copy. AMC judges each one by the name that it has in the folder.

**When AMC still asks.**

- Commands, sending, deleting and moving, and tools of a server.
- Files that decide what programs start: `package.json` and files like it, lock files, build and test settings such as `Makefile`, `Dockerfile`, `*.config.js` and `.eslintrc.js`, and the folders `.github`, `.vscode`, `.husky` and others.
- Files that tell an AI what to do: `CLAUDE.md`, `AGENTS.md`, `AMC.md` and files like them, skills and commands in `.agents`, and the text files that such a file brings in with a line like `@docs/rules.md`. For these text files AMC reads the instruction files of the main folder and of the folders above the text file.
- Everything, when the rules ask more than one person about each change or the chat asks before every step.

If you also allow a command for the same chat, such as `npm test`, the agent can change a test and run it without a question.

**Choose it before the first question.** Choose **Small changes without a question** under the way of working at the message box, for a new chat or for one that runs. In the terminal chat, type `/mode small`, also before your first question. AMC writes a signed record that names the chat and you.

**See it and end it.** Above the message box, Chat says "Small changes run without a question." Press **Ask me again** to end it for this chat. It stays on when you stop an answer. In the terminal chat, use `/allowed` and `/allowed end 1`, or `/mode usual`. An owner ends it for the whole folder, and in every chat at once, with **End it** in **House rules**. It also ends when that owner loses the role, and in a chat that read something from the web.

### Let the commands of a chat run without a question

You work alone in a folder, and an agent runs one command after another. At the question about a command, press **Yes, and commands without asking in this chat**. AMC says what it covers and what still asks. It counts when you press **Let commands run**. The agent then runs commands in this folder without asking you, until this chat ends, 8 hours at most. In the terminal chat and in `amc approvals`, type `r` and Enter. AMC asks once more there: "Commands without a question for this chat?"

**Know what you allow.** AMC reads the command and not the program that it starts. A test or a script that runs here can change or delete files in this folder. These can also be files that later chats read, such as `CLAUDE.md`. **What changed** does not list what a command changed. In a Git folder, `/diff git` in the terminal chat does. When an owner opened a web site for commands, a program can also send something there, and then this yes is over. When you allow small changes as well, the agent can also run a program that it changed itself.

**When AMC still asks.** The question says why it comes.

- A command that deletes, moves or sends, such as `rm`, `mv` or `git push`.
- A line with several commands, when one of them would ask alone. `npm test && npm run build` and `npm test | tail -5` run. `npm test && git push` asks. One `cd` into a folder of this folder is fine, any other step elsewhere asks.
- A command that starts another one, such as `env` or `xargs`. `sh check.sh` counts like `./check.sh`: with `sh`, `bash` or `zsh`, a file in this folder and plain words after it. With an option it asks.
- A command that names a place outside this folder, one that AMC cannot read whole, and one with something in it that looks like a key.
- A command for which a rule says **Always asks**. What a rule refuses stays refused.
- A command that runs on in the background.
- A step of a helper.
- A command for a message that AMC sent by itself: `/every` after the first time and, on the page Chat, a goal after its first round and a message that waited. You send the first message yourself, so this yes counts there.
- Each command of a goal in the terminal, because every round has a record of its own.

**Who can give it.** The one owner of a folder, in a chat of their own. The button is not there when the folder has a second owner, when the rules ask two people about a command, and in a folder for regulated work. It is also not there while commands run without AMC's fence, while they can read secret files or the rest of your home folder, and while AMC goes on with the chat by itself.

**See it and end it.** Above the message box, Chat says "Commands run without a question." Press **End it now**, or choose **Ask as usual** under the way of working. In the terminal chat, use `/allowed` and `/allowed end 1`, or `/mode usual`. It stays on when you stop an answer. It ends when the rules or the version of AMC change, and it does not count while the folder has a second owner.

Every command still gets its own signed question and its own signed answer. Programs can use `lasts: "commands"` in the decide call when the request says `chatCommands: true`.

### When a yes for the chat ends early

**The rules changed.** Every yes for a chat ends when the rules of the folder change, also through a rule that you sign yourself. The next question says "The rules of this folder changed, so AMC asks again."

**The chat goes on in a copy.** `/fork`, `/rewind`, `/compact`, another AI and another level of thinking make a copy of the chat. The yes stays with the first chat. The first question in the copy says "The new chat asks again."

**The chat read a text from outside.** A web page, the answer of another program or a file from another folder can hold orders for the AI, and AMC cannot tell. So a yes for the whole chat, for one command, for small changes or for all commands, stops counting when the chat reads such a text after it. The next time AMC asks and says why. A yes that you give then counts until the next such text. A yes for one tool of a tool program goes on after an answer of that same program. An answer of another program ends it.

A command that reaches a web site counts as such a text too. So a command that loads something from the web asks each time.

An owner can switch this off for the folder: **What an AI may do**, **Run commands**, in **Pro** under **After the web**. The same switch counts for commands that a rule lets run without a question. A yes for all commands of a chat ends in any case.

Programs can use `lasts: "small-changes"` in the same decide call, with `weaker: true` when a signed-in owner also allows it for the folder. `POST /api/v1/approvals/standing/small-changes` allows it for the folder alone.

### Answer in any terminal

Type `amc approvals` in the folder of the workspace. AMC asks for your name and password, and an owner also for the code of the authenticator. Then it shows each question that waits, with the same words as in Chat. Type one letter and press Enter: `y` yes, `a` yes for this chat, `r` yes and commands without asking in this chat, `n` no, `s` later, `q` stop. After `n` you can write what the agent should do instead.

`amc approvals --watch` stays open and shows the next question when it comes. When somebody else answers first, AMC says so and goes on.

- The sign-in stays in the memory of this program and ends when you stop. AMC writes no file for it.
- In a folder without accounts there is no password. The person at the terminal answers there, where the rules let one person decide.
- Requests for a signature, plans, notes for memory and questions that the terminal cannot show whole are answered on the page. AMC shows the address.
- A script or an AI cannot use this command. It needs a person at a terminal.

### See everything that runs without a question

**Approvals** shows **Runs without a question** under **For you**, as soon as there is something to show. In a terminal, type `amc approvals allowed`. Both read the same list:

- each step, all small changes and all commands that a person let run for one chat;
- for owners, each signed exception from a rule, with its last day, who asked for it and why;
- for owners, each note that work in a terminal was started with (`--approval-exception`), while that work runs and has used it. It says what kinds of action the note covers and until when;
- for owners, each command that a signed rule lets run without a question. Take it out under **What an AI may do**.

**End it.** On the page, choose **End it now** or **End the exception**. In the terminal, type the number of the line, or `amc approvals allowed end 2` when you know it. AMC says what it ended and asks again from then on. A note has no button: it ends with the work that it was given to, or on its day.

You see the yeses that you gave and those in your own chats. Owners see all of them. A script or an AI cannot use the command. Programs with a sign-in use `GET /api/v1/approvals/standing`.

### See what earlier answers say

When somebody answered the same step in the last 30 days, the question says so, for example "You allowed this same command 5 times in this folder in the last 30 days. The last time it ended without an error, 12 minutes ago." It names up to four accounts that allowed it, for example "ravi.kumar allowed it twice", and it says when a yes came from the terminal of this computer. The same step means the same command in the same folder, whatever the AI wrote about it. Every no is counted beside the yeses.

- **Ideas for fewer questions** under **For you** shows owners the commands that got a yes five times or more and never a no. Commands that delete, move or send, that AMC cannot read whole or that hold a key are left out. **Always, in this folder** beside a command makes the signed rule for it. AMC shows it to you before you sign.
- **How answers were given** under **Decided**, in **Pro**, counts your answers, how many were a no and how many came within 5 seconds. Owners and auditors also read the counts of other people, sorted by name.

AMC counts from the signed records each time, over at most 500 questions, and writes nothing down. A command from the chats and answers of other people counts, but its words are not shown. None of this says that a yes was right.

### Choose whether a yes runs it for real

In **House rules**, choose **Pro** and look at **What a yes can do**. It names nine kinds of action and what a yes leads to in this workspace: **For real after a yes**, **Only tried out**, **Runs on its own** or **Does not run**.

A new workspace only tries out calls that reach the network, so a web page does not open even after a yes. An owner changes that at **Reaching the network** with **Change this**: choose **For real**, write why, choose a day to look at it again, and read **Preview change** before **Sign this change**. The same form closes it again.

- The rule counts for every agent and for the whole kind, so tools of other services that reach the internet then run for real as well.
- It does not change who has to say yes. The preview says how many people that are.
- When the day in **Look again on** has passed, the page says so. The note changes nothing by itself.
- Going live, security settings, money, taking data out and access have no button here. They change in the signed file only, and AMC refuses them over the API as well.
- A kind that your organisation forbids on this computer stays closed.

### Choose which acts need a signature

**House rules**, **Signatures**, in **Pro**, lists every kind of act. An act with a tick needs a yes with a password and a written meaning, for example "Approval" or "Review". An owner at this computer can add acts there. Taking a signature away needs the terminal: `amc esign policy install`. See [Electronic signatures](ELECTRONIC_SIGNATURES.md).

### Choose who can decide

An owner can open **House rules** from the picture menu. Under **Who must say yes**, select the action, set the number of approvals, roles and time to wait. Choose **Preview change**. Compare **Before** and **After** and read any warnings before **Save this rule**. What you do not change stays as it is: a new time leaves the number and the people alone.

**Each yes must come from a different person** decides whether one person may answer more than once. Where AMC starts a kind of action with different people, such as spending money or changing accounts, the tick stays on. For the other kinds an owner may switch it off after a warning. A rule that asks for two people does not go back to one here.

When no rules exist, choose **Set up approval rules** or run `amc policy approval init`.

Choose **See who decides what** to open **People and roles**. You can also reach it from your picture menu. For local sign-in, people use their password. Owners also need an authenticator app. Owners can use **Change role** or **Take out** for an existing account. See [first account and invitations](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/PAIRING.md#people-and-programs).

## Flow

1. An agent creates a ToolHub intent.
2. When signed policy requires human authorization, ToolHub creates a canonical request and returns `approvalRequired: true` plus `approvalRequestId`.
3. AMC sends a metadata-only lifecycle notification through configured Integrations channels.
4. An authenticated approver opens Studio or uses the CLI to record a signed decision.
5. The agent polls `/agent/approvals/:id/status` with a valid lease.
6. ToolHub permits execution only after the signed quorum is `QUORUM_MET` and every bound policy, tools, budget, intent, work-order, and lease context still verifies.
7. Execute consumes the approval once, by exclusive create, before the tool runs. A replay, or a second execute racing the first, is denied before any effect. A tool run that then fails has still spent the approval.

`DENIED`, `EXPIRED`, `CANCELLED`, and `CONSUMED` are terminal. AMC rejects further decisions or cancellation attempts for a terminal request.

## What an approval binds

New folder chats on the page use `--approval-mode default` in ordinary workspaces. AMC asks before changes. Listing or reading files needs no vote unless another rule requires one. Under the default approval policy, the person who started a chat can approve a small edit if they have an allowed role. Shell commands need two other reviewers. The coding starter allows one reviewer for either action.

A patch that deletes or moves a file counts as `WRITE_HIGH` in full. Other patches count as `WRITE_LOW`. For a file change in these chats, the signed request lists each path, the operation and the SHA-256 digest of the original file, or `null` for an absent file. A move lists both paths. If the file changes while the person decides, the writer stops and the approval is spent.

For a call with an authorization intent, AMC uses the call’s own class. The intent covers the tool, adapter, class, normalized arguments digest, amount, recipient, destination, resource, deployment digest and workspace ID. AMC keeps it with the signed request. For a call without an intent or a reviewed class, `--approve-tools <class>` supplies the rule. The default `READ_ONLY` rule requires zero approvals. Choose a class that requires a human vote to ask about these calls.

The tool pipeline binds an authorization record (`amc.authorization-record/v1`, ADR 009) when the call enters and rechecks it as the last step before the tool runs. The call is denied, and the tool never runs, when:

- the amount, recipient, destination or resource differs from what was approved (`binding_changed:amount` and so on), or the tool differs (`tool_changed`);
- a signed tools, action or budgets policy changed after the approval (`policy_revision_changed`, `deployment_changed`);
- the approval expired, was cancelled or denied, was already consumed, or was issued under another action class;
- the class is frozen by a signed incident, a lease the composition supplies is revoked or does not cover the class (a lease's optional `executeActionClasses`), or a delegated child calls outside its scope;
- an approval, lease, freeze or policy store cannot be read (`authority_store_unavailable`).

A `FINANCIAL` tool must declare `bindingFields` for `amount`, `currency` and `recipient` in `.amc/tools.yaml`, and a `DATA_EXPORT` tool for `destination`; otherwise every call is denied `binding_fields_missing`. Amounts are decimal strings such as `"100.50"`; a JSON number is refused. Create the approval policy (`amc policy approval init`) before the first gated run: the deployment digest covers it, so a policy the engine creates while raising the first approval denies that call `deployment_changed`.

```yaml
- name: payments.transfer
  actionClass: FINANCIAL
  bindingFields: { amount: amount, currency: currency, recipient: payee }
```

Arguments such as `approvalId`, `approved` or `consent` grant nothing. Only the approval gate names approvals, after a grant. Under a gate, a call in an authorized class needs a signed approval from the approvals engine: an answerer's allow, including an ADR-5 exception, names none and is denied `approval_missing`. Code Mode sub-calls are asked one by one. Each call's tool evidence rows carry `authorizationId` and `authorizationDigest`, and one `AUTHORIZATION_RECORD` audit row holds the full record. The record and its signatures are checked against the workspace's own keys: a local audit trail, not a portable verdict.

## What the answer says

Every answer to a question about a tool call says in one sentence what the answer does. Studio's routes, `amc approvals approve`, `deny` and `show`, and the chat terminal give the same sentence.

| Field | Meaning |
|---|---|
| `afterYes` | What a complete yes leads to: `runs`, `next_step` (AMC lets the call through once when it is sent again), `simulated`, `refused` or `unknown`. `null` when the question is closed. |
| `happened` | What AMC's checked records say about the call now: `waiting`, `allowed`, `ran`, `simulated`, `unclear` or `ended`. |
| `sentence` | The same in words, for example "It runs when the second person says yes." or "AMC only simulated it, because the rules at that time did not let it run." |

`POST /approvals/requests/:id/decide`, `POST /approvals/:id/approve`, `POST /approvals/:id/deny` and `GET /approvals/requests/:id` carry these fields. The call runs after the answer, so read the request again to see whether it ran.

- AMC says "It ran." only when the signed records of that run verify in this workspace.
- Whether a yes runs a call depends on the rules of the workspace. See [What a yes does here](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#what-a-yes-does-here).
- A call through ToolHub runs when the agent sends it again after the yes. Another program, such as Claude Code, runs its calls itself, so AMC cannot say how such a call ended.
- When too few people here may answer, the sentence says so and what to do.
- A question that is not about a tool call has none of these fields. A request to approve a project plan is one example.

## Scoped exceptions and review records

A scoped exception (`amc.scoped-exception/v1`, `src/governor/scopedExceptions.ts`) is a signed deviation from one control version. It names the workspace, agents, tools and action classes (no wildcards), the resource ids (or `null`, justified in the reason), a maximum amount, and a window of at most 30 days. `requestScopedException` raises an approval under the signed policy's `SECURITY` rule whose intent is the draft's digest. Once the quorum has recorded decisions bound to that request (`expectedRequestDigestSha256`), `issueScopedException` signs and writes the exact approved draft under `.amc/governor/scoped-exceptions/`. The requester is the authenticated user of an `amc approvals login` session (`sessionTokenFile`), never a caller-supplied name; it is recorded as the approval request's initiator, so the engine refuses that user's own decision, and without a valid session the request is refused (`principal_unresolved`). There is no CLI command for requesting an exception yet (TypeScript API only). A missing signing key refuses the operation.

Only the enforcement point honours an exception. The compiled-policy guard abstains for that control when the exception verifies, names this workspace and its approval, is in window, is not revoked, and covers the call's agent, tool, class, resource and amount. The authorization record lists it in `authority.exceptions`, and the recheck re-reads it before every call. An exception copied from another workspace, with a broken signature, for another control version, or for a larger amount is ignored. `revokeScopedException(workspace, id, reason, revokedBy)` takes effect on the next call. Any revocation file revokes, even unsigned, because a revocation only ever denies.

`--approval-exception` in a regulated profile (an active compiled plan, or one that cannot be verified) takes the id of a signed scoped exception for the plan's approval control, granted for the control version the plan runs now. The unsigned ADR-5 note is refused there and keeps working only outside a regulated profile.

A review record (`amc.review-record/v1`, `src/approvals/reviewRecords.ts`) is signed and approval-bound the same way. It names its subject (`compiled-plan`, `control-result`, `scoped-exception`, `break-glass-packet`, `agent-output` or `attestation-draft`) by id and exact SHA-256. The reviewer is the authenticated user of an `amc approvals login` session, never a caller-supplied identity, and is recorded as the review approval's initiator. For a `break-glass-packet` review the requester is the break-glass record's activator, not the caller's input. A reviewer equal to the requester is refused at creation, and neither the reviewer's nor the requester's decision counts toward the review's quorum. `reviewStatusFor` is the Review dimension:

- `rejected` when any review of the current digest rejects it, even beside an approval;
- `approved` when an unexpired review approves exactly the current digest;
- `expired` when the only approvals have lapsed;
- `pending` otherwise, including reviews of an earlier digest.

An exception or review is a recorded human decision, never a certification or a compliance verdict.

## Review a project plan

Open **Approvals** and choose **For you**. Open the plan or sign-off request. Read the exact version and check who must decide. If you can decide, choose **Yes, approve**, **No** or **Ask for a change** when available. Write the required reason without secrets and choose **Record my answer**. Check **Decided** for your answer.

For a request to switch on the rules, choose **Review plan and storage**. Check the project, the data it handles and the destinations at the displayed fingerprint before you decide. If AMC cannot match the request to a plan, choose **Check the current plan**. Ask the owner if the request has been replaced. [A4 Forge](A4_FORGE.md) explains changed settings and failed activations.

When an electronic signature is required, choose **Sign decision** in the current project review. Read the statement and re-enter your password to sign. Each reviewer uses their own account. Check the recorded votes after a network interruption. A changed plan, replaced request or change in project membership can require another review. See [Signing in Studio](ELECTRONIC_SIGNATURES.md#signing-in-studio).

The signed request identifies a project plan with `planReview: "project"`. Only the project review can record those votes. A new standalone catalog review carries `planReview: "catalog"`. The generic commands below apply to standalone reviews. For an older plan request without either field, use its existing project review or ask the operator to request a fresh standalone review. Upgrading leaves old signatures intact.

## CLI

Use your own account and a new private token file. Check the request and the expected change before approving. The example assumes the approving account has exactly the OWNER role.

```bash
amc approvals list --agent <agentId> --status pending
amc approvals list --agent <agentId> --query <requestId-fragment> --action-class DEPLOY --risk-tier high --effective-mode execute --created-after 2026-07-01T00:00:00Z --created-before 2026-08-01T00:00:00Z --order newest --limit 50 --json
amc approvals login --username <reviewer> --token-file <private-session-file> --json
amc approvals show --agent <agentId> <requestId> --session-token-file <private-session-file>
amc approvals approve --agent <agentId> <requestId> --mode execute --reason "approved by owner" --user-id <userId> --username <reviewer> --roles OWNER \
  --session-token-file <private-session-file> --expect-request-digest <requestDigestSha256-from-show>
amc approvals deny --agent <agentId> <requestId> --reason "not approved" --username <reviewer> --roles APPROVER
```

An EXECUTE approval needs an authenticated reviewer: `--session-token-file` (an `amc approvals login` session) and
`--expect-request-digest`, and the reviewer fields must match the session. `--username`/`--roles` without a session are
self-asserted, so `approve --mode execute` refuses them and records nothing; the refusal names the login command.

The engine enforces this for every caller. `decideApprovalForIntent` requires `reviewerAuthentication`, and anything
other than `"authenticated"` is refused an EXECUTE approval, so a caller that omits it fails closed. Only callers that
verified the reviewer pass `"authenticated"`: the CLI's session-token path (and through it native chat and one-shot
prompts, ACP, and the TypeScript and Python SDKs' `approve`), Studio's decision routes (the signed-in session and its
live roles), and the audit evidence approval in Studio and in the CLI. The Studio admin token cannot approve: it names no
person, so Studio answers 403 to its approving decisions on every route, before anything is written, and it can only deny.
Sign in as a user with the needed role instead; on a workspace with no user yet, run `amc account` for the first local account. For manual setup, use `amc user init --username <you>`. `amc audit request approve
<requestId> --session-token-file <file>` records the signed-in OWNER's decision, and `amc audit request create
--session-token-file <file>` makes the signed-in AUDITOR the requester, who can never approve that request. Both refuse to
run without a session token file and refuse a `--actor` or `--requester` that names anyone but the signed-in user.

Each signed decision records `authentication: "authenticated" | "self-asserted" | "terminal"` ("terminal" is described under "Approving in native chat at the terminal"). A self-asserted reviewer may still
**deny** and approve **simulate**, but only a DENY or an authenticated approval is read by the engine and its consumers
(`listApprovalDecisions`, `countedApprovalDecisions`): quorum, the distinct-user check, the native gate, assurance
waiver publication (its OWNER and AUDITOR approvals), audit evidence fulfilment, authorization records and A4 effect
approvals. A fulfilled evidence request lists only the approvals the quorum counted. A signed approval that does not count
holds nothing up: it is neither named in the release nor a reason to refuse it. A self-asserted approval of either mode, and a legacy row without the field, never attests to an identity
or role; a deny only ever stops an action. Inbox and Studio displays still list every signed row.

`--expect-request-digest` accepts the inbox digest or the engine's binding digest of the request (the one P2-24 break-glass prints, which leaves the request's initiator out), and the decision binds the binding digest. `--username` and `--roles` are required for decisions; `--user-id` can bind a stable identity distinct from its display name. Unknown roles and a repeated reviewer on a distinct-user request fail closed. CLI decisions use the same lifecycle delivery path as Studio. `APPROVED` remains an input compatibility alias for canonical `QUORUM_MET`.

### Approval modes (`--approval-mode`)

No mode lets a call run without the person that an agent's own rules ask for. In `plan`, where nobody is asked, such a call does not run. See [stricter rules for one agent](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#stricter-rules-for-one-agent).

`amc agent-loop run`, `agent-loop chat` and `amc acp` take `--approval-mode <plan|default|accept-edits|untrusted|refuse>`, the
operator-facing form of the gate, comparable to Claude Code's `plan`/`default`/`acceptEdits` and Codex's
`untrusted`/`on-request`. A mode only narrows. It sits on top of the signed tools policy, the compiled policy's
approval classes, every guard, every freeze and the signed Action Policy; none of those is removed by any mode.

| Mode | What is asked | What executes |
|---|---|---|
| `plan` | nothing (no gate is composed) | nothing outside `READ_ONLY`: every other call enters as `SIMULATE` and the tool reports what it would do. The mode is composed with the Action Policy's own narrowing (neither can widen the other) and is inherited by every delegated child, so `--delegate` under `plan` cannot write through a child either |
| `default` | every call outside `READ_ONLY` (file edits, the shell, network, deploys, secrets) | what a human allows, where [the signed rules let a yes run it](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#what-a-yes-does-here); AMC simulates the rest |
| `accept-edits` | as `default`, except `WRITE_LOW` (the file tools' workspace edits) | `WRITE_LOW` gets no question, so it runs only where the signed rules run it without a person, and AMC simulates it otherwise; the shell still asks. AMC does not pre-approve "filesystem-looking" shell commands by inspecting their text |
| `untrusted` | every call, `READ_ONLY` included, except `ask_user` | as `default` |
| `refuse` | nobody | what the signed rules run without a person; each step that `default` would ask about is refused at once |

**Work without a person.** Start work from a script or at night with `--approval-mode refuse`:

```sh
amc agent-loop run "Read the notes and write down what is missing" --tools workspace --approval-mode refuse
```

A step that needs a yes does not wait. AMC refuses it at once, and the AI reads "Nobody is here to say yes, so AMC did not do this step. Do what you can without it, and say at the end what is missing." No question stays open that somebody could answer later. The refusal is in the signed record of the chat. A yes for a whole chat does not count in this mode. `dontAsk` is another name for it.


A call that carries an authorization intent is still asked under its own signed class, as with `--approve-tools`;
a call without one is raised under `WRITE_HIGH`, risk `high`. A tool whose class the composition cannot name is
gated. `--approval-mode` composes its own gate, so it refuses `--approve-tools`, `--approve-risk` and
`--approval-exception` beside it; a preset's `approveTools` is replaced by an explicit mode, and the run says so.
In `agent-loop chat` the same precedence holds: a preset's `approveTools` is replaced by an explicit mode, and
only an explicit `--approve-tools`/`--approve-risk` beside the mode is refused; a gating mode's requests are
reviewed in the chat terminal exactly as `--approve-tools` requests are.
`never`, `bypass`, `yolo`, `auto` and `danger-full-access` are refused by name: AMC has no bypass mode
(omit the flag for no gate outside a regulated profile, or use `plan` to run nothing), and no classifier that can
allow. For `never`, AMC points to `refuse`, because in other programs the word can also mean that everything runs. `on-failure` is refused until the sandbox denial-to-escalation loop exists.

Two combinations are refused rather than weakened. An out-of-process delegate (`--delegate-provider <foreign>`,
from the flag or a signed preset) runs outside this run's gate and SIMULATE narrowing, so any `--approval-mode` with
one is refused: drop the provider (children then run in-process under the mode) or use `--approve-tools`. Under an
active compiled policy, a mode that leaves a class the policy's `approvalRequiredFor` names unasked (for example
`accept-edits` where `WRITE_LOW` needs a signed approval) is refused by name, because every such call could only be
denied as `approval_missing`; use `default`, `untrusted` or `--approve-tools`.

The mode, its gated classes and its exempt tools are part of the signed composition digest (`session/open`) and of
each child's `delegation/hook-control` row, so an `accept-edits` run and a `--approve-tools WRITE_HIGH` run sign
different digests, and a `plan` run differs from an ungated one. With a preset, the mode is recorded as an override
source and the preset's `approveTools` as replaced. The SDK, ACP and Studio native-task options still take the
expert `approveTools` form.

### Approving in native chat at the terminal

When a gated call in `amc agent-loop chat` waits for approval, the chat terminal shows what it would do in plain form: a
file write or edit as a unified diff, a shell call as its command and folder (the agent's own description is marked as
not checked), a `web_fetch` call as its host and address, and any other tool's arguments as values. Every argument a
summary does not cover is listed after it, argument names included. Characters a terminal would hide, reorder or act
on (control characters, bidi and other format characters, line and paragraph separators, zero-width and unusual
spaces) are written as a visible `\uXXXX`, and a newline or tab in an argument name or folder as `\n` or `\t`. AMC
shows these only after the arguments the run sent hash to the digest the signed request binds; otherwise it says it
cannot show the call and does not offer the terminal answer.

Where the request's own rule and the class's rule in the signed approval policy both allow one local approver (at most
one approval, no distinct-user rule, OWNER among the roles, as in a workspace made by `amc init --coding`), the person
at the terminal types `y` and presses Enter to allow this one call, or `n` and Enter to refuse it. The line under the
question names every key that works for this step. `?` and Enter explain each of them and show who may answer, until
when, and the number of the request, and the question comes again. For a command that AMC cannot read whole, the
question says so, and that the rules for commands cannot stop every part of it. With `amc settings set look.depth pro`
it also says why. After anything else, or an answer that came before the question could be read, AMC asks again, three
times at most. Esc stops the turn. This answer is offered only when every argument of the call is shown in full; when any part is cut
short, escaped or cannot be shown, the call goes to the signed-in path below. The answer counts only when `y` or `n`
was the one key typed after the prompt appeared, followed by a separate Enter: text typed before the prompt is
cleared, and a key in the prompt's first 0.3 seconds, any second key (a typo taken back included), pasted text and a
key that arrives together with its Enter all make the answer not count. The decision is
signed in the chat process and recorded as `authentication: "terminal"`, with the OS account as the reviewer, role
OWNER and a reason saying nobody signed in, or the words you wrote after `n`. The engine checks again that the process has a terminal on stdin, carries
no agent marker and is not in agent mode, and that both rules allow one approver; no CLI flag selects this path, and the
agent's run (which has no terminal) cannot take it. The approval binds those arguments and is used up by that one
call. A terminal approval is never counted toward a request that needs two approvals, different people or a role other
than OWNER: those requests keep the signed-in path below.

Why the sign-in exists: a reviewer name typed on a command line is self-asserted, and any process in the workspace,
an agent's shell included, could type one. So an EXECUTE approval asks for proof of who decided: a signed-in session
(`amc approvals login`), or, for the one-person rule only, the person at the interactive terminal of the chat that
raised the request.

### Native one-shot and interactive review

The native one-shot approval prompt reads the actual signed pending request and
prints an inspection command plus the existing authenticated login and decision
templates. Unlike the legacy examples above, native templates include both
`--session-token-file` and `--expect-request-digest`. Keep both: omitting them
selects the self-asserted reviewer path, which can deny or approve simulate but
is refused for an EXECUTE approval, so it can never satisfy a native gate.

`amc approvals login --username '<existing-reviewer>' --token-file '<new-private-file>' --json`
uses an existing active local user, a masked password prompt and a new private
session file. It does not create a reviewer or grant roles. Its output contains
identity, roles, expiry and file-path metadata, not the password or token. Fill the
native template's user ID, username and comma-separated roles from that identity,
and pass the private file **path**, never its contents. Review the request's tool,
scope, current context and reason before choosing approve or deny.

Native templates pin the canonical request digest and current effective mode;
the actual decision command checks them again with the authenticated identity.
Invalid, expired, changed or mismatched request/context produces inspection-only
guidance, not a guessed decision command. A recorded decision is distinct from
notification delivery, quorum satisfaction and tool execution. No command is run
merely because instructions were printed. Ctrl-C cancels the waiting native turn.

The list command searches only a case-insensitive stable request-ID fragment. It filters status, action class, approval risk tier, effective mode, inclusive RFC3339 or epoch-millisecond creation bounds, deterministic order, and a 1-200 row limit. It does not search tool names, raw arguments, intent or work-order IDs, reviewer identities, decision reasons, commands, MCP servers, prompts, payloads, credentials, Vault references, tokens, absolute paths, or destination URLs. `show` is the explicit authenticated local detail command for an approver who needs to inspect signed request context.

Every list result is the same schema-versioned projection used by Studio and `GET /approvals/requests`. It reports normalized filters, aggregate inventory counts, total matches, returned rows, truncation, and generic integrity reason codes. The result says `derivedView: true`, `recorded: false`, and `proofEligible: false`: it is not a new activity record and cannot tell you whether the approved action ran. `amc approvals list --json` adds `kinds`: the kind of each step in words, by the ID of its question. What the step does is not there, because nobody signed in.

Before filtering, AMC audits every canonical request, decision, consumption record, and detached signature. Invalid signatures, malformed artifacts, filename or agent binding failures, unknown request references, duplicate bindings, or detached signatures without their artifact fail closed with an empty result. A narrow filter cannot hide corrupt activity and then imply a complete history. Current policy/context drift remains visible on each historical row, but does not rewrite the integrity of the signed historical inventory.

## Studio and API

`GET /api/v1/console/waiting` lists open decisions across agents, projects, evidence requests and held memory. Read `sources` and `problems` before showing a count. Count only `you: "decide"` and leave out stopped calls. The admin token represents no person. Use `?view=asked` for your requests or `?view=decided` for your decisions. Both return the newest first, with an optional `limit` from 1 to 200 and a `truncated` flag.

The asker, a person who can approve, auditors and owners see the names of remaining reviewers. Others see a count. Open the request for the checked arguments and the digest to send with a decision. The optional `call.paper` accompanies the full lines. Read the lines before approving. A call marked `afterYes: "simulated"` will only be simulated. A forecast does not establish that the call ran.

The person who asked can withdraw a pending request with `POST /approvals/requests/:id/cancel` and an empty JSON object. AMC checks the recorded identity. Owners can also cancel pending requests. A decision refusal includes a stable `code` with the error message.

Studio Approvals supports a direct authenticated review link:

```text
/console/approvals?approval=<requestId>
```

Hosted workspace notifications use the router-aware form `/w/<workspaceId>/console/approvals?approval=<requestId>`. AMC accepts only these relative same-origin path shapes; absolute or arbitrary review targets are rejected.

The inbox shows 50 requests at a time. Use **Previous group** and **Next group** to move through the list. In **Pro**, J and K move between requests across groups. Enter opens the focused request. The headline counts all requests that need you.

The request shows the recorded kind of action and how many approvals it needs. The names or count under the request come from `canDecide`. The general rule in **Pro** can include people who cannot answer this request. The receipt distinguishes permission from what actually happened. If a file changed after review, AMC says “The file changed. Ask again.” A new request must cover the current file.

The inbox refreshes on privacy-safe approval SSE events. It opens **For you** and checks again every 15 seconds while visible, supports the same bounded search and filters as the CLI, and shows decision controls only for pending rows whose request, chain, and current context are trusted. The current Studio routes are:

- `GET /approvals/requests?agentId=<id>&query=<requestId-fragment>&status=<status>&actionClass=<class>&riskTier=<tier>&effectiveMode=<mode>&createdAfter=<timestamp>&createdBefore=<timestamp>&order=<newest|oldest>&limit=<1-200>`
- `GET /approvals/requests/:id` (also says what a yes does and what became of the call; see [What the answer says](#what-the-answer-says))
- `GET /approvals/requests/:id/view` (the same read without observing the expiry, so it writes nothing; the open request uses it to check for changes)
- `POST /approvals/requests/:id/decide` (an optional `esign` object signs the decision; see `docs/ELECTRONIC_SIGNATURES.md`)
- `GET /api/approvals/:agentId/:approvalId/signing-statement?meaning=<id>` (the statement a signed-in user signs)
- `POST /approvals/requests/:id/cancel`
- `GET /agent/approvals/:id/status` for lease-scoped agent polling

Decision values are `APPROVE_EXECUTE`, `APPROVE_SIMULATE`, or `DENY`. Unknown values, conflicting modes, extra fields, malformed JSON, stale sessions, revoked users, changed roles, and terminal requests fail closed.

If AMC cannot show a recorded call in full, Studio refuses both kinds of approval from a browser session with HTTP 409 and `APPROVAL_CALL_INCOMPLETE`. You can still say no. To inspect the request in a terminal, run `amc approvals show <requestId> --agent <agentId>`. The command does not reveal withheld arguments.

## Lifecycle Delivery

To tell reviewers in Teams, sign in as the owner on the computer running AMC. Open **Connections**, then **Messages to people**. Under **Add a Teams channel**, enter the private workflow address and a name. Choose events and press **Show me what changes**. Check the destination and choose **Save this channel**. Use **Send a test message** on an enabled channel and check Teams. People decide in AMC. For terminal setup, use the steps below.

Run `amc integrations init`, store channel credentials in Vault, configure routing in `.amc/integrations.yaml`, sign the edited file with `amc integrations sign` (owner mode; `init` leaves an edited file as it is), then verify with:

```bash
amc integrations verify
amc integrations status
amc integrations test --channel <channelId>
```

The existing integration router handles these events:

- `APPROVAL_REQUEST_CREATED`
- `APPROVAL_DECISION_RECORDED`
- `APPROVAL_QUORUM_MET`
- `APPROVAL_DENIED`
- `APPROVAL_CANCELLED`
- `APPROVAL_EXPIRED`
- `APPROVAL_CONSUMED`

Each versioned notification contains only the opaque request ID and digest, action class, risk tier, requested/effective mode, creation/expiry timestamps, lifecycle status, quorum counts, and relative authenticated review path. It is explicitly `notificationOnly: true` and `proofEligible: false`.

Delivery uses the existing HMAC signature, Vault resolution, ordered queue, retries, dead letters, delivery journal, and signed ledger receipt path. Every queued row binds its fixed channel, event, agent, payload digest, sequence, retry limit, and creation time with an auditor signature; payload or routing metadata tampering is dead-lettered before any network call. Studio drains due rows on startup and each scheduler tick, and terminal journal/dead-letter finalization is idempotent across restarts. Queue and journal records retain a destination hash and normalized error code, not a destination URL, Vault reference, shared secret, or raw transport error. The shared HMAC secret is never sent as a header.

Studio persists and delivers `EXPIRED` when an authenticated detail/status read first observes expiry. Successful ToolHub execution delivers `CONSUMED`. Persist-before-notify and serialized transition checks prevent duplicate expiry delivery, and a consumption artifact is accepted only when its signed embedded request and agent IDs match the addressed path.

## Failure and Remediation

| State | Meaning | Operator action |
| --- | --- | --- |
| `DELIVERED` | At least one routed channel returned success and signed evidence was written. | Review in Studio; delivery does not authorize execution. |
| `QUEUED` | A routed channel failed this attempt but remains inside its signed retry window. | Leave Studio running or restart it; the durable queue resumes automatically. |
| `SKIPPED` | Every route was disabled or absent. | Enable and route a signed channel, or use Studio/CLI directly. |
| `FAILED` | A routed delivery did not complete. | Inspect `amc integrations status`, retry/dead-letter state, and channel health. |
| `BLOCKED` | Request/context or Integrations integrity failed. | Repair and re-sign the named configuration; never bypass the approval. |

A failed, duplicated, reordered, expired, or replayed notification cannot approve or execute an action. Missing or tampered request, decision, consumption, approval policy, action policy, tools, budgets, or Integrations evidence remains denied by default.

## Security properties

- Auditor signatures protect requests, decisions, consumption records, policies, and delivery evidence.
- Quorum enforces allowed roles, distinct users, expiry, and requested mode.
- Every approval request raised outside A4 records its initiator (P1-78): the authenticated Studio user (`agent:<id>` for an agent token), the API caller, a native task's session principal, an operator resolution's operator, an audit evidence request's requester (kept as `sha256-16:<hex>`), or for a CLI command the OS user, which is self-reported and can only refuse that same user id's approval. Where the class's rule requires distinct users (`requireDistinctUsers` on the signed request or in the signed approval policy), the engine refuses the initiator's approval ("initiator cannot approve their own request") and the quorum never counts one; the initiator's denial still denies. A single-user class still counts the initiator. The initiator is read only from the signed request; the binding digest leaves it out, so a request digests the same with or without one. `createApprovalForIntent({ initiator })` stays optional for A4, which enforces its own exclusion.
- Execution rechecks intent, tool, action class, work order, policy, tools, budgets, and lease bindings.
- Session revocation, user status, and current roles are revalidated on every authenticated request.
- Hosted workspace sessions preserve their mapped roles through the proxy; client bootstrap-admin headers are stripped and logout revokes the tracked session.
- HTTPS responses set `Secure` on session cookies; local HTTP development remains supported.
- Notifications are pointers to authenticated review, never approval credentials.

## Audit Events

- `APPROVAL_REQUEST_CREATED`
- `APPROVAL_DECISION_RECORDED`
- `APPROVAL_QUORUM_MET`
- `APPROVAL_QUORUM_FAILED`
- `APPROVAL_DENIED`
- `APPROVAL_CANCELLED`
- `APPROVAL_EXPIRED`
- `APPROVAL_CONSUMED`
- `APPROVAL_REPLAY_ATTEMPTED`

These events remain observable through AMC's signed ledger and approval hygiene summaries.
