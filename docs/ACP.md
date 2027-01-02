# Agent Client Protocol (`amc acp`)

`amc acp` serves the [Agent Client Protocol](https://agentclientprotocol.com/) over stdio for editors such as Zed and
JetBrains, and is the transport under the TypeScript and Python SDKs and Studio native tasks. Every session it opens is
a signed, hash-chained AMC session: what the editor sees is projected from committed rows, never from the raw provider
stream. This page lists what the server implements in the current source build, what it refuses and why.
AMC can also be the client side, starting another ACP agent for one task: see [ACP delegates and cross-vendor review](ACP_DELEGATES.md).

Schema: the vendored `@agentclientprotocol/sdk` 0.18.0 schema (`vendor/acp-schema`), against which every inbound frame
is validated. Outbound frames are checked against the same schema in tests.

## Methods

| Method | Status | Notes |
|---|---|---|
| `initialize` | implemented | `authMethods: []`: the workspace and agent are fixed by whoever spawned the process |
| `authenticate` | implemented | a no-op, honestly |
| `session/new` | implemented | `cwd` must be the launch workspace; servers of the editor in `mcpServers` are left out, never started (see [Servers of the editor](#servers-of-the-editor)); `additionalDirectories` unsupported |
| `session/load` | implemented | verified resume; history replayed as `user_message_chunk` / `agent_message_chunk` / tool updates |
| `session/fork` | implemented when the runtime can inherit verified context (`sessionCapabilities.fork`) | `_amc/session/fork` is the lineage-only CLI fork. With `words: {upTo?, stepsStay?}` in `_meta["dev.agentmaturity.amc"]` it copies the messages and the finished answers as plain text, which any AI can read. A chat that holds steps or pictures needs `stepsStay: true`; those then stay in the old chat; a server that can do this advertises `forkWords: "amc-fork-words-v1"` |
| `session/prompt` | implemented | text, images and audio as the route supports; `stopReason` per the ACP table plus `_meta["dev.agentmaturity.amc"]` with the execution phases |
| `session/cancel` | implemented | a signed `loop/cancel` with cause `user` |
| `session/request_permission` (agent → client) | implemented | see below |
| `$/cancel_request` (agent → client) | sent for a withdrawn permission request | unstable in schema 0.18; a client may ignore it, and the server ignores any later answer either way |
| `session/list` | with `--keep-chats` | the chats that this start can open: the same agent, folder and settings, 50 at a time. No words of a chat. What was left out is counted by reason in `leftOut` under `_meta["dev.agentmaturity.amc"]` |
| `session/close` | with `--keep-chats` | puts an idle chat aside; `session/load` opens it again |
| `session/set_mode`, `session/set_config_option`, `session/resume` | not implemented | `-32601`. No stub returns success for something the server does not do |
| client `fs/*`, `terminal/*` | never called | AMC runs its own governed tools under the signed allowlist and OS sandbox; delegating edits or commands to the editor would bypass the tool pipeline |
| `_amc/session/release`, `_amc/session/events`, `_amc/session/withdraw`, `_amc/session/mcp`, `_amc/ask_user` | AMC extensions | release a writer, paged authenticated history, withdraw a queued submission, MCP status, `ask_user` to the client (`--ask-user`) |
| `_amc/session/steer` | AMC extension | add plain text to the running prompt owned by this connection |
| `_amc/session/live_text` (agent → client) | AMC extension | the words of an answer while they are written, for a client that sends `liveText: "amc-live-text-v1"` in `clientCapabilities._meta["dev.agentmaturity.amc"]`. Each notice has `sessionId` and `headerEventId`, and either `text` or `end`. The words are provisional ([Live text](NATIVE_HEADLESS.md#live-text)); the answer is what `session/update` sends |

When `agentCapabilities._meta["dev.agentmaturity.amc"].steerTurn` is `true`, send `_amc/session/steer` as a request with `sessionId` and `text`.
If the server also advertises `steerPromptId: true`, include `promptId` with the original `session/prompt` JSON-RPC `id`. Keep the ID's string or integer type and use a distinct prompt ID each time. A stale ID is refused. Clients that advertise `steerPromptId: true` in the same `clientCapabilities._meta` namespace must send it. Older clients that omit it target the prompt active when the request arrives.
Use the same private stdio connection that started the active prompt. A second ACP client cannot use a session ID to act through the first client's writer. The request takes plain text up to 16 KiB in UTF-8. AMC admits up to four submissions per turn and runs the same prompt-submit hooks used for typed prompts.

The response is `consumed` with `turn` and `requestEventId` once AMC records a signed model request that includes the text. `not-consumed` or `refused` returns `turn` and `reason`. The turn is `null` when there is no active prompt to identify. Text can only reach the targeted turn and remains subject to its existing approval and tool policies. Cancellation still uses `session/cancel`.

## Size of a line

`--stop <condition>` sets a limit over the whole session, for example `--stop max-cost-usd:5` or `--stop max-tokens:100000`. It is repeatable, takes the same conditions as [`agent-loop run`](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/AGENT_LOOP_CONTINUITY.md#run-limits), and stops with stop reason `cancelled` after the step that passes it. The signed log names the limit. In the SDK it is the `stop` option.

One line to the server may have 262,144 bytes. `--input-bytes <n>` gives more room, up to 12,582,912 bytes, for long
messages and for pictures, which grow by a third on their way as text. Studio starts its own programs with the most. The
server names its number as `limits.inputFrameBytes` in `agentCapabilities._meta["dev.agentmaturity.amc"]`. A line above it
closes the connection.

## `session/update` kinds

| Kind | Source |
|---|---|
| `agent_message_chunk` | each committed assistant text block (block-sized, when committed: there is no token stream over ACP by design, see `src/acp/acpProjection.ts`) |
| `agent_thought_chunk` | each committed `thinking` block |
| `user_message_chunk` | history replay only |
| `tool_call` | the committed `tool/call` row: `title` (tool name), `kind` (`fs.read` → `read`, `fs.edit`/`fs.write` → `edit`, `bash` → `execute`, `glob`/`grep`/`tool_search` → `search`, `web_fetch`/`web_search` → `fetch`, `todo` → `think`, anything else `other`), `locations` for fs tools from the frozen `path` argument, resolved to an absolute path inside the session workspace (an argument that escapes it is not announced), `status: "pending"`. No `rawInput`: complete arguments can exceed a frame and the row's digest already binds them |
| `tool_call_update` | the committed result: `completed` or `failed`, the recorded text as content. `fs.edit`/`fs.write` results carry the recorded, bounded, secret-redacted unified diff as text. No `{type: "diff"}` block: ACP's Diff needs the file's full new text, which the ledger never records |
| `plan` | the signed current plan (`todo`), only for clients that negotiated `currentPlanUpdates` |
| `available_commands_update` | after `session/new`, `session/load` and `session/fork`: the skills a prompt can call (`/name`), from the same roots an ACP prompt resolves: those accepted in AMC's own home and the workspace's (a `--credentials-home` other than AMC's home is not read for skills under ACP). Skills only: `amc acp` loads no native extensions |

## Permission requests

With `--tools workspace --approval-mode default`, AMC asks before calls outside READ_ONLY.
Use `plan` to simulate changes, `accept-edits` to skip questions for WRITE_LOW too, `untrusted` to ask even for reads except `ask_user`, or `refuse` for work without a person: what needs a yes is refused at once.
Signed rules still apply. Choose a mode or use `--approve-tools` with its optional `--approve-risk`.
The native SDK takes the same mode as `approvalMode`.

With `--approve-tools <class>`, every tool call raises a signed approval request through the approvals engine. The
server flushes the committed tail (so the `tool_call` being decided has reached the client), then sends
`session/request_permission` whose `toolCall.toolCallId` is that committed tool call's id, with the raised request's
identity in `_meta["dev.agentmaturity.amc"]` (`approvalRequestId`, `requestDigestSha256`, `actionClass`, `riskTier`,
`boundHashes`, `expiresAt`).

The question names the step: `Run a command: npm test` or `Change a file: notes/day-1.txt`. Under it stand the command or
the changed lines, and what AMC says about the step in plain words. A step that seems to hold a key or a password is not
sent to the editor: the question gives only its kind. There is no `diff` block, because ACP asks for the whole new file.

These options follow, with the words the editor shows:

- `reject_once`, "No, and stop" (always): cancels the turn, cause `user`, by `acp-client`. No decision is recorded. It stands
  before the other no, so a program that picks a no by its kind ends the turn.
- `reject_go_on`, "No, go on" (always): records a signed no and leaves the turn open. The AI reads that the step was not
  approved and goes on. With a pinned login the no carries that name, and a reason from the client goes to the AI. Without
  one the record says that nobody signed in. When the no cannot be recorded, the turn is cancelled.
- `allow_once`, "Yes, once" (with `--editor` and the permission of `amc editor`, see "Questions in the editor", or with
  `--reviewer-session-token-file <path>`, for a step that is shown whole and needs no
  signature; otherwise the question says where to answer): the operator pinned an active tracked workspace login
  (a private 0600 file) at launch. Selecting it re-checks the inbox item's integrity, that it is still `PENDING` with the
  digest the client was shown, that the login's roles may decide it, then records the decision through
  `amc approvals approve --expect-request-digest ...` under that login. The approval gate continues as soon as its own
  engine poll sees the recorded decision; the server's read-back afterwards only confirms, after the fact, that a
  decision by that login with the shown digest exists. It cancels the turn when none exists, and also when the decision
  was recorded but the approve command did not complete cleanly (for example lifecycle delivery failed); the log line
  says which of the two happened, and no retry is sent. The reason is never invented: the client supplies one in
  `_meta["dev.agentmaturity.amc"].reason` on its response, or the operator fixed one with `--reviewer-reason <text>`;
  with neither, the turn is cancelled.

The request is bound to the prompt that raised it: a late answer cancels that prompt or nothing, never a later prompt
on the session. The server stops waiting on an outstanding request when its prompt ends, when the approval expires,
and when the approval is decided elsewhere (for example with `amc approvals approve` or `deny`; the server re-reads
the request about once a second). It then sends `$/cancel_request` for it, so a client that implements that
notification (unstable in ACP 0.18, and a client may ignore it) closes the dialog, and it ignores any later answer. An
`allow_once` that lands after the approval was decided elsewhere records nothing and cancels nothing; a `reject_once`
still cancels the prompt that raised it, because cancelling is the safe side. When the committed tail cannot be
delivered before a request (a row that does not authenticate, or the output bound), no request is sent: the session is
unusable, and its prompt's poll disposes the turn.

Client text never grants authority on its own: the client only chooses between options this process offered, and the
engine's quorum and role rules apply unchanged. A client answer of `cancelled` is the client's own cancellation.
`initialize` advertises `permissionRequests: "amc-permission-v1"` when a gate is configured; a dead login is refused at
launch, not at the first approval.

## Negotiation with AMC's own clients

A client that identifies itself as an AMC SDK or Studio (it sends `clientCapabilities._meta["dev.agentmaturity.amc"]`)
receives only what it opted in to, because the shipped SDK clients treat unknown kinds and agent-to-client requests as
protocol errors:

| Opt-in | Enables |
|---|---|
| `currentPlanUpdates: "amc-current-plan-v1"` | `plan` |
| `thoughtUpdates: "amc-thought-updates-v1"` | `agent_thought_chunk` |
| `availableCommands: "amc-available-commands-v1"` | `available_commands_update` |
| `permissionRequests: "amc-permission-v1"` | `session/request_permission` |

A client without that metadata (Zed, JetBrains, any generic ACP client) gets thoughts, commands and permission
requests without negotiation. The current TypeScript and Python SDKs opt in to plans only, so approvals under the SDKs
still wait in the inbox for `approve()` / `pending_approvals()`.

## Editor setup

Go to your project folder and type one of these:

```
amc editor zed
amc editor jetbrains
```

AMC prints a text and says where it belongs: the settings file of Zed, or `~/.jetbrains/acp.json` (the button "Add
Custom Agent"). Copy it there, open the same folder in the editor and start a chat with the entry. AMC writes nothing
into the files of the editor.

- There is one entry for each AI in your own order (`amc me`), so you pick the AI by picking the entry.
  `--ai ollama/llama3.2` makes one entry for that AI.
- The entry works only for this folder. For another project, type the command there.
- The AI may read the files of the folder. Whether it may also change something after your yes is your answer to one
  question, see "Questions in the editor" below. Without that yes a change is only played through and nothing is written.
- The entry holds full paths, because an editor that was started from the desktop does not know where programs are.
  After an update of AMC or of Node, type the command again.

**Questions in the editor.** At a terminal `amc editor zed` asks once: "Let Zed show AMC's questions and send your answer?"
The usual answer is no. With a yes the entry holds `--approval-mode default --editor zed` in place of `plan`: Zed asks you
before each step that changes something, and AMC takes the answer that Zed sends as yours. AMC keeps the yes signed, for
this folder and this editor. Whoever uses the editor on this computer can then say yes in this folder.

- "Yes, once" stands there only for a step that is shown whole, needs no signature, and that the rules of the folder leave
  to one person who did not sign in. Everything else waits for a person in Approvals.
- The signed answer names the editor and says that nobody signed in. The record of the chat says that an editor showed its
  questions.
- `amc editor` shows which editor may do this. `amc editor zed --take-back` ends it at once, also in a chat that is open.
- A copy of the folder in another place asks again. In agent mode, and when another assistant starts AMC, no yes counts.

**Yesterday's chats.** The entries hold `--keep-chats`. With it AMC puts a chat aside when the editor closes it, and the
editor can list the chats of this folder and go on with one. The list shows the day and the number of questions, no words.
It holds only chats that open: with the same AI and settings as this entry, and not open somewhere else. A chat also stays
out when the signed rules for tools have changed since. A chat that was put aside is not closed, so it cannot be handed
over as a file yet; `amc agent-loop chat` has the same rule. Without the switch every chat ends for good with the connection.

**The key of the folder.** A folder that AMC set up by itself opens on this computer, and the record says that nobody was
at a terminal. A step that needs a yes is then refused at once, unless you let this editor show the questions (above); the
refusal names the command. Such a folder stays closed for another assistant, in agent
mode, and when it came from another computer. A folder with a passphrase of your own needs a private file outside the
folder, by its full path: `amc editor zed --passphrase-file /full/path/to/file`. When the key stays locked, `amc acp`
answers the editor with the reason `AMC_KEY_LOCKED` and one sentence.

Nobody has tried these entries inside the two editors yet. They were tried with a program that starts them as an editor
does. When a chat does not start, look first at the folder in which the editor starts the command: `amc acp` serves only
that folder.

### Servers of the editor

Zed and JetBrains can send their own tool programs along with a chat. AMC starts none of them, because nobody here has
reviewed them. The chat starts all the same. AMC names the servers in one sentence of the chat, in the signed record and
in `serversLeftOut` under `_meta["dev.agentmaturity.amc"]`. It keeps no command, address or key of them. Servers that you
want to use go through a review in AMC: [reviewed servers](NATIVE_MCP.md).

## Limits

- Block-sized text, when committed; no token streaming over ACP (see above).
- One frame is bounded at 900,000 bytes and one turn at 8 MiB of updates; over that the session is marked unusable
  and the turn cancelled rather than shortened.
- Schema 0.18.0 is vendored; newer spec shapes (`session/set_mode`, config options) exist in it but are not implemented.
- The ACP stream is not a verification verdict: `amc agent-loop verify <sessionId>` is.
