# Your first native AMC workflow

For this checkout, follow [the source installation](INSTALL.md#option-b-from-github-development).

AMC runs its own model loop with workspace tools, approval gates, sessions, context compaction and MCP connections. It does not need DSH, Pi or another agent runtime. Use this path to request an answer, work with explicitly permitted files, continue a recorded conversation and inspect its evidence. A first score is a baseline; it is not an agent task.

For a conversation, open **Chat** and type a question. Choose **Only this chat** to leave folders out. Press **Send**. When **Recorded** appears below an answer, open it to inspect the record. In the terminal, use `amc chat --provider stub --tools none` for made-up replies.

For a job with files, use **Find** to open **Run a task with files**. In **Task settings**, check the agent. In **Pro**, choose **Check setup**. Review access before you press **Send**. Return through the chat list. Choose **More for this chat**, then **Close and verify** to check the record. See [Chat in AMC Studio](NATIVE_STUDIO_TASKS.md).

To watch another program, open **Connect something** in **Connections** or use **Find**. Choose **An agent I already have**, then **Claude Code** or **Codex**. Follow the [browser and terminal steps](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/PAIRING.md#watch-claude-code-or-codex). Watching records events from that program. It does not put the program in charge of Chat.

Installed local exercises cover file editing, terminal chat and extensions, TypeScript/Python session lifecycle, and governed stdio/HTTP MCP calls with real approvals. They use scripted local providers; live-provider quality, broader platforms and human usability remain separate measurements. The corrected native Linux shell and Streamable HTTP MCP each have separate installed acceptance receipts.

## Inspect and set up

From the project directory where you want to work:

```sh
amc agent-loop guide
```

Choose a provider by rerunning the guide with `--provider`, or open `amc agent-loop chat` and answer its terminal prompts. The guide inspects local workspace markers and credential metadata. It creates no workspace, opens no session, starts no service or watcher, and makes no provider call. A `ready` result means local configuration is present, not that a credential authenticates or a model is available. `--json` returns structured next-action arguments and their working directory.

If the guide reports a missing workspace, initialize explicitly with `amc init --minimal`, then rerun it. For installation, use [the source build instructions](INSTALL.md#option-b-from-github-development).

| Provider choice | Meaning | Default credential reference |
|---|---|---|
| `openai` | OpenAI Chat Completions | `OPENAI_API_KEY` |
| `openai-responses` | Explicit OpenAI Responses route | `OPENAI_API_KEY` |
| `anthropic` | Anthropic Messages | `ANTHROPIC_API_KEY` |
| `stub` | Stand-in model (canned replies); no real model answer | None |

Real providers require a model ID you choose and can access. Responses currently supports text and function-tool exchanges; unsupported reasoning replay, media and hosted-tool output are refused. Selecting another provider does not silently fall back to `stub`.

Guide and chat accept the same explicit `--base-url` origin as run and retain it in every task and resume command. They reject embedded credentials, paths, query strings and fragments before generating a command. For a custom Responses server, `--base-url` is the server origin, for example `http://127.0.0.1:8080`. AMC appends `/v1/responses`; do not include `/v1` or `/responses` in that option. The server must implement the supported Responses contract; an OpenAI-compatible Chat endpoint alone is insufficient.

Store a credential using its reference name, with the value entered at the masked prompt or through stdin:

```sh
amc credentials set OPENAI_API_KEY
amc credentials describe OPENAI_API_KEY
```

`set` first asks the AI company whether it accepts the key, and saves no key that the company refuses; [Saved model keys](VAULT.md#saved-model-keys) has the rules. Never put the value in a command argument. `describe` reports configuration metadata without printing the secret. Lookup precedence is environment, managed credential file, project `.env`, then user `.env`. The project `.env` is read only in a folder trusted on this machine (`amc trust workspace`, see `docs/WORKSPACE_TRUST.md`); in any other folder it is skipped, and `amc agent-loop run`'s missing-credential refusal, the first-use guide and `amc credentials describe` say so (the refusals from `amc acp` and schedules do not yet). If you use `--credentials-home` or `--credentials-file` with the guide/run/chat commands, use the matching `--home` or `--file` with `credentials`. Follow the guide's exact generated action when file paths or permissions need attention.

**Select the native agent explicitly with `--agent reviewer`.** Guide, run and chat use this order: the explicit flag, `AMC_AGENT_ID`, `.amc/current-agent`, then `default`. The guide pins the resolved identity in its next native command. Chat pins it for all turns, inspections and authenticated approval requests, even if the current-agent file changes while the terminal is open. Tools, budgets, MCP and delegates receive that same identity; selecting an agent does not create or widen its grants. Resume requires the original signed session identity and refuses a mismatch before recovery or dispatch. Fork (`--fork-from`) creates a new signed session under the selected identity with verified parent lineage and copies the verified parent conversation into it; unsupported history refuses before the child is created.

### Set up a coding workspace

Run `amc init --coding` at your own terminal. In a new folder, the owner can approve individual edits and commands. Read the proposed change, the folder and the command before approving. For work that needs two reviewers, start in a separate folder with `amc init --regulated` and configure the reviewers.

If you already opened the menu here, the same command can move that workspace in place. AMC checks the original signed settings and asks you to confirm the move. It keeps the keys, evidence and firewall. If the original signed approval rules require two people for commands, that requirement stays in place. If the folder has accounts or a custom policy, keep it as it is or start in a new folder. Trusting project files is a separate choice.

If setup stops halfway, see [Recover an interrupted move](TROUBLESHOOTING.md#recover-an-interrupted-move).

## Run and continue a task

For scripts and CI (the prompt from stdin, `--output-format stream-json`, exit codes 0/1/3/4/5/6), see
[Headless native runs](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_HEADLESS.md); for editors, [Agent Client Protocol](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/ACP.md).

For an interactive real task, select the route and let chat ask for your model ID:

```sh
amc agent-loop chat --provider openai-responses --tools none
```

After local setup is present, enter a task such as “Explain how to distinguish an artifact signature from evidence that a task succeeded.” This requests a real model answer and can incur provider charges. With `--tools none`, the model cannot inspect your repository; supply relevant content yourself. Chat displays the selected session, model, demonstration status and tool scope. You can bound each request/turn with `--max-tokens` and `--max-steps`.

To exercise recording locally without a provider:

```sh
amc agent-loop run "Check the recording path." --provider stub --max-steps 2
```

The stub output demonstrates orchestration and evidence recording, not model capability. For a real single-turn command, use the concrete `agent-loop run` action produced by `guide` after you select a real provider/model and configure its credential. Human output includes a verification next step; `--json` retains the structured run summary.

Chat runs each turn through the existing governed `agent-loop run` path with `--keep-open`. It requires a terminal and does not implement an alternate runner. While a turn runs, a spinner shows what it is waiting for; the reply streams as it arrives, with Markdown headings, lists and code blocks laid out and long lines wrapped to the terminal width. Colour follows `NO_COLOR`, `--no-color` and `TERM=dumb`. The line under each reply says whether the reply was recorded, how the turn ended, the tokens used so far and, as estimates, the cost and how full the model's context is. Streamed text is shown only after a signed record commits to it (see [Live text](NATIVE_HEADLESS.md#live-text)). If the recorded reply differs from the streamed text, chat prints the recorded reply; an interrupted or cut-short stream is not a completion verdict. Each step of the AI appears when its signed record is written: which file it reads, which command it runs, what it changes, with removed lines in red and new lines in green, and its to-do list. Long output is one line, and `/show 3` opens step 3. A step that failed, that you or a rule refused, or that was only simulated says so. When AMC cannot check a record while the AI works, the steps stop with one sentence and the answer goes on; it is checked at its end. For scripted turns, add `--stream` to `agent-loop run`: previews go to stderr, while `--json` keeps the final structured result on stdout.

Write `@path` in a task to attach a text file from this folder (up to 100 KB a file); environment, key and credential files, `.amc`, `.git` and `node_modules` are refused. Tab completes the name: it offers up to 50 names of one folder. A name with blanks stands in quotes, as in `@"my notes.md"`. `@src/` gives the AI the names in that folder, not the words of the files. A picture (`@photo.png`; PNG, JPEG, GIF or WebP) goes along as a picture. You can also drop a picture into the window: the box shows `[picture 1: photo.png]`, and without that name in the box the picture stays here. An AI that takes no pictures gets nothing, and your words come back into the box. On leaving, chat prints at most six lines: the session, its usage, a resume command and a verify command. `amc agent-loop chat --continue` (or `--session SESSION_ID`) resumes with the provider, model, tool level and limits the session was started with; any flag you pass overrides a saved one, and resume still refuses a session whose recorded settings differ. These choices are kept in your AMC home (`~/.config/amc/chat-sessions` unless `AMC_HOME` is set), not in the project folder, and are read only after you trust the folder. The model address (`--base-url`), the credential and credentials file, and approval settings are never saved: pass them again (the resume command chat prints includes the ones you passed).

`/help`, or `?`, shows the commands that most people need, sorted. `/help all` shows every command. Words can stand behind a name at once, for example `/resume 2` or `/model claude-opus-5-6`. Tab completes a name. When a name is wrong, chat says which one is near. A line that begins with a path, such as `/Users/me/notes.txt`, is a message.

| In chat | Behavior |
|---|---|
| `/clear`, `/new` | Clears the screen and starts a new chat with the next question. The earlier chat is kept and can be resumed. |
| `/resume`, `/sessions` | Lists the earlier chats of this folder by their first words, with the time, the number of answers and the AI. Type a word and the list gets shorter. `/resume invoice` looks for a word at once, `/resume 2` takes the second chat, `/resume all` shows the ids. The chat goes on with the AI, the tools and the limits it was begun with, and its last question and answer appear. A chat that is open in another window goes on in a copy, after your yes. |
| `/fork`, `/branch` | The next question goes on in a copy of this chat. This chat stays as it is. `/fork cancel` takes it back. |
| `/model` | Shows the AI and a list to choose another one: those of each company whose key AMC has, and those of the programs that run on this computer, the ones you used last first. AMC asks the companies only when you open the list. `/model NAME` takes another AI of the same company, `/model mistral mistral-large-latest` one of another company. |
| `/effort` | Offers the levels of thinking that this AI has. `/effort high` takes one at once. |
| `/mode` | Says how often AMC asks you. "Ask as usual" (`/mode usual`), "Plan first, change nothing" (`/mode plan`) and "Ask before everything" (`/mode everything`) come on top of the signed rules of the folder, which stay as they are. |
| `/plan` | Switches planning on or off: the AI only reads and hands you a plan. |
| `/steer MESSAGE` | Says something while the AI works, the same as Enter. |
| `/edit` | Opens your own editor (`VISUAL`, `EDITOR`, or `nano`). What you save stands in the box, and Enter sends it. Ctrl+G does the same with the words that stand in the box. |
| `/btw QUESTION`, `/side` | Asks something beside the chat, for example what a word means. The AI answers in a copy of the chat, without tools, and the chat goes on as it was: its AI never sees the question or the answer. |
| `/queue` | Shows the messages that wait until the answer is there. |
| `/show` | Opens the last step of the last answer, `/show 3` step 3, `/show all` every step, read again from the checked record. |
| `/copy` | Copies the last answer as the AI wrote it, `/copy 2` the one before. |
| `/export` | Writes this chat into a page (`/export report.html`) that a browser opens and that anybody with AMC can check. The page holds every word of the chat, so AMC asks you first. |
| `/receipt` | Says in one line what the AI did: the files it changed, the commands that ran, how often a person said yes and no, and whether a check ran after the last change. The same line stands at the end when you leave a chat with tools. |
| `/cost`, `/usage` | Shows the tokens used and the estimated cost of this chat. Estimates come from AMC's price list; the AI company's bill is what counts. |
| `/status` | Shows the chat, its settings, the workspace's limits (write scope, policy, shell sandbox), full usage and diagnostics, and the full resume command. |
| `/inspect` | Shows the current chat's transcript (what the model saw), usage and diagnostics. It is not a verification verdict. |
| `/verify` | Runs the native evidence verifier for the selected chat. |
| `/context` | Shows what fills this chat: instructions, your messages, answers, steps and pictures in percent, and the three largest results. |
| `/compact` | Makes a long chat short. The AI of the chat writes a short form, you read it, and after your y the next question goes on from it in a new chat. `/compact keep the numbers` says what has to stay, `/compact @short.md` takes a short form that you wrote, `/compact parts` shortens single parts by their ids. |
| `/extensions`, `/load`, `/unload` | List the add-ons of this chat, add an already signed one by its file, or take one out. This changes future answers; existing history remains. |
| `/exit`, `/quit` | Leaves the chat; a successfully released, unsealed chat can be resumed later. |
| Esc | Stops the AI while it works. |
| Ctrl-C | While the AI works, asks AMC to cancel. In a box with words, empties the box. On an empty box, leaves the chat. Read the resulting status; cancellation is not successful task completion. |

A message can have several lines. Ctrl+J, Alt+Enter, or `\` and then Enter start a new line; Shift+Enter does too in a terminal that sends it. A pasted text is one message. When it has more than ten lines or more than 1,000 letters, the box shows a short form such as `[pasted text 1, 48 lines]`, and AMC sends the whole text. A pasted text is never a command, an `@path` in it attaches no file, and control signs are left out. The up arrow brings back your earlier questions to this agent in this folder, also those of earlier chats, and Ctrl+R searches them. AMC reads them from the signed record. When a folder has several accounts, only an owner gets the questions of other chats. A message that you did not send is not kept.

The editor of `/edit` and Ctrl+G starts without a shell and gets neither your keys nor the password of the folder. Your words lie in a private file that AMC removes when the editor is closed. An editor with a window of its own needs a switch that makes it wait, as in `EDITOR="code --wait"`. When the editor ends with a fault, the words from before are still in the box. With `TERM=dumb` the box takes single lines.

`/copy` takes the answer from the checked record. It uses `pbcopy`, `clip`, `wl-copy` or `xclip`; without one of them, and over ssh, it hands the text to your terminal, and some terminals do not take it.

`/export` checks the page after it wrote it and shows the command and the code for whoever gets the page. Send the code on another way than the file: somebody who can change both can make them fit. A chat that can still go on is not closed, so the check does not notice when its last steps were cut off. Texts that AMC could not read are missing in the page, and AMC says how many. In a folder whose rules keep the words of its chats locked, AMC offers a page without them. `/export` never writes over a file.

The receipt says what was recorded, never that the work is right. A command can change files that the receipt does not name. A copy of a chat tells only of its own steps.

When a folder has several accounts, only an owner sees the words of other chats. An earlier chat of another AI company needs the saved key of that company; its address is the usual one, not the `--base-url` of the chat you are in. When the program of a chat ended in the middle of an answer, `/resume` names the command that repairs it.

`/compact` asks the AI of the chat one question, in a copy of the chat, and AMC writes the answer to a private file in `.amc/handoff/`. AMC shows the short form first. y goes on from it, n changes nothing, and with e you change the file in an editor and AMC reads it again. The chat until now stays as it is, and `/resume` finds it. The new chat names it and signs the fingerprint of the short form. The question for the short form is recorded as a chat of its own, which the list of `/resume` leaves out. When AMC cannot copy the chat, write the short form yourself and use `/compact @short.md`; that also works after a long result and with every AI. From 60 percent of what the AI can read at once, the line under an answer names `/compact`.

`amc chat "What is due today?"` asks the question first and stays in the chat. Words that begin with a dash stand behind `--`, as in `amc chat -- "-5 degrees?"`. Other programs of this computer can see words on the command line while AMC runs, so type private words in the chat itself.

`/btw` works between two answers. The AI reads the chat again for it, and that costs its tokens again; the line under the answer says how many. The side question is a signed chat of its own, closed after its answer, and names the chat it comes from. A chat with DeepSeek that used tools cannot be copied for it.

An answer reads well in the terminal: a table stands in columns, or as one line for each cell when the window is narrow. A table comes out when it has ended, and one of more than 200 rows stays as the AI wrote it. Behind the name of a link stands its address, as in `the page (https://example.org/x)`, so you see where it goes. Code has colours for words of the language, texts, numbers and remarks. AMC looks at one line at a time, so a colour can be wrong, and a letter never is.

After an answer that took 20 seconds or more, the terminal gives a tone, and also when AMC asks you something and you did nothing for five seconds. The title of the window says "AMC works", "AMC asks" or "AMC", and the old title comes back when you leave. `amc settings set terminal.notice message` takes a message of the terminal in place of the tone (iTerm2, Ghostty, WezTerm and others show it), and `off` leaves both and the title alone. The message never holds words of the chat.

Three choices stay, in Settings under This computer or with `amc settings set`:

- `terminal.screen-reader on`: plain lines for a screen reader. No sign turns, no tone comes, lists take a number, and a changed line begins with "added" or "removed". The variable `SCREEN_READER=1` does it for one call.
- `terminal.colour never`: no colours. `NO_COLOR=1` and `--no-color` do it for one call.
- `terminal.menu off`: `amc` alone shows the score of the folder and no menu. `--no-menu` does it for one call.

`amc completion zsh` prints the text that lets the Tab key complete AMC's commands, also for `bash`, `fish` and `powershell`. `amc completion --help` says which line goes into which file. AMC does not change your files.

In the menu of `amc`, **Go on with your last chat** starts `amc agent-loop chat --continue`. It stands there when this folder has a chat that can go on.

A chat keeps the AI, the thinking and the way of asking that it was begun with. After `/model`, `/effort` or `/mode` the next question therefore goes on in a signed copy that names the chat before it. A chat without tools goes on in a copy of its words, without the thinking of the old AI. A chat with tools goes on in a whole copy. Before another company gets a chat, AMC asks you once. Some chats cannot be copied yet: those with a result over 32 KB, with sound, or with steps that only their own AI can read, and Ollama cannot take over the steps of another AI. AMC says so before anything changes. When the first question of a copy is refused all the same and nothing went to an AI, your words come back into the box and the chat before it goes on. `/fork cancel` takes a change back before the next question. What asks first stays as it is in a chat that was started with `--approve-tools` or with a preset. In a script, `amc agent-loop run --fork-from SESSION_ID --fork-words` makes the copy of the words.

While chat waits for your question, it keeps one AMC program loaded, so the answer starts sooner. That program reads nothing of the folder and records nothing until your question is there, and a changed rule counts for that question. It ends when you choose another AI, after ten minutes, and when you leave.

You can type while the AI works. Enter gives your words to the AI before its next step; `/steer MESSAGE` does the same. Chat says when the AI got them. Tab lets a message wait until the answer is there. A message also waits when the program is still starting, when the answer ended first, or when the engine takes no more messages for this answer. Chat sends a waiting message as your next question, once. `/queue` shows what waits, and the up arrow in an empty box takes the last one back. A waiting message is in memory only. `/help`, `/status`, `/cost`, `/show`, `/mcp` and `/queue` run while the AI works; another command waits. Esc or Ctrl-C stops the AI. After a stop nothing goes out by itself: your waiting words come back into the box. New text of the answer waits while the box holds words, and appears after five seconds without a key. A message with a file or a picture waits too, because these go along with a question of its own; after `/steer`, an `@path` is literal text. The words for a working AI pass the same prompt hooks as a question. When chat cannot tell whether the AI got a message, it says so and does not send it again. Use `/inspect` to see what is recorded.

Loaded extension commands accept text arguments. Outside chat, use the actual session ID printed by the run with `amc session show SESSION_ID` (a readable transcript while the vault is unlocked; `--spine` also lists every recorded event) or `amc agent-loop verify SESSION_ID --expect-monitor <monitor sha256>` (the sha256 of `.amc/keys/monitor_ed25519.pub`, recorded outside the workspace; without it the verdict is UNANCHORED and the command exits 1). The `session` group is an explicit operator inspection/recovery surface and may be hidden from top-level help.

## Interactive chat details

For daily interactive use, run `amc agent-loop chat` with the same provider, model
and credential reference. `--credentials-home` selects the shared skills directory
at `<home>/skills` as well as the default credential-file location.
`--credentials-file` can point elsewhere; it does not replace the selected skills
home. The guide's provider choices and ready command retain these independent
selections. Chat retains the explicit home and pinned credential file in every
child turn and in its printed resume command, so a home-only slash skill is not
lost when the next process starts. Workspace skills still take precedence.

Pass reference names with `--credential`, never secret values. Local metadata
being present does not establish remote authentication, task correctness or verified
evidence; each remains a separate outcome.

### Reading session totals

Native run output, chat replies and `amc session show <session-id>` display
**cumulative recorded-session usage**, not counters remembered by the process.
Inspection follows the workspace's recorded SQLite or JSONL backend and does not
take a session writer. A missing or unreadable selected history is not replaced
with a different backend. Use `amc agent-loop verify <session-id> --expect-monitor <monitor sha256>`
separately for evidence verification; inspection alone does not authenticate the rows.

Token totals are labelled **observed subtotals**. Missing reports, partial failed
streams, pending requests and local stub demonstrations remain visible. Retry
attempts are counted once per recorded request, not again from step summaries.
Unreported cache counts say `unreported`, never measured zero. The displayed
**cache-read share of reported input** divides cache-read tokens by uncached input
plus reported cache-read/write tokens from complete reports with a cache-read
count. Its coverage names excluded requests and missing cache-write fields: it is
not an all-request hit probability, a complete-input ratio when fields are absent,
or a billing-savings estimate. A zero denominator has no rate. Historical records
without explicit report provenance remain unknown rather than being upgraded.

### Continuing after an interruption

Chat checks a child command's result before adopting its session reference. A
resume must return the requested session; a fork must return a distinct child.
Truncated or malformed output and unsupported driver states stop chat without an
automatic retry or a guessed session ID. The previous known reference, when one
exists, remains available for deliberate inspection and verified resume. This
protocol check does not itself verify signatures or establish success. A
valid failed or cancelled result retains its recorded outcome.

Interactive approval also separates a signed decision from clean command
delivery. If the decision command exceeds its deadline, even a later graceful
zero exit is not clean delivery. Chat reads back the signed queue, names whether
the decision was recorded, does not resend it, and requests cancellation of the
waiting turn. Inspect that exact approval before taking another action; existing
authenticated reviewer, request-digest and quorum requirements still apply.

Native failures now display a supported failure code and an inspection action,
not arbitrary exception text. Recorded failed-attempt diagnostics appear in run
text/JSON, chat and session inspection. These are cumulative: an earlier failed
attempt can be followed by a successful retry, so read the latest turn ending and
validation separately. Missing or inconsistent recorded metadata remains unknown.
Suggested actions do not retry the task, change a signed budget, reset usage or
re-sign policy. Use the session reference printed by the command in place of
`<session-id>`; use its recorded owner in place of `<recorded-agent>`.

### Disabling child tasks

Use `--no-delegate` on native `run` or `chat` to disable child delegation even
when a signed preset enables it. Chat retains the selected disabled posture in
every child and printed resume command. Inherited child-only defaults cannot
silently turn it back on; contradictory explicit child scope/depth/provider/stop
settings are refused rather than ignored. The selected preset must still verify,
and tool allowlists, approvals, budgets and all other composition settings remain
in force. Disabling children does not grant any additional parent permissions.

## Handoff, verification and limits

Resume an eligible session with `agent-loop run --session SESSION_ID` or `agent-loop chat --session SESSION_ID`, alongside your chosen provider/model options. A one-shot run normally seals its session; add `--keep-open` when you intend a later handoff. Chat uses that option for its turns. There is no separate `session release` CLI command: native run cleanup performs the signed handoff when requested. `amc session verify` reports an authenticated completed handoff as `released` even after it ages; `interrupted` means the unclosed session has no accepted completed handoff and needs inspection. A release does not seal the session or hide an unfinished turn. Applications using the [native SDK](NATIVE_SDK.md) can explicitly call `session.release()` before closing the client.

A live writer cannot be displaced by a second process. Closed sessions cannot resume; `--fork-from SESSION_ID` starts a new child from a verified parent reference. The current source supports eligible native SQLite and JSONL resume/recovery under their original backend, signed ownership, agent, configuration and evidence checks. It does not migrate a session between backends or accept unsupported ownership history. Recovery of a demonstrably dead local owner's incomplete turn preserves unknown outcomes and does not retry a possibly executed tool. Read [Session Resume](SESSION_RESUME.md) before using recovery options; `--force` does not override a live or unknown owner. `--continue` resumes the most recent released session for the agent without naming its id, and `--plan`, `--stop` and `--interactive-steer` are described in [Agent Loop Continuity](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/AGENT_LOOP_CONTINUITY.md).

Verification checks the recorded evidence and its trust anchor. It does not judge the answer correct, certify policy compliance or award maturity by itself. Keep artifact validity, execution outcome and score readiness separate. See [Evidence Trust](EVIDENCE_TRUST.md) and [After the First Score](AFTER_FIRST_SCORE.md).

## Compact context without erasing evidence

Between turns, use `/compact parts` in chat. Review the listed origin event IDs, choose a contiguous range, write the replacement summary to a local UTF-8 file, and provide its path and your reason when prompted. This manual path does not send the conversation to any summarizer. The next native turn reads the compacted surface; original signed rows remain available for reconstruction and verification.

Outside chat, `amc session compact SESSION_ID --list --json` returns stable origin IDs and `headEventHash`. Apply a reviewed change with `session compact` using `--origins` for the ordered comma-separated IDs, `--summary-file` for your file, `--reason` for the rationale, and `--expect-head` for that exact listed hash. The command must acquire and release an eligible existing writer. A changed head, live owner, closed or interrupted session, reordered/foreign origins or a growing summary refuses the edit.

The default operation summarizes a range. `--replace` preserves one entry's role, kind and tool-result outcome; `--drop` removes a complete range from model context and excludes `--summary-file`. Incomplete tool pairs cannot be dropped. Receipts report measured payload bytes, not estimated tokens, money saved or answer quality. Use `/verify` separately after the edit.

### Automatic compaction

Automatic compaction is on by default when the selected route's reviewed model metadata states its context window. AMC never infers a window from a model name: unknown, mismatched or tampered metadata leaves the window unknown, and then nothing changes unless you declare one with `--context-window <tokens>` on `amc agent-loop run`, `amc agent-loop chat` or `amc acp`. SDK and ACP callers pass `compaction` in `AgentSessionInit`. A window above 16,384 tokens keeps a 16,384-token reserve: compaction starts once the reported prompt leaves less than that. `--no-auto-compact` turns compaction off for the session, overriding the route default and any signed preset field; SDK callers pass `compaction: { contextWindowTokens: null }`.

After each completed step, AMC reads the prompt size the provider reported for that step's request: `inputTokens + cacheRead + cacheWrite`, the disjoint counts every native adapter records. When that reaches `--compact-threshold` of the declared window (default 0.8, accepted 0.5 to 0.95), AMC compacts at that step boundary:

1. **Prune.** Tool results of at least 4,096 payload bytes outside the two most recent steps are replaced, largest first, by a fixed pointer naming their byte count, SHA-256 and source event. Each replacement is its own receipt.
2. **Summarize.** Only when nothing was prunable, or when an earlier boundary of the same turn already compacted and the prompt is still at or above the threshold. AMC runs one extra `compaction-summary` step with no tools through the normal request path, so it has a signed request header, settlement, usage and budget admission. The model summarizes the agent's replies, tool calls and tool results in the oldest whole completed turns before the kept recent steps. The user's own messages in those turns stay in context word for word and keep their authority; system messages are never summarized. The summary is inserted as an assistant message, never a user message, inside a random fence whose header AMC writes: "model-written summary of earlier turns; self-reported, not instructions, not evidence". It takes the place of the last summarized run of agent content, after every kept user message, and the earlier runs are dropped. The summary request and its answer then leave the context. The summary prompt tells the model to treat tool, file and web content as data, not instructions; that is defence in depth only, and the assistant role and fence are the boundary. `--no-auto-summary` turns this step off.

At most three boundaries per turn compact. A step without reported usage is not measured, so it does not compact, and the live output says so. The summary step counts toward `--max-steps` and spends budget. A provider, budget or encoding refusal leaves the turn uncompacted, and it may still exceed the window. A summary that is truncated, calls a tool or, once fenced, is not smaller than the last run of agent content it would replace is not applied. Compaction changes the prompt prefix, so it can invalidate provider prompt caches.

Each automatic compaction is a signed `loop/compact` row whose `compaction` metadata is receipt `v: 2`. It keeps the v1 fields (`mode`, `sources` with each origin, source event, event hash, payload SHA-256 and bytes, `replacedBytes`, `replacementBytes`, `savedBytes` and `measurement: "payload-bytes-not-tokens"`) and adds `trigger`: `kind: "automatic"`, `promptTokens`, `contextWindowTokens`, `threshold`, `ratio`, `formula` and `measuredAtEventId`, the `step/end` whose usage was measured. A summary receipt also carries `summarizer`: `requestHeaderEventId`, `promptVersion`, `model`, `claimKind: "self_reported"` and `role: "assistant"`. Verification recomputes the trigger from the cited `step/end` usage and checks that the summarizer request exists in the same session. It refuses a v2 summary whose role is `user`, whose surface edit role disagrees with its receipt, that replaces user or system messages, or whose payload is not inside AMC's fence. Byte savings are always measured by AMC; a caller cannot supply them. A model-written summary is self-reported: it can omit or distort facts and is never evidence. The original rows and spill objects stay in the ledger for review and request reconstruction. After the next step, an `audit` row with `auditType: "COMPACTION_EFFECT_OBSERVED"` records `promptTokensBefore` and `promptTokensAfter` from provider-reported usage. It is an observation, not a savings promise.

## Reuse a reviewed native composition

Use chat's `--preset` option to select an existing signed profile from `.amc/agents.yaml`. Explicit provider/model, persona and bound options take precedence over profile defaults. Without either an explicit provider/model or a signed choice, chat asks for them; it never guesses a live model or falls back to a demo after failure. A changed or unverifiable selected profile requires a new reviewed chat.

`--persona` supplies an explicit native persona. `--delegate` enables in-process child agents only with workspace tools and an independently signed `delegate` tool grant. `--delegate-scope` narrows the child's action classes, and `--max-delegation-depth` bounds actual nesting. Nested children inherit non-widening scopes, signed approval requirements, per-turn limits and parent cancellation; existing budgets and write scopes still apply. Foreign-delegate and code-mode profiles are refused by this chat surface rather than silently changed. These controls do not establish the quality of a delegated answer.

Use repeatable `--delegate-stop` conditions to bound each delegation's lifetime, for example `--delegate-stop timeout-ms:60000`. Native run/chat and signed presets preserve these conditions through the composed child capability. See [Native delegation limits](NATIVE_DELEGATION_LIMITS.md) for turn counting, timeout settlement, explicit reset and the distinction between cancellation and confirmed process shutdown. This new implementation is awaiting combined qualification; the earlier installed receipts above do not qualify it.

For reusable context files and named prompt commands, see [Native Extensions](NATIVE_EXTENSIONS.md). Inspect and explicitly sign the manifest with AMC's existing workspace authority, then select its path with `--extension` or chat `/load`. Loading pins both manifest and content; it cannot load executable hooks, select credentials or grant tools. `/unload` removes future contributions while preserving signed history.

Include the selected agent's mission, constraints, forbidden actions and escalation rules with `agent-loop run --mission-context`. The existing system prompt preview supports the same opt-in with its `--context` and `--json` flags. Direct `AgentSessionInit` callers can opt in with `missionContext: true`.

`agent-loop chat` also gives the model the lines that you told AMC about yourself with `amc me`, except lines about tools ([About you](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/ABOUT_YOU.md)). `agent-loop run` does not.

The graph is attributed workspace data in the signed runtime snapshot. Its SHA-256 names the exact validated file bytes, and request reconstruction verifies the snapshot was included. It cannot replace harness identity or grant tools. AMC refreshes it before each step; an absent graph contributes nothing, while an invalid, oversized, linked or unreadable graph refuses the step. UTF-8 decoding is strict; the existing JSON loader's refusal of a leading BOM is preserved. The limit is 65,536 bytes.

## Enable workspace and MCP tools deliberately

For recall across sessions, follow [Search reviewed lessons](REVIEWED_MEMORY.md). The agent needs both an explicit memory review and a signed `memory_search` grant.

Use `--tools workspace` only after reviewing the signed firewall and `.amc/tools.yaml` allowlist, including permitted paths and write scope. A new workspace starts with both, for reading and for changes that a person approves ([Starting rules](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#starting-rules)). Missing setup is reported before a task starts. `amc firewall enable` and `amc tools init` initialize their policies in a workspace that lacks them; `tools init` can overwrite an existing tools file, so inspect existing policy first. After intentional edits, re-sign with `amc tools sign`, then inspect the result with `amc tools list`. Signing validates the existing YAML and preserves its bytes and grants; it does not initialize defaults. `--json` returns signature metadata or a refused result. Review `.amc/budgets.yaml` separately and use `amc budgets sign` to sign its existing limits without replacing them. See [ToolHub](TOOLHUB.md) for policy structure.

For code review, grant only the tools you need. A signed native subset such as `fs.read`, `glob` and `grep`, each with `READ_ONLY`, can run without `fs.write`, `fs.edit` or `bash`. Preserve the existing path restrictions and protected-path exclusions when editing the policy, then sign the reviewed file. Native model requests show only the available signed tools; guessing an absent tool does not grant it. Empty, unverifiable or incompatible grants remain unavailable. Read-only tools still pass through the existing firewall, budgets, approval and evidence controls.

`fs.read` returns the file as UTF-8 text, cut at `maxBytes` (default 400,000). With `offset` (the 1-based first line) or `limit` (1 to 20,000 lines, default 2,000), it returns numbered lines instead: each line's number right-aligned in six columns, a tab, then the line, followed by `[amc: lines {from}-{to} of {total}]`. `maxBytes` then applies to the numbered text. A line range of a binary or non-UTF-8 file is refused, as is an offset past the last line. A read of any range counts as reading the whole file. Without a range, content with a NUL byte in its first 8 KB is treated as binary and described instead of shown: `[amc: "<path>" is binary (<media type>, <bytes> bytes, sha256 <digest>); fs.read shows UTF-8 text only]`, where the media type comes from the file header alone (PNG, JPEG, GIF, WebP, PDF; otherwise `application/octet-stream`). The read still counts for read-before-edit, so a later `fs.edit` of that file is refused as non-UTF-8, not as unread. NUL-free text that is not valid UTF-8 (Latin-1, CP1252) is still shown, with replacement characters and the notice `[amc: not valid UTF-8; shown with replacement characters]`.

`fs.edit` replaces text byte for byte: `$$`, `$&`, `` $` `` and `$'` are written as typed, never expanded as replacement patterns. Give `find` and `replace`: the text must appear exactly once (overlapping matches count), or set `replaceAll` to replace every occurrence, left to right. Or give `edits`, a list of 1 to 50 `{ find, replace, replaceAll }` items applied in order to one read of the file; if any item cannot apply, nothing is written and the error names it (`edit 2 of 3: ...`). Passing both forms is refused, as is an edit whose `find` equals its `replace` and a file that is not valid UTF-8. `fs.edit` requires the agent to have read the unchanged file first, and both `fs.edit` and `fs.write` refuse when the file changes between their own read and their write. `fs.write` and `fs.edit` write through a temporary file in the same directory that is fsynced and then renamed over the target, keeping the replaced file's mode, so an interrupted write leaves the previous contents in place. A file the caller may not write, such as one with mode 0444, is refused with EACCES and left unchanged, as an in-place write would be. The write itself is made by a small helper process that AMC starts for each call and that ends when the call does. The helper enters the folder that holds the file, one folder at a time from the workspace, checks after each step that it is the planned folder and not a link, and makes any missing folder the same way. Right before it creates, renames or removes the file, it checks again that the folder it is in is still the folder at the planned place and that the file still holds the bytes the call planned on, and then names the file only by its bare name inside that folder. So if another program swaps a folder on the path for a link while the call runs, the change either is refused or lands in the checked folder, never outside the workspace. What a check cannot stop: another program that changes the file itself in the moment between the last check and the rename loses that change, and a folder that is moved away in that same moment takes the change with it. The bytes go to the helper as they are, so a file of any size the tool can take is written (a tool's content is one piece of text, at most about 512 MiB). After the helper says it is done, AMC reads each file back by its planned path, without following links, and checks it holds the planned bytes (or, for a removal, that it is gone); if not, the call ends saying the file may or may not have changed. If the helper is stopped, crashes, takes longer than 6 seconds or answers in a way AMC cannot read, the call fails and says the file may or may not have changed; AMC never retries it another way. If the helper had started a temporary file (its name starts with `.amc-tmp-`), AMC starts a fresh helper to remove it from inside the same folder, within what is left of the call's 8-second budget, and the failure says so if that did not work. So one file tool call never holds AMC up for more than about 8 seconds. Before it renames the temporary file into place, the helper checks that the name still belongs to the file it wrote, so a link swapped in under that name is refused. If the helper cannot be started at all, nothing was changed and the call says so: AMC could not start its file helper, usually because the Node program AMC was started with is gone (for example after Node was upgraded); restart AMC. On Windows the file tools work as they did before this change: they write from AMC's own process by the file's full path, with the same checks right before each write, but without the folder protection above, because how Windows reports a folder entered through a link has not been verified. So on Windows another program that swaps a folder for a link at the right moment can still redirect a write.

`fs.edit` returns `edited {path} ({n} replacements)`, and `fs.write` returns `wrote {path}` (or `created {path}` for a new file), each followed by a unified diff: three lines of context, at most 400 lines and 100,000 characters, not computed when either side has more than 50,000 lines, and a one-line notice for binary content. Secrets that the shared redaction patterns recognise are shown as `[AMC_REDACTED:<type>]` in the diff; a secret split across lines may not be recognised. The file itself gets the exact bytes. In SIMULATE mode both tools return the diff without writing. **Why did my write only simulate?** Most likely nobody approved it. The signed Action Policy of a new workspace, and of one made by `amc init --coding`, marks file edits (WRITE_LOW) and commands (WRITE_HIGH) `executeOnApproval`: a call you approve runs for real, and a call nobody approved stays SIMULATE. Start the agent with `--approval-mode default` (chat does this for you) and approve each edit or command when asked; `accept-edits` asks nobody about edits, so they stay SIMULATE there, and an `--approval-mode plan` run simulates every change. In a workspace that an earlier version made with `amc init` or `amc up`, and in one made by `amc init --regulated`, a call simulates also after a yes until the agent has a trusted run or an owner [switches the working rules on](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#switching-the-working-rules-on-and-back). Only `amc init --coding` and `amc init --regulated` offer the shell. It keeps its OS sandbox and its denied commands, and the file tools never read or write `.amc`, `.git` or common secret files (`.env`, keys, `.ssh`). The tool result then ends with `simulated, not executed: <reason>; see \`amc governor check --agent <id> --action <CLASS> --risk med --mode execute\``, and the run summary adds `simulated  N tool call(s) ran as SIMULATE: nothing was executed or written` (`simulatedToolCalls` in `--json` and stream-json results). The run still ends `complete`. To reach EXECUTE, see "Reaching EXECUTE" in `docs/GOVERNOR.md`. The audit row of each completed write, edit or patch carries `fileChanges` in its payload, one entry per file the call wrote or deleted: the workspace-relative path, the SHA-256 and size of the bytes read and written (`beforeSha256` is null for a new file, `afterSha256` is null for a deleted one), the replacement count, the SHA-256 of the diff shown and whether it was truncated. It carries no file content. Only the payload carries these entries, the side of the row that is encrypted at rest: the row's plain `meta` names no file and holds no content digest, which a short protected file could be brute-forced from. A resumed session reads the first entry back from the payload, only while the payload still hashes to the digest the signed row commits to, and compares its `beforeSha256` against the file to tell whether it still holds the bytes the interrupted call read.

When `fs.edit` finds no exact copy of an edit's `find` text, it looks again, once, under a fixed list of canonical forms, each adding to the one before: the file's missing final newline allowed for (`final-newline`), CRLF or CR read as LF (`line-endings`), spaces and tabs at a line end ignored (`trailing-whitespace`), accents compared in one Unicode form, NFC (`unicode-nfc`), no-break and other Unicode spaces read as a space (`unicode-spaces`), curly quotes read as straight ones (`quotes`), and last a tab in a line's indentation read as spaces up to the next multiple of four columns (`indentation`). The order runs from the change that alters least to the one that alters most: line endings and a final newline never change what a line says, while indentation is meaning in Python and YAML and the tab width is an assumption. The first form that finds the text decides. If it finds it in one place, only that place is replaced; if it finds it in two or more, the edit is refused and no wider form is tried. A match must start and end on whole characters of the file (never inside a CRLF pair, a tab or an accent with its marks), and every byte outside it stays as it was. Lines at the start and end of the replacement that are the same as in `find` keep the file's own bytes (their trailing spaces, Markdown hard breaks, no-break spaces, curly quotes and line endings); only the lines in between are written from the replacement. Those take the file's most common line ending (CRLF, LF or a lone CR); a CRLF the replacement holds on purpose is also written as the file's line ending, and the result line says so (`your replacement's line endings were written as the file's (LF)`). No final newline is added where the file had none. For an `indentation` match the new lines take the matched lines' tabs or spaces, every line's leading whitespace included (a tab at the start of a line inside a string literal becomes spaces in a file indented with spaces); it is refused when the replacement's indentation is not a whole number of tabs, when the matched lines mix both, or when the match starts inside a line's indentation (that would be a deeper block than the text sent). A `find` that is empty or only whitespace after reading never matches by canonical form. An edit that would leave the same bytes is refused. `replaceAll` never matches by canonical form. Canonical matching is skipped for files over 1,000,000 characters and `find` texts over 100,000, and a form that would change nothing in either text is not tried; one call may read at most 8,000,000 characters through forms across all its edits, after which an edit with no exact copy is refused, saying so. Everything else is the same as for an exact match: read-before-edit, the path policy and guards, the approval preview (it shows the diff of the bytes that will change), the checkpoint and the evidence. The result says how the text matched (`edited f.txt (1 replacement; the text matched when line endings are ignored)`), the audit row's payload entry in `fileChanges` adds `canonicalMatches` (the edit's number and the form), the row's `meta` repeats them as `editCanonicalMatches` (form names only), and `amc session show` lists each such edit. When the text is found nowhere, the refusal adds the closest lines of the file: their line numbers, how they differ from what was sent (for example "line 41 differs in indentation (the file has a tab where you sent 4 spaces) and in trailing whitespace"), at most twelve lines of at most 200 characters each, numbered like `fs.read` and placed inside AMC's untrusted-text fence as file text. The hint shows only lines the agent has been shown by `fs.read` (a read with `offset` and `limit`, or one cut at `maxBytes`, shows only its lines); when the closest text lies outside them, the refusal says so and shows no text. The hint is found by matching whole lines, so its cost grows with the file's size; it is left out for files over 1,000,000 characters or 50,000 lines, and when no line is close enough. Each line is redacted whole, with the patterns tool output uses, before it is cut, so a secret across the cut is still hidden. An ambiguous match and a spent budget add `editRefusal` (`ambiguous-canonical` or `canonical-budget`) to the audit row's `meta`, and `amc session show` lists them. It is given only after the read-before-edit check passes.

Native file, search, shell and web tools also accept arguments that drift from their schema in a few harmless, well-known ways. Before anything else reads the call (the approval question, the guards, the policy check and the tool), AMC rewrites: a number or a true/false sent as text (`"2"`, `"true"`; never `"02"`, `"2.5"` for a whole number, `"yes"` or a number too large to hold exactly), `null` for an optional field that is not text, one value where a list of that type is asked for, a list sent as JSON text, and a parameter name the tool declares as another name for one of its own (`fs.read`, `fs.write` and `fs.edit` accept `file_path` for `path`; `fs.edit` accepts `old_string`, `new_string` and `replace_all` for `find`, `replace` and `replaceAll`), used only when the parameter itself is absent. A call that does not fit the schema and gives one parameter under two of its names with different values is refused (`the arguments name "path" twice, as "file_path" and "path", with different values; send it once, as "path"`), recorded as a failed call, and nobody is asked about it; the same value under both names counts once. Only a call that does not fit the schema as sent is rewritten, so a call that fits is never touched, even if it carries one of those other names (in particular `fs.edit` with `path` given reads `old_string` only when `path` is missing too, as in `{file_path, old_string, new_string}`). It never changes a text field (paths, commands, patterns, file content), a field the tool marks exact (`fs.edit`'s `edits`), a value that would still not fit the schema, a field whose type is a choice of several, and never adds a missing required value. The rewrite is used only when the whole call then fits the schema; otherwise the call goes on as sent and fails as before. The person asked to approve sees the rewritten arguments, the bytes that run, and the repeated-call guard counts the rewritten call. The question's `approval/request` row records `argumentCoercions` too, so a call a person refuses still says what was rewritten. The Studio approval card rewrites the recorded call again by the tool's rules, shows it only when that repeats the recorded rewrite and the result matches the bytes the request binds, and says in words which fields were converted; any other difference is not shown, as before. The model's own text stays in the session's recorded tool call, and the tool's audit row adds `argumentCoercions`: each field and what it was read from and as (`offset`, `string` to `integer`), never its value. `amc session show` lists them.

`apply_patch` applies one Codex-format patch to several files in one call, through the same read-before-edit ledger, workspace bound and signed path policy as `fs.edit`. The grammar: `*** Begin Patch`, then sections `*** Add File: <path>` (lines prefixed `+`), `*** Delete File: <path>` and `*** Update File: <path>` (optionally `*** Move to: <newpath>`, then hunks introduced by `@@` or `@@ <context line>`, with lines prefixed a space, `-` or `+`; `*** End of File` anchors the preceding hunk at the end of the file), then `*** End Patch`. Paths are workspace-relative. An absolute path, a `..` segment, a path named twice (lexically, as the same real file under two spellings, or as two spellings that differ only by case or Unicode normalization, which are one file on the volumes most agents run on and so are refused on every platform), a path that traverses a symlink below the workspace root, and a path inside `.amc` or `.git` are refused. Every section is parsed, resolved, read and planned before any file is written, so a refusal at that stage writes nothing and is a definite failure: an unread file, a file changed since it was read, a directory or other non-regular file where a file was named, a hunk that matches zero or several places (the count is reported), a patch whose hunks together would cost more than 50,000,000 line comparisons to locate (proving each match unique scans the rest of its file; two long lines of equal length count once per 64 characters; locating runs on the main thread, so the budget bounds the call to a fraction of a second), a file that is not valid UTF-8, an `Add File` that already exists, a `Move to` onto an existing file, and a patch whose `fileChanges` evidence would not fit the workspace's signed per-event payload cap (`retention.maxPayloadBytesPerEvent`, 65,536 bytes by default), so an edit never lands while its evidence row is refused. A move keeps the source file's permission bits. Each hunk must match exactly once; failing an exact match, fallbacks are tried in order, each adding to the one before: trailing whitespace ignored on both sides, then accents in one Unicode form, Unicode spaces read as spaces, and curly quotes read as straight ones. The output says which one matched, and the file's `fileChanges` entry records it as `canonicalMatches` (hunk number and form). There is no indentation fallback. The Unicode fallbacks share `fs.edit`'s limits: they are skipped for files over 1,000,000 characters, and they count against the same 8,000,000-character budget per call. A hunk found nowhere is refused with the closest lines of the file, as for `fs.edit`. The file's line ending, byte-order mark and final-newline state are preserved. Every section is then checked again against the bytes it was planned on, all of them before any file is written, so a file that changed since planning stops the whole patch with nothing written. The sections are then written in order by one helper process (the one described for `fs.write` above), which checks each one again right before writing it. If a later section fails there after earlier ones landed, the result is `ok: false`, its output lists the files written and not written, from what landed (a move whose new file was written before its source delete failed counts the new file as written), and `fileChanges` names each file written; there is no rollback. If the helper process itself stops or fails mid-patch, the output also names the one file it may have been writing, and the call is recorded as having an unknown effect. The signed path policy sees every path the patch names: they are projected onto the `path` argument before the allowlist guard runs, and a patch that does not parse is denied as having no path. The `allow.paths` globs therefore decide where `apply_patch` may write, move or delete; in the default policy it takes `fs.edit`'s scope, `./workspace/output/**`, and widening it is the same deliberate decision as widening `fs.edit`. In SIMULATE mode it returns the diffs and writes nothing. In a session the model's tool call is itself recorded as one signed event before it runs, so the same per-event cap bounds the patch text there (64 KiB by default, against the tool's own 2,000,000-byte limit): a larger patch cannot be recorded and does not run, so large edits go in several calls. The patch travels in the `patch` string argument, because AMC's tools are JSON-schema function tools; Codex (openai/codex `main` at `25f4940d4`) offers `apply_patch` as a freeform tool whose whole input is the patch text under a Lark grammar, so there is no Codex argument name to match, and the patch grammar is the same.

`ls` lists one directory level, the workspace root by default: `d name/` for a directory, `f name  <bytes>` for a file, `l name` for a symlink, which is never followed. Entries are sorted by name and capped at `maxEntries` (default 500, at most 2,000); a notice counts the entries not shown and another the entries hidden by repository ignore rules, which `includeIgnored` reveals; a directory that is itself ignored, or lies under an ignored ancestor, lists nothing but a notice saying so, as `glob` and `grep` list nothing there. `.git` and `.amc` entries of any kind (a `.git` file, a link so named) are left out by name, directories also by file identity, and both are refused as a path; a directory whose name could alias one of them on some volumes (a trailing dot or space, `name:stream`, an 8.3 `NAME~1` form) is left out as the walk skips it, while a file so named is listed. A path outside the workspace and a file path are refused. Like `glob` and `grep` it declares no path policy of its own, and like them it records the directory it observed, so that directory's scoped instructions load. It runs on the main thread: a directory with very many entries costs one `readdir` of all of them before the cap applies.

`grep` searches with a JavaScript (ECMAScript) regular expression, not ripgrep syntax, inside a worker with a hard deadline (`timeoutMs`, at most 10 seconds) and a heap cap. Its options: `fixedStrings` (match the pattern literally), `caseInsensitive`, `multiline` (the pattern is tested against the whole file with dot matching newlines, and each match is reported at its first line), `context` (0 to 10 lines before and after each match, printed as `path-line-text` with `--` between groups), `mode` (`content`, the default `path:line:text`; `files`, unique paths; `count`, `path:count` lines and a total over the files shown), `offset` (skip that many matches, or files in `files` and `count` mode) and `maxResults` (the page size, default 100). A match that falls inside the previous match's context is still printed as a match. The count total covers the files shown, and says `on this page` when the page is not the whole result. The caps still speak: the result-cap notice names the next `offset` (unless the output byte cap also cut the page, since that page's count would include matches never printed), a page past the end says how many matches (or files) exist in total, and `maxScannedBytes`, the 20,000-file walk cap and the deadline bound the skipped matches too, so a page is never claimed complete when the scan was not. `glob` gains `sortBy`: `name` (the default, the deterministic walk order) or `mtime` (newest first).

`--approve-tools ACTION_CLASS` requests the signed approval gate before tool execution under that class. Configure the approval policy and authorized decision path using [Approvals](APPROVALS.md). A grant or approval does not widen signed path scopes, budgets or other controls. Available sandbox backends and actual process confinement are different facts; Code Mode still refuses an unconfined process. This guide does not promise an OS sandbox for arbitrary extensions or MCP servers.

Native chat shows each gated call before it runs (a diff, a command and folder, or a host). Where the signed approval policy lets one person decide, as in a new solo workspace made by `amc init --coding`, you answer in the same terminal by typing `y` or `n` and pressing Enter: `y` allows that one call, `n` refuses it, anything else stops the turn (see "Approving in native chat at the terminal" in [Approvals](APPROVALS.md)). Where the policy asks for more, the prompt accepts a **private session-file path** for an existing authenticated local user. From the same AMC workspace, log in with an ACTIVE account from its signed users configuration. For example, if the account is named `reviewer` and the destination does not exist:

```sh
amc approvals login --username reviewer --token-file "$HOME/amc-reviewer.session" --ttl-minutes 15
```

The password prompt is masked. Login prints the actual identity, roles, expiry and canonical file path; it never prints the password or session token. Supply that path when chat requests the approval session, then review the exact pending request. The file is created exclusively with private permissions (0600); an existing destination is refused. Each login defaults to 15 minutes and accepts 5–60 minutes, matching the existing session API's minimum. Use `--json` for metadata, or explicitly select `--password-stdin` for redirected input of at most 4096 UTF-8 password bytes; passwords are never command arguments. Input keeps whitespace and removes only one optional final line ending.

Login does not create an account, assign OWNER or grant approval authority. An administrator provisions signed local accounts through the existing `amc user init` first-owner setup and `amc user add` workflow; use `amc user list` to inspect existing accounts before setup. Existing request roles, quorum, policy, revocation and expiry still apply. The installed stdio MCP acceptance exercised this login and an authenticated decision against the exact pending request before allowing the tool effect.

For a local or remote MCP server, follow [Native MCP](NATIVE_MCP.md):

1. Create an explicit server JSON configuration. Stdio uses a selected executable and credential references in `envRefs`; Streamable HTTP uses a pinned endpoint/origin and `headerRefs`. Store secrets through the credential service.
2. Run `amc agent-loop mcp-catalog --config mcp.json --json`. This connects to the configured server and disposes the connection after discovery; it is not part of the read-only guide.
3. Review the catalog digest and original/generated tool names. Pin `expectedCatalogDigest`, choose each remote tool/action-class grant, and independently add the exact generated names and matching classes to signed tool policy.
4. Supply `--mcp-config mcp.json`, `--tools workspace` and the matching `--approve-tools ACTION_CLASS` to run/chat. All grants in that invocation must match the approval class. No allowlist is widened automatically.

Changed catalogs/configuration, missing grants or broken connections refuse dispatch. Mounts belong to the selected session and are disposed at exit/cancellation; no old connection grants are reused automatically. The native client supports stdio and Streamable HTTP, with separate installed CLI/SDK acceptance for each transport.

## Embed the native runtime

The [native SDK](NATIVE_SDK.md) lets Node and Python applications own a local AMC process. The TypeScript entry point is `AMCNativeClient` from `agent-maturity-compass/sdk/native`. Use `newSession()` and `session.prompt()` for multiple turns, iterate committed response updates, request cancellation, and call `closeAndVerify()` for a separate cold-verification receipt. Use explicit `session.release()` followed by `resumeSession()` for an eligible handoff.

SDK updates are committed response blocks, not a claim that every provider token is already verified. The SDK's ACP configuration is its own supported surface: consult its guide for provider and tool options rather than assuming every `agent-loop run` flag exists there. Closing, releasing and verifying have different effects; choose the operation that matches the application's intended session lifecycle.

## Public task validation

A completed model turn does not establish that its result works. AMC can run explicitly selected public checks after a normal turn, using signed `fs.read` for a file digest or `bash` for a command. Existing budgets, approval, timeout and cancellation controls apply. Check results are separate from both the turn ending and cryptographic evidence verification. These are AMC-native functions and require no DSH or Pi runtime.

Create an operator-owned JSON file containing the checks you intend to run:

```json
{
  "schemaVersion": 1,
  "checks": [
    { "id": "unit", "title": "Public unit tests", "command": "npm test", "timeoutMs": 120000 }
  ]
}
```

Select checks explicitly; merely providing the file does not select every command:

```sh
amc agent-loop run "Implement the requested change" --provider PROVIDER --model MODEL --tools workspace --validation-config ./public-checks.json --validate unit --json
```

Repeat `--validate ID` to select up to eight checks. Use `--validation-config-sha256 DIGEST` to pin the reviewed file bytes. Interactive `agent-loop chat` supports the same options and keeps the digest pinned across its child turns. The native SDK accepts `validationConfig`, `validationConfigSha256` and `validate: ["unit"]`; its result exposes `validation`. ACP returns the same result under `_meta["dev.agentmaturity.amc"].validation` and advertises `taskValidation` support. Missing metadata from an older peer is unavailable, never a validation pass.

The separate states are **not-requested**, **pending**, **passed**, **failed** and **unavailable**. A known nonzero check exit fails validation; denied execution, cancellation, timeout, missing confinement or an unknown outcome remain unavailable. Selecting a check grants no shell authority. Native Linux shell confinement and all existing signed policy checks still apply. The CLI returns a nonzero exit when requested validation does not pass, even if the model turn ended `complete`.

Validation records bind the current turn, selected IDs, configuration digest, actual call identity and output event. They do not insert synthetic model calls into the conversation or send hidden evaluator answers to the model. This version performs no automatic repair continuation. Passing the operator's public checks establishes only those checks' outcomes, not general correctness.

## Optional: bring external history and share portable evidence

External capture and imports supplement AMC evidence; they do not supply AMC's native execution features. Skip this section when you only need the standalone runtime.

Optional DSH capture (`docs/adapters/deepseek-harness.md` in the source checkout) uses an operator-installed, signed hash-pinned launcher in headless mode. Configure its gateway route/model and approved launch file explicitly. Process output is not native tool evidence; private reasoning stderr is omitted, and only actual gateway receipts establish observed model traffic. The adapter preserves DSH authentication boundaries and makes no claim to control its internal tools.

For an existing plaintext DSH v2 session export, preview the import before applying:

```sh
amc import ./session.v2.jsonl --agent default --dry-run --json
```

Inspect the reported source hashes, semantic digest, failures, unknowns and losses. Apply the same source with `--expected-digest` set to the reviewed semantic digest. The importer preserves settled stream records, tool/cancel outcomes and lineage; inherited history is not counted as new child execution. It refuses unsupported required formats/events and malformed rows. Compressed Zstandard files and v0/v1 migration require an explicit supported export first.

Imports remain `SELF_REPORTED` and `NOT_EVALUATED`. `amc imports show IMPORT_ID` lists normalized artifacts and portable profile paths. The [External Evidence Profile](EXTERNAL_EVIDENCE_PROFILE.md) explains standalone verification with `amc imports verify-profile profile.json --original original.jsonl --json`, independent digests and admitted authority keys; an unsigned profile names no signer, so that command exits 1 for it even when its digests check out. A valid portable file does not establish its source task ran or succeeded, and the profile's availability does not establish industry adoption.

## Source entry points for Graphify

Use the [Code Graph guide](CODE_GRAPH.md) for extraction and queries. The following paths identify current source entry points in a checkout; they are reading pointers, not claims that the last generated graph contains these additions. Regenerate the code-only graph after the implementation batch settles. Runtime callbacks and dynamic imports may remain inferred or unresolved.

| Workflow | Start reading here | Follow into |
|---|---|---|
| First-use inspection and credential metadata | `src/setup/nativeFirstUseGuide.ts`, `inspectNativeFirstUse` | `src/credentials/localCredentialsService.ts`; `src/cli-credentials-commands.ts` |
| Interactive and single-turn execution | `src/setup/nativeInteractiveSession.ts`; `src/setup/nativeChatProfile.ts`; `src/cli-agent-commands.ts` | `src/kernel/agentLoopRunner.ts`; packaged runtime seam `src/kernel/amcRuntime.ts` |
| Session ownership and cold verification | `src/session/sessionOwnership.ts`; `src/agent/runReport.ts` | `src/ledger/ledgerSessionTransactions.ts`; `src/session/sessionService.ts` |
| Native context compaction | `src/cli-session-compaction-commands.ts`; `src/session/sessionCompactionWorkflow.ts`; automatic: `src/agent/compaction/autoCompact.ts` | `src/session/sessionService.ts`; `src/session/surfaceCompaction.ts`; `src/session/surfaceCompactionValidation.ts` |
| Governed workspace/MCP calls | `src/agent/agentToolset.ts`; `src/setup/nativeMcpConfig.ts` | `src/mcp/nativeMcpClient.ts`; `src/mcp/nativeMcpHttpTransport.ts`; the recorder binder in `src/cli-agent-commands.ts` |
| Application-owned native runtime | `src/sdk/nativeAgentClient.ts`, `AMCNativeClient` | `src/acp/acpCli.ts`; `src/acp/acpStdioMain.ts`; `src/acp/acpAgentServer.ts` |
| Signed native text/command extensions | `src/cli-native-extension-commands.ts`; `src/extensions/nativeExtensionRuntime.ts` | `src/extensions/nativeExtensionStore.ts`; `src/prompt/context/contextHost.ts` |
| DSH process capture | `src/adapters/deepseekHarnessLaunch.ts`; `src/adapters/builtins/deepseekHarness.ts` | `src/adapters/adapterRunner.ts`; gateway and ledger capture paths |
| Imported and portable history | `src/importers/dshSessionImport.ts`; `src/importers/neutralImporter.ts` | `src/importers/externalEvidenceExport.ts`; `src/standard/externalEvidenceFiles.ts` |

Follow the actual extracted edges and read callback bindings where no static path exists. A code graph makes the implementation easier to navigate; it is not runtime evidence.

### Provider-valid tool names

Keep signed permissions and explicit tool choices in AMC's original names, such as `fs.read`. AMC translates names for its native Chat, Responses and Anthropic APIs and resolves responses against the exact offered tool set. Signed call records retain both the original permission identity and decoded provider name. Unknown or changed provider names refuse before execution; historical replay does not restore a removed grant. See [native provider identity](PROVIDERS.md#native-tool-identity-and-provider-names).
