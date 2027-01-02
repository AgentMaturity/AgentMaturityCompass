# Chat in AMC Studio

Open a new **Chat**. Press **Only this chat** and choose **A folder** when available, or use **Find** to open **Run a task with files** (`/console/chat?chat=new&folder=1`). Existing `/console/native-tasks` bookmarks lead to Chat. In **Task settings**, choose an agent by name if several are available. Choose an AI. Open **A folder** again to review access and set a step limit. Press **Use these settings**. Pro also offers **Check setup** and optional checks. Write the job and press **Send**. Return through the chat list. When finished, open **More for this chat** at the top and choose **Close and verify** to check the record. Read the answer separately for mistakes. AMC records the conversation in its evidence ledger. No DSH or Pi installation is required.

For a terminal example, run `amc agent-loop run "Check the recording path." --provider stub --tools none`. For a conversation, open **Chat** or run `amc chat`.

When **Which AI should answer?** opens, choose **Look first, with made-up answers** to try the workflow without a key or a charge. This exercises recording and task controls; it does not produce a real model answer. A demo chat can use this mode with no tools. A local chat can also use an available AI without an account. Sign in as an owner or operator for workspace tools.

## Connect a model

As the local owner, open **Connections**. Choose **Connect an AI** if you have none yet. Otherwise, choose **Connect something**, then **An AI**. Choose **Paste a key**. In the terminal on the same computer, `amc credentials set ANTHROPIC_API_KEY` prompts for a key without showing it. The server can also read its environment. The local route `POST /api/v1/a4/connections/keys` saves a key too, for the owner signed in on this computer. AMC tests the key when the company supports a test. Otherwise, the first question tests it. See [Saved model keys](VAULT.md#saved-model-keys) for the rules. Do not enter a secret into the task prompt. The page displays configuration metadata, never the credential value. Studio native tasks use the server environment and managed credential store; they exclude both project and user `.env` files.

To see how much money is left, open the AI on **Connections** and press **What is left?**. OpenRouter and DeepSeek tell AMC. For the others the page leads to the company's own page. With "Pro", the setting "Ask what is left when I open an AI on Connections" (`amc settings set ai.show-left on`) asks by itself each time you open such an AI. In the terminal, use `amc usage --left`.

"Which AI works best for me?" on **Connections**, with "Pro", counts your own chats: answers, requests without an answer, the usual wait, the cost, and how often you took the answer of an AI when two answered side by side. AMC names no winner, and says "Too few to say" below five such questions. Nobody else sees your numbers there. `amc usage --by model` counts the whole workspace.

A ChatGPT plan works for a chat of words on this computer. A Claude plan works only in Anthropic's own program, Claude Code, and AMC can watch it there. A Google plan does not work in AMC.

Select an AI company, and supply a model ID your account can access. Checking setup makes no request to the company. A saved key may still fail. The first answer tells you whether it works. Submitting a real task can incur provider charges. Browser requests cannot override provider origins, the native process command, environment variables or credential paths. For explicit operator-controlled custom provider origins, use the [native CLI workflow](NATIVE_AGENT_WORKFLOW.md).

The selected agent remains attached to the task after creation. Its tools and approvals do not follow later changes to Studio's default agent. Another user or agent cannot adopt the task by knowing its ID.

### Which model answered

A company can answer with another model than the one you asked for, for example with a dated version of it. AMC records the name that the company gives with each answer. With "Pro", it stands below the answer: "Asked: claude-sonnet-5. Answered: claude-sonnet-5-20261101. This is the name that Anthropic gave." The page of the agent shows it for the last answer, and `amc agent-loop verify <session-id>` lists each pair. It is the word of the company. AMC cannot check it. When a company gives no name, AMC says so. Answers from before this version show no line.

When a company says that it will switch a model off, AMC warns you on **Connections** and on the page of the agent. AMC learns the day only when somebody looks at the list of models, for example with **Look for its models** on **Connections**, and forgets it when it stops.

## Choose what the task may access

**Only this chat** (`none`) lets the model use the prompt and its recorded conversation. It cannot inspect your project. With any of these choices the model also gets the lines that you told AMC about yourself, except lines about tools, while they are on ([About you](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/ABOUT_YOU.md)).

**The web** (`web`) lets Claude or OpenAI Responses look things up using your API key. Your question goes to the AI company. Each search costs about one US cent plus the text the company reads. An answer can use up to three searches. The AI may answer without searching. A failed search or a short list of sources is a reason to check the answer yourself.

Sign in to a workspace account first. The search runs at the AI company. Nothing runs on your computer and no file goes along, so in an ordinary workspace your choice in the chat is enough. It stays off when an owner stopped network access, when the rules of the agent say that reaching the network never runs or asks first, when your organisation keeps it off, or when AMC cannot check the signed rules. In a regulated workspace it is off until the signed house rules let `NETWORK_EXTERNAL` run. AMC checks again before every request, also in a chat that is already open. Open a new chat to work in a folder, even if you change the AI or copy this conversation.

The options response describes availability, the reason and any cost in `providers[].web`. Send `tools: "web"` with no folder permissions, checks or detached execution. Read `events[].web` on the committed assistant text for the company's sources and search charge. The company supplies the titles and addresses. AMC keeps up to 40 pages in the list and counts any others. Show citations as visible links and titles as plain text. Open a page only on a click, without a referrer or access to the opening window. Never load an image from an answer.

**A folder** (`workspace`) shows the actual signed tool scope: paths, denied paths, hosts, commands and any native Linux sandbox writable directories. For a new task AMC saves the displayed configuration digest and the available tool names. An A4 plan can select fewer tools. Earlier task records keep their original identity. A changed scope requires a new task after review; an existing task cannot silently acquire new grants.

Workspace tools require valid signed configuration and an approval policy with a nonzero quorum for high-impact writes. A task's pending approval links open the existing approval inbox, where authorized reviewers see the real request and its digest. Task output cannot approve itself. Existing roles, distinct-reviewer rules and quorum remain in force. Merely displaying an approval card does not authorize an effect.

Under an active compiled plan whose `identity-binding` requires an agent lease (`L0-IDN-01`), Studio mints a signed lease for each workspace-tools runtime it starts or resumes, hands it to that runtime alone and revokes it when the runtime stops and at archive. Such a task does not start when the active plan does not verify or no lease can be minted, for example because the lease signing key is unavailable; the task shows the reason. See [compiled-plan enforcement](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/catalog/COMPILER.md#activation-and-enforcement).

A chat cannot grant itself tools or raise limits. An owner can change the daily defaults in **House rules**, or use **Apply budgets** on [Budgets](BUDGETS.md). In **Connect something**, choose **A tool for agents**, then a folder or a web address, look at the change and sign it with your password. **Another program** adds a tool program. See the [tool instructions](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/PLUGINS.md#connect-a-tool-or-message-channel). See [native shell confinement](NATIVE_SANDBOX_UBUNTU.md) before enabling shell execution.

You can use a read-only workspace policy for repository review. The native runtime accepts a signed subset such as `fs.read`, `glob` and `grep` with matching `READ_ONLY` action classes; editing and shell tools need not be granted. In Pro, **Check setup** shows whether the AI can only read files. Open **A folder** and expand **Permissions and limits** to see each tool and its restrictions. Studio still requires its configured approval quorum for each workspace tool call. To change an existing policy, review its entries and path restrictions on the host, then use `amc tools sign`; resetting all tool defaults is unnecessary.

### If Studio cannot end a temporary permission

A task that uses workspace tools may need a temporary permission called a lease. If Studio says it could not revoke one, leave the task paused. Ask the workspace owner to check that AMC can read and update its signed list of revoked permissions. The permission may remain active after you close the app.

After the owner restores access, refresh the task. Choose **Go on after a break** for an open task, or **Close for good** for a closed one. If the start stopped before Studio attached a session, choose **End temporary permission**. Studio checks the earlier permissions before it lets the task continue or finish archiving. It keeps their IDs in the signed task record so it can retry after a restart. A competing request to resume cannot take permission away from a running session.

Check the recorded messages before you send another prompt. Resume does not replay it.

## Select public validation checks

An operator can make named checks available through `AMC_NATIVE_VALIDATION_CONFIG`, pointing to an explicit host JSON file. Programmatic Studio service composition can set `validationConfig` instead. Use the [native public-check configuration](NATIVE_AGENT_WORKFLOW.md#public-task-validation): schema version 1, one through eight checks, each with an ID, public title, command and bounded timeout. This configuration is operator input, not model-generated instructions or a hidden benchmark oracle. Its file path and commands are not returned to the browser.

In **Pro**, open **A folder** again. Under **Check the work with**, select the checks and press **Use these settings** before sending your message. None are selected automatically. A file digest check needs `fs.read`. A command check needs `bash`. Both require the selected tool in the signed scope and the existing approval quorum. Demo and no-tools tasks cannot select them. Check selection creates no tool grant, and checks use the same policy, budget, sandbox and approval pipeline as native tool execution. They run sequentially after a normally completed model turn, without an automatic repair loop. A check's timeout cannot extend Studio's ten-minute turn deadline.

Studio pins the exact configuration-file digest and ordered check IDs in the signed task descriptor. Every follow-up and resume keeps that selection; a changed or unavailable configuration requires a new reviewed task. The browser accepts IDs and the displayed digest, never commands, config paths or environment overrides. Existing tasks created without validation keep that setting after restart. AMC hides the checks when none were requested.

Under **Checks**, read the result beside each title. Look for **Passed**, **Failed**, **Waiting**, **Ran out of time**, **Unavailable** or **No result recorded**. Check the exit code and reason when shown. Check the answer and evidence separately. A model ending `complete` can still have failed checks. Denied, canceled, timed-out, missing or unauthenticated check results never become a pass; an earlier turn's pass is not reused while a new admission awaits evidence.

Open **Check output** to read the available result. AMC checks its complete bytes against the signed digest before decoding or redacting the display. Displayed output is escaped, secret-redacted and capped at 16 KiB per check; shortened output is labeled. Pruned, unreadable, non-text, mismatched or over-2-MiB payloads are withheld with an explicit message and event reference. The displayed digest identifies original payload bytes, not redacted text. Use runtime records for evidence beyond this display bound. Passing the selected public checks establishes only their assertions, not general coding quality or full task correctness.

## Continue, cancel and recover

| Control | What happens |
|---|---|
| Send | Records one admission, then executes one bounded native turn. Wait for the previous answer to finish before sending another message. |
| Stop | Requests cancellation of the currently displayed revision. Inspect the ending reason; a canceled task is not a successful result. |
| End temporary permission | Checks and ends a permission left by an interrupted start. It does not send a prompt. |
| Pause this chat | Releases an idle native writer while retaining an eligible session for later continuation. The signed file of the chat keeps that you paused it. Until you send a message or choose **Go on after a break**, nothing goes into it [by itself](#a-chat-that-you-paused). |
| Go on after a break | Reopens your signed, unsealed session under the same agent and scope, and ends your pause. It never replays an uncertain prompt automatically. |
| Close and verify | Seals an idle session and checks native evidence. A sealed session cannot resume. |
| Verify evidence | Checks released/closed evidence without creating a new model turn. When newer records came after a check, the chat says so, and this checks again. Other open ledger writers can prevent complete verification. |
| Close for good | Removes an eligible closed task from the current list while retaining its signed descriptor, request identities and native evidence. Active, uncertain or unsealed tasks cannot be archived. |
| Open “Put away” | Shows the chats that you put away ([Your chats](CHATS.md)), and below them the closed ones for inspection: archived tasks, stopped starts, and chats that go on in a new one. Archiving does not make a sealed session resumable. |
| Refresh status | Checks the current state after a disconnected or uncertain request without sending it again. In Pro you can also refresh a confirmed answer. |
| Retry original submission | After a successful status refresh leaves admission unconfirmed, explicitly resends the original request and identity. Edited draft text is preserved for a later submission. |

The activity view displays authenticated, committed updates. It does not show an answer word by word; an API client can, see [Live words of an answer](#live-words-of-an-answer). Task ending reasons and evidence verification are separate: a recorded answer can be wrong, and workspace-key consistency is not an external trust anchor.

If a request loses its response, keep the draft and refresh status. The browser retains its request ID and does not automatically submit a replacement. A conflicting request ID or stale revision produces a conflict response. After a Studio restart, eligible tasks appear released. The next message [starts the chat again](#a-message-starts-the-chat-again), and **Go on after a break** does it without a message. Uncertain prior admissions are flagged rather than replayed.

When a successful refresh still cannot confirm the request, **Retry original submission** becomes available. It resends the original task or follow-up, including its original choices and revision, using the same request ID. An already admitted request returns its existing task without running another turn. A request that never arrived can then be admitted normally. When it was a message that went out by itself and you paused the chat in the meantime, your press counts: the page sends the same words as your own message. A later edit in the draft is never included in this retry, and remains after acknowledgement. Repeated network failures require another refresh and explicit retry; an unreadable response or server error remains unconfirmed.

Retry stays bound to the original agent, workspace and sign-in. It cannot move a task into another account or acquire changed grants. The pending request lives only in the current page; no prompt or credential is saved to browser storage. Keep the page open while resolving an uncertain admission. Reloading discards its in-memory request and draft; first inspect your task list before making a replacement submission.

The original request may have succeeded even if AMC refuses the retry. A sign-in, ownership, rate-limit or policy refusal can happen before Studio looks up the earlier admission. The page therefore keeps that request unconfirmed, preserves your draft and requires another successful refresh before an explicit retry. A failed setup refresh also leaves **Refresh status** available so a temporary outage cannot strand the pending request.

Resume checks the signed native session and recorded ledger prefix even while Studio's unrelated gateway session is still open. It does not classify that incomplete archive as fully verified. Existing signatures, present seals, native identity and writer ownership remain admission requirements; complete cold verification remains a separate operation.

When a managed native runtime exits but Studio is still running, **Refresh status** in Pro
now reconciles the obsolete client only after actual process closure and in-flight
work settlement. It reports the failed runtime rather than pretending that an
idle-looking handle is still usable or that a signed release succeeded. Eligible
sessions can then be resumed without restarting Studio. No inspection or refresh
replays a prompt, approves a tool, clears an uncertain submission, resets a budget
or starts a replacement session.

Resuming a chat reconstructs only Studio's own native approval and public-validation
bindings under the task's original execution settings. Changed approval/tool/
validation composition cannot be silently adopted, including on SQLite. Current
signed policy, quota, owner/revision and browser controls still apply. A new turn
requires a new explicit submission and any newly required signed approvals;
earlier approvals are not permission for another call. Arbitrary external
callbacks, parent-stopped sessions and delegated children without their original
controller remain refused. An exited ACP process alone does not settle unknown
tool side effects; inspect the recorded outcome and accounting before continuing.

### A message starts the chat again

An API client does not have to resume a chat. `POST /api/v1/native-tasks/:taskId/turn` does it when the chat was released, was idle too long, reached the end of its time, or lost its process, and after a restart of Studio. It makes the same checks as **Go on after a break**, waits until the chat is ready and then sends the message. A chat whose process has less time left than one whole answer may take gets a new process first, so that the answer can be finished.

Studio never sends an earlier message again. After an answer that was lost, the next message goes on from what the record holds. When AMC saw its own program end during an answer, it can recover that chat straight away. If another copy of AMC owned the interrupted answer, wait a minute from the last entry in the record. Then send your message again. A program that is still writing keeps the chat.

When the chat cannot start again, the message is not sent, and the answer says why and what to do. The code is `NATIVE_RESUME_REFUSED` when the chat could not start again. If you stop it while it starts, AMC releases it and the message returns `NATIVE_START_CANCELLED`. A second message during startup returns `NATIVE_TURN_BUSY`. A closed chat answers `NATIVE_TASK_CLOSED`, an archived one `NATIVE_TASK_ARCHIVED`.

### A chat that you paused

Studio lets a chat rest by itself, for example after 15 minutes without a message or when another chat needs its place. That leaves no mark, and the next message starts the chat again. When you choose **Pause this chat**, the signed file of the chat keeps it, and the view of the chat has `pausedByPerson: true` in every window, also after a restart of Studio.

Some messages go out without a press while the page is open: a question of `/every`, a message that waited for the end of an answer, the next message for a list or a research, a question that waited until its AI was free, and an answer that another AI takes over. They carry `byItself: true`. A paused chat refuses them with `NATIVE_CHAT_PAUSED` before Studio starts anything. The page then says that you paused the chat, `/every` ends, and a message that waited stays in the list. Your own message ends the pause, and so does **Go on after a break**.

For an API client, `POST /api/v1/native-tasks/:taskId/release` without an `intent` is the pause of the person. Send `intent: "rest"` when the client only makes room. `turn`, `fork` and `resume` take `byItself: true` for what nobody pressed for, and a `fork` with `takeOver` counts as such.

### The name of a chat

Every chat has a `title`: the first words of its first message, at most 60 characters. When you start a chat, the first reply from Studio may still say “New chat”. Read it again after the first message is recorded to see its name. `POST /api/v1/native-tasks/:taskId/title?agentId=...` with `{title}` gives it another name of at most 80 characters on one line. A joined emoji counts as one character. A name needs a visible character and cannot contain controls that change the writing direction. An empty text brings the first words back. A name is not a message, so it does not change the revision, and a closed or archived chat can get one too.

Studio reads the first words from the recorded message and does not store them a second time. It locks a given name with the key that locks the messages and keeps it in the signed file of the chat. When retention has removed the words of a chat, Studio no longer shows the given name, and it takes that name out of the file the next time it lists the chat. A backup made before that still holds it. A secret in a name is hidden, as it is in a message.

The list of chats does not check the record of each chat. A row says so with `history.status: "not-read"`, and its `canResume` is false. Read one chat to have its record checked. Rows of chats that are writing or wait for a decision, of background tasks, of reviewed examples and of tasks with validation checks are read in full.

### Going on with another AI

`POST /api/v1/native-tasks/:taskId/fork?agentId=...` with `{clientRequestId, expectedRevision}` starts a new chat whose signed record names the old one. Add `words: true`, and the new chat also begins with the conversation so far. `provider`, `model` and `maxTokens` choose the AI that goes on. Without them it is the AI of the old chat. Another AI company needs a `model`; the local stand-in takes none. The new chat keeps the tools and the validation checks of the old one. `tools: "web"` or `tools: "none"` switches the web on or off in it, with the checks of a new chat that uses the web. A chat that works in a folder refuses `tools` with `NATIVE_FORK_FOLDER`. Older chats keep their original limit of 1,024 tokens. A copy with the same AI keeps that limit too unless you choose another number.

The new AI reads the messages of the person and the finished answers, as plain text. It does not get the thinking of the old AI, its instructions, or its own marks in an answer. When an answer was stopped or broke off, the message goes along and the piece of the answer does not. What an answer said before it asked the person something, handed over a plan or reached its number of steps goes along. With the next message, the company of the new AI receives the whole copied conversation.

`upTo` is the number of the last message to copy, with its answer. `0` copies nothing. The events of a chat carry this number: an event of kind `user` has `message` where a new message of the person begins. A picture or a text that belongs to the same message has none.

With `words: true` AMC copies only words. A part of a chat in which a tool was used, or that holds a picture, a sound or a file, is refused with `NATIVE_FORK_UNSUPPORTED_FORMAT`. A smaller `upTo` can leave that part out, and `stepsStay: true` copies the words around it. With `whole: true` AMC copies the steps and the pictures too. When it cannot copy them for the AI that goes on, or when AMC stopped in the middle of the last answer, the new chat gets the words, and the steps and pictures stay in the old one. While an answer is being written, only the part before it can be copied. Anything more is refused with `NATIVE_TURN_BUSY`.

The new AI goes through the checks of a new chat: the right of this person to use it, its key and its model. A refusal of these checks starts no chat and leaves the old one as it was.

With `replaces: true` the new chat takes the place of the old one. When the new chat is ready, the old one ends, names the new one in `continuedBy` and leaves the list. It takes no more messages (`NATIVE_TASK_CONTINUED`). A name that the person gave goes along. The record of the old chat stays as it is and can still be read and checked; the list shows it with `includeArchived=true`. AMC closes that record when the old chat was still running. When it was released, resume it first, then choose **Close and verify**. When all places are taken, the old chat gives up its place first. If it gets another message while the copy starts, both stay in the list. If two windows replace it together, one copy takes its place. The other stays in the list and its `error` explains what happened.

To try message *n* again, or to change it, go on with `{words: true, upTo: n - 1, replaces: true}` and send the message as the next one of the new chat, whose revision is 1.

## Capacity and retention

Studio runs up to four chats at once in a workspace. AMC checks the request before releasing a chat. When all four places are taken, your own chat that has been idle longest gives way first. Only when none of yours can give way does AMC release another person’s idle chat. Its next message starts it again. A command that still ran in the background ends with its chat. `GET /api/v1/native-tasks/{taskId}/background` then names it in `gaveWay`, until that next message. In a JSONL workspace only one chat can write to the record, so there the idle one gives way at once. A chat that is writing or waits for a decision keeps its place, and so do background tasks and reviewed examples. When nothing is idle, the new one is refused with `429` and `NATIVE_CAPACITY`, and nothing was started.

AMC gives the AI company two minutes to begin replying and three minutes for the first data. An AI on this computer gets five minutes for each. After silence AMC tries once more within the time left. When the service is busy and names a pause, AMC waits that long before it asks again, up to a minute, or up to the pause that you chose with `chat.longest-pause`. The chat shows how long no word has come, why AMC asks again, in how many seconds, and which try it is. When the signed number for one minute is used up, the chat says so and AMC goes on by itself. The task carries the same facts in `waiting` while an answer is being written: `since`, or `again` with `reason`, `words`, `attempt` and `of`. A wait for the signed number of one minute counts as no try. After an hour of work AMC stops the answer. The words already recorded stay in the chat. Send a message to go on.

### Steps for one answer

One step is one request to the AI, for example to read a file. An answer may take 128 steps. Then AMC stops it and says so, and **Go on** lets the AI go on. To choose another number, from 1 to 256, open the box beside the message box that says how the AI works here. It counts for that chat, and **Use for all new chats** keeps it. `amc settings set chat.steps 128` does the same from the terminal, also for `amc chat`, and `amc chat --max-steps 128` counts for one run. In a chat that has already begun, a change starts a copy of the chat, as with the other settings there. A chat keeps the number that it began with, so one from before this version still has 8.

A program that starts a chat through the API and names no number gets 8 (`limits.steps` in `GET /api/v1/native-tasks/options` is the number for a person, `limits.maxSteps` the most).

A chat whose record holds more than 32 MiB cannot be opened any more. That is about 480 steps that each read a page. AMC then says "This chat has grown too long for AMC to open. Its record is whole. Go on in a new chat." In the API its `history` has `tooLong: true`, and a message is refused with `NATIVE_CHAT_TOO_LONG`. AMC can still make a copy that begins with a short form or with the questions and answers, as long as the record holds at most 64 MiB. Above that a copy is refused with the same code.

### Other limits of an answer

Studio allows one answer at a time in a chat and up to 64,000 output tokens per request. The setting `chat.max-tokens` gives a new chat about 3 pages (2,048 tokens), about 10 pages (8,192) or as much as the AI can write, up to 64,000. The settings `rules.repeats` and `rules.refusals` stop an answer sooner when the AI repeats a step or is refused; both take only numbers up to AMC's own 5. A task that names neither a token limit nor a length gets the one `amc chat` uses: 16,384, 32,768 when the AI thinks hard and 64,000 at the highest level; 512 for the local stand-in. It is never more than the model writes, the folder leaves, or a quarter of what the model reads at once when the company's list names that ([how AMC chooses](NATIVE_PROVIDERS.md#room-for-thinking-and-the-answer)). A reviewed A4 example keeps one step, 1,024 tokens and two minutes. Any other turn may work for an hour; time it spends waiting for a person's approval is not counted, because that wait is bounded by the approval's own expiry. Studio pauses that clock only while the approval the runtime names is one of the task's own pending requests in the signed approval store, with the expiry the runtime claims; anything else counts as work. All waits of one turn together are capped at the longest approval lifetime the workspace allows plus one minute (never more than 24 hours), and a tool call running beside a waiting one keeps the clock running. While it waits, the runtime confirms it is alive every 15 seconds, and a runtime that stops confirming for 45 seconds is stopped as unresponsive, with that reason on the task. Idle native writers release after 15 minutes, and a live task process is limited to three hours: when that time ends first, Studio stops the runtime. The next message uses the same process while it still has the time of a whole answer, and starts a new one after that. A signed plan can allow a shorter pass for tools. Then the process lives as long as that pass, and an answer has a third of it. `limits` in the options names both times. After any failed or stopped turn, Studio reads the session's approval requests again and withdraws each one still pending; the task names the requests it withdrew, says that none was left pending, or says the requests could not be read. Resume the task to continue. The task page shows "Waiting for approval from <who>, expires <time>", and the runtime's stop time when it comes before the expiry. A prompt refused by a workspace hook says whether the hooks file is not trusted on this machine (`AMC_PROMPT_HOOK_UNTRUSTED`) or a hook said no (`AMC_PROMPT_HOOK_REFUSED`), with the next step and no local path. A chat that was given lines about you also stops when one of its AIs may not get them now (`AMC_ABOUT_YOU_REFUSED`). One message takes 256 KB of words in UTF-8, together with the text of up to 20 files. A detached task takes 16 KB, because its question stands in one signed row. A picture may have 5 MB, and twenty pictures with 7 MB together fit into one message. A PDF may have 7 MB and counts as one of the twenty. It travels as an `image` part with the type `application/pdf`, to Claude, Gemini and OpenAI Responses only (`imageMimeTypes` of each AI says so). AMC sends the whole file, also its author and title, and does not read it. A direct PDF attachment to another AI, an invalid PDF or a PDF sent alongside audio is refused.

For other AIs, Chat can extract text on this computer first. Check `pdfWords` in the task options. `POST /api/v1/native-tasks/pdf-words` returns text from up to 200 pages. On a Mac, a scan can supply pictures instead when `pictures: true`. Read what the AI will receive before sending.

A sound file may have 4 MB. One request takes 12 MB. The options name these sizes in `limits.maxPromptBytes` and in `input` of each AI. Every question sends all pictures of the chat again, so before a new one goes out the oldest leave the memory of the AI: above 12 MB for Gemini, above 20 MB for the others, and above 20 pictures for Claude. They stay in the chat and in the record. Your pictures stand encrypted on this computer, in the folder of the workspace, and other users of this computer cannot open them. They stay until an owner takes old ones away with `amc retention run`. AMC keeps each picture twice, so 50 pictures of 5 MB take about 580 MB. A message above its size is refused with `NATIVE_INPUT_TOO_LARGE` and both sizes. In a chat with a folder, a longer text works better as a file: the AI reads it in parts.

A chat can stop at a price or at a number of tokens (settings `chat.stop-usd` and `chat.stop-tokens`). AMC counts over the whole chat and stops after the step that passes the number, so the last step can go over it. The task then has `stop: { condition, at, holds: true, more }`, and the next message is refused with `NATIVE_CHAT_STOP_REACHED`. `POST /api/v1/native-tasks/:id/go-past` with `{ "expectedRevision", "how": "more" }` adds the number that the person chose at first, and `"how": "none"` takes the limit away. When AMC cannot tell what a step used, it stops too (`unmeasured`). A limit that the organisation set stays. A price needs an AI whose price AMC knows.

After an answer the task has `near: { what, percent }` when a limit of the day, or the price of the chat, is used up to the percent that the person chose (setting `limit.notice`, 80 when nobody chose). It is kept only while this Studio runs. A message is refused with `NATIVE_MONTH_USED_UP` when the person's own limit for a month (`limit.month-usd`) is used up, and with `NATIVE_MONTH_UNCOUNTED` when AMC cannot check the records of the month. An answer that stopped at what was left of it has `stop.condition: "month"`. `memory.long` lists the answers with more than eight steps. `memory.answersLeftOut` gives the number of older answers omitted for each message that needed room. A row with `shortForm: true` also marks an omitted short form. [The chat and record keep all the answers.](CHATS.md#when-the-ai-runs-out-of-room) `cleanup` is there only when something did not end cleanly as the program behind the chat was stopped: up to three sentences, about the writer of its record, the program itself or its temporary permission. It is kept only while this Studio runs too.

The service shows the newest 2,048 events of a chat, at most 8 MiB of event text. **Show earlier answers** at the top of a longer chat brings the part before. In the API that is `GET /api/v1/native-tasks/{taskId}?before=<position>`: the newest events before that `cursor`, and `truncated` says that older ones remain. AMC cannot delete the words of a chat with a very long message or a large file yet: it says so and offers to close the chat for good. A private chat refuses such a message before it goes out. A ring under the message box shows how full the memory of the AI is, from half full on. In the API `memory` of a task names the tokens of the last request (`used`), the tokens that the AI can hold (`size`) and each short form that took the place of an older part (`shortened`). `GET /api/v1/native-tasks/{taskId}/memory` adds up what fills it, and `?short=<summaryEventId>` reads one short form. **Shorten now** asks the AI for a short form as a normal answer. **Use it** under that answer calls `POST /api/v1/native-tasks/{taskId}/shorten` with the revision and the number of that message. The work of the AI before it leaves the memory, and each piece that leaves has a signed row. The words of the person stay, except pasted texts of more than 16 KB. `memory.placed` names the last message whose short form is in its place. The settings `chat.shorten`, `ai.memory-size` and `look.memory` change when AMC shortens, the size of an AI that AMC does not know, and the ring. An event larger than 8 MiB stands only in the record. The service keeps 100 messages per chat (`limits.maxMessages` in `GET /api/v1/native-tasks/options`) and 256 current chats. The signed record of one task is never written above 32 KiB. A stopped approved example with no session attached releases its place. Its signed request stays available by ID or through **Show archived chats**. The task has no session to archive or resume. A separate runtime can have opened a session before cancellation reached it. The browser labels a partial transcript when earlier updates are missing. Display retention does not replace or weaken the native evidence verifier. Reaching capacity refuses new admissions; it does not silently delete signed history.

Use **Close and verify**, then **Close for good** to free a current-history slot. Archival authenticates the sealed native history and keeps the signed descriptor and every admitted request identity. It does not delete evidence, change a verification verdict, replay a turn or make the closed session resumable. Active operations, uncertain admissions, unsealed sessions and untrusted history must be resolved before archival. Under an active compiled plan, archival also revokes the task's lease and refuses (`NATIVE_LEASE_UNREVOKED`) while the signed lease revocation store does not verify or cannot be signed; nothing is archived then. Choose **Open “Put away”** to inspect retained history. A damaged archived descriptor still causes a trust refusal; hiding it from the current list does not bypass authentication. History lookup and duplicate detection scan retained signed descriptors, so their cost grows with the archive.

## API clients and hosted workspaces

The typed API is `/api/v1/native-tasks`; Studio's `/openapi.yaml` reference documents options, listing, committed updates, submissions and revision-bound controls. See [API surfaces](API_SURFACES.md) for the public reference. Responses use `{ok: true, data: ...}` and `Cache-Control: no-store`. A `202` means admission or cancellation was recorded, not that a task succeeded.

Use `POST /api/v1/native-tasks/:taskId/steer?agentId=...` with `{expectedRevision, text}` while a task is running. The authenticated task owner can send up to four steering messages per turn. Each message uses the normal task text rules and fits within 16 KiB of UTF-8. AMC applies an accepted message after the current tool call and before the next model request. The task keeps the same revision and approval rules.

A `200` response describes the outcome in `data.status`. A `consumed` response gives the turn number and the signed `requestEventId` that included the text. A `refused` or `not-consumed` response gives a reason and the turn number when known. A `pending` response (turn `null`) means the message was sent and the agent had not read it within 10 seconds, because the turn is on a tool call or waiting for an approval; the agent reads it at its next safe point, and the task's conversation shows it then. If the turn ends first, it is not used. A message left over when its turn ends cannot carry into another turn. After a transport error, inspect the session evidence before sending again.

Signed steering rows store a stable SHA-256 reference for a task owner ID that contains spaces, non-ASCII characters or terminal controls.

Options includes the public `validation` catalogue. Creation may include `validation: {configSha256, checkIds}`; follow-up and control requests cannot change it. Task views expose `validationSelection`, the authenticated `validation` result and bounded `validationOutputs` separately. An absent selection is not an empty passing check set.

`POST /api/v1/native-tasks/:taskId/archive?agentId=...` accepts only `{expectedRevision}` through the same owner, origin and CSRF controls as other mutations. `GET /api/v1/native-tasks?agentId=...&includeArchived=true` includes archived tasks and chats that another chat has replaced; omitting the flag or using `false` returns the current list. Task views expose `archived` separately from the closed lifecycle state. Exact previously admitted submissions still resolve to their retained task without executing again, including after a Studio restart.

Mutations require `x-amc-native-intent: task-workspace-v1`. Human session-cookie clients must also send `x-amc-native-csrf` from the options response or `/auth/me`, plus an `Origin` matching the configured browser origin and request host. Keep the proof out of URLs. Bootstrap admin-token clients may omit Origin and CSRF, but must send the intent header; supplied origins are still validated. Agent tokens and leases cannot act as human task owners.

The same intent, origin and CSRF requirements protect the approval decision/cancellation aliases: `/approvals/:id/approve`, `/approvals/:id/deny`, `/approvals/requests/:id/decide` and `/approvals/requests/:id/cancel`. Existing Studio UI clients attach this proof automatically; custom cookie clients must update before using these mutations. Local demo sessions cannot approve, execute commands or modify policy.

Hosted workspaces preserve the selected agent and event cursor through their workspace URL prefix. Native task admission uses the authenticated workspace membership and public browser origin. Workspace startup is shared across concurrent requests, and shutdown drains any accepted startup and its native task processes.

### Live words of an answer

`GET /api/v1/native-tasks/:taskId/live?agentId=...` sends the words of an answer while they are written, as server-sent events. It needs the same sign-in, and the same owner, as reading the task. Studio checks both again before every send, so the stream ends when the person signs out or may no longer read the task.

| Event | Data | Meaning |
|---|---|---|
| `idle` | `{}` | Sent at the start when nothing is being written. |
| `words` | `{"turn":3,"from":0,"text":"..."}` | A new piece of the answer for revision `turn`. `from` is how many characters of this answer came before it, counted as JavaScript counts the length of a string. The first event of a client that connects in the middle has `from: 0` and holds everything so far; its text is empty while there are no words yet. |
| `again` | `{"turn":3}` | The words so far do not count: AMC asked the AI again, another AI took over, or a later word showed that earlier ones belong to a secret. Empty the answer; the next piece has `from: 0`. |
| `held` | `{"turn":3}` | More than 400 characters wait, because they may be part of a secret. It is sent once for each such wait, also to a client that connects then. The next `words`, `again` or `end` means that the wait is over. |
| `end` | `{"turn":3,"matches":true}` | The answer is over and its outcome is recorded. Read the task once. `matches` is `false` when the answer failed, or when the words that were sent are not what the record holds. |

The stream stays open. Its `turn` is the chat’s `revision`. An event’s `message` counts messages including those copied from another chat. After copying three messages the next one can have `message: 4` and `turn: 2`. A higher `turn` means the earlier answer is over, even if the page missed `end`. A comment line every 15 seconds keeps the connection open. The words of several steps of one answer are joined with a blank line.

These words are provisional; the answer is what the record holds. AMC signs the length and the SHA-256 of the text before it shows a piece of it (see [Live text](NATIVE_HEADLESS.md#live-text)). The first piece goes out at once. While words keep arriving AMC sends them about twice a second, less often after 1,000 rows. After 400 milliseconds of silence AMC sends what it can safely show. Secrets are replaced as in the task's conversation. An ending that could be the beginning of a secret waits until the next words decide it, and it is not sent when the answer breaks off there. After an opening tag such as `<password>`, also one that is only a placeholder in a sentence, everything waits until the next tag or the end of the answer; `held` tells the client about a long wait. An ending of a finished answer is sent. Studio sends at most 524,288 characters of one answer; the record has the rest.

Long chats can take time. In one local test under load, a chat with 25 messages and 4,672 rows sent a piece about every 2.4 seconds. Reading it held up other work for 0.4 seconds. Copying 100 short messages took 18 to 22 seconds. Starting that chat again took 5.3 seconds. These times vary by computer and chat.

One person can have four streams open. Studio allows 64 in all. A fifth stream for one person or a 65th overall gets `503` with `NATIVE_LIVE_BUSY`. The other streams stay open. A page should close its stream while its window is hidden and open it again when visible. A client that takes no data is sent nothing more until it does, and then everything new in one piece; after 15 to 30 seconds without taking anything it is disconnected. It never slows the answer. A reviewed A4 example and a background task refuse with `409` and `NATIVE_LIVE_UNAVAILABLE`; read their recorded updates.

## Authenticated history and reconnect boundaries

Task responses include `history.status`, the selected `history.backend`, an
authenticated session head and event count when available, and
`resumeBlockedReason`. These describe actual persisted session metadata, not
private retained-output access or a task-success verdict. An unavailable history
has no authenticated head: its zero count means unknown, not a verified empty log.
The browser withholds the previous transcript, validation outputs and verification
badge when authentication fails. A prior verification also expires when the
observed store head changes; restore evidence and explicitly verify a new snapshot.

For eligible JSONL sessions, the signed-in operator can choose **Go on after a break**
or **Recover interrupted chat** under **More for this chat** when offered. Recovery preserves the original session and history. It acknowledges
unfinished work as interrupted or unknown, does not rerun previous effects, and
waits for a new explicit turn. Task responses expose `recovery.eligible`,
`recovery.state` and a public `recovery.message`; these are readiness information,
not a completed recovery or an ownership grant.

A live or unknown writer, incomplete history, missing original accounting,
incompatible state or lost parent controller leaves the session cold-only with an
actionable refusal. Resume requires the original execution settings and signed
controls; closed and archived sessions remain non-resumable. JSONL permits one
writer in a workspace, even when the general Studio task limit would allow more.
The actual core rechecks exclusive ownership and authenticated history before
opening its writer. SQLite also preserves original composition and parent controls. See the
[native recovery contract](SESSION_RESUME.md) for local-filesystem limits and the
difference between an interrupted turn, a released turn and a closed session.

After a network or control-response failure, the page requires **Refresh status**
before another action. It clears previously displayed activity and labels the
current evidence/validation status unconfirmed; reconnect never resubmits a
prompt or grants an approval. A successful refresh reloads authenticated activity
from cursor zero. Identical admitted-request retries retain their original ID,
body and revision; changed-body retries and stale controls remain refusals.

Every native route accepts each supported query parameter only once. Options and
controls accept only `agentId`; task reads also accept `cursor`; listing also
accepts `includeArchived`. Creation accepts no query options (its identity and
choices are in its strict body). Unknown or repeated query fields are rejected
before service dispatch. Follow-up revisions must be integers from 1 through 100.
Monitor-fingerprint verification means the configured pin matched; its independent
origin must be established by the operator, not inferred from the rendered label.

### Reuse an answer or ask another AI

Under a finished AI answer, an owner can choose **Keep this as a skill**. Read **The exact file** before choosing **Review and keep**. Enter your password and choose **Keep and accept**. For a second answer, open **More** and choose **Ask another AI** when offered.

A signed-in owner or operator on this computer can read their own
`GET /api/v1/native-tasks/{taskId}/draft?agentId=…`. It returns the revision,
first question, last finished answer, its SHA-256 fingerprint, and folder and skill notes.
A draft saves nothing. See [Skills](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_SKILLS.md) and [Agent projects](A4_FORGE.md).

Type `@` in a chat with a folder, or choose **A file of the folder** behind the plus button, to put the name of a file into
your message. The AI reads the file with its own tool, and the record shows that step. The page gets the names from
`GET /api/v1/native-tasks/files?agentId=…`, for a signed-in owner or operator on this computer only. It returns
`{files, more}` with at most 5,000 names, the newest first. It leaves out what the signed rules close for the AI,
what `.gitignore` names, links, build folders, and files that can hold keys or passwords. `copy=…` names a
[copy of the folder](WORK_IN_A_FOLDER.md#work-in-a-copy-of-the-folder), and the names are then those of the copy.

Type `/` in an empty message to find what the chat can do, your own questions and your skills. **Keep** under a question of
yours puts it into that list. Up to 50 questions of up to 500 characters stand in your account as the setting `start.questions`.
They are personal words, so AMC does not sign them before you send one. A word in square brackets, such as `[customer]`, is a blank.
AMC marks the first one, and Tab goes to the next. When a blank is still open, AMC says so once before it sends your message.

The line under an answer says how long it took and what it cost. `GET /api/v1/native-tasks/{taskId}/timeline?agentId=…` gives
both: the times of the rows, `cost` with `{usd, estimate}` at each `turn/end`, and `cost` with `{usd, estimate, unpriced}` for the
whole chat. `estimate` says that a price comes from a price list and not from the provider. An answer with a request whose price
AMC does not know has no `cost`. `unpriced` counts such requests, and then `usd` is only the part that is known.

**What it was thinking** above an answer opens the words that the AI wrote for itself before it answered, when its company gives
them. They stand there with Pro, or when **How much of the work you see** in the settings says every step. A `turn/end` with
`thinking: true` has such words. `GET /api/v1/native-tasks/{taskId}/timeline?agentId=…&answer=…` takes the `eventHash` of that row
and returns `thoughts` with `{text, cut, gone}`. AMC hides keys and passwords that it recognises. `cut` says that the text was longer
than 256 KB, and `gone` that a part is not kept any more. The words of the chat, a copy of it and a saved file stay without them.

While an answer is written and its end is out of sight, **To the newest line** goes there. With **Follow the new words** in the
settings the page goes along by itself until you scroll up. Mark words of an answer and choose **Ask about these words** to put them
into your message as a quote, up to 2,000 characters. **Read it aloud** stands under **More** at an answer. It takes only a voice that
works on this computer, so the answer does not leave it. Code and tables are left out, and the voice says so. The settings `look.follow`,
`look.voice` and `look.voice-speed` belong to this. AMC does not record that you listened or scrolled.

Of a long result of a step the chat holds the beginning and the end. The step says how long the whole result is, and **Show all of
it** and **Save as a file** read the rest with `GET /api/v1/native-tasks/{taskId}/output?agentId=…&locator=…`. The `locator` stands
in the shortened result and must belong to a step of this chat. The answer is `{text, bytes}`: AMC compares the bytes with the signed
step first and hides keys and passwords that it recognises in the whole text. It refuses with `OUTPUT_LARGE` over 1 MiB,
`OUTPUT_BINARY` when the result is not text, `OUTPUT_GONE` when AMC does not keep it any more, `OUTPUT_UNREADABLE` when it could not
check it, and `OUTPUT_UNKNOWN` when it belongs to no step of the chat. `amc session spill-read <locator>` reads a large one in the
terminal, piece by piece. This route needs an account with the role owner or operator.

After a recorded AI connection, key or allowance failure, read `GET /api/v1/native-tasks/{taskId}/next?agentId=…`.
It returns one choice from your order in About you, or null. This checks local settings
and rules. It cannot tell whether a server will answer. No message goes out on this read.
Show “Ask {name} instead” and the returned sentence. Add “, online” for an online destination.
Only after the person chooses it, copy the words through the preceding message with
`words: true`, `replaces: true`, `upTo: n - 1`, `provider` and `model` on the fork route.
For the first question use zero. Send the failed question once to the new chat with
the turn route. Never switch on reload.
With `takesOver` the person allowed this company in the setting `ai.fallback`. The page that
saw the failure may then copy without a press: add `takeOver: true` to the fork. AMC checks
the failure, the order and the setting again and refuses with 409 `NATIVE_FORK_TAKE_OVER`.
The signed record of the new chat holds `tookOver`: the AI that did not answer, and the message.
This happens once for each message. After a refused key or sign-in, and before the words would
leave this computer for the first time, there is no `takesOver`, and the person decides. A finished answer may repeat private information.

### Start a brief from a chat

Open **More** below the answer and choose **Let an agent do this**. Name the agent, review the job and choose **Make the plan**. [Finish the plan](A4_FORGE.md#start-on-home).

For the API, read the private chat draft first. Use the person's first question for the editable job.
Folder and skill suggestions are notes. They grant no permission. A skill marked
`review: true` has changed or is unavailable. Check it again before use.

On save, `POST /api/v1/a4/projects` accepts an optional `fromChat` with the original
`taskId`, `revision` and `answerSha256`. A changed chat returns 409. Open the draft again.
The signed creation record and project detail retain only the chat ID and the answer
fingerprint from that reference. Save the edited job separately through the Aspire
answers route with the returned `seq` as `expectedHeadSeq`. If that step fails, reopen
the same project and retry the answer. All eight stages still apply.

### Try the letters at North Clinic

Made-up data. No AI ran. An owner signed in on this computer can try a letter
in a separate example folder. The stop, decision and file change are real in that
folder. Use the normal session, origin, intent and CSRF headers for changes.

1. Send `POST /api/v1/a4/examples` with `starterId` set to `north-clinic` and a new
   UUID as `clientRequestId`. Read the stop reason. Use the returned `id` under
   `/api/v1/a4/examples/{id}` for all remaining steps. GET there shows progress.
2. Send `POST /continue` with `expectedRevision`, a new `clientRequestId` and a
   one-line `reason`. Check the letter at `GET /approvals/requests/{approvalRequestId}/view`.
3. Send `POST /approvals/requests/{approvalRequestId}/decide` with the displayed
   `requestDigestSha256` as `expectedRequestDigestSha256`, a `reason` and the
   `decision`. Only `APPROVE_EXECUTE` writes the letter. `DENY` leaves it unwritten.
4. Once sealed, download `GET /file` and keep the `checkCode` separately.
   The offline checker can open the copy after removal.
5. Before closing Studio, send `DELETE /api/v1/a4/examples/{id}` with the current
   `expectedRevision`. Studio checks the signed file list first. A changed folder
   stays in place. Restarting Studio ends the session that can manage the example.

A step that fails answers 503. GET then shows `state` as `failed`, and step 5 removes
the files that the failed step left. After a failed start, send the same start request
again to read its `id`.
