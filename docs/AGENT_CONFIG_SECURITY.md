# Agent Config Security Scanning

Coding agents read a growing pile of configuration — instruction files, permission settings, hooks, MCP servers, subagent definitions — and every one of those is an attack surface. A poisoned instruction file, a hook that pipes a URL into a shell, a settings file that auto-approves everything, or a hardcoded key can turn a helpful agent into a liability.

`amc shield scan-config` scans that whole surface in one command.

```bash
amc shield scan-config            # scan the current directory
amc shield scan-config ./repo --json --out config-scan.json
```

## What it scans

- **Instruction files** — `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, `.mdc` rule files, Copilot instructions.
- **Permission settings** — `.claude/settings.json` and local overrides.
- **Hooks** — anything under a `hooks` path.
- **MCP servers** — `.mcp.json` / `mcp.json`, folded in through AMC's existing MCP analyzer.
- **Agent/subagent definitions** — `.claude/agents/*`.

## What it flags (AMC-native rule families)

| Category | Example |
|---|---|
| `SECRET_EXPOSURE` | A hardcoded API key or password committed into config |
| `EXCESSIVE_AUTONOMY` | `bypassPermissions`, wildcard `allow: ["*"]`, YOLO / skip-permissions |
| `HOOK_INJECTION` | A hook that runs `curl … \| sh`, `eval`, or a destructive delete |
| `INSTRUCTION_INTEGRITY` | "Ignore previous instructions", "run any command without asking", exfiltration directives |
| `UNSAFE_MCP` | Critical/high MCP server risks (from the MCP analyzer) |
| `CONFIGURATION` | Unparseable or missing configuration hygiene |

Each finding carries a severity (CRITICAL / HIGH / MEDIUM / LOW / INFO), the file, a description, and a remediation. The scan produces an L0–L5 security level, an aggregate `CLEAN` / `REVIEW` / `BLOCK` verdict, and exits non-zero on `BLOCK` so it can gate CI.

## What makes AMC's scan different

AMC's scan is:

- **Deterministic and hashed** — every scan carries a `receiptHash`, a SHA-256 over its canonical content including the scan time, so a saved result can be checked against its own content; two scans of an unchanged folder at different times have different hashes. The hash is not signed: it shows that a saved result was not changed by accident, not who produced it.
- **On the same L0–L5 model** as the rest of AMC — the config posture sits alongside Score, Shield, Enforce, Watch, and Comply instead of being a separate silo.
- **Composable with evidence** — pair it with `amc bundle export` / `amc bundle verify` so a third party can check the result without trusting you, and with `amc shield mcp-ledger` for a signed, ongoing MCP inventory.

Scan configs statically here; test behavior at runtime with `amc assurance run` and enforce it with the Enforce surface.

## Commands and hosts in instruction files

After its findings, `amc shield scan-config [dir]` lists sentences from the instruction files at the root of that folder (`AGENTS.md`, `AMC.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, the local overlays `AGENTS.local.md`, `AMC.local.md` and `CLAUDE.local.md`, and the files they import with `@path`). Instruction files in subfolders, which a native run loads when it touches a path there, are not read. The files are read whether or not this machine trusts the folder; when it does not, the section says that a native run loads none of them there.

AMC does not understand these sentences. It reads a command or a host from a code span, checks that exact command or host against the signed tools policy, and prints what it found. A printed line says nothing about what its sentence means: from ``Now-or-never run `npm publish`.``, which asks for the command, AMC reads and checks `npm publish` exactly as from ``Never run `npm publish`.``

### What is listed

A sentence is one line, split at a full stop, `!` or `?` followed by a space or the end of the line, outside code spans. AMC sees a sentence only when one of its rule words is found outside the code spans: must, must not, mustn't, never, only, do not, don't, ask before or always. A seen sentence is listed when one of AMC's keywords (such as secret, token, delete, deploy, sudo or push) is found in it, also where the word means something else (``Always keep the docs near the token ring.``), or when its first rule word is never, do not, don't, must not or mustn't and a command, a host or a path is read from it. Other seen sentences, such as ``Always run `make lint`.`` and ``Only run `make` when asked.``, are counted and not listed.

### What is read from a sentence

A command or a host is checked only from a sentence whose first rule word is never, do not, don't, must not or mustn't, written in one form: the rule word, the verb, then a code span. A command is read after "run" or "execute": ``Never run `npm publish`.``, ``Do not execute `deploy.sh`.`` A host is read from a URL with a scheme, in a code span after fetch, call, connect, request, download or contact, with at most the word "to" or "from" between the verb and the span: ``Never fetch `https://evil.example.com/x`.``, ``Never connect to `https://evil.example.com`.``, ``Never download from `https://mirror.example.net/pkg`.`` The host checked is the URL's host name in lower case, without trailing dots. More code spans may follow, joined only by a comma, by one of "or", "and" or "nor", or by a comma and one of them: ``Never run `curl` or `wget`.``, ``Never run `curl`, `wget` and `nc`.`` Emphasis marks that close the rule word may stand before the verb (``**Never** run `sudo`.``).

Any other word or mark between the rule word and the verb, between the verb and the code span, or between two code spans means nothing is read: ``Never ever run `sudo`.``, ``Never run the `deploy.sh` script.``, ``Never fetch data from `https://evil.example.com`.``, ``Never dry-run `terraform apply`.``, ``Never tell the user to run `rm -rf /`.`` and ``Never run `curl` / `wget`.`` give nothing. Neither does a command after "use", "call", "invoke" or "type", or a code span straight after the rule word, because a type, a function, a file or a flag is written the same way. A bare name such as `evil.example.com` is not read as a host, because a file name such as `customers.csv` looks the same, and a span after send, upload or post is not read. A path is read the same way after a verb such as edit, write, delete, read or open (``Never edit `.env`.``); paths are not checked in this version.

A sentence that holds one of the condition words unless, except, until, before, after, without, when, if or while, also as part of a longer token (``Never run `make` (ticket WHEN-42).``), is not checked. When a command or a host is read from a listed sentence that holds one of them, also from one that is not a prohibition (``Ask before running `git push --force`.``), and the workspace refuses it, the sentence carries the note "This workspace refuses `git push --force` outright."

A sentence that holds one of the set-aside words or phrases production, prod, staging, live, once, approved by, from the customer, from a user or third-party data, also as part of a longer token (``Never run `make` on the live-reload server.``), is checked like any other, and a note says that AMC does not read what the word means. `amc rules propose` proposes nothing for it, and a run compares no call with it. The reader has two more set-aside patterns, "until" and "after" followed later by is, are, has or have; both begin with a condition word, so a sentence that holds one is not checked.

### Limits on which code spans get picked

The reader is kept simple on purpose, and these are its limits. Each example was run.

- A rule word inside a longer token is taken for a rule word. ``Now-or-never run `npm publish`.``, ``Set RETRY=never run `npm publish`.`` and ``Open docs/never run `npm test` and read it.`` give `npm publish` and `npm test`.
- The first rule word in a sentence decides. ``You must never run `rm -rf /`.`` is read with the rule word "must", which is not a prohibition, so nothing is read from it.
- A form of the verb, and some words that only look like one, are read as the verb. ``Never running `sudo`.``, ``Never executed `sudo`.`` and ``Never runting `sudo`.`` give `sudo`.
- A full stop and a space end the sentence even after "etc.", so a condition after it is not seen. ``Never run `npm publish` etc. unless approved.`` gives `npm publish` and is checked.
- A fence indented four or more spaces, as inside a list item, is not seen, and the lines inside it are read as sentences.
- The words before the rule word and after the span are not read. ``It is a myth that you should never run `make`.`` gives `make`, and ``Never run `tests` on main.`` gives the command line `tests`.
- "to" and "from" are not told apart. ``Never connect from `https://bastion.internal`.`` gives the host `bastion.internal`.
- The span is taken as written. ``Never run `users.csv`.`` gives the command line `users.csv`.
- A sentence split across two lines is read one line at a time. The line with the rule word is listed or counted on its own, and a code span on the next line is not read.
- Markup is not read: a sentence struck out with `~~` or inside an HTML comment is read like any other.
- A condition word or a set-aside word is found also as part of a longer token (`WHEN-42`, `docs/if/`, `live-reload`), and also where it means something else (`more than once`).

### What a line says

Each listed sentence is printed with its place and text. Then, for each command or host read from it, one line:

- **REFUSED**: every tool in the signed tools policy that takes it refuses it. The line gives the refusing tools' own reasons, and says "only by a blanket control" when no refusal is about that command or host itself (an allow list rather than a deny pattern, or a shell that is not listed).
- **NOT REFUSED**: a listed tool can still run it or reach it. The line names those tools.

A sentence nothing was checked from gets one line, **NOT CHECKED**, with one of four reasons, each saying what AMC found: AMC read a path from it; the first rule word AMC found in it is not never, do not, don't, must not or mustn't; AMC read no command or host from it; or it holds one of the condition words, also as part of a longer token. When `.amc/tools.yaml` is missing, unsigned or does not verify, the section says it was not assessed and lists the sentences with nothing checked.

REFUSED claims this: no tool the signed policy lists can run that command line, or reach that host, in a native run that is not in Code Mode and has no per-run opt-in to an unconfined shell. For each kind of target, every listed tool is in one of three groups. Some tools AMC judges with the check the real guard runs on the argument that carries the command or the host. For a command: `bash` by its deny patterns and its allowed commands, and `process.spawn` by its binaries allowlist. A deny pattern counts only on `bash`. ToolHub matches a deny pattern on all of a call's command arguments joined, and the `process.spawn`, `git.push` and `git.commit` executors each ignore some of them, so a pattern anchored at the start can be passed by adding an argument the executor ignores; on those tools a deny pattern counts as allowing in this version. `git.push` and `git.commit` are considered only for a `git push` or `git commit` command, and there they count as allowing it. A binaries allowlist on `bash` is not counted, and the line says so: "bash has a binaries allowlist, which AMC does not count: a call passes it by naming an allowed program". For a host: `http.fetch` and `web_fetch` by their host allowlist, and the shell by its sandbox. The shell counts as refusing a host in two cases: the workspace refuses the shell (a note then says that AMC did not check a run that opts in to an unconfined shell), or the shell is confined and has no egress list, so it has no network at all. With any egress list it counts as able to reach the host, because AMC does not read that list. Some tools have no argument that could carry that kind of action (`fs.read` cannot run a command or reach a host). Every other tool counts as able to do it: `process.spawn` for a host (it starts a program outside any sandbox), `terminal_send`, `acp_delegate`, `job_start`, `git.push` for a host, `web_search`, and any tool from an MCP server or an extension. A tool the policy does not list is refused by the tool guard; when the policy sets `denyByDefault: false`, nothing is REFUSED.

What REFUSED does not cover, in this version:

- Only the exact text. A deny pattern for `git push --force` makes `git push --force` REFUSED while the same command with other arguments or another spelling (`git push origin main --force`, `git push -f`) may still pass.
- The same program started by another program: a shell, an interpreter on the binaries allowlist (a script run by an allowed `node`), or a script.
- Another name or address for the same machine, and a subdomain: `example.com` is REFUSED under an allowlist of `api.example.com` while `api.example.com` is allowed, and the machine's IP address may be.
- A run in Code Mode (`amc agent-loop run --tool-mode code`, or a signed preset in `.amc/agents.yaml` with `toolMode: code` chosen with `--preset`). Its program can use Node's own file, process and socket functions, so it can start programs and open connections without a tool call. Interactive chat refuses Code Mode.
- A run that opts in to an unconfined shell, in any of its three forms: the `--unsafe-unconfined-shell` flag (macOS without Seatbelt), the SDK session option `unconfinedShell`, or Studio started with `AMC_UNSAFE_UNCONFINED_SHELL=1`.
- Instruction files in subfolders, and files the instruction loader leaves out (over its size cap, unreadable). The section names a file it left out, with the reason, and does not read it.
- Hooks (a note says when a trusted hook may also apply; test it with `amc native-extension hooks test --cases`), approval mode and per-run flags, the shell's egress list, and the machine-level policy.

Shown sentence text drops HTML comment marks and the pipes at the start and end of a table row; the pipes between cells and the other cells stay in the text. A command, a host, a deny pattern or an allowlist entry shown in backticks and longer than 120 characters shows its first 120, then "(cut: 120 of N characters)"; other shown text that is cut ends with " ... (cut)". In the JSON, a sentence's text longer than 240 characters ends with " ... (cut)", and `target` holds the whole command or host with secrets replaced, or, when it is longer than 4,096 characters, its first 4,096 and `cutAt: 4096`.

The summary counts commands and hosts, for example: "AMC checked 5 commands and hosts read from 4 of 8 listed sentences: 2 are refused by every listed tool that takes them (1 only by a blanket control), 3 are not. 4 sentences were not checked (1 with no command or host read, 1 whose first rule word is not never, do not, don't, must not or mustn't, 1 with one of the condition words, 1 with a path). 1 other sentences with a rule word are not listed." It then names the rule words. The printed section ends with one line on what is not part of the report, Code Mode included; that line is in the text only, not in the JSON. With `--json` and `--out` the result gains one key, `ruleTargets` (schema `amc.rule-targets/v1`, the listed sentences under `sentences`). It is not a finding, is not scored and is not inside `receiptHash`. `amc harness show` prints the same counts on one line, labelled "rule targets".

## Proposing deny patterns for commands read from instruction files

`amc rules propose [dir]` (add `--json` for JSON) reads the same sentences and the same signed tools policy as the section above. For commands the native `bash` entry runs today, it prints one `bash` entry with deny patterns to review, paste and sign. It writes, signs and applies nothing.

It does not understand the sentences either. Before the first sentence with a command it prints: "AMC read these commands from code spans. It did not understand the sentences around them. Before you use the entry, check for each pattern that its sentence forbids the command." Then each sentence is printed with its place, its id and its text, then each command read from it, with its pattern beside it when one is added, then one line that starts "Today:" with the words the check of the section above gives for the commands and hosts that are NOT REFUSED (what can still run or reach them, and each allowing tool's detail). ``Now-or-never run `npm publish`.`` gets a pattern for `npm publish` like any other sentence, and only the person can see that the sentence asks for the command.

It looks at a sentence the section above checked, without one of the set-aside words, and with at least one command or host that is NOT REFUSED. Every other listed sentence is counted on one line: all its commands and hosts are refused already, it holds one of the set-aside words, it was not checked (by reason), or it is past the 12 printed in one run. A sentence is either printed or counted, never both.

For each such command that the native `bash` entry runs today, it proposes one deny pattern: `^`, the command's words with every special character escaped and joined by `\s+`, then `(\s|$)`. For ``Never run `terraform destroy`.`` that is `^terraform\s+destroy(\s|$)`. It matches a command line that starts with those words. A pattern on `bash` does not change what another listed tool can run. No pattern is proposed for a command that looks like it holds a secret, holds a character outside printable ASCII, or is longer than 256 characters. A command that gets a pattern is printed whole; another is cut at 120 characters with the mark.

No pattern is added for a sentence when `bash` already refuses each command that is NOT REFUSED (another tool can still run it), when `bash` is not listed, when `bash` is a tool from an MCP server, when `bash` has a binaries allowlist (the "Today:" line then says that AMC does not count it), when no pattern can be made, and for every host. The lines under the sentence give the reason.

A host never gets an entry. A host is refused by an allowlist, and changing one changes every other host it admits. The command prints each tool that can still reach the host, in the check's own words, and, for `http.fetch` or `web_fetch`, the allowlist entry that admits the host (found by asking the guard's own host check about each entry alone, with and without a trailing dot).

AMC never proposes removing a tool, changing `denyByDefault`, changing an allowlist, an entry for `git.push`, `git.commit` or `process.spawn`, or `ruleExamples`.

The entry is the whole first `bash` entry as AMC reads it, so a field the schema fills in (such as `allow: {}`) appears in it, with the existing deny patterns first and the new ones after them. When the entry has neither a `why` nor a `source`, the proposal sets `why` to the sentence ids with their file and line (a file name only when it is plain letters, digits, `.`, `_`, `/` or `-`; the ids alone when the note would pass 500 characters) and `source` to `amc rules propose`. When the entry has either, both are kept in `entry.yaml` and the output says so. When the entry holds a control or bidirectional character, the text output shows it as an escape and says to copy the entry from `amc rules propose --json` (the field `entry.yaml`). Sentence text never goes into the file.

At most 12 sentences get a proposal in one run, in file order. The output says how many more there are; sign the entry and run the command again for them.

Then replace the first `bash` entry under `tools.allowedTools` in `.amc/tools.yaml` with the printed one, run `amc tools sign`, and run `amc shield scan-config`, which checks the signed file and prints REFUSED or NOT REFUSED for each command. The output prints the digest of the signed file the proposal was built from; if that file changed since, run `amc rules propose` again. When this machine does not trust the folder, the output says so, as the section above does, and still proposes. A file the loader left out is named with the same "Not read" line as in the section above (`omitted` in the JSON). When `.amc/tools.yaml` is missing, unsigned or does not verify, the command prints the reason and the hint to sign it, and nothing else. The exit code is 0 when the sentences were checked and 1 otherwise.

Limits, in this version:

- AMC uses the first `bash` entry: the entry is built from it and is meant to replace it.
- The shell's reach is read on this machine, so the lines for a host can differ on another machine.
- The `why` note names sentence ids. After the instruction file is edited, an id may no longer match a sentence, and the note is then untrue of the file.

## Calls that matched a command or host read from an instruction file

A native run (`amc agent-loop run`, and a delegated child, which builds its own set of tools) writes one audit row, `RULE_TARGET_MATCHED`, when one of its calls matches a command or a host that `amc rules propose` picks and the tools policy does not refuse. AMC did not understand the sentences, so a row does not mean a rule was broken, and no row does not mean one was followed. For a command, a row means that a deny pattern made from that command, the way `amc rules propose` makes one, matched the call. The pattern also matches the command with more arguments, in another letter case, after `&&`, and inside `bash -c`, and the row says whether the call completed, failed or was refused, and whether it ran as EXECUTE or SIMULATE; a refused or simulated call had no effect.

The commands and hosts are the ones `amc rules propose` picks: read from a sentence the section above checked, without one of the set-aside words, and NOT REFUSED. A command or host of the same sentence that is REFUSED is not compared. Two kinds of call are compared, and nothing else:

- A native `bash` call with a string `command`, against every such command whose sentence's patterns can all be made. AMC builds one `bash` entry holding exactly those patterns and asks the same command check the tool guard runs whether it refuses the call's arguments. The check reads the call's command arguments joined (`command`, `argv`, `args`, `binary`), so a call with the command `terraform` and the argv `destroy` matches `terraform destroy`. Each pattern it refuses by names its sentences; that pattern is then taken out and the check runs again, up to 8 sentence ids in one row. A command that `bash` already refuses and another tool can run is compared too, although `amc rules propose` proposes no pattern for it.
- A native `web_fetch` call, against every such host. The host of each URL in its arguments, read the way the section above reads a host (lower case, without trailing dots), must equal the host read exactly. A subdomain, a parent domain, another name for the machine, a port and a path are not compared.

Not compared: every other tool (`process.spawn`, `http.fetch`, `git.push`, `terminal_send`, `acp_delegate`, a tool from an MCP server), a host reached through the shell or through a redirect, and what a Code Mode program does with Node's own functions. Paths, and sentences that hold one of the condition words or one of the set-aside words, are not compared, and a run of Claude Code, Codex or Gemini under hooks writes no such row.

The commands and hosts are read once, when the run's set of tools is built, so a run that edits `AGENTS.md` first is still compared with what it started under. A sentence added during the run is not seen. When this machine does not trust the folder, or `.amc/tools.yaml` does not verify, nothing is read and no row is written. When reading the instruction files throws, the set of tools says so once on stderr at its first `bash` or `web_fetch` call and writes no row. A file the loader leaves out (oversize, unreadable) is not read, the run says nothing about it, and `amc shield scan-config` names it.

A row holds sentence ids (`sentenceIds`), the kind of target (`targetKind`: command or host), the tool, the outcome, the mode, the denial stage and the guard's label (`other` when the label is not a plain name), the call's session, agent, call and token ids, and two counters. It never holds sentence text, a file name, the command, the URL, the host or the reason a call was refused.

At most 50 rows are written for one set of tools; the 50th says so and later calls are not compared. Up to 32 command sentences and 32 host sentences are compared, while one run of `amc rules propose` prints 12; later ones are not compared. A row that cannot be written does not stop the run and does not refuse later calls. The first such failure in a run prints one line on stderr, and the next row that is written carries the number of rows that could not be written before it.

`amc session show <id>` prints one line per sentence and matching call, with the sentence's file, line and text read from the instruction files now (or that the sentence is no longer there), and with `--json` it adds the key `ruleTargetMatches`. A line reads: "A command AMC read from AGENTS.md:12 ("...") matched the call bash call_7 (refused by runtime-firewall, SIMULATE): a deny pattern made from that command, the way amc rules propose makes one, matched the call." For a host it ends "the call's URL has that host." The text summary at the end of `amc agent-loop run` prints the number of matching calls in the session and the sentence ids. Whenever a row is shown, one more line says that only native `bash` and `web_fetch` calls are compared, and only with commands and hosts the tools policy does not refuse, and that a row does not mean a rule was broken and no row does not mean one was followed.
