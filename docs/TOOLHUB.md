# TOOLHUB

ToolHub is the trusted host tool proxy inside AMC Studio.

It executes real tools outside the evaluated agent process, enforces deny-by-default policy, records observed evidence, and mints monitor-signed receipts.

## Signed Config

ToolHub policy files:

- `.amc/tools.yaml`
- `.amc/tools.yaml.sig`

If signature verification fails, ToolHub denies execution and writes `CONFIG_SIGNATURE_INVALID` audit evidence.

### Notes on a tool entry

A tool entry in `tools.allowedTools` can carry four optional notes, so that later someone can tell why it is there and when to look at it again:

- `why`: the reason it exists, 1 to 500 characters.
- `source`: where it came from, such as a line in a file (`AGENTS.md:14`), an incident or a ticket, 1 to 200 characters.
- `removeWhen`: the condition under which it can be removed, 1 to 200 characters.
- `reviewBy`: the day by which a person should look at it again, as `YYYY-MM-DD`. A date that is not a real calendar day is refused.

```yaml
- name: bash
  actionClass: WRITE_HIGH
  why: Agents run the test suite here.
  source: AGENTS.md:14
  reviewBy: 2027-06-30
```

The notes change no allow or deny decision, and they need no `version: 2`: an older AMC build drops them and enforces the same rules. Adding or editing a note changes the file's bytes, so sign it again with `amc tools sign`. `amc doctor` warns when a `reviewBy` date has passed and counts the entries that record no `why`. Activating an operating profile replaces `tools.yaml` with the profile's own, so its notes go; the activation plan lists each tool whose notes go. The coding-setup move treats a `tools.yaml` that carries a note as changed by a person and refuses to replace it.

## Threat Model

- ToolHub runs in the trusted Studio boundary.
- Agent processes do not get signing keys.
- ToolHub rejects unsafe paths and commands before execution.
- All inputs/outputs are redacted before evidence storage.

## Commands

```bash
amc tools init
amc tools verify
amc tools sign
amc tools list
amc tools list --json
```

`amc tools list` verifies the complete signed allowlist, derives stable tool and server identities, and groups MCP tools under their declared server. Omitted context remains native, so existing version 1 configs stay valid.

After reviewing intentional edits, `amc tools sign` validates and signs the existing YAML without replacing its grants or comments. Missing or malformed policy is refused without replacing its signature. `--json` returns signature metadata. Use `tools init` only when you intend to create the default policy.

## MCP Tool Context

Declare MCP context on an allowed tool inside the signed config:

```yaml
tools:
  version: 1
  denyByDefault: true
  allowedTools:
    - name: docs.lookup
      actionClass: READ_ONLY
      context:
        kind: mcp
        server:
          id: com.example.docs
          name: Docs MCP
          version: 1.0.0
          transport: stdio
```

The stable server ID is lowercase and bounded. The supported transport values are `stdio`, `streamable-http`, `sse`, and `http`. The fields are declarations in signed ToolHub policy, not live discovery results.

The list projection uses `context.kind: mcp`, returns native and MCP-server groups in deterministic order, and shares the same derived identities with CGX. CGX records MCP server nodes and `PROVIDES` edges; it refuses to build when ToolHub context integrity is untrusted.

## List Integrity

The list projection returns zero tools and groups when the config or signature is missing, the signature is invalid, the schema is malformed, tool names or identities collide, or one server ID declares conflicting metadata. Responses expose bounded reason codes rather than paths, raw policy, allow/deny patterns, arguments, credentials, or signature material.

Every projection states `derivedView: true`, `recorded: false`, and `proofEligible: false`. It shows only declared context in the current signed ToolHub allowlist. It does not discover a live server, show that a server is available, verify an MCP server attestation, or show that a tool was called.

## Intent -> Execute Flow

1. Agent (or operator) requests an intent:

```http
POST /toolhub/intent
```

2. Studio runs Governor checks and returns:

- `intentId`
- `effectiveMode` (`SIMULATE` or `EXECUTE`)
- `requiredExecTicket`
- guard-check receipt

3. Agent submits execute request:

```http
POST /toolhub/execute
```

4. ToolHub validates:

- signed config status
- intent expiry
- tool allowlist constraints
- governor mode decision
- execution ticket (when required)

5. ToolHub emits evidence:

- `tool_action`
- `tool_result`
- audit events for denials

Both action/result events include receipts.

### Review a pending command

Open **Approvals**, then choose a request. For a Git or process command, a signed-in local reviewer can check the program, working folder and each argument. Read the arguments in order. A repeated item or an empty string can change the result. The display describes the request. Never paste it into a terminal.

AMC checks the live request against the signed record and current rules. The preview needs the original Studio process. It cannot survive a restart. A long command, hidden characters, private fields, a supplied environment or a detected secret can prevent the preview. Refuse a request you cannot check and ask for a new one. Keep credentials out of command arguments and paths. Detection cannot identify every secret.

For Studio to offer approval of a live command, attach a signed work order that allows the action. Use its description to say why you need the command. The reviewer sees that reason, potential impact, risk, recovery advice and the earliest expiry. The person still needs to check what the program will actually do and whether recovery is possible.

Studio stops offering a vote after dispatch starts or the reviewer has already voted under a two-person rule. If AMC observes an invalid signature or conflicting settings during review or execution, create a new request after the repair. Studio briefly waits for a signature if the recorder is still saving a decision. If the signature fails, Studio can limit the hold to one request only when it previously verified the same record in the same place. If the record changed or Studio cannot identify its request, the activity check puts the agent’s pending commands on hold. Repair the record and request the affected commands again. A separate execution ticket may authorize an action where the rules permit it. A pending approval alone does not tell you whether a command ran. Check the execution record before trying again.

If the request urges you to hurry, check the deadline with the person responsible. Studio flags common pressure phrases. You still decide whether there is enough evidence to act.

When AMC detects private arguments or a rule hides a command input, it also hides the command output in receipts, simulation previews, execution responses and history. The response marks the result with `redacted: true` and keeps the numeric exit code when available. A hidden result needs a separate check. Keep personal information and credentials out of examples, work orders and command arguments.

An approval gives permission for the specific request. AMC checks it again at execution. A signed receipt can show which words AMC recorded. Review the actual result before relying on it.

## Default Safety Controls

- deny by default
- no access to `.amc/**` or vault paths
- A `deny.paths` pattern holds at the top of the workspace and in every folder: `**/.env` covers `.env` and `api/.env`.
- argv denylist for dangerous patterns (`rm`, `sudo`, `chmod`, `chown`)
- host allowlist for external HTTP fetches
- Set `cwd` to a string or omit it. ToolHub uses the workspace when `cwd` is missing, null or empty. A relative folder starts at the workspace.
- Use a string or a list of strings for arguments checked by path, host, binary or command rules. The native shell requires a text command when command rules apply. Other tools can still define their own fields.
- For `git.commit` and `git.push`, send `args` as a list of strings. For `process.spawn`, supply one binary name, text arguments in `argv` and only text values in `env`. These built-in checks apply even if the tool has no command deny list. Invalid requests receive a refusal without an approval request. Valid arrays keep their order, repeated items and empty strings.
- Studio checks Git and process requests against the signed tool rules when the request arrives and again before execution. A command that fails either signed tool check stays refused if the rule changes. The checks use a copy of the submitted command, including the default Git status or commit arguments. AMC uses the exact tool settings it verifies. A signature failure, a new action policy or a change to the tool’s action class retires the request. Restoring the old settings does not reopen it. Make a new request after correcting the command or reviewing the policy.
- Use only the documented input fields. For `git.commit`, you may supply one text `message` in place of `args`. The command rules check the Git arguments `-m` and your message together. Omit an unused message. Remove nulls, numbers and extra fields. For the fixed ToolHub `git.status` check, omit `args` to request `--porcelain`. Native Git status accepts its own text argument list.
- Existing `process.spawn` clients can attach text fields named `secret` and `credential` for the approval record. AMC excludes them from the command, arguments and process environment. Keep real credentials in the credential store.
- optional per-tool execution ticket requirement

### Filesystem calls

On macOS and Linux, `fs.write` changes the file by name from inside its checked parent folder. A link that replaces the folder cannot redirect the write. ToolHub then reopens the checked path and compares the saved bytes with the requested bytes. If a folder changes during this check, the write may have landed even though ToolHub can no longer confirm it. When the check fails, ToolHub reports an unknown outcome and withholds success. For a journaled write, that outcome can block later approved writes by the same agent until it is resolved.

Creating a file requires an existing parent folder. On macOS and Linux, replacing a file requires read and write access to the original and write access to its parent. ToolHub copies only the permission bits. Ownership, access control lists (ACLs), and extended attributes follow the filesystem's rules for a new file. Other hard links and already-open descriptors still refer to the original file and its contents.

On macOS and Linux, `fs.write` stages and flushes the full file beside its destination. It publishes a new file without replacing a name that appeared during the write, or renames the complete file over the previous one. Creating a file requires a filesystem that supports hard links; AMC refuses the write rather than publishing partial contents.

On Windows, ToolHub's `fs.write` stages and flushes the complete file in the destination folder. A create inherits that folder's permissions and uses a hard link to publish without replacing a concurrent arrival. If the volume does not support hard links, the create is refused. Replacing a file requires access to the original and Windows PowerShell to create the staged file with the original file's discretionary access control list (DACL). ToolHub verifies the staged DACL before writing the new bytes, then rechecks the original file's DACL and identity before renaming. It does not copy the owner or system ACL.

Windows refusals before publication, including a failed DACL copy or recheck, leave the target untouched and do not block later journaled calls. A failed replacement rename or a failure to verify the path after publication may leave the outcome unknown. Windows checks are by path, not pinned to a held directory handle: a concurrent DACL tightening between the final recheck and rename can be lost, and a folder swap in that interval can still redirect the operation. Tests simulate the Windows branch on Linux; Windows-native validation is pending.

On macOS and Linux, `fs.read` opens each folder below the workspace from the folder it already holds and verifies its identity before moving deeper. This needs read and search permission on those folders. On Windows, ToolHub checks paths and the opened file in process. A parent-folder swap between those checks can still redirect the open.

On all platforms, `fs.read` reads up to `maxBytes` from the verified file descriptor. It accepts regular files with multiple hard links, including dependency files linked from a pnpm store. A hard link at an allowed workspace path is readable as a workspace file even when another name for the same file is outside the workspace. In `SIMULATE` mode, both tools return a description of the call.

### Refusing secrets in written content

Redaction hides secrets in the diff a write tool shows; on its own it does not stop the write. To refuse a write whose new content holds a key-shaped secret, add this block under `tools` in `.amc/tools.yaml` and sign the file again with `amc tools sign`:

```yaml
tools:
  version: 3
  contentGuard:
    secrets: refuse
```

A file with `contentGuard` must say `version: 3`. AMC builds from before this block would drop it and run without the guard, so they refuse a version 3 file instead. `secrets: refuse` is the only setting. A workspace made since 25 December 2026 has the block from the start. In an older one the guard is off until an owner adds the block and signs the file. Where nobody ever changed the list of tools, **House rules** also offers the new list.

With the block in place, the `write-content` guard checks three tools by name: `fs.write` (its `content`), `fs.edit` (its replacement text, `replace` or each `edits[].replace`) and `apply_patch` (the lines a patch adds). A refused write is not written. The refusal names up to three secret types, each with its line within the new content, and counts the rest; it never shows the matched text. It runs on a real write and in the check before a person is asked, so nobody is asked to approve a write that will be refused. A plain simulated call is not refused, because it writes nothing. The guard runs on native runs and on ToolHub's own `fs.write`, where it checks the text ToolHub writes (`content` as text, whatever its JSON type). Content the detector cannot read in its folded form (for example text that grows past the fold limit when look-alike characters are normalised) is refused whole, as content that could not be checked, even when it holds no key. That is the price of failing closed.

What it does not check:

- Key-shaped types only: provider keys such as AWS, GitHub, Anthropic, OpenAI, Stripe, Google, xAI and Slack, Slack webhooks and private key blocks. Bearer tokens, connection strings, generic `api_key=` values and JWTs are not refused, because they match fixtures and placeholders in ordinary code. Personal data is not checked.
- Placeholders in a provider's shape, such as `ghp_` followed by 36 `x` characters or an `AIza...` placeholder of full length, are refused like real keys. Write them in a shape the provider does not use.
- Content that holds a private key header (`-----BEGIN ... PRIVATE KEY-----`, with no kind or with `RSA`, `EC`, `DSA`, `OPENSSH` or `ENCRYPTED`) is refused, whatever follows it, even when it is only the header text in code or a test. So with the guard on, an `fs.write` whose content holds such a header is refused, and so is an `fs.edit` replacement or an `apply_patch` added line that holds it. A file that already holds the header can still be edited where the new text does not repeat it. To write code that needs the header text through these tools, write it so that the content never holds it whole, for example split into two strings: `"-----BEGIN " + "PRIVATE KEY-----"`. Measured on 2026-12-03 at commit `b0b134e18`: of the 219 tracked files in this repository that hold the text `-----BEGIN`, 11 hold such a header and would be refused as a whole-file `fs.write`.
- A private key with no visible header is not seen, for example the whole PEM file in base64, as a Kubernetes Secret's `data:` value holds it.
- For `fs.edit` it sees the replacement text, not the resulting file, so a secret put together across the edge of an edit is not seen. A secret split across two separate calls is not seen either.
- It checks content, not names: a key in a file name or in a patch's `*** Add File:` or `*** Update File:` header is not checked.
- Writes through the shell (`bash`) and from hook-governed tools are not checked. Claude Code's Write and Edit reach AMC's hook control with the path only, so the guard sees no content there. A Code Mode (`run_code`) program's `fs.write`, `fs.edit` and `apply_patch` calls made through its `tools` binding go through the same pipeline as direct calls, so they are checked. A program can also use Node's own file functions; those writes are not checked, and only the sandbox around the AMC process bounds them.

For key shapes of your own, or other checks on written content, see the hook examples named in `docs/NATIVE_HOOKS.md`.

## Agent Tokens and Scopes

Use agent-scoped tokens for ToolHub API access:

- `toolhub:intent`
- `toolhub:execute`
- `governor:check`
- `receipt:verify`

Agent tokens cannot perform admin actions (service lifecycle, signing, target updates, bundle/cert export).

## Limitations

- ToolHub only governs actions routed through ToolHub.
- Direct host actions outside ToolHub are treated as bypass attempts and reduce maturity ceilings when detected.
- MCP context is declared policy metadata. Use AMC's separate signed MCP server risk attestation for capability, sandbox, signer, and scan proof.

## Protected facts and effects

A consequential tool's signed entry names the argument that carries each protected fact an approval binds
(`bindingFields`, P1-02) and may declare its effect (`effects`, P1-04):

```yaml
tools:
  allowedTools:
    - name: payments.send
      actionClass: FINANCIAL
      bindingFields: { amount: amount, currency: currency, recipient: payee }
      effects:
        repeatable: false
        idempotency: { carrier: http-header, name: Idempotency-Key }
        reconcile: { adapterId: payments-ledger }
```

- `bindingFields` maps the roles `amount`, `currency`, `recipient`, `destination`, `resourceId` and `resourceVersion` to
  argument names. `FINANCIAL` tools must name amount, currency and recipient, and `DATA_EXPORT` tools destination, or
  every call is denied `binding_fields_missing`. An amount is a decimal string, never a JSON number.
- `effects.repeatable` is true only when repeating the effect is harmless. It is recorded for the resume rules (P2-12);
  AMC dispatches an execution at most once either way.
- `effects.idempotency` names where AMC's per-execution key travels. With `http-header`, the body receives
  `idempotencyKey` and `idempotencyHeader` on its execution and sends the key on that header; `http.fetch` does so,
  replacing any value passed. With `argument`, AMC writes the key into the named argument, overwriting what the model
  passed (kept as agent-supplied metadata), and leaves that argument out of the arguments digest. It may not be a
  binding field.
- `effects.reconcile.adapterId` names the adapter `reconcile()` asks when an execution's outcome is unknown. Without
  one, an operator settles it with `amc action resolve` under dual control ([RECEIPTS](RECEIPTS.md#reconciliation-and-operator-resolution)).

### Consequential Studio dispatch (P1-54)

ToolHub journals every `EXECUTE` above `READ_ONLY` and `WRITE_LOW` before dispatch, and every `EXECUTE` an approval authorizes in any class: the journal's recheck spends that approval, so a call whose effect fails leaves an execution to reconcile rather than a spent approval with no record. `SIMULATE`, and reads and low-impact writes without an approval, retain their existing execution path. The journal opens once per service and runs its existing startup recovery. If it cannot open or write before dispatch, the call is denied with `journal_unavailable`; it never falls back to an unjournaled effect. The service exposes `close()` for callers that own its lifetime; the existing Studio process owns it until process exit.

Each intent has a deterministic execution ID: `exec_` plus the first 32 hexadecimal characters of SHA-256 over `toolhub:<workspaceId>:<intentId>`. The journal's unique execution row provides at-most-once dispatch per intent, including concurrent attempts. A repeated intent is denied with `intent_already_dispatched:<executionId>`. The existing journal guards refuse unresolved executions and possible duplicate argument digests; an unknown effect is settled through reconciliation or operator resolution, never by retrying the intent.

A repeated-intent denial does not overwrite the original in-memory execution record. Execution lookup continues to describe the admitted attempt; the retry receives its own denial evidence. Invalid protected facts do not make intent creation throw: dispatch still binds authorization and refuses invalid facts before any effect.

Approval creation binds the normalized arguments and protected facts from `authorizationIntentFor`. Dispatch builds the existing authorization record locally, persists `requested` and `authorized`, rechecks authority and consumes approvals, then commits `started` before invoking the executor. Execution tickets are checked again immediately before start. The shared authorization contract has no execution-ticket authority member: ticket facts remain in ToolHub evidence, and ticket-only records retain the helper's local OS principal attribution. This does not establish an authenticated Studio human identity. Cross-store approval consumption and journal start retain the existing pipeline's crash boundary; writer fencing and resume rules remain P2-12 work.

The journal mints and records the key. The built-in `http.fetch` executor delivers a declared `http-header` key and replaces a caller's header with the same name, case-insensitively. The overwrite is labelled as agent-supplied metadata. Header carriers on other built-in executors are denied with `idempotency_http_header_carrier_unsupported:<tool>`. Built-in ToolHub executors do not deliver arbitrary named argument keys, so argument carriers are denied before approval consumption or start with `idempotency_argument_carrier_unsupported:<tool>:<name>`. The dispatch helper can inject a declared argument for an explicitly capable run adapter; this is not a delivery claim for today's built-ins. A tool without a carrier still receives a journal key; AMC does not promise exactly-once delivery.

The execute response adds `action: { executionId, state, evidenceComplete }`. A body exception whose effect is uncertain returns HTTP 200 through the existing route with `allowed: true` and `result.outcomeUnknown: true`; `allowed` means admitted, not successful. `FINANCIAL`, `DATA_EXPORT` and `IDENTITY` results without an effect declaration also remain `outcome_unknown`. A definite pre-request HTTP failure (`ENOTFOUND`, `EAI_AGAIN`, `ECONNREFUSED`) or `DefiniteFailureError` records `completed` with `effect: not_applied`. Unknown result evidence uses `success: null` and emits no success measurement.

`process.spawn` and `git.*` kill a command that runs longer than 120 seconds. The result carries `signal: "SIGKILL"` and is recorded as an unknown outcome (`process_terminated`), because a push may already have applied. Only the command itself is killed: a process it started that keeps its output open (such as an ssh or HTTPS helper) can hold the call past 120 seconds. `process.spawn` runs with the same small allow-listed environment as the shell (`PATH`, `HOME`, locale and similar names) plus the call's own `env`, so pass any proxy or tool setting a binary needs in `env`. `git.*` keeps the rest of the environment, such as `SSH_AUTH_SOCK`, proxies and credential helper settings, so pushes still work, but removes AMC's own secrets and the provider key variables AMC knows by name, so repository hooks do not see them. Those names are `OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `XAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, `COHERE_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY`, `PERPLEXITY_API_KEY`, `DEEPSEEK_API_KEY`, `QWEN_API_KEY`, `BEDROCK_API_KEY`, `VERTEX_API_KEY`, `LOCAL_OPENAI_API_KEY`, `CUSTOM_API_KEY`, `GOOGLE_AI_KEY` and `OTHER_API_KEY`. A key held under another name, such as a variable an operator named for a provider, is not removed. Both set `GIT_TERMINAL_PROMPT=0` and the other variables listed for the shell. `git.*` also sets `GIT_ASKPASS` and `SSH_ASKPASS` to empty, so git runs no inherited askpass helper (an editor's or a graphical one) and fails instead of showing its own username, password or askpass prompt. This covers git's prompts only: with an ssh remote and a controlling terminal, ssh itself can still ask on that terminal to accept a host key or for a key passphrase.

Process and Git executors preserve termination signals and spawn error codes. A signal or abnormal spawn error, including output-buffer exhaustion, yields `outcome_unknown` with `process_terminated`. `ENOENT` and `EACCES` establish a failed spawn with `not_applied`; a normally terminated non-zero exit is not body success and cannot emit work-order completion. The native pipeline's shared process-result adapter preserves the same distinction through its existing exception handling.

`http.fetch` rejects response errors and incomplete response closure. It has a 30-second idle timeout and a 60-second total deadline, including slow responses that keep sending data. A reset, timeout or incomplete response can follow an applied effect, so journaled dispatch records an unknown outcome rather than claiming `not_applied`. These bounds also apply to the native pipeline's shared HTTP executor.

A result recorder or heartbeat failure sets `evidenceComplete: false`. A post-dispatch journal write failure leaves the durable row for recovery and blocks further consequential calls in the process. An action response with `evidenceComplete: false`, including a denial before a journal row could be written, is not proof of a persisted transition. ToolHub still attempts the existing denial audit and refuses the effect even if that recorder is unavailable.

**Qualification pending:** this is coding-only source work. No tests, evaluations, builds, typechecks, lint, CI, live effects or interoperability checks have been executed for P1-54. At-most-once, fault, recovery, carrier and recorder behavior await qualification.

## Native shell mount grants

A native `bash` tool accepts `command` and optional `timeoutMs`; it does not supply a file path to the generic path validator. Configure reviewed shell write mounts separately in its existing signed entry:

```yaml
- name: bash
  actionClass: WRITE_HIGH
  nativeSandbox:
    kind: linux-bwrap
    writableDirectories:
      - workspace/output
  deny:
    argvRegexDenylist:
      - '(^|\s)rm\s+-rf(\s|$)'
      - '(^|\s)sudo(\s|$)'
      - '(^|\s)curl(\s|$)'
      - '(^|\s)wget(\s|$)'
```

Merge this into the reviewed `allowedTools` list, preserve existing command restrictions, then run `amc tools sign` and `amc tools verify`. Each mount must be an existing, exact relative workspace directory: no glob, symlink, escape, or `.amc` authority directory. An empty list grants no host writes. The OS backend continues to deny socket networking and apply its own filesystem restrictions. `kind: os-native` selects Bubblewrap on Linux and Seatbelt on macOS; the optional `egress.allowHosts`, `readDeny` and `maxProcesses` fields are described in [Sandbox mode](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SANDBOX.md#shell-egress-allowlist).

`nativeSandbox` is an enforcement requirement, not metadata granting every caller permission. Only the fixed native shell binding (Bubblewrap on Linux; Seatbelt on macOS unless the kind is `linux-bwrap`) can satisfy it. ToolHub's legacy executors, callers on other platforms and replacement tools refuse the requirement. Admission pins the verified policy digest and the selected tool; changing the signed policy before launch refuses the call. The native session records the actual confinement outcome.

Existing `allow.paths` and `deny.paths` retain their ordinary per-call meaning and still require path arguments. They are never converted into shell mount grants or bypassed by `nativeSandbox`. Filesystem tool grants remain independent. See [Ubuntu prerequisites and qualification limits](NATIVE_SANDBOX_UBUNTU.md).

The shell runs every command with `PAGER=cat`, `GIT_PAGER=cat`, `GIT_EDITOR=true` and `GIT_TERMINAL_PROMPT=0`, on the host, confined and remote paths alike. Git and pagers print instead of waiting for a key, `git commit` without `-m` stops at once with "Aborting commit due to empty commit message" (pass `-m`), and git fails instead of asking for a username or password. The shell, `git.*` and `process.spawn` also set `AMC_STARTED_BY_AI=1`, so an `amc` command that an AI runs there does not count as typed by a person ([VAULT.md](VAULT.md)).

### How shell commands are checked

AMC reads each `bash` command with a small, deliberately limited reader. It splits the line into commands at `;`, `&&`, `||`, `|` and new lines and removes quotes. It also reads the commands those commands run: the text an interpreter (`bash`, `sh`, `zsh`, `dash`, `ksh`, `fish`) gets with `-c`, the words `eval` runs, and the command a wrapper starts (`env`, `command`, `builtin`, `exec`, `nohup`, `time`, `nice`, `timeout`, `sudo`, `doas`, `xargs`, and `find` with `-exec`, `-execdir`, `-ok` or `-okdir`). Commands nested deeper than three levels are not read.

For `ssh host command`, AMC joins the words after the host and checks the resulting shell command. For `su -c 'command'` and `su user -c 'command'`, it checks the command string. A command list must cover both the wrapper and each command inside it. Interactive sessions and options whose meaning AMC cannot establish need a person's approval and are refused under a command list.

Each deny pattern is matched against the whole line as written, and against every command found, by the program's own name (`/bin/rm` counts as `rm`) and without leading `NAME=value` settings. A word loses its quotes for this only when the quoted part holds no space or operator: `r"m"` is read as `rm`, but `'rm -rf build'` in `echo 'rm -rf build'` stays a quoted message. A deny pattern that is not a valid regular expression is refused by `amc tools sign`; a file signed before that check refuses the tool's calls until the pattern is fixed.

For deny checks, AMC also compares the meaning of the options and operands. The default `rm -rf` rule catches recursive, forced removal whether the options are grouped, separate or written as `--recursive --force`. The standalone `amc enforce exec-guard` check applies its existing target restrictions, including to an absolute target after another operand. It also recognizes equivalent spellings of its `chmod` mode 777, `dd` input and `mv` to `/dev/null` restrictions. The original text and arguments still go through their existing deny checks.

The reader does not expand anything, and it refuses rather than guesses. A line is one AMC cannot read when it uses `$`, backquotes, `<` or `>`, wildcards (`*`, `?`, `[ ]`), brackets or braces, `~`, a single `&`, any backslash outside single quotes, a word starting with `#` (a comment), a carriage return or NUL, or a space character other than a plain space or tab outside quotes; when it has an open quote or is longer than 8,192 bytes; when it runs `alias`, `unalias`, `source`, `.`, `hash`, `enable`, `set`, `shopt`, `trap`, `function`, `for`, `case`, `select` or `coproc`; when it runs one of the listed shells without `-c` (a script file or input), or a wrapper with an option AMC does not know (such as `env -S` or `sudo -s`); or when the command an interpreter or `eval` gets is itself unreadable. In double quotes, write text with no backslash, `$` or backquote; otherwise use single quotes (`grep 'a\.b'`, not `grep "a\.b"`). A line AMC cannot read runs only when a person approved that exact call: the approval question says AMC could not read it and names what stopped it, and without an approval the call is refused with the same reason in the session record.

To limit the shell to named commands, list them under `allow.commands` or `allow.exactCommands`. Every command found in a line must be covered by an entry. A plain entry covers a command that starts with its words and accepts further arguments. For example, `git status` covers `git status --short`, and `npm test` covers `npm test -- --watch`. A call that needs review, such as the config override `npm test --script-shell=./evil.sh`, is never covered by a plain entry. To allow exactly `npm test`, list it under `allow.exactCommands`. Neither covers `git push`, `git -C repo status`, `/usr/bin/git status` or `FOO=1 git status`. A wrapper needs its own entry. For example, `env git status` needs both `env` and `git status`, and `bash -c 'git status'` needs both `bash -c` and `git status`. A command whose arguments AMC cannot determine is refused under these lists even with approval. Every covered command still meets the other checks and approvals. These lists apply to the native `bash` tool. The persistent shell's `terminal_send` tool uses its own entry.

**Interpreters default to review.** A person must approve the exact call unless AMC recognizes the program’s arguments. For the interpreters in the table below, AMC recognizes a script operand or a single information flag. When a command list is configured, the full arguments of a call requiring review must also match an `allow.exactCommands` entry. Writing all its words in `allow.commands` still counts as a prefix grant. The standalone `amc enforce exec-guard` denies calls requiring review.

| Program | Script form eligible for ordinary command rules | Single information flags |
| --- | --- | --- |
| Python, PyPy | First argument is a local filename, optionally after `--` | `--help`, `--version`, `-h`, `-V` |
| Perl, Ruby | Same filename rule | `--help`, `--version`, `-h`, `-v` |
| Node, nodejs | A path starting with `./`, `../` or `/`, or a filename ending in `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts`. Other paths containing a slash qualify with positional arguments only. These rules also apply after `--`. | `--help`, `--version`, `-h`, `-v` |
| AppleScript (`osascript`), Lua | First argument is a local filename, optionally after `--` | Lua accepts `-v`. AppleScript has no listed flag. |
| PHP | First argument is a local filename. A trailing short option containing `r` still requires review. | `--help`, `--version`, `-h`, `-v` |
| Tcl (`tclsh`), R (`Rscript`) | First argument is a local filename | Rscript accepts `--help` and `--version`. Tcl has no listed flag. |
| Swift | First argument is a local `.swift` filename. Response-file arguments beginning with `@` require review. | `--help`, `--version`, `-help`, `-version` |
| Deno, Bun | A JavaScript or TypeScript filename, including JSX or TSX, starting with `./`, `../` or `/`. It may follow `run`. | Both accept `--help`, `--version` and `-h`. Deno also accepts `-V` and Bun accepts `-v`. |

For example, ordinary rules still apply to `python3 scripts/build.py` and `node tools/x.mjs --flag`. A filename is a literal argument. Empty names, names beginning with `-`, `+`, `@` or `:`, URIs, and absolute paths normalized under `/dev` or `/proc` require review. When a pipe feeds one of the interpreters in the table, the call requires review even with a named script. AMC follows the pipe through wrappers and nested shell commands. Redirections, including here-strings, remain unreadable under a command list. Basename matching recognizes numeric version suffixes such as `python3.12`. A signed rule still matches the program path as written.

Awk, sed and Make can each use an ordinary rule for a lone `--help` or `--version` without piped input. For other calls, AMC checks the following arguments before applying an ordinary rule. Inline awk and sed filters may receive piped data. Each command in the pipeline still needs its own matching rule.

- **Awk** (`awk`, `gawk`, `mawk`, `nawk`). Use an inline program, optionally preceded by `-F <separator>` (or the attached `-F:` form) or `-v name=value` pairs, as in `awk -F , '{print $2}' rows.csv`. The separator cannot start with a dash. Variable names must be ASCII identifiers and values cannot contain backslashes. AMC reserves `ARGC`, `ARGV`, `ARGIND`, `FILENAME`, `ENVIRON`, `PROCINFO`, `SYMTAB`, `FUNCTAB`, `LINT`, `TEXTDOMAIN` and `BINMODE`. After the program, each operand must be a nonempty filename that neither starts with a dash nor contains `=`. The program must be nonblank, consist of printable ASCII and start with a character other than a dash. AMC uses a conservative text check instead of parsing awk. Even inside a quoted string or comment, `system`, `getline`, `fflush`, `ENVIRON`, `PROCINFO`, `close` followed by optional spaces and `(`, a pipe, `>`, `@`, a backquote or a backslash requires review. File, source and extension-loading options also require review.
- **Sed** (`sed`, `gsed`). Supply the program as the first operand or with one or more `-e <script>` pairs before the input filenames. AMC accepts `-n`, `-E`, `-r`, `-s`, `-u`, `-z`, clusters of those short options, and `--posix`. Each command may have an address (`N`, `N,M`, `$` or `/pattern/`) followed by `p`, `d`, `q`, `=` or a substitution such as `s|old|new|g`. A substitution uses the same visible ASCII delimiter throughout, excluding backslashes and square brackets. Its only accepted flags are `g`, `p`, `i`, `I` and digits. A semicolon separates commands. For example, `sed -n '1,40p' README.md` prints the first 40 lines. Incomplete scripts, multiline scripts, ambiguous bracket expressions, unrecognized escapes, other commands or flags, script files and `--expression` require review. Input filenames beginning with a dash require review except for a lone `-` for standard input. In-place editing (`-i`, `--in-place`) requires review because it writes to the input file directly and bypasses the file tools.
- **Make** (`make`, `gmake`). A Makefile in the workspace is a workspace file like a named script. An ordinary rule can cover `make`, `make test`, `make -j8 build` or `make -C sub lint`. Target names may contain ASCII letters, digits, underscores, dots, slashes and hyphens, and must start with a character other than a hyphen. Other accepted arguments are `-j` with optional attached digits, `-k`, `-s`, `-n`, `-B`, `-C <directory>` and `-f <file>`. The directory and file must be relative paths as written, using the target characters or spaces, with no leading dash or `..` component. A pipe feeding Make, `-f -`, an absolute build-file path, an evaluation or include-directory option, or an unlisted option requires review. An argument containing `=` or a variable assignment supplied before Make, including through `env` or another wrapper, also requires review because build variables can choose what runs.

**BusyBox** delegates known applets to their own rules. For example, `busybox sed -n '1,4p' notes` follows the sed rule, and `busybox sh -c` follows the nested-shell rule. The signed list must cover BusyBox, the applet and each nested command. AMC recognizes `awk`, `sed`, `sh`, `env`, `find`, `xargs`, `timeout`, `nice`, `nohup`, `time`, `basename`, `cat`, `chmod`, `cut`, `dd`, `dirname`, `echo`, `false`, `grep`, `head`, `ls`, `mv`, `pwd`, `rm`, `tail`, `tr`, `true`, `uniq` and `wc`. Any other applet requires exact review of the outer call. AMC also checks the applet and any nested commands it can read. A lone `busybox --help` without piped input uses ordinary rules.

Package launchers, including `npx`, `bunx`, `uvx`, `npm exec`, `pnpm dlx`, `yarn dlx` and `pipx run`, require exact review. Npx accepts a single `--help` or `--version` under ordinary rules, and uvx accepts a single `--help` or `-h`. For npm, pnpm and Yarn, ordinary rules cover direct `run`, `run-script`, `test`, `start`, `stop`, `restart`, `install`, `ci`, `list`, `ls`, `publish` and `pack` commands, or a single `--help`, `--version` or `-v`. Npm also recognizes its `t` and `tst` test aliases. Pipx recognizes `list`, `environment`, `completions`, `--help` and `--version`. After the verb, the only accepted options are, for npm, `--silent`, `-s`, `--if-present`, `--workspaces`, and `--workspace <name>`, `--workspace=<name>` or `-w <name>` (a name that starts with `-` requires review); for pnpm, `--silent`, `-s`, `--if-present`, `-w`/`--workspace-root` and `-r`/`--recursive` (in pnpm `-w` takes no value); for Yarn, `--silent` and `-s`; for pipx, none. Words after `--` go to the script. npm reads any other `--name=value`, including an abbreviation, as a config override, and overrides such as `--script-shell`, `--node-options`, `--prefix` or `--registry` choose what runs, so every other option requires review. `install`, `ci`, `publish` and `pack` are ordinary only bare (with at most `--silent` or `-s`): `npm install` and `npm ci` install from the lockfile. Given a package name, path, URL, git reference, tarball or any other option, they require review, because installing new code runs its install scripts.

**Git** is an allow-list. A call is ordinary only when nothing but `--no-pager` or `-P` precedes the subcommand, the subcommand is one of `status`, `diff`, `log`, `show`, `add`, `restore`, `rm`, `mv`, `commit`, `checkout`, `switch`, `branch`, `tag`, `merge`, `rebase`, `cherry-pick`, `revert`, `reset`, `stash`, `fetch`, `pull`, `push`, `remote`, `rev-parse`, `rev-list`, `ls-files`, `ls-tree`, `cat-file`, `blame`, `describe`, `shortlog`, `reflog`, `grep`, `clean`, `merge-base`, `symbolic-ref`, `for-each-ref`, `name-rev`, `diff-tree` or `show-ref`, and every option is on that subcommand's list of harmless options (for example `-m <msg>`, `-a`, `-p`, `--stat`, `--oneline`, `-n <N>`, `--cached`, `-b <name>`, `-u`, `--force-with-lease`, `--amend`, `--no-edit`, `--format=<fmt>`, `--since`, `--author`, `--prune`, `--rebase`, `--ff-only`, `--abort`, `--continue`, `--hard`; the full lists are in `src/enforce/shellGitPackageArgs.ts`). Options are matched exactly: git accepts abbreviations such as `--upload-pa`, and an abbreviation is not on any list, so it requires review. A short cluster such as `-am` is accepted when each letter is listed; only its last letter may take a required value, which is the next word. A separate word taken as an option's value is refused when it starts with `-`, because git would read it as the next option. Options git declares with an optional value (`-U`, `--unified`, `--stat`, `-M`, `--color`, `--abbrev`, ...) never take the next word: write the value attached (`-U5`, `--unified=5`). A remote written as `ext::` or `fd::` requires review. `git config` stops reading options at its first operand (`git config a.b --get` writes the value `--get`), so it is ordinary only in these exact shapes, word by word: an optional `--global`, `--local`, `--system` or `--worktree`, then `--get <key> [<value-pattern>]`, `--get-all <key> [<value-pattern>]`, `--list` or `-l`, with a key of letters, digits, dots and hyphens and no `--`. Anything else under `git config` requires review. Every other git subcommand and the package managers are read as if they permute options and operands until `--`: a dash-led word anywhere before `--` must be a listed option. Everything else under git requires review, including global options such as `-c`, `-C`, `--git-dir` or `--exec-path`, aliases and other subcommands (`submodule`, `bisect`, `worktree`, `clone`, `init`, `archive`, `format-patch`, `bundle`, `am`, `apply`, `gc`, `difftool`, `mergetool`, `filter-branch`, `hook`, `credential`, `send-email`, ...), `rebase -i`/`-x`/`--exec`, `grep -O`, `--output`, `--ext-diff`, `--upload-pack`, `--receive-pack`, `--exec`, and any `config` write. A pipe into git or a package manager is data.

**Variables.** A variable supplied to a command, by an assignment before it (`X=1 git status`) or through `env`, makes the call need review when the program is one of the languages, launchers, builds or tools above, or a shell, whatever the variable. For any other program, a supplied variable is ordinary only when its name is a data variable: `LANG`, `LANGUAGE`, `LC_*`, `TZ`, `TERM`, `COLUMNS`, `LINES`, `CI`, `NO_COLOR`, `FORCE_COLOR`, `CLICOLOR`, `DEBUG`, `VERBOSE`, `NODE_ENV`, `RAILS_ENV`, `APP_ENV`, `PORT`, `HOST` or `TMPDIR`. Any other name, `HOME` included (it chooses every dotfile a program reads), requires review: `LANG=C sort notes` stays ordinary, `FOO=bar ./script.sh` does not. The same rule covers the wrappers, and a line that sets or exports a variable in one command (`X=1; cmd`, `export X=1; cmd`, `declare X=1`, `read X`, `printf -v X`) applies it to every other command in the line. When a command in the line can set a variable by a name AMC cannot see exactly (`mapfile`, `readarray`, `getopts`, `unset`, `let`, `eval`, `wait -p`, a `-n` name reference, or a `read`, `printf` or `declare` form AMC does not parse), every other command in the line requires review, because the name might be `PATH`, which changes how even a plain command is found.

Each wrapper and each child command needs its own matching entry. When `xargs` can add interpreter arguments or `find` supplies an interpreter argument or an argument a wrapper consumes before starting its child, AMC cannot establish the final arguments. A signed command list refuses those calls even with approval. The existing deny rules continue to apply to known commands in the same line.

Any rule in `allow.commands`, `allow.exactCommands` or `deny.argvRegexDenylist` can carry examples, checked whenever the file is read. A file that uses `allow.commands`, `allow.exactCommands` or `ruleExamples` must say `version: 2` (or `version: 3`, which a file with `contentGuard` needs): AMC builds from before these rules accept only version 1, so they refuse such a file instead of silently dropping the rules. A version 1 file without these keys reads as before.

If an existing example says that a prefix covers inline code, or that a deny rule misses an equivalent set of destructive options, signing and loading the policy will report the disagreement. Update the example to describe the intended rule and sign the file again.

```yaml
tools:
  version: 2
  allowedTools:
    - name: bash
      actionClass: WRITE_HIGH
      allow:
        commands: ["git status"]
        exactCommands: ["npm test"]
      deny:
        argvRegexDenylist: ['(^|\s)curl(\s|$)']
      ruleExamples:
        - rule: git status
          match: ["git status --short"]
          not_match: ["git push", "env git status"]
        - rule: npm test
          match: ["npm test"]
          not_match: ["npm test --script-shell=./evil.sh"]
        - rule: '(^|\s)curl(\s|$)'
          match: ["curl https://example.com", "bash -c 'curl x'"]
          not_match: ["curly"]
```

`match` lists commands the rule must catch (a deny pattern refuses them, an allowed command covers them) and `not_match` commands it must not. If one example disagrees, `amc tools sign` refuses the file and names the rule and the example, and a file signed some other way is refused when it is read.
