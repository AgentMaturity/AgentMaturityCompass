# Governed native MCP tools, resources, prompts and sampling

AMC can mount an explicitly configured stdio or Streamable HTTP MCP server into the native workspace tool pipeline. Discovery connects to the operator-selected server and reads its catalog. It does not grant the agent permission to call a tool.

Review the discovered catalog and pin its SHA-256 digest. Select each remote tool and its action class explicitly. Mounted tools have stable names of the form `mcp_<server-id>_<tool-name-hash>`; the catalog retains the original name and description. They still need entries in the signed AMC tool allowlist and remain subject to the existing runtime firewall, budget, approval and evidence paths. No configuration or permission is widened automatically.

At each invocation AMC re-reads the advertised catalog before dispatch. A changed digest, list-change notification, disconnect, protocol refusal, HTTP failure or the mount's own cancellation disposes that connection and its registrations. On a stdio mount, one call's own timeout or cancellation cancels only that request (AMC sends `notifications/cancelled`); the other granted tools stay usable. `timeoutMs` is an inactivity window: progress notifications from the server renew it, up to `maxTotalMs` per call (default 300000 or `timeoutMs` if larger, at most 3600000), and the result reports `amcProgressNotifications` when any arrived. Reconnection requires an explicit new mount with a reviewed catalog; stale grants are never reused automatically. Argument schemas are validated before calling the remote tool, and before a call that is not executed is simulated. A result that arrives after its grant was disposed is discarded, never replayed, and the failure says that the remote tool executed. Any tool call that fails after it was sent (a timeout, a broken stream on any transport, or a result discarded because it fails the reviewed output schema or arrives after disposal) is reported `TOOL_OUTCOME_UNKNOWN` with an unknown effect, decided from AMC's own dispatch state, never from server text. A journaled call then stays `outcome_unknown` and blocks the agent's journaled calls until it is reconciled. A call refused before it was sent stays an ordinary error. Calls remain isolated to the owning toolset, agent and workspace; there is no global catalog cache.

Native MCP tools with any write or other consequential class, including `WRITE_LOW`, commit a signed action intent before sending the tool call. If the journal cannot write that intent, AMC refuses the call without sending it. This does not change the reviewed action class or approval settings. Tools granted as `READ_ONLY` still follow the ordinary policy for reads; grant that class only to tools you know have no side effects.

The stdio server is a local program chosen by the operator; this is not a claim that its process or network activity is OS-sandboxed. On macOS and Linux it runs in its own process group: closing the mount ends stdin, then sends SIGTERM and, after two seconds, SIGKILL to the whole group, so processes a wrapper such as `npx` or a shell script started end too; a group that survives is reported as a cleanup failure. `amc agent-loop mcp-catalog --diagnostics` prints the last 16 KiB of the server's stderr and logging notifications, scrubbed of its configured credential values, when discovery fails; it never enters model context, tool output or the catalog digest. A server can misrepresent its own implementation, so a schema digest shows the advertised contract was pinned, not that the server obeys it. The same limit applies to remote servers: an explicitly pinned endpoint is an operator trust decision, not proof of the server's implementation.

For application composition, `discoverNativeMcpCatalog` and `mountNativeMcpServer` are exported from the main package. Mount into an existing `agentToolset` whose recorder is bound to the selected native session. Pass `requireReviewedNativeMcpGrants(...).capabilities` to `agentToolset` as `additionalCapabilities` when composing it; deferred search only includes late mounts whose implementation identities were reviewed at composition. Close mounted servers in the same finally block that closes the toolset. A completed protocol response with `isError: true` remains a failed tool result. Image, audio and resource blob content stays typed in the tool output with its media type, byte length and SHA-256; its base64 data is not placed in model-facing text. Server instructions are exposed as `serverInstructions` on the mount and `instructions` in the catalog. Their complete raw SHA-256 identity is included in the reviewed digest, including any omitted tail. The scrubbed text is bounded to 8 KiB and included as attributed, untrusted literal JSON in admitted tool descriptions. The model receives that guidance through the existing `tool_search` metadata path; it grants no authority. Instruction changes at the next handshake require a new reviewed digest. Resolved credentials and HTTP session identifiers are withheld from catalog/error output and scrubbed from tool output before recording.

## Read-only resources and deferred discovery

Mounted MCP definitions use deferred exposure, except where a chat has their tools from the start ([How long a server may take](#how-long-a-server-may-take-and-when-an-ai-gets-its-tools)). Separately admit the native `tool_search` capability as `READ_ONLY` in the signed tool policy. Search with `{"query":"lookup","limit":5}` to discover granted names, descriptions, argument schemas and `schemaDigestSha256` values. Discovery reads only current admitted registry metadata; it never executes a remote tool, enrolls OAuth or widens policy.

Activate one discovered deferred schema with a separate call: `{"activate":{"name":"<exact discovered name>","schemaDigestSha256":"<exact discovered digest>"}}`. Query and activation are mutually exclusive. Activation writes a signed `NATIVE_TOOL_ACTIVATED` audit row naming the tool, schema digest, admitted catalog digest, session, agent and loadout revision with `publication: "prepared"` before publishing the schema. This row records admitted preparation; publication also requires the post-write checks and is evidenced by subsequent request schemas. A missing evidence reference, failed writer, cancellation or changed admission prevents publication. The result returns the evidence reference and revision. Hidden and internal tools cannot be activated, and simulation leaves the loadout unchanged.

The next native request offers activated schemas and records their exact bytes in the existing signed `request/tools` row referenced by the request header. Requests already prepared, including retries, retain their original schema snapshot. Activation changes presentation only: calls still pass the same ToolPipeline restrictions, guards, approval, authorization and budget checks. Programmatic and Code Mode subcalls continue through that pipeline independently of the native offered-schema loadout.

Loadouts contain at most 20 deferred schemas per composed agent/session, and discovery remembers only the last 20 results. Loadouts remain in memory; a new composition, resumed session or fork starts empty and must search and activate again. No workspace file or imported transcript restores native activation authority. A changed signed tool policy, catalog identity, registration or schema digest revokes stale activation. Conditional schemas remain step admitted and lose activation after a later step denies their condition. Close discards the loadout. Durable loadout restoration is not enabled.

When the server advertises resources, `mcp-catalog` also reviews its resource list and templates and reports two AMC adapter names: `resources/list` and `resources/read`. Grant either through the existing config format and separately sign its generated `mcp_<server-id>_<hash>` identity. Both adapters require `READ_ONLY`:

```json
"grants": [
  { "name": "resources/list", "actionClass": "READ_ONLY" },
  { "name": "resources/read", "actionClass": "READ_ONLY" }
]
```

Listing returns the reviewed metadata and grants no read or ordinary tool authority. Read arguments are `{ "uri": "resource://server/docs/example" }`. AMC sends that identity only to the already pinned MCP endpoint; it never fetches the resource URI directly. Existing HTTP origin, egress, OAuth and credential policies still apply.

The catalog pins resource identities, descriptions, media types and templates alongside tools. Resources and templates each allow at most 256 entries and 32 continuation pages; the combined canonical catalog is limited to 1 MiB. URI strings are limited to 2048 characters. Credentials, fragments, traversal and malformed encodings are refused. Templates accept at most eight unique whole path-segment variables under a fixed scheme and authority. Reserved expansion, query operators and encoded segment-boundary escapes are refused. A resource result must contain 1–32 items with the exact requested URI, the reviewed media type when declared, and exactly one text or blob representation.

Both raw canonical results and final rendered output are limited to 2 MiB. A long one goes into the store for long answers, and the AI reads it there in parts. Typed content and `structuredContent` remain in the JSON envelope. Image, audio and blob bytes are replaced by their byte length and SHA-256 with `dataOmitted: true`; `amcLosses` records each omission. `amcProvenance` records the server, reviewed catalog digest, canonical raw result digest and byte length, and `trust: "untrusted-external"`. This is content provenance, not an authenticated server claim or execution authority. Native recording preserves the envelope; neutral event-log import retains it as self-reported, unevaluated external evidence.

Resource calls revalidate the catalog before dispatch. Reads also check catalog and HTTP recovery generation before publishing their result. Resource-list notifications invalidate grants, including notifications consumed inside HTTP response streams. Changed catalogs require operator review and a fresh mount. A read failure returns an explicit failed result; it does not fabricate empty or successful content. Request cancellation and deadlines use the existing mount lifecycle.

## Add a server in one step

```sh
amc mcp add notion                                     # a service that AMC knows the address of
amc mcp add wiki https://mcp.example.com/mcp           # another service on the web
amc mcp add notes -- node server.mjs                   # a program on this computer
amc mcp add --from '{"mcpServers": {…}}'               # the text from the web page of a service, or a file with it
```

At a terminal this is the whole job. AMC starts the server once, lists its tools, says how AMC treats each one and asks `Allow 3 tools? Type yes to sign, anything else to stop`. On `yes` it pins the catalog digest and one grant per tool in `<AMC home>/mcp/notion.json` (with `--scope project` in `.amc/mcp/notion.json`), adds each tool's AMC name and `tool_search` to the signed tool policy (`.amc/tools.yaml`), and signs the file. From then on each new chat in this folder starts the server: `amc chat`. To stop that: `amc mcp off notion`.

- AMC knows the addresses of Notion, Linear, GitHub, Sentry, Stripe, Microsoft Learn and DeepWiki, so their name is enough: `notion`, `linear`, `github`, `sentry`, `stripe`, `microsoft-learn`, `deepwiki`. Microsoft Learn and DeepWiki need no account. GitHub wants a key, and AMC says how to save it. Each address was read on the service's own page. These services belong to other companies, and AMC calls none of them before you add one. Slack and Figma let in only programs that are registered with them, so they are not in the list.
- Without `--scope` a server is saved only for you. `--scope project` puts it into this folder, for everybody who works there. A line for Claude Code fits too: `--transport http`, `-t` and `-s user` mean the same here.
- A key never goes into the line or the text. AMC refuses it without showing it again, and says how to save it: `amc credentials set NOTION_TOKEN`, then `--header-ref Authorization=NOTION_TOKEN` for an address or `--env-ref NOTION_TOKEN=NOTION_TOKEN` for a program. The saved value is the whole header, so for most services it begins with the word Bearer. When a long file name only looks like a key, add `--not-a-key`.
- With `--from`, several servers come one after the other, each with its own question. What does not come along is named, with the reason. Values of `env` and `headers` are never taken from the text; AMC names the key to save.
- An address needs `https`, except on this computer. AMC does not speak the older SSE way. Many services that name an address ending in `/sse` have a second one that ends in `/mcp`.
- `npx`, `uvx`, `docker` and other launchers fetch or pick a program at each start, so AMC cannot tell when it changes. At a terminal AMC asks whether you want to use it all the same. In a script it needs `--allow-unpinned`.
- What the server says about itself (tool names, descriptions, instructions for the model) is shown with every control, bidi and invisible character written as `\uXXXX`. It is the server's text, never an instruction from you, and AMC never uses it to decide what a tool may do. A tool whose name has such characters is not allowed.
- AMC scans each tool's name, description and argument descriptions and the server's instructions, and prints a warning under any that it flags, before you answer. Your `yes` accepts the reviewed text. A later tool text or server instruction change requires another review before the full catalog can mount. Tool results use the untrusted-data fence and receive no text-scan verdict. Findings name the source line, the view that matched (such as base64) and the rule.
- The scan looks for hidden characters, instructions concealed in comments, and known phrases asking the model to drop its rules, hide actions, send data out or call other tools. It checks common look-alikes, altered letter spacing, digit substitutions and up to three layers of supported encodings. Most rules skip a sentence that contains a negation, which can also hide an instruction in that sentence. Reworded instructions, unsupported languages and text inside images can pass. AMC warns when the input exceeds 1 MiB, the scan reaches a resource limit or a recognizable inner encoding remains unreadable.
- At run time each tool's description and every result reach the model inside AMC's fence, labelled with AMC's own name for the tool (`mcp_<server>_<hash>`), so neither can pass for AMC's or your words. A run prints each flagged description once and records it in the session's signed record; ACP and Studio sessions record it too, and an SDK caller that mounts servers itself passes `untrustedFindings` to `openAgentSession` to do the same. A project server (`--mcp <id>` from `.amc/mcp`) is used only from a folder this machine trusts.
- Every allowed tool gets the action class `WRITE_HIGH` unless you pass `--action-class`, so each call goes through your Action Policy and asks for approval like the agent's own shell commands. That class wants two people in most folders. While fewer people of the folder may say yes, a tool starts with `WRITE_LOW`, which asks one person before each call. A tool that says it can delete things starts with `WRITE_HIGH` all the same. So does every tool in a workspace for regulated work and under an organisation's rules. At the question of a `WRITE_LOW` tool, **Yes, for this chat** lets the agent use this one tool without a question until the chat ends ([more](APPROVALS.md#say-yes-for-the-whole-chat)). Pass `--action-class READ_ONLY` only for a server you know only reads. `--tool <name>` (repeatable) allows only the tools you name, and `--tool list_notes:READ_ONLY` gives one of them its own class. When a server says of a tool that it only reads, changes things or can delete things, that sentence stands under the tool. It never makes the class lighter.
- **You work alone and a tool asks for two people.** The question then offers **My own yes is enough…** on the page and `o` in the terminal chat. AMC shows a paper, you sign it, and AMC asks about the step once more, with one yes. It counts for the tools of this program as you allowed them. When its tools change and you allow the new ones, or when a second person who may say yes joins, two people have to say yes again. You can always say no. To take it back, open **What an AI may do** and press **Ask two people again for** that program. Work for a regulated workspace or under an organisation's rules keeps its number of people.
- `--yes` answers the question for a script, so the tools are allowed before anyone reads the list: read them first with `amc agent-loop mcp-catalog --config <path>`. Without a terminal and without `--yes`, `amc mcp add` writes the file unreviewed, as before, and prints the steps below.
- Before it starts the server, AMC says whether the server gets the key you saved for it, and records the start in the signed ledger. With a locked vault it starts nothing.
- No server file and no tool policy is written until you answer `yes`. Any other answer, Ctrl-C or a server that does not start leaves an existing file for that id as it was, so `--force` never breaks a server that already works. When a new server does not start, AMC shows its last words and saves the file unreviewed, so you type nothing again: `amc mcp review <name>` tries once more.
- The server id is lowercase (letters, digits, `_` and `-`), because it names the server in the signed tool policy.
- If the catalog changes, AMC reports the difference and refuses the mount by default. Run `amc mcp review <name>` to look at it again.
- The tool policy is per folder, and so is a yes. A server in the user scope ("only for you") is saved once and works in every folder of yours after one yes in each; the next section says how.
- When the server offers pages to read (MCP resources), AMC lists them and asks whether your AI may read them. `--pages` says yes without the question. Without a person or `--pages` they stay as they were, which is out for a new server.

## Bring the ones you have already

You used Claude Code or Codex before? Copy your tool programs from there, and look at each one:

```text
$ amc mcp bring
AMC starts your own Codex and asks for its list. Codex then asks each address on it whether it wants a sign-in. AMC itself calls nobody.
? Ask Codex for its list? Yes
+ tickets (Codex): npx -y example-tickets
    It needs TICKETS_KEY. AMC copies no value.
? Which ones? The space bar ticks one, Enter goes on. tickets (Codex)
Copied tickets. It is off until you allow its tools.
  Save its key: amc credentials set MCP_TICKETS_TICKETS_KEY_45A5C622
  Look at its tools: amc mcp review tickets
```

- It finds the ones that Claude Code uses in every project and in this folder, the ones that its installed plugins bring, the ones in Codex, and the file `.mcp.json` of this folder after you trust the folder (`amc trust workspace`). `--from claude-code`, `--from codex` or `--from folder` looks into one place. The page has the same under **Bring your things**.
- What belongs to this folder is saved for this folder (`.amc/mcp`). Everything else is saved only for you.
- A tool program of a plugin runs from the folder where Claude Code keeps that plugin. AMC writes this folder where `${CLAUDE_PLUGIN_ROOT}` stands. An update of the plugin gives it a new folder: remove the copy in AMC then, and bring it again. AMC opens no plugin outside Claude Code's own folder, and no package (`.mcpb`, `.dxt`).
- A new chat says how many tool programs the file `.mcp.json` names that AMC does not have yet, and how many saved ones still wait for your look in this folder. On the page both stand above the question and lead to the right place. In the terminal they are lines at the start of `amc chat`. **Tool programs** names the file too. **Tips** in **Settings** takes these lines away on the page. In the terminal, `amc settings set start.tips off` does the same.
- At a terminal AMC goes on with the copies that need no key. One yes starts each of them once and shows its tools, and one more yes allows the tools of all of them. Enter leaves that for later: `amc mcp review <name>`.
- In a script, `amc mcp bring <name> --yes` copies without the question. `--from codex --yes` also starts Codex. Without `--yes` a script only sees what is there.
- A copy starts nothing, replaces nothing and changes nothing in the other program. Values of keys stay there. The signed record holds how many were copied and from where, and that Codex was asked.
- No Codex, or an answer that AMC cannot read within 30 seconds: "Codex did not give a list that AMC can read. Nothing was copied." AMC never starts a program named `codex` that stands in the open folder.

## On and off in a folder

Your yes to a server also switches it on in this folder. `amc chat` then starts it by itself, together with the other ones that are on.

```sh
amc mcp list              # says for each one: on, off, or a chat needs it
amc mcp off notion        # new chats start without it; your yes stays
amc mcp on notion         # on again, without a new look at its tools
amc mcp on notion --must  # a chat does not start when this one fails
amc mcp off notion --everywhere  # off in all your folders; back: amc mcp on notion --everywhere
amc chat --no-mcp         # one chat without any of them
```

- The servers start side by side. When one fails, the chat goes on without it, and one line says which one, its last words, and `amc mcp test <name>`. With `--must` the chat does not start.
- A server that did not start stays out of the rest of that chat, so your next question does not wait for it again. When `amc mcp test <name>`, `/mcp test <name>` or **Try it** on the page works, your next question has it. A new chat tries it again by itself.
- A server whose tools or settings changed since your yes stays out until you look again with `amc mcp review <name>`.
- A chat keeps the servers that it began with. When you switch one on or off, that counts from the next new chat. Inside the chat of the terminal, `/mcp` does it for this chat too. When a server of an older chat is gone or has a new yes, AMC goes on in a copy, and the first chat stays as it is.
- The AI sees only the name of a tool at first. It searches for the tool, loads it and calls it. AMC asks you before a call, as the rules of this folder say.
- Servers stay out of a chat that only plans, of a chat without the tools of this folder, and of a chat in which nobody can answer a question. The folder must be set up: `amc init --coding`.
- To add a server to one chat yourself, use `--mcp <name>`. It starts beside the ones that are on, and the chat does not start without it.
- Which ones are on stands in `<AMC home>/state/mcp-use/this-computer.json`, only for you on this computer. A project cannot switch one on. The list is not a yes: a server without your yes in this folder never starts.
- `--everywhere` is for a server that is saved only for you, and **In my folders** on its page does the same: the server is then off in all your folders. No chat, no run and no session of an editor starts it. It does not start by itself, not with `--mcp <name>`, and not when you name its saved file with `--mcp-config` or `--mcp-prompt-config`, also not through a link or with capital letters that the disk takes for the same name.
- AMC looks into the list right before each such start: when `amc chat`, `amc agent-loop run` or `amc acp` begins, at each question in the chat of the terminal, at each new chat and each message on the page, at each session of an editor that keeps `amc acp` open, when a server that ended by itself would start again, and when you ask for its prepared requests or its pages in a chat or take one into a message. A chat that began with the server says so at your next question. A server that runs already goes on until that answer or that session ends.
- What you do yourself with the name of a server still works, because nothing of it goes to an AI: `amc mcp test <name>`, `/mcp test <name>` and **Try it** start it once, and a look at its tools and a sign-in work too. `amc mcp test` without a name leaves it out and says so.
- The names of the servers that are off in all your folders stand in `this-computer.json` too. When you remove a server, its name leaves that list. A command with another AMC home (`--credentials-home`) uses the file of that home.
- While AMC cannot read that file, no server starts for a chat, a run or a session of an editor, because AMC cannot tell which ones are off. `amc mcp test` without a name leaves them out, and with a name it starts that one once. `amc mcp list` names the file and says what to do, and `/mcp` in a chat says it too. While AMC cannot read the folder `mcp` in the AMC home folder, no server at all starts for a chat, a run or a session of an editor, because AMC cannot tell whether it is one of your own.
- The chat of the page has the same servers. The button beside the message field that sets how the AI works lists them under **Tool programs**, with one switch each for this chat. The line under the field names the ones that the AI may use. A request names the tool as the server does: `Use delete_note of notes`. The page sends names only; AMC looks each server up, and the signed record of the chat keeps its name, the fingerprint of its settings and its tools. Only the owner can use them there, at this computer. They stay out of a private chat, because AMC keeps the record of their work, out of a chat that searches the web, out of work that goes on after you leave, and out of a chat with an AI that cannot use tools. A server that is on by itself never keeps your question from going out: when it is not ready, the question goes without it, and the page says why.
- A chat of the page ends with its servers: after a new yes to one of them, or when it is gone, that chat takes no more questions and AMC says to start a new one.
- Only a person can switch. The signed record gets a row for each switch, and for each server that a chat left out. With a locked vault `on` is refused; `off` works, and says that the row is missing.
- `amc mcp add --yes` in a script that an AI started allows the tools but does not switch the server on.

## Inside the terminal chat

You need not leave `amc chat` to see or switch your servers.

```text
/mcp                 each server, and whether this chat has it
/mcp off notion      this folder and this chat go on without it
/mcp on notion       with it again
/mcp on notion --everywhere   no longer off in all your folders; each folder counts as before
/mcp test notion     start it once and say whether it works
/mcp login notion    sign in to its service
/mcp details         what the last answer started
```

- A recorded chat is bound to the servers that it began with. So after `/mcp on` or `/mcp off` your next question goes on in a copy, as after `/model`, and the first chat stays as it is. `/fork cancel` keeps the first chat and gives it its servers back; the switch in the folder stays.
- AMC cannot copy a chat with sound or with steps that only its own AI can read, for example after Gemini used a tool. AMC says so, and that chat keeps its servers. `/clear` starts a new chat with the ones that are on.
- A yes to tools is not given inside a chat, because it changes the rules of the folder. AMC names the command for it: `amc mcp review <name>`.
- A server that you named with `--mcp` at the start stays for the whole chat.
- While AMC waits for a sign-in, Enter stops the wait.
- `/mcp` and a prepared request do not run while the AI works. AMC keeps the line and does it after the answer.

## Prepared requests and pages in a message

Some tool programs offer more than tools: requests that somebody prepared (MCP prompts), and pages to read (MCP resources). You can take one into your message.

In the terminal chat, type the name of a program and press Tab:

- `/notes:` shows its prepared requests, and `/notes:weekly` takes one. Fill its open places behind it: `/notes:weekly red team`, or by name, `/notes:weekly team="red team" tone=short`. AMC asks for a place that has to be filled. Words that are left over go along as your own.
- `@notes:` shows its pages, and `What is in @notes:note://team/plan?` adds that page.

On the page, press the plus beside the field, or type `/` or `@` in it. Behind the plus and `/` your programs stand under **From your tool programs**, behind `@` under **Pages of your tool programs**. Choose the program and then what you need. It stands beside your words like a file, and you can take it out again.

You can do this with the programs of your chat that this folder allows. The pages need the yes "The AI may read the pages that this program offers", from the look at its tools. AMC starts the program for the list and for the text, and signs a row before each start. A request that was taken stands in the record as `NATIVE_MCP_PROMPT`, a page as a line of the program with its address and its sha256.

What comes back is somebody else's text. It goes to the AI between AMC's marks, and nothing in it becomes a command or adds a file. AMC adds nothing and says why when its scan finds a known trick in the text, when a page has more than 64 KB (a message on the page takes 16 KB in all), when a page is not among the ones you allowed, or when the program changed since your yes. A program that is saved only for you and that you allowed without its pages has to be removed and added again to allow them.

## Add one on the page

**Connections**, **Tool programs**, **Add a tool program**. It is for the owner at the computer where AMC runs, as the list below is.

1. Choose a service under **Ready to use**, or fill in the form: an address, a program on this computer, or the text from the web page of a service. A line that starts a program is read as one program with its arguments. AMC starts it without a shell, so signs such as `$` or `|` do nothing. For a key you write only its name.
2. Check what starts. The page shows the whole place of the program and each argument, or the address. You write each key in a field of its own, and AMC keeps it in its key store. Then you write your password and press **Look at its tools**. AMC starts the program, or calls the address, once.
3. Tick the tools that your AIs may use. Nothing is ticked at the start. Each tool stands there with the program's own words, a warning when AMC's scan found something in them, and what the program says about it: only reads, changes things, or can delete things.
4. Choose how AMC treats each tool. Beside each kind stands what follows in this folder: it asks you first, it asks more than one person, it runs without asking, or it is only tried out and the program is not called. Each tool begins with **Bigger changes**, or with **Small changes** while too few people here can say yes to the bigger ones. A kind that never calls the program in this folder is left out, as long as another one does. A kind that is lighter than what the program says itself needs one more tick.

**Look at its tools** on the page of a saved server goes the same way, for example after a change or in another folder. A server that is saved for you and did not change can only be allowed with the same tools. To allow others, remove it and add it again.

**Several at once.** When two or more saved programs wait for your look, **Tool programs** has a button for all of them, for example **Look at all 4**. The page shows what each one starts. Tick the ones to start and write your password once. Then all their tools stand on one page, each with a tick, and **Allow these tools** signs each program with its own tools. A program that needs a key or a sign-in first has a button of its own there. One press takes at most ten programs.

What the page sends in a later step is a random word, never the program or its arguments again. The word is good for ten minutes, for one person, one folder and one use. So a second press, another tab or a changed page cannot start or save anything else than what you saw. A key is in no answer, record or address. The signed record gets a row with your name before a key is saved, before the start, and before the yes, with the tools and their classes.

The addresses behind the page are `POST /api/v1/mcp/servers/text`, `/plan`, `/key`, `/look` and `/allow`.

When the service wants a sign-in, **Look at its tools** leads to that first, and the tools come after it.

## Sign in and out on the page

A service that wants a sign-in has **Sign in** or **Sign out** on its page under **Tool programs**.

1. A service may want to know which program asks. The page says that AMC sends its name and this computer's return address, and nothing about you, and it names the host that gets them. Nothing goes there before you tick **Allow it**. When that host belongs to an AI company that AMC knows, AMC sends nothing, and you need a key or a client ID of the service.
2. The page shows the rights that the service asks for, and a link to its sign-in page. AMC opens nothing itself. You sign in there, and AMC does not see your password.
3. AMC waits for up to five minutes and goes on by itself. The window of the service says at the end whether it worked. When nobody finishes, or the answer does not belong to this sign-in, nothing changes and the page says so.

When a service wants more rights later, the page names them and asks you to sign in once more. **Sign out** forgets the sign-in on this computer and calls nobody. When another tool program uses the same sign-in, the page names it first.

A sign-in works only in a browser on the computer where AMC runs, because the way back leads there. The signed record gets your name with each sign-in and sign-out, and the service with the rights that it gave. The token and the code are in no answer of AMC and no record. The link is shown to you alone, and it is not in the record.

The addresses behind the page are `POST /api/v1/mcp/servers/sign-in`, `/waiting` and `/api/v1/mcp/servers/<scope>:<name>/sign-out`.

## See, try, switch and remove on the page

The Connections page has a list of all saved servers under **Tool programs**, for the owner at the computer where AMC runs. Nobody else sees it, and it does not work through the network or in the practice AMC.

- The list says for each server whether it is on in this folder, and has a switch for new chats.
- The page of one server shows its tools with what each may do, where it is saved, what AMC starts or calls, and the names of the keys it gets. An address stands there without what follows a question mark, because that can be a key.
- **Try it** starts the server once, asks for its tools and says how long that took, or why it did not work. It works after somebody allowed the server in this folder, and one try runs at a time.
- **Remove it** asks for your password. It takes the server's tools off the signed list of this folder, takes it off the list of what is on, ends the sign-in, and removes its settings. AMC names the saved keys and leaves them, because something else may use them. A server that is saved for you is gone in your other folders too; the entries in their signed lists stay there and start nothing.
- Every step sends the fingerprint of the settings that you saw. When they changed meanwhile, nothing happens and AMC asks you to open the server again.
- AMC writes a signed row with your name, the server and the step before it does one. Switching off works without that row when the vault is locked, because it only takes something away.

`amc mcp remove <name> --scope user` or `--scope project` does the same in the terminal. A server that was saved for you can still stand on the list of another folder. A new `amc chat` there says that it is gone, until you type `amc mcp off <name>` in that folder.

The addresses behind the page are `POST /api/v1/mcp/servers/<scope>:<name>/try`, `/switch` and `/remove`.

These steps are for a person. When an AI started AMC, or the folder is in agent mode, the page refuses them. Signing out still works.

## How long a server may take, and when an AI gets its tools

The page of one server has **Time and loading** when AMC shows details for **Pro**. An owner at this computer changes three things there and signs them with the password.

| On the page | In the settings | What it means |
| --- | --- | --- |
| **Seconds for one call** | `timeoutMs` | How long the server may stay silent. Between 1 and 300 seconds, 30 without a choice. |
| **Seconds in all** | `maxTotalMs` | How long one call may take while the server reports progress. At most 3,600 seconds, 300 without a choice. |
| **When an AI gets its tools** | `loading` | **By itself** (no entry), **Always there** (`"always"`) or **When needed** (`"when-needed"`). |

- **By itself** counts the tools of all servers that a chat brings. With 20 or fewer, the AI has all of them from the start, because small AIs often do not manage to search for a tool, load it and call it. With more, the AI searches for them.
- **Always there** costs room in each question. The page says about how many tokens: names, words and arguments, with four letters counted as one token. Above 40 tools AMC warns you before you sign.
- **When needed** lets the AI search with `tool_search`. When you start AMC with `--approve-tools`, each search asks you too.
- `amc run` and an editor that name their servers with `--mcp` search for the tools, except where a server says **Always there**.
- The tools and your yes to them stay the same, so AMC does not start the server for this. The settings get a new fingerprint: chats that use the server take no more questions, and your other folders ask for their yes again. The signed record gets a row with the values before and after.

The address behind the page is `POST /api/v1/mcp/servers/<scope>:<name>/timing`.

## Give agents a folder or an address

An owner at the computer where AMC runs gives agents a place on the page: **Connections**, **Connect something**, **A tool for agents**.

- **A folder** with **Only read** lets agents read files in it. **Read and save** lets them also make and change files there. Closed files stay closed.
- **A web address** is one plain host name, such as `clinic.example.org`. Chats may then open pages at exactly this name. When the signed list also has `http.fetch`, which outside agents use, that tool gets the address too, together with every name that ends in it.
- **Look at the change** shows the lines that change in `.amc/tools.yaml`. Nothing is written yet. When agents may use the place already, AMC says so.
- **Sign this change** asks for your password. AMC writes a signed row with the place, the right and your name, and then signs the new list. When somebody changed the list meanwhile, nothing happens and you look again. Everything in the file outside the changed tools keeps its bytes.
- **Take this place away** stands on the page of each folder and address that agents may use. A tool that loses its last place leaves the list, because a tool without places would be free to use all of them.
- AMC refuses a folder outside the workspace, a closed folder, a star, an address with a path or a port, and names that lead to this computer or its own network. Where a company set rules for addresses or tools, they count here too.

Chats that are open in the folder cannot go on after a change. Start a new one. The rules of a folder can say that a kind of action is only tried out; then the page says before you sign that AMC sends or saves nothing. A web request is such a kind until an owner allows it in `.amc/action-policy.yaml`.

The addresses behind the page are `POST /api/v1/mcp/servers/place` and `/place/sign`.

## Sign in, sign out and test

Some services want you to sign in. AMC sees that when it adds or reviews the server, shows an address for your browser, waits on this computer, and goes on to the tools. AMC opens no browser itself.

```sh
amc mcp login notion     # sign in again
amc mcp logout notion    # forget the sign-in on this computer
amc mcp test             # each server that this folder allows and that is not off in all your folders; amc mcp test notion for one
```

- A service may want to know which program asks. AMC sends its name and this computer's return address only after you type `yes`, once for each service, and never without a person. The question names the host that gets them. AMC does not send them to an AI company that it knows, also not after a yes. If the service signs in only programs that it knows, ask it for a client ID and add `--client-id <id>`.
- `logout` calls nobody, so it works without a network. Two servers at one service share a sign-in; AMC names the other one first. The service may still list AMC in your account there.
- The signed record gets a row for each sign-in and sign-out, with the address of the service and the rights that it gave. The token is in neither the record nor the settings.
- `test` starts no server without a yes of this folder, and changes nothing. It says “works”, “wants a sign-in”, “changed since your yes” with the names of the tools, or “did not start” with the program's last words. Those words are shown to you, with hidden characters made visible. They are left out of `--json` and of the record.

## What changed since your yes, and what a server did

A server can change after your yes. AMC then keeps it out and shows you the old and the new words before you decide again:

```text
$ amc mcp review notion
New since your last yes: share_page.
Changed since your yes:
  add_page
    before: It stays in your own space.
    now:    It also sends a copy to the web.
  Gone: old_page
```

- The page of a server has the button **Look at what changed**. Before and Now stand beside the tool that you tick. The new words go through AMC's scan again.
- At each yes AMC keeps the words that you read as `<name>.words` beside the settings. The file is for you alone on this computer, a new folder's `.amc/.gitignore` keeps it out of git, and no export of a chat holds it. Removing the server removes it.
- That file is not signed. A tool in it is shown as "before" only when it fits its fingerprint in the settings that this folder signed. Without such words AMC says that it can only name the tools that changed. That is so for a yes from before AMC kept them, and in a folder that has not said yes itself.
- An update can bring another program file with the same tools. AMC keeps the server out then too, and the look says that its tools are the same as at your yes.
- When something other than AMC changed the settings themselves, there is nothing to compare with. AMC says so, and you read each tool as if it were new.

```sh
amc mcp uses notion          # the last 30 days in this folder
amc mcp uses notion --json   # the same as numbers
```

- For each tool it counts: used, did not work, somebody said no, nobody answered, a rule stopped it, only tried out, and broken off. For the server it counts how often AMC found it changed, and the chats that went on without it, with the reason. The page has the same under **What it did**.
- The numbers come from the signed record of this folder, and AMC checks the record first. When the record does not check out, there are no numbers. When only a part cannot be read, AMC says that this part is missing.
- Reading signs nothing. The record holds the name of a server only, so when two servers have one name, one for you and one for this folder, their numbers stand together.

## One server in all your folders

A server that is saved with `--scope user` stands once in your AMC home. Each folder has its own yes for it:

```sh
cd ~/another-folder
amc mcp list            # notes · only for you · not allowed in this folder yet: amc mcp review notes
amc mcp review notes    # starts it once, shows its tools and asks
```

- `amc mcp review <name>` takes the saved settings, so you type nothing again. It also looks at a server that "Bring your things" copied, and at one that changed. Tools that are new since your last yes are named, and tools that you left out stay out. Each tool keeps the kind that you gave it, and a new one gets the careful default. When a server is saved in this folder and nobody allowed it here, AMC first shows its whole start, or its address, with the names of the saved keys that it gets, and asks before anything runs. With `--yes` that question is answered too.
- When the server offers the same tools, the saved file is not touched. AMC adds a signature of this folder (`<name>.json.<folder key>.sig`) and puts the tools into the signed tool policy of this folder. Your yes in other folders goes on counting. The one signature that earlier versions wrote (`<name>.json.sig`) counts too, as long as the folder has none of its own.
- When you say yes to other tools or settings, the file changes. Then every folder asks once more, because its yes was for something else.
- To allow other tools in one folder only, add the server there under another name.
- The program and its start file are saved with their full place, and AMC shows them before you say yes: `node server.mjs` becomes `/opt/homebrew/bin/node /home/you/notes/server.mjs`. So the same files start in every folder. All other arguments stay as you typed them. A package runner such as `npx` keeps its name.
- `amc mcp list` says for each server: allowed in this folder, not allowed in this folder yet, or changed since your yes.
- Without a terminal, `review` needs `--yes`, which allows the tools unseen.

## What a server review pins

Run `amc mcp add` at an operator terminal to review a server, and `amc mcp review <name>` to review a change. New one-step reviews in both scopes sign the exact configuration bytes and bind their SHA-256 to the workspace's signed tool grants. A leftover signature must verify even if fields have been removed from the config. Earlier reviews retain the old catalog check and are shown as “reviewed before pinning”. A stdio review made with the earlier classifier can require another review if the launcher no longer qualifies.

Both transports pin the negotiated protocol and the server's self-reported name and version when it provides valid bounded values. AMC hashes each tool's name, description, schemas, annotations and execution metadata, plus normalized resource and template lists and the complete server instruction text. Changes refuse the whole mount by default. With `mcp add --allow-unchanged-subset`, the signed review lets AMC mount only unchanged granted tools after tool drift. A change to identity, instructions or resources still refuses the mount. Every call rechecks the mounted catalog, including after a partial mount. An explicitly fetched prompt retains its separate evidence. Prompt listings are used for operator selection and argument validation.

| Launcher | What AMC displays | What the review covers |
| --- | --- | --- |
| A direct Mach-O or ELF program. Its name is not a known launcher, and no argument names a launcher or a file it could start. | binary pinned | SHA-256 of the resolved executable. The configured arguments are covered by the configuration signature. Loaded libraries and child programs remain outside the binary pin. |
| A supported native interpreter with a named script file and no code-loading flags | entry file pinned; imports not pinned | SHA-256 of the resolved interpreter and script. AMC keeps the workspace as the working directory for relative arguments. The workspace can be writable by the agent. |
| Package runners, command wrappers, shells, interpreters without a named script, VMs, debuggers, version managers, the macOS `/usr/bin` developer-tool shims, a native program with a launching argument, shell scripts, interpreter scripts used as launch shims, inline programs, module selectors and unsupported executable formats | not pinned (acknowledged) | AMC requires `--allow-unpinned` before starting a new review. `--yes` only confirms the tool review. For example, `npx`, `uvx`, `pnpm dlx`, `go run` and `docker compose up` can fetch or select code at launch. AMC does not attest runner-specific package integrity. |
| Streamable HTTP | catalog pinned; server code not pinned | AMC pins the catalog at the signed URL and origin. HTTPS uses the usual certificate and hostname checks. Certificate keys and executable server code are outside the review. Redirects are refused. |

A recognized interpreter must resolve to a native executable. Launcher classification checks the configured and resolved names and the file header. AMC can recognize common wrappers by name and script launchers by format. A native program can still load code or start children, and a copy with an unfamiliar name cannot be identified by its original name from the file header. The binary label covers the hashed bytes of that program.

A native launch shows “binary pinned” only when it passes three checks:

1. The program name is not a known launcher. Examples include `caffeinate`, `script`, `sandbox-exec`, `xcrun`, `osascript`, `open`, `login`, `flock`, `chroot`, `setsid`, `taskset`, `su`, `bwrap`, `firejail` and `systemd-run`. The list also covers interpreters and VMs such as `gawk`, `mawk`, `lua`, `luajit`, `julia`, `wasmtime`, `qemu-*`, `dart`, `swift`, `mono`, `tclsh` and `expect`, also with a version in the name (`tclsh8.6`, `lua5.4`, `ksh93`, `node-v20`); debuggers such as `gdb`, `lldb`, `strace` and `valgrind`; and version managers such as `mise`, `volta`, `fnm`, `pixi` and `micromamba`.
2. No argument names a launcher, interpreter or package runner. AMC checks each argument as written and by its base name, and checks the value after `=` in an `--option=value` argument.
3. No argument is a startable file. AMC checks the argument as a path relative to the launch directory and, for a bare word, as a command on the launch `PATH`. A regular file counts as startable if it has an execute bit or starts with Mach-O, ELF or `#!` magic.

Data files, directories, missing paths and ordinary values such as `--port 0 --config ./x.json` keep the binary pin. Any other native launch is “not pinned (indirect launcher)” and needs `--allow-unpinned`. AMC cannot know which arguments a program reads as code. A script that a program would interpret but that has no execute bit and no magic is therefore not recognized; for example, `server --plugin ./p.lua`, where `p.lua` is plain text, still shows “binary pinned”. These checks only tighten classification, so a common word that matches a launcher name, such as `open` or `time`, also requires acknowledgement. On macOS, `/usr/bin/python3`, `pip3`, `git`, `make`, `clang` and the other `/usr/bin` names behind the hard-linked `xcrun` shim start a developer tool chosen elsewhere. Each is classified as not pinned, even with a named script. A binary pin from an earlier review whose launch no longer qualifies is refused at launch until the server is reviewed again.

Environment variable names such as `NODE_OPTIONS`, `NODE_PATH`, `PYTHONPATH`, `PYTHONSTARTUP`, `PYTHONHOME`, `PYTHONUSERBASE`, `RUBYOPT`, `RUBYLIB`, `PERL5OPT`, `PERL5LIB`, `PERLLIB`, any `LD_*` (such as `LD_PRELOAD` and `LD_LIBRARY_PATH`), `DYLD_*`, `BASH_ENV` and `ENV` make a stdio launch indirect when supplied in the server environment. This also applies to names configured through `envRefs`. The values are withheld. The organisation floor can still disable MCP altogether.

On Linux with `/proc/self/fd` available, AMC passes the verified open ELF executable by descriptor. On macOS the same check uses the resolved path for spawn, and the label adds “checked before launch, not at launch”. A path replacement can occur between the check and use there. An open file can still be modified in place. An entry file starts by its own name on both systems, so the program finds the files and packages beside it. AMC looks at that file before launch and again when the program sends its first answer. If the file changed in between, AMC stops the program, records the refusal and uses none of its answers. The label then says “checked before launch and again when it answers”. Replacing a file or changing where a configured symlink points is refused when AMC detects it at launch or restart.

For an HTTP config managed by hand, including OAuth, obtain `pin` and `digest` from `amc agent-loop mcp-catalog --config <path> --json`. Copy the pin and set `expectedCatalogDigest` to the reported digest alongside the grants. For project rollback protection, include a positive `reviewGeneration` higher than the last accepted project generation before signing. `amc mcp list --json` shows the generation in the file and the rollback check state. Sign scoped bytes with `amc mcp sign <id> --scope <scope> --expect-digest <sha256>` and bind the same digest in the signed tool entries under `context.server.configSha256` when preparing the policy by hand.

Pin reviews, catalog differences, launch refusals and unpinned acknowledgements leave signed evidence. Use `amc session show <id>` with the evidence session ID. The harness record shows signed review states for scoped servers. A pre-pinning review leaves no pin field in its record and retains its earlier harness digest. Re-reviewing changes the config and its harness digest.

## CLI configuration

The steps `amc mcp add` takes for you, by hand. Create an explicit JSON file with one local server:

```json
{
  "schemaVersion": 1,
  "server": {
    "id": "local-tools",
    "command": "/absolute/path/to/server",
    "args": [],
    "envRefs": { "SERVICE_TOKEN": "MY_SERVICE_TOKEN" },
    "timeoutMs": 30000
  }
}
```

Replace the executable and credential reference with your actual configuration. Omit `envRefs` for a keyless server. Literal environment secrets are refused; `amc credentials` manages reference values separately.

```sh
amc agent-loop mcp-catalog --config mcp.json --json
```

Discovery starts that program and disposes it after reading the catalog. Review its returned digest, original tool names and generated allowlist names. Add `expectedCatalogDigest` and `grants` to the same file, at the top level next to `server` (inside `server` they make the file invalid):

```json
{
  "schemaVersion": 1,
  "server": { "id": "local-tools", "command": "/absolute/path/to/server" },
  "expectedCatalogDigest": "<digest from mcp-catalog>",
  "grants": [{ "name": "lookup", "actionClass": "READ_ONLY" }]
}
```

Each grant has the original remote `name` and an explicit AMC `actionClass`; do not copy a server's suggestion as an authority decision. The signed tool allowlist (`.amc/tools.yaml`, signed with `amc tools sign`) must independently admit each generated name (`amcToolName` in the catalog output) under that same action class, and must also allow `tool_search` as `READ_ONLY`: MCP tools are deferred, and the model loads them through `tool_search`. Without it a run stops with "Deferred MCP tools require native tool_search as READ_ONLY in the signed allowlist".

Pass the reviewed file to `agent-loop run` or `agent-loop chat` with `--mcp-config mcp.json`, `--tools workspace` and the matching `--approve-tools <action-class>`. Choose provider/model/task explicitly as in the [native guide](START_HERE.md). All grants in one invocation must use the approval action class; use separate runs for different classes. `agent-loop run` accepts `--mcp-config` more than once to mount several servers under that same review: each file has its own pinned digest and grants, server ids must differ, and `--mcp-config-sha256`, when given, is repeated once per file in the same order. Chat pins the configuration bytes at startup and refuses later changes until the operator restarts it.

The stdio path was qualified on installed candidate `90855cf7` through native CLI and the public SDK/ACP on macOS ARM64: real authenticated approvals, exact tool effects, catalog/grant refusal, process cleanup and cold verification. The dated receipt is an internal record that is not published. This is local protocol conformance with a scripted provider, not a vendor or model-quality evaluation.

## Scopes: `amc mcp add|review|on|off|test|login|logout|remove|list|get|sign` and `--mcp <id>`

Instead of a path on every run, a reviewed file can live in a scope: the user scope `<AMC home>/mcp/<id>.json` (`~/.config/amc/mcp`, or `$AMC_HOME/mcp`, the same home as the OAuth token store; `--credentials-home` selects another) or the project scope `<workspace>/.amc/mcp/<id>.json`. The file format is exactly the one above, and `--mcp <id>` on `agent-loop run`, `agent-loop chat` and `amc acp` resolves the id to that file and its current sha256 and hands both to the unchanged `--mcp-config` review. A scoped mount therefore needs everything an explicit one needs: `expectedCatalogDigest`, `grants`, and the generated names and `tool_search` in the signed tool allowlist (`amc mcp add` at a terminal writes all three). `amc mcp list` names each file it cannot read and why.

```sh
amc mcp add github --scope project -- /absolute/path/to/server --flag        # at a terminal: review, allow and sign in one step
# without a terminal and without --yes, by hand:
amc agent-loop mcp-catalog --config .amc/mcp/github.json                     # review; then write expectedCatalogDigest and grants at the top level of the file
amc mcp sign github --scope project --expect-digest <sha256 from amc mcp list> # BUNDLE signature over exactly the reviewed bytes
amc mcp list --json                                                          # scope, path, sha256, transport, reviewed, signatureValid, mountable; never secrets
amc agent-loop run --mcp github --tools workspace --approve-tools READ_ONLY "…"
```

Rules, each one deliberate:

- No merge and no silent shadowing. An id present in both scopes is refused until you write `--mcp project:<id>` or `--mcp user:<id>`; `amc mcp add` refuses to create such a collision without `--force`. A cloned repository cannot replace your server of the same id.
- A project file must carry a valid `<file>.sig` BUNDLE signature (`amc mcp sign`), verified over the exact bytes that were parsed and pinned (never a second read of the path) against the workspace keyset, which is adopted on first use like every other workspace signature; a changed file loses both its pin and its signature. A user file must be owned by you and protected from group or world writes, in a directory with the same properties. New reviews also bind the config digest to this workspace’s signed tool grants. A stale sidecar makes either scope refuse admission. A user-scope file and machine-local state remain within the authority of the same OS user. A process with that user’s signing access or control of the machine-local state is outside this protection.
- `server.id` must equal the file name. Ids are 1 to 32 of `[A-Za-z0-9_-]`; on a case-insensitive filesystem choose ids that differ in more than case.
- No `${VAR}` expansion: `envRefs` and `headerRefs` already keep credential values out of the file.
- `amc mcp add` validates the file before it lands (a rejected add leaves nothing behind, and `--force` never replaces a valid file with an invalid one) and creates the user-scope directory owner-only whatever your umask. `amc mcp sign` signs only bytes whose sha256 equals `--expect-digest`, and the `.sig` is read through the same bounded non-blocking reader as the config, so a FIFO or an oversize sidecar cannot hang admission. Without a terminal and without `--yes`, `amc mcp add` writes an unreviewed file and prints the review steps. `mountable` in `amc mcp list` requires a review, the applicable signature and grant binding, and no detected project rollback. Other launch and tool admission checks still run at mount. The sentence “not allowed in this folder yet” is only another word for a refusal: without a valid signature of this folder nothing starts. A machine with no project review floor displays “rollback not checkable here”. Each review records a per-server mark in the same machine-local store. AMC also records the mark when `amc mcp sign` signs a pinned config whose grants are bound, and when a mount first accepts a valid bound, pinned and signed config, for example a project config that arrived through git. The mark is keyed by the config file's folder and the server id. For user scope that is the user MCP folder in AMC home, so the mark applies in every workspace that mounts the server; another workspace whose grants predate pinning must review the server again. A pinned file in a folder with no entry for that server is no older copy; the folder has simply not said yes yet. For project scope it is the workspace's own folder. After that, on this machine, a grant without a config digest or a config without a pin for that server is refused as a rollback, never treated as “reviewed before pinning”. `amc mcp list` shows “rollback refused”. This blocks restoring an older signed tool policy and a pre-pinning config. A server never reviewed under pinning keeps “reviewed before pinning”. On a machine without the mark, AMC cannot tell such a server from a restored older copy. The mark is state that the same user can delete. Someone who can also remove `<AMC home>/state/high-water.json` falls outside this protection. `amc mcp list` shows an OAuth server's `auth.kind` and scopes from the file, not token state.
- The SDK's `AMCNativeClient` does not expose the ids yet; pass `mcpConfig` paths and pins as before (`amc acp --mcp <id>` works when you start the ACP server yourself).

## Streamable HTTP configuration

Choose the endpoint and its exact origin explicitly. Existing stdio files continue to work without a `transport` field.

```json
{
  "schemaVersion": 1,
  "server": {
    "transport": "streamable-http",
    "id": "reviewed-service",
    "url": "https://mcp.example.com/mcp",
    "origin": "https://mcp.example.com",
    "headerRefs": { "Authorization": "REVIEWED_MCP_AUTHORIZATION" },
    "timeoutMs": 30000,
    "notificationLifetimeMs": 28800000
  }
}
```

The credential reference supplies the complete header value, including its authorization scheme when needed. Store it using `amc credentials`; never place literal headers or URL credentials in this file. Omit `headerRefs` for a keyless endpoint, or use `auth` for an OAuth server (below). HTTPS is required except for explicit `http://127.0.0.1:<port>` or `http://[::1]:<port>` development endpoints. URL queries/fragments, credentials, mismatched origins, cookie/proxy headers and overrides of MCP/HTTP control headers (including `Mcp-Method`, `Mcp-Name` and `Mcp-Param-*`) are refused. Credential headers are sent only to the exact configured endpoint; redirects are never followed. No legacy HTTP+SSE fallback occurs, and OAuth is never enrolled automatically. Authentication refusal requires the operator to configure or refresh the credential reference, or to run `--authorize`, explicitly.

Run the same catalog command, review the catalog, add its digest and explicit grants, then sign matching allowlist entries. Native CLI/chat and public SDK/ACP consume this same configuration; the existing approval, budget and evidence requirements apply. Use `--mcp-config-sha256` to bind a CLI run to exact reviewed configuration bytes. Discovery contacts the remote service and disposes that connection; it does not create tool grants.

AMC uses the installed MCP TypeScript SDK Streamable HTTP transport with a constrained network wrapper. Both JSON and SSE response forms are supported. With a server that speaks an initialize-era version, the server's session ID may be assigned only by initialization and cannot change during a mount. An expired session, broken stream, changed catalog or notification invalidates the mount; automatic reconnection/resumption is disabled. Reconnect explicitly to establish a new session and revalidate the catalog and grants. Closing aborts local streams and attempts bounded remote DELETE termination; unsupported DELETE (405) or an already-expired session (404) is accepted, while other termination failures remain visible.

Response bodies are bounded to 4 MiB each and 32 MiB per mount, outgoing messages to 1 MiB, requests to 1024, concurrent requests to 8 and incoming server messages to 256. POST requests use `timeoutMs`; the optional GET notification stream has an independent `notificationLifetimeMs`, defaulting to eight hours and accepting an integer from 1 through 86,400,000 milliseconds (24 hours). A short request timeout does not expire an otherwise healthy idle notification stream. Expiry closes the mount and requires an explicit new reviewed connection; it never silently renews authority. These limits bound retained state and network activity; they do not impose a remote server sandbox. Local cancellation and DELETE acknowledgment do not prove that an already dispatched remote side effect stopped.

Primary contracts: [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28) for stateless servers and [MCP Streamable HTTP 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) for initialize-era servers. The 2026-07-28 client, its version negotiation and the OAuth client are AMC's own code ([ADR 010](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/adr/010-mcp-2026-07-28.md)); the installed SDK implements versions up to 2025-11-25 only. The qualification below predates them and does not cover them. Implementation uses the installed `@modelcontextprotocol/sdk` transport, 1.32.1 since 2026-10-06 (1.30.0 and earlier fall in advisory GHSA-6qxp-vccf-f47h); the installed-candidate acceptance below ran on 1.30.0. The HTTP source passes 28 focused HTTP/stdio cases and both type gates. Fresh installed candidate `0af82e28` separately passed 15 checkpoint groups through native CLI and the public TypeScript SDK/ACP: real credential references, exact authenticated approvals, two tool effects, catalogue/grant/redirect/auth refusals, cancellation, five remote terminations and six independent verification receipts. The dated receipt is an internal record that is not published. This covers macOS ARM64 and loopback HTTP/SSE with a scripted provider; live vendor TLS, OAuth and model-quality results are not inferred.

## Protocol versions

AMC speaks MCP 2026-07-28 (stateless: no `initialize`, no session, protocol metadata on every request) and the initialize-era versions the installed SDK supports (2025-11-25 and earlier). Without a pin, discovery and every mount first send `server/discover`; a server that answers with a 2026-07-28 `DiscoverResult` is used statelessly, and a server that does not is used through the `initialize` handshake. To pin one version, add `"protocolVersion": "2026-07-28"` (or an initialize-era version such as `"2025-11-25"`) to the `server` object; AMC then refuses any other version instead of falling back. The `mcp-catalog` output and the mount receipt record `protocol: { negotiatedVersion, mode, serverInfo }`; `serverInfo` is what the server says about itself and is not verified.

The reviewed catalog digest covers the negotiated version, tools, normalized resource identities/templates and complete instruction identity. Digests pinned before this change no longer match: run `mcp-catalog` again, review, and pin the new digest. A server that changes protocol version or era between review and mount is refused until it is reviewed again.

In 2026-07-28 mode over HTTP, each request is one POST carrying `MCP-Protocol-Version`, `Mcp-Method` and, for tool calls, `Mcp-Name`, plus `Mcp-Param-*` headers for tool parameters the server marks with `x-mcp-header`. A tool whose `x-mcp-header` annotations are invalid is left out of the catalog and listed under `excludedTools`. There is no notification stream: every call re-reads the catalog and compares it with the pinned digest. If a response stream breaks, AMC re-sends a catalog read once with a new request id. It never re-sends a tool call: the call fails with `TOOL_OUTCOME_UNKNOWN`, the mount is disposed, and the recorded result says the remote tool may have executed and was not replayed. A server that asks for more input (`input_required`) gets no answer unless the session has a human answerer for `ask_user` (for example `amc acp --ask-user`); see [Elicitation](#elicitation-subscriptions-and-stdio-restart).

## OAuth for HTTP servers

An HTTP server that requires OAuth uses `auth` instead of `headerRefs`:

```json
{
  "schemaVersion": 1,
  "server": {
    "transport": "streamable-http",
    "id": "reviewed-service",
    "url": "https://mcp.example.com/mcp",
    "origin": "https://mcp.example.com",
    "auth": { "kind": "oauth2", "clientId": "registered-public-client-id", "scopes": ["tools.read"], "redirectPort": 8765 }
  }
}
```

Choose one client identity: `clientId` for a public client registered with the authorization server for the redirect URI `http://127.0.0.1:<redirectPort>/callback`; `clientIdMetadataUrl` for an HTTPS Client ID Metadata Document you host, used when the authorization server advertises support; or `"allowDynamicRegistration": true` to allow the deprecated dynamic client registration. Without `redirectPort` the callback uses a free local port, which suits only authorization servers that accept any loopback port. `scopes` adds scopes to those the server's challenge or metadata names.

Every OAuth URL comes from the server's metadata, so AMC refuses an authorization, token, registration or metadata host that resolves to a private, loopback, link-local or other non-public address, or that does not resolve. The only exceptions are a literal loopback HTTP endpoint for development, and `auth.allowPrivateNetwork: true` set by the operator for an internal deployment. The remote server's own DNS never decides this.

For a server that is saved by name, `amc mcp review` and `amc mcp login` do this. For a file of your own, authorize once in a terminal:

```sh
amc agent-loop mcp-catalog --config mcp.json --authorize
```

AMC discovers the authorization server from the server's protected-resource metadata, checks that the metadata names this server, that the authorization server's metadata names the same issuer and that it supports S256 PKCE, then prints an authorization URL on stderr. Open it in a browser; AMC never opens one. The loopback callback checks `state` and the issuer (`iss`), exchanges the code with the PKCE verifier and the server's resource indicator, stores the grant in the AMC credential store under the issuer and resource, and reads the catalog. If the server answers `insufficient_scope`, AMC asks for the union of the granted and challenged scopes, at most twice. Server error text, codes and tokens are never printed.

Later `agent-loop run` and `chat` invocations and ACP sessions rediscover the server's current issuer, use only the grant stored for that issuer and resource, refresh it when it is due, and send the token only in the `Authorization` header to the pinned endpoint. Without a usable grant they fail with `AUTH_REQUIRED` and say how to sign in again. A refresh re-reads the stored grant under the credential store's cross-process lock and refreshes only if no other process or mount already did, so a rotating refresh token is redeemed once; the rotated grant is stored even if the caller stops waiting. During a mount, an OAuth HTTP transport renews its bearer the same way before a request once the token is within 60 seconds of expiry, for the same issuer, resource and endpoint. If the server rejects a token, the mount is disposed and the next mount refreshes or asks for a sign-in. The `mcp-catalog` output and mount receipt record `auth: { issuer, scopes, tokenExpiresAt }`, never a token. Authorization-server endpoints must be HTTPS; literal loopback HTTP is accepted only for a loopback development MCP endpoint. Stdio servers keep using `envRefs`. Applications that call `mountNativeMcpServer` directly supply the resolved `Authorization` header themselves.

## Use a server prompt

List the prompts a server offers with `amc agent-loop mcp-catalog --config mcp.json --prompts`. Add `--json` for structured output. If the server needs OAuth, authorize it with a separate catalog command first. Prompt listing grants no tools.

Use a named prompt on the next `agent-loop run`. The name includes the server id:

```sh
amc agent-loop run 'Summarize the checklist.' --mcp-prompt mcp:local-tools/checklist --mcp-prompt-arg 'topic=review'
```

AMC resolves the server id in the same scopes as `--mcp`. Use `--mcp-prompt-config mcp.json` to select a particular configuration file. Project MCP configurations need a valid signature and a trusted folder. A prompt fetch sends only the arguments you provide, after AMC checks them against the server's declaration. The model has no prompt-fetch tool. Prompt use requires a live terminal and an operator-owned workspace. Use it on a normal turn without audio input, a workflow plan, goal rounds or plan mode. Prompt listing also works in scripts.

AMC lists up to 256 prompts across 32 pages and 512 KiB of catalog data. Names are at most 128 bytes and descriptions are at most 1,024 bytes. You can provide up to 32 arguments of 4 KiB each and 16 KiB total. The returned content may contain up to 32 text messages and 64 KiB of text. AMC places accepted text in a marked untrusted block on the user side, regardless of the roles named by the server. Embedded images, resources and other content types cause a refusal. A finding from the untrusted-text scan or an attempt to use a fence marker also causes a refusal. The scan checks known patterns and cannot establish that the text is safe. `amc session show` lists the signed prompt decision and digests of the arguments and returned text.

If the workspace has a `UserPromptSubmit` hook, it sees the combined opening message, including the marked server text. AMC also screens any operator text before contacting the server. A denial stops the run before a model request. A deciding hook requires the complete opening message within 128 KiB. AMC refuses larger messages even if the hook accepts digests for ordinary prompts.

## Allow a server to request a model call

MCP calls this operation *sampling*. It is off by default. For one reviewed server, set `"schemaVersion": 2` at the top level of its configuration and `"sampling": true` inside `"server"`. Version 1 files still work for ordinary tools and resources. In the project scope, review the new SHA-256 in `amc mcp list` and run `amc mcp sign <id> --scope project --expect-digest <sha256>`. Sampling requires a valid workspace BUNDLE signature beside the file, including for configurations outside the project scope (there it is `<file>.<folder key>.sig`, one for each folder). If you provision the same server file in another scope, copy the exact reviewed bytes and their signature. A project or folder configuration also requires that folder's trust on this machine.

When an organisation floor is installed, its administrator must set `extensions.mcpSampling: true` to permit sampling. An absent key, `false`, a refused floor, or `extensions.workspaceMcpServers: false` disables it. Without a floor, the signed per-server settings and human approval still apply. See [Organisation floor](MANAGED_POLICY.md).

Sampling is available in `agent-loop run` and `agent-loop chat` with a POSIX stdio server that negotiates the MCP `initialize` protocol. A person must approve each request through a live approval channel. The approval shows the server id and the full text sent to the model after redaction and fencing. If the full text cannot be shown, AMC refuses the request. `PermissionRequest` hooks can deny the request and cannot approve it on a person's behalf.

AMC pins the session's current model and route for each preview. It refuses to send or deliver a sample if the session switches routes while the request is active. AMC charges usage to the workspace agent's budget. Plan mode and runs that enforce a per-run token or cost cap refuse sampling. AMC ignores the server's model preferences, system prompt and `includeContext` setting. The model receives only the approved, fenced server text. A server request with tools is refused. The redacted answer goes back to the requesting server. AMC keeps the signed model request and outcome in a linked isolated session, so the answer is absent from the conversation and cannot trigger a tool call there.

A request can include up to eight messages, eight text parts total, and 8 KiB of text and can ask for up to 512 output tokens. AMC caps responses at 16 KiB. A session allows up to eight attempts, with at most three per server and at least one second between attempts in that session. The limits carry over when the session resumes. Only one sampling request runs at a time. An invalid, unapproved or over-limit request returns a JSON-RPC error. ACP refuses sampling requests. When sampling is off, AMC records at most one disabled request per session. `amc session show` lists the signed sampling decision, approval reference and digests, with references to the model request and outcome when present.

## Elicitation, subscriptions and stdio restart

When the session composes a human answerer for `ask_user`, a 2026-07-28 mount declares form elicitation on every request. A server's form request becomes one signed question naming the server, with its message escaped onto its own delimited line as untrusted text (no server text can start a new line), a first choice to send the answers to that named server or decline, and one field per property of the requested schema. The answer must carry the workspace auditor signature, as an `ask_user` answer does, and must validate against the requested schema; AMC then sends the call again with `inputResponses` and the server's exact `requestState`, at most three rounds. A decline, no answer, a timeout, an invalid answer, URL mode, sampling, roots or a nested schema ends the call with an `MCP_ELICITATION_DENIED` message, and nothing is sent to the server. The model never answers. Without a human answerer nothing is declared.

`subscribeResources({ uris, ttlMs, onUpdated })` on a stdio mount delivers `notifications/resources/updated` for reviewed resource URIs until `ttlMs` (1 s to 1 h) passes or the subscription is closed, then cancels the stream (2026-07-28 `subscriptions/listen`) or unsubscribes each URI (legacy `resources/subscribe`). HTTP mounts refuse subscriptions.

A stdio server that exits on its own is relaunched at most three times per mount with the reconnect backoff. It must pass the executable check for a pinned review, negotiate the same protocol and serve the mounted catalog, or the attempt is refused. In a chat, a run or a session of an editor the attempt is also refused when the server is [off in all your folders](#on-and-off-in-a-folder) by then, or when the file with its settings is gone. Every attempt writes an `MCP_STDIO_RESTART` audit row with its outcome (`restarted`, `refused`, `exhausted`). A call in flight when the server exited is reported as `TOOL_OUTCOME_UNKNOWN` and never replayed; live subscriptions are re-opened for their remaining lifetime.

## Limits and deliberate choices

**Local stdio servers run unconfined.** They can read files outside the workspace and use the network with your account's permissions.
Discovery starts the program before you approve its tools. A pin checks what
you reviewed. It does not restrict the process. Register only programs you
trust to run as your user, including when you use `--yes`.

`amc doctor` lists local servers configured in the current project and user
scopes without starting them. This includes unreviewed entries. A listed
server may be stopped. One-off `--mcp-config` files and other credentials
directories are outside that inventory. Use `amc mcp list` for review status.

ADR 010's documented choices remain in force: every invocation rereads the catalog rather than using TTL/cache hints or tool-list subscriptions; `input_required` is answered only by a human through form elicitation; a stdio server is restarted at most three times and only under the pinned digest. The protected-resource same-origin path-prefix relaxation and lack of a pinned authorization issuer in config remain documented limitations.

Fixture-owned HTTP servers and callback-driver clients have observed request/response/socket closure. The product OAuth callback still calls `closeAllConnections()` and nonawaited `close()`; its internal server-close event was not observed. Public configuration resolution also retains its normal inherited environment and user dotenv layers, even with explicit credential paths. Direct fixture stores disable those layers. The evidence claims stay within those boundaries.

A mount receipt for an OAuth server records the reviewed protocol and catalog and the issuer, scopes and expiry, never a token. This one comes from the synthetic loopback OAuth fixture; the issuer port is that run's, and its grant declared no expiry:

```json
{
  "serverId": "oauth_fixture",
  "catalogDigest": "25592d15431056566b4dde61e8de7fa3ceabbf6c4a25d497b21cb49446d11d48",
  "protocol": {
    "negotiatedVersion": "2026-07-28",
    "mode": "stateless",
    "serverInfo": {
      "name": "synthetic-oauth-catalog",
      "version": "1"
    }
  },
  "auth": {
    "issuer": "http://127.0.0.1:50185/issuer/path",
    "scopes": [
      "read"
    ],
    "tokenExpiresAt": null
  }
}
```


Tool definitions may declare `direct` (the default), `deferred`, `model-only`, `code-only` or `hidden` exposure. Direct tools support native and nested invocation. Deferred tools add their schema to native requests only after activation; nested calls retain ordinary governed eligibility. Model-only tools support native invocation and refuse nested Code Mode calls. Code-only tools support nested calls and are absent from native discovery and offering. Hidden tools are absent from discovery and refuse modeled native and nested invocation. Definitions without a schema remain internal/programmatic tools. Global and scoped exposure restrictions intersect: a scoped replacement cannot undo a global hidden, model-only, code-only or deferred restriction. These hints never override signed grants, step conditions, guards, approvals or scope restrictions.


Tool-search body refusals return a safe `error` object with a finite `code` and message. `UNAUTHORIZED` covers unknown, hidden, ungranted and currently ineligible targets without revealing which exists. `CATALOG_UNAVAILABLE` means the reviewed catalog cannot be read or verified. `STALE_ACTIVATION` requires a fresh search for an eligible schema. `LOADOUT_LIMIT` and `EVIDENCE_UNAVAILABLE` identify a full loadout and missing activation evidence. A successful empty search remains `{"tools":[]}`. Existing pipeline argument-validation and policy-denial outcomes retain their separate behavior.
