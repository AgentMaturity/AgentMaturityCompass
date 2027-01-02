# Tool output secret redaction

Every tool a native agent session runs (`bash`, `fs.read`, `grep`, `glob`,
`job_output`, `terminal_read`, `session.spill_read`, `session.spill_inspect`,
`session.spill_query`, every MCP tool, every
reviewed extension tool) has its output filtered before the outcome exists.
Secrets that the shared `SECRET_PATTERNS` recognise (cloud and provider API
keys, GitHub, Slack and Stripe tokens, private-key blocks, Basic credentials,
secret-named markup values) are replaced by `[AMC_REDACTED:<type>]`. The filter
runs on the pipeline's output stage (`src/shield/redaction/toolOutputRedaction.ts`,
composed in `src/agent/agentToolset.ts`), so the model, the signed `tool/result`
row, any spill file, the receipts and evidence all see the placeholder and never
the value. A body that throws has its message filtered the same way, because a
confined shell's failure text quotes its stderr.

What is recorded: one `TOOL_OUTPUT_REDACTED` audit row per call that was
redacted, carrying the tool name, class and counts by secret type. Never the
text, and never the offsets.

Order with protected-data tokenisation (P2-02, `redactingSession`): that pass
runs when the session commits the row, after this filter, so it sees
placeholders where credentials were and tokenises only the declared protected
fields that remain. A result that parses as JSON stays JSON: when the flat pass
would consume a member name's quotes and colon (`{"api_key":"…"}` matches the
`generic_api_key` pattern from the name through the value), the filter redacts
inside the JSON instead: every member name on its own (a secret can be a key;
two names that redact alike become `[AMC_REDACTED:<type>]` and
`[AMC_REDACTED:<type>]#2`) and every string value probed as `name=value`, so a
declared result is still exact JSON and declared-field tokenisation still
applies. That structured result is used only when it found at least as many
secrets of every type as the flat pass. Otherwise (for example a number under a
key-named member, which the flat pass reads as a key and the structured pass
leaves alone) the flat text stands, and P2-02 withholds a declared result that
no longer parses: the secret is never kept to keep the JSON.

Write-back protection: a model that copies redacted text back into a file would
write the placeholder over the real value. `fs.write` and `fs.edit` refuse content
(or a replacement) that contains `[AMC_REDACTED:`, and the refusal names why.

Redaction of a write is display only: the diff the model sees hides secrets, and
the file gets the bytes the agent asked for. To refuse a write whose new content
holds a key-shaped secret, switch on the content guard (`contentGuard` in the
signed `.amc/tools.yaml`, described in `docs/TOOLHUB.md`). It refuses the write
and names up to three secret types with their lines, never the value.

## Your own words

You can add a list of your own: **Settings**, **Privacy and history**, **Words that an AI
does not see**, or in a terminal:

```bash
amc settings set code.hidden-words "Sam Fox" "Birch Street"
```

Each entry has 3 to 100 characters, and the list holds 50. The same filter then replaces
each entry by `[AMC_REDACTED:own_word]` in what a file, a web page, a command or a
connected program returns in your chats, whatever the case of its letters and also inside
a longer word. It counts from the next call on. `TOOL_OUTPUT_REDACTED` holds how often a
word was hidden and never which one. The output of a command that you start with `!` in the
chat is filtered as well before it goes along with your message.

The list belongs to you, not to the folder. The terminal and an account in the browser
each keep their own, and without an account the browser chat hides nothing.

- What you write or attach yourself goes to the AI as it is, and so do the name of the
  folder and the instructions that AMC reads for an agent from its files.
- A program can change a text before AMC sees it, for example into base64. AMC does not
  find a word in it then.
- A JSON result in which a word stands as a number or behind an escape is withheld whole.
- When AMC cannot read your settings or the list of accounts, it shows the AI no tool output at all and says why,
  because it cannot know which words to hide.
- Claude Code, Gemini CLI and other programs that work under the hooks of AMC are not
  covered.

## The full output of a long shell call

A `bash` call keeps at most 64,000 bytes of each stream in its result: the head
and the tail, with the middle dropped. When bytes were dropped and the session
writer can keep spill objects, AMC also keeps the output in one encrypted spill
object behind a signed `tool/spill-commitment` row with subject
`tool/full-capture`, at most 2,097,152 bytes. The object has a stdout section
and a stderr section, each under a fixed header line, and each section is that
stream's output passed through this filter on its own, so a secret one stream
wrote in two pieces is redacted even when the other stream wrote between them.
The redaction runs in a worker thread, not on the session's main thread, and
stops after 5 seconds or when the call is cancelled; then nothing is kept. When
a stream is longer than the object can hold, it is read 4,096 bytes past the
cut, redacted, and cut back at a line break, so the cut does not leave the start
of a secret. The result names the object on its first and its last line:

    [amc: full output kept, locator=<locator>, <N> bytes; read with session.spill_read]

`<N>` is what the command wrote on both streams; when part was cut the line
adds `kept <M> bytes`, the stored object's size. When the copy cannot be kept,
the dropped-output notice says why, for example
`full output not kept (redaction timed out)`. Nothing is kept in protected-data
mode, when the filter replaces a stream or the visible text with one
placeholder, or once the session keeps 67,108,864 bytes of such copies. No
scratch file is left after the call. `amc session replay-request` reports, on a
line of its own, a kept copy that is missing or no longer matches its digest.

## Reading retained output

Retained output (a spilled result or a kept shell copy) is read back by three
model-facing tools, none of them granted by default: `session.spill_read`
reads a byte range,
`session.spill_inspect` describes an object (bytes, sha256, `kind` json, jsonl
or text, line count, the first line cut at 400 characters, and up to 64
top-level keys of a JSON object), and `session.spill_query` reads part of it
with `op` `head` or `tail` (up to 200 lines), `grep` (up to 200 numbered
matching lines; the pattern is at most 512 characters, flags from `i`, `m`, `s`
and `u`) or `json` (one value by a path of `$`, `.name` and `[n]`; a JSONL
object is an array of its records). Content is cut at `maxBytes` (at most
16,384) and the result says so; when JSON escaping of control characters would
still pass the inline cap, the content is cut further and the result says so.
`grep` runs in the search worker and stops at a 2-second deadline. All three
read only objects that a signed `tool/spill-commitment` of the current session
names, refuse a file checkpoint, and return the content inside AMC's fence;
for `session.spill_inspect` that is the first line and the JSON keys.
`session.spill_inspect` and `session.spill_query` refuse an object over
8,388,608 bytes before decrypting it.

## Limits

- Pattern-based. A secret that no pattern recognises (a random password, an
  unprefixed token) is not redacted. The same patterns govern `web_fetch`
  results, `fs.edit` diffs and the bridge rows, so the coverage is the one
  table in `src/shield/redaction/secretPatterns.ts`.
- Per result. `job_output` and `terminal_read` return byte ranges of a stream;
  a secret split across two reads is not recognised in either, and the raw job
  and terminal buffers themselves are not redacted. The confined shell's own
  `scrubValues` (the lease token, the egress proxy token) are removed at the
  process boundary regardless.
- Output only. Arguments the model sends are not redacted by this filter; the
  injection matcher and the argument guards cover that direction.
- The filter is composed in `agentToolset`, which every native surface (CLI,
  SDK, ACP, Studio native tasks, delegated children) uses. ToolHub and
  hook-control planes have their own output paths and are not covered here.
