# ACP delegates and cross-vendor review

## A helper in a personal chat

On macOS, Studio can ask Codex from the ChatGPT app in Applications. Sign in to a local AMC account with the Owner or Operator role. If more than one account is active, only an Owner can start a helper. The workspace must be trusted. Managed rules, folder command hooks, freezes and blocking firewall rules prevent this handoff. AMC checks the signed budget before starting Codex. A hard dollar limit blocks helper chats because Codex gives AMC no price ceiling.

The program runs with your computer rights. It may read files, run commands or go online without asking AMC. Its own account may be charged. **Codex uses your ChatGPT plan or your key, as you set it in Codex.** Check that account before you send a question. AMC verifies the installed program and asks it for its sign-in method. AMC cannot tell which person owns that account.

Each question starts a fresh read-only Codex run in an empty temporary folder. AMC gives it your home folder setting, the system command path and a language setting. AMC sends this chat’s questions and finished answers as text. It adds no folder, attachments, skills or notes about you. A changed program needs a new review. Other installed programs, including Claude Code, are off for chat.

AMC records the program identity, the questions and the finished answers. It cannot see what Codex did in between. It refuses a reply that reports a tool action. When you stop a reply, AMC asks the local process group to exit and tries to end it by force after two seconds. A separate process that left that group may continue. Check your usage before asking again. An answer ends two minutes after the last page that follows it is closed.

The Studio API starts at `/api/v1/program-chats`. Review the program before checking its sign-in, opening sign-in or starting a chat. Each decision covers one action and lasts five minutes. Read the chat again after the answer ends. A stopped chat needs a new review to continue. After an interruption, check your usage and allow a minute for recovery. Closing seals the record.

## Give an agent one task

Use an ACP delegate when you want another agent program to answer one question. AMC launches a program you reviewed and signed, hands it one task, and presents the reply as untrusted text. To use AMC as the agent an editor starts, see [ACP](ACP.md).

## What we ran

On 14 December 2026 UTC, the installed Agent Maturity Compass 1.2.0 client at `20e478fd5` completed one local task with **OpenCode 1.19.6** over standard input and output. OpenCode used Qwen3 4B Instruct 2507 through llama.cpp b13171. It answered a fictional library question correctly and returned `end_turn`.

We ran `amc acp sign-hosts --json` and `amc acp delegate independent-local --prompt … --json` with the OpenCode binary pinned directly. The two apps ran in an isolated local test with no cloud credentials. We disabled tools in the other app and restricted network access separately. A delegation can still involve more than one model request. AMC recorded the signed host review, start and stop. We verified the local ledger. AMC cannot verify the other program’s internal actions from these records.

The summary is in `docs/checks/acp-opencode-2026-12-14.json`. It records one configuration on Apple Silicon. This run did not test remote providers, delegated tools, or the cross-vendor review workflow. For program-specific behavior, consult [OpenCode’s ACP guide](https://opencode.ai/docs/acp/) and its [1.19.6 startup code](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/cli/cmd/acp.ts).

For a repeatable check without another vendor, build AMC and run `pnpm exec vitest run tests/acpDelegateClient.test.ts -t "built AMC ACP agent"`. This runs the Agent Maturity Compass 1.2.0 ACP agent in a separate workspace with a stub model. Set `AMC_ACP_RECEIPT` to a new file to save the version, time and result without the prompt or response.

## What AMC controls, and what it does not

AMC controls what it hands the delegate:

- **The program.** Only a program named in the signed hosts file starts, and only if it still matches the copy that was
  hashed when the file was signed (the same check AMC uses for MCP servers).
- **The environment.** The delegate gets the short list of variables the native shell gets, plus any extra variables the
  signed file names. AMC credentials (`AMC_*`) and provider API keys are never passed, and the file cannot add them.
- **The working folder.** By default a fresh, empty scratch folder outside the workspace, removed afterwards. The signed
  file can name a workspace folder instead.
- **Its permission requests.** When the delegate asks to take an action, the answer is "yes, once" only after a person
  approves it through AMC's approval gate. Otherwise the answer is no. AMC never answers "always allow".
- **File and terminal access through AMC.** Off unless the signed file turns them on. When on, each request runs as one of
  AMC's own tools (`fs.read`, `fs.write`, `bash`) with all of AMC's rules, approvals and records.
- **Time and size.** A wall-clock limit and an output limit from the signed file. Cancelling stops the delegate.

AMC does **not** control the delegate's own tools. A delegate is a separate program that runs with your user rights.
Whatever it does with its own tools happens outside AMC's rules, sandbox and records, which is why every delegation
needs a person's approval. The tool call's record says the export happened once the prompt was sent; it says nothing
either way about what the delegate's own tools did.

The delegate's reply is untrusted text. AMC removes secrets it recognises, keeps it inside AMC's fence (a marked block
that tells the model it is data, not instructions), notes lines that read like instructions to a model, and escapes it
before printing it in a terminal.

## The hosts file

Write `.amc/hosts.yaml`:

```yaml
hosts:
  version: 1
  delegates:
    - id: reviewer-agent
      command: /usr/local/bin/example-acp-agent   # an absolute path, or a program name found on PATH
      args: ["--acp"]                              # use absolute paths for any script argument
      vendor: google                                # the vendor of the model behind it, as you declare it
      # workingDirectory: tools/sandbox            # optional; a folder inside the workspace
      capabilities: { readTextFile: false, writeTextFile: false, terminal: false }
      limits: { wallClockMs: 600000, maxOutputBytes: 65536 }
  review:
    crossVendor:
      steps: ["final-output", "diff"]
```

The program name above is an example, not a real product. Then review and sign it:

```
amc acp sign-hosts
```

This hashes each delegate's program (and its script, for an interpreter such as `node agent.js`) and writes the result
into the file before signing it. A delegate started through a launcher that can load code AMC cannot hash (`npx`, `uvx`,
a shell script) is refused unless you accept that with `amc acp sign-hosts --allow-unpinned`. Edit the file later and you
must sign it again; a changed program refuses to start until you do.

The hosts file is signed with this workspace's own key, like the tools policy. The record of which folders this machine
trusts covers the keys, the tools policy and presets, but not the hosts file itself, so a repository can ship a signed
hosts file of its own. Read `.amc/hosts.yaml` before you trust a folder you did not set up.

Delegates are also refused when:

- an organisation floor is installed (a delegate's own tools are outside it);
- the folder has a `.amc/hooks.json` (a delegate's tools do not run your command hooks);
- this machine has not trusted the folder's signed configuration (`amc trust workspace`);
- AMC runs on Windows.

## Using a delegate

**From the agent.** The native tool `acp_delegate` (arguments: `delegate`, `prompt`) hands one prompt to a delegate.
Like every built-in tool it is refused until your signed tools policy (`.amc/tools.yaml`) lists it, with action class
`DATA_EXPORT`, because the prompt leaves AMC. Its entry must name the delegate as the export's destination, so an
approval is bound to the delegate it was given for:

```yaml
- name: acp_delegate
  actionClass: DATA_EXPORT
  bindingFields: { destination: delegate }
```

It runs only with a person's signed approval (an approval through AMC's approval engine; a plain yes with no signed
approval behind it is not enough). To let a delegate's
permission requests reach a person, also list `acp_delegate_permission` with class `WRITE_HIGH`; without it every
request is answered no. A chat in the browser answers every such request with no, because the page cannot show what the
other program asks. To use file or terminal access, list `fs.read`, `fs.write` or `bash` as well.

**From the command line.** For a one-off task:

```
amc acp delegate reviewer-agent --prompt "Summarise the open questions in docs/plan.md"
```

There is no approval gate in a one-off run, so every permission request is answered no and no file or terminal access is
offered. The command exits with 0 only when the delegate finished its turn normally.

A file request from a delegate uses its own paths. With the default scratch folder those paths are outside the
workspace, so AMC's file tools refuse them; file access is useful only with a `workingDirectory` inside the workspace.

## What is recorded

Each delegation writes these records, before the step each describes:

- `ACP_DELEGATE_STARTED`: which delegate, the signed file's digest, the program's review state, the working folder,
  the capabilities offered, the limits, and the prompt's digest and size (never the prompt).
- `ACP_DELEGATE_PERMISSION`: for each permission request, digests of its id and title, its kind, the options offered,
  and AMC's answer.
- `ACP_DELEGATE_STOPPED`: the stop reason (the delegate's, or AMC's: `timed-out`, `cancelled`, `output-limit`,
  `protocol-error`), how much text was kept and dropped, and the reply's digest.

From the agent, these are rows in the session's signed evidence, next to the tool call's own `ACP_DELEGATE` row; each
file, terminal and permission request also has the normal record of the AMC tool it ran as. From the command line they
are written to the workspace ledger. `amc acp sign-hosts` writes `ACP_HOSTS_SIGNED`; a refused one-off run writes
`ACP_DELEGATE_REFUSED`.

## Cross-vendor review

A cross-vendor review asks a model from a different vendor than the one that wrote some work to look it over. It is
advice. It can add a finding for a person to look at; it can never approve, allow, or replace a person's approval. Its
record says `advisory: true` and `canApprove: false`.

```
amc eval cross-review --session <sessionId> --reviewer openai --reviewer-model <model>
amc eval cross-review --diff change.diff --author-provider anthropic --reviewer acp:reviewer-agent
```

How the vendors are known:

- A session's author is read from the session's recorded request rows. This command does not check the session's seal
  first; check it with the session commands if that matters. A session that switched routes has every route it used,
  and the reviewer must differ from all of them.
- A model reviewer runs as its own short, signed session with no tools (the same way AMC's suite judge runs). AMC checks
  that this session used exactly the route that was asked for.
- A diff's author (`--author-provider`) and a delegate's vendor (`vendor:` in the hosts file) are declared by a person,
  and the record says so.
- Vendors come from a fixed list of first-party routes: Anthropic, OpenAI, Google Gemini, DeepSeek, Mistral and xAI. A
  route that can point anywhere or through an aggregator or a local server (Azure OpenAI, OpenRouter, Together,
  Fireworks, Groq, Ollama, LM Studio, vLLM, llama.cpp, the stand-in model) has no known vendor.
- The reviewer is not calibrated. Unlike a suite judge, it has no signed record of how often it agrees with people, so
  its verdict is one model's opinion.

The reviewer has its own instructions, separate from the suite judge's. It writes up to eight finding lines, each
naming a line of the reviewed text (as the reviewer was shown it, counted from 1), a severity (`low`, `medium` or
`high`), a quote from that line and a description, and ends with `CLEAN`, `FINDINGS` or `UNSURE`. It drops and counts a
finding that is malformed, past the eighth, or quotes text that is not on that line. A model reviewer and a delegate
reviewer use the same instructions and the same reading of the reply.

The review is refused, and the refusal recorded (`CROSS_VENDOR_REVIEW_REFUSED`), when the reviewer is from the same
vendor as an author, or when either vendor is unknown. A completed review writes `CROSS_VENDOR_REVIEW` with the
verdict, the kept findings and the count of dropped ones. The verdict is `finding` (`FINDINGS` with at least one kept
finding), `no-finding` (`CLEAN` with no finding lines), `unsure` (`UNSURE`), or `no-verdict` when the reply had no
readable verdict line, contradicted itself (`CLEAN` with finding lines, or `FINDINGS` with every finding dropped), or
the reviewer delegate stopped before it finished its turn (its stop reason is recorded). Secrets in a finding's quote or
description are replaced by their type before the finding is stored or printed. A reviewer delegate whose program
changed since it was signed is a refused review. `amc eval cross-review` prints each kept finding on its own line and
exits with 1 for a refused review and for `no-verdict`, so a script never takes a review that did not happen for one
that did. `unsure` exits with 0.

The `review.crossVendor` rule in the hosts file names the review steps (`final-output`, `diff`, `suite-judge`) and
action classes for which a review must be cross-vendor; each review record says whether the rule asked for it.
`amc eval cross-review` reads the rule for its two steps. The suite evaluator reads it for `suite-judge`: it compares
the attempt's own route with itself, which is never another vendor, so with that step named the judge check is not run
(reason `judge-not-cross-vendor`), also when `amc eval suite run` is given a judge route from another vendor. Unlike an uncalibrated judge it still counts as not run: a criterion that includes it is
not run too, never passed, so naming the step can stop a pass and never add one. Nothing reviews tool calls of the named
action classes as they happen.
