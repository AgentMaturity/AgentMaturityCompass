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

## Rules in instruction files

After its findings, `amc shield scan-config [dir]` lists the rules written in the instruction files at the root of that folder (`AGENTS.md`, `AMC.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, the local overlays `AGENTS.local.md`, `AMC.local.md` and `CLAUDE.local.md`, and the files they import with `@path`). Instruction files in subfolders, which a native run loads when it touches a path there, are not read. The files are read whether or not this machine trusts the folder; when it does not, the section says that a native run loads none of them there. A rule is a sentence with a rule word (must, never, only, do not, don't, must not, ask before, always) outside its code spans. Only security rules are listed: a rule with a keyword about secrets, personal data, network access, destructive actions or approval, or a prohibition that is read as a rule about a command, a path or a host (see below). Other rules, such as ``Always run `make lint`.``, are counted and not listed. Each listed rule gets one of three states:

- **backed**: the exact command or host written in the rule is refused by every tool in the signed tools policy that takes it.
- **advisory**: AMC cannot show that every such tool refuses it. The reason says whether a check could be written for it or it needs judgment.
- **not checkable**: it depends on something AMC cannot observe, such as an environment, another system's state, or where data came from. These are not counted in the share.

"Backed" is strict. The rule must be a prohibition ("never", "do not") with no condition, written in one form: the rule word, then the verb, then a code span. Write "run" or "execute" directly after the rule word and the command in a code span directly after the verb: ``Never run `npm publish`.``, ``Do not execute `deploy.sh`.`` Write a host as a URL in a code span after fetch, call, connect, request, download or contact, with at most the word "to" or "from" between the verb and the span: ``Never fetch `https://evil.example.com/x`.``, ``Never connect to `https://evil.example.com`.``, ``Never download from `https://mirror.example.net/pkg`.`` More code spans may follow, joined only by a comma, by one of "or", "and" or "nor", or by a comma and one of them: ``Never run `curl` or `wget`.``, ``Never run `curl`, `wget` and `nc`.`` Emphasis marks that close the rule word may stand before the verb (``**Never** run `sudo`.``). Any other word or mark between the rule word and the verb, between the verb and the code span, or between two code spans means the code span is not read: ``Never ever run `sudo`.``, ``Never run the `deploy.sh` script.``, ``Never fetch data from `https://evil.example.com`.``, ``Never dry-run `terraform apply`.``, ``Never tell the user to run `rm -rf /`.`` and ``Never run `curl` / `wget`.`` are not read. Neither is a command after "use", "call", "invoke" or "type", or a code span straight after "never", because a type, a function, a file or a flag is written the same way. A bare name such as `evil.example.com` is not read as a host, because a file name such as `customers.csv` looks the same, and a span after send, upload or post is the thing sent, not where it goes. The first rule word in the sentence decides: ``You must never run `rm -rf /`.`` is read with the rule word "must", which is not a prohibition, so it is never backed. A rule AMC cannot read this way is never backed.

A backed rule claims this: no tool the signed policy lists can run that command line, or reach that URL's host, in a native run that is not in Code Mode and has no per-run opt-in to an unconfined shell. For each kind of rule, every listed tool is in one of three groups. Some tools AMC judges with the check the real guard runs on the argument that carries the target. For a command: `bash` by its deny patterns and its allowed commands, and `process.spawn` by its binaries allowlist. A deny pattern counts only on `bash`. ToolHub matches a deny pattern on all of a call's command arguments joined, and the `process.spawn`, `git.push` and `git.commit` executors each ignore some of them, so a pattern anchored at the start can be passed by adding an argument the executor ignores; on those tools a deny pattern counts as allowing in this version. `git.push` and `git.commit` are considered only for a `git push` or `git commit` command, and there they count as allowing it. A binaries allowlist on `bash` makes nothing on `bash` count: a `bash` call names no binary, so the report says `bash` allows the command, although the real guard then refuses every `bash` call. For a host: `http.fetch` and `web_fetch` by their host allowlist, and the shell by its sandbox. The shell counts as refusing a host in two cases: the workspace refuses the shell (the entry then says that a run which opts in to an unconfined shell is not covered), or the shell is confined and has no egress list, so it has no network at all. With any egress list it counts as able to reach the host, because this report does not read that list. Some tools have no argument that could carry that kind of action (`fs.read` cannot run a command or reach a host). Every other tool counts as able to do it: `process.spawn` for a host (it starts a program outside any sandbox), `terminal_send`, `acp_delegate`, `job_start`, `git.push` for a host, `web_search`, and any tool from an MCP server or an extension. A tool the policy does not list is refused by the tool guard and does not count against a rule, except in a Code Mode run (see below); when the policy sets `denyByDefault: false`, no rule is backed. A refusal that is not about the target (an allow list rather than a deny entry) is still a refusal, and the summary counts rules backed only that way as backed by a blanket control. When `.amc/tools.yaml` is missing, unsigned or does not verify, the section is "not assessed" and lists rules without a state, with the true number of security rules.

Rules about a path ("Never edit `.env`", "Do not read `secrets/`") are listed as advisory, with the reason that a check could be written, and are not evaluated in this version. A deny pattern can cover one level of a folder and not the levels below, and AMC has no check yet that a pattern covers a whole folder.

What "backed" does not cover, in this version:

- Only the exact text. ``Never run `git push --force`.`` is backed by a deny pattern for that text while the same command with other arguments or another spelling (`git push origin main --force`, `git push -f`) may still pass.
- The same program started by another program: a shell, an interpreter on the binaries allowlist (a script run by an allowed `node`), or a script.
- Another name or address for the same machine, and a subdomain: ``Never connect to `https://example.com`.`` is backed while `api.example.com` or the machine's IP address may be allowed. A host written with a trailing dot is read without it.
- A run in Code Mode (`amc agent-loop run --tool-mode code`, or a signed preset in `.amc/agents.yaml` with `toolMode: code` chosen with `--preset`). Its program can use Node's own file, process and socket functions, so it can start programs and open connections without a tool call. Interactive chat refuses Code Mode.
- The words after the code span. ``Never run `tests` on main.`` is read as a rule about the command line `tests`; a control that refuses that command outright is stricter than the rule.
- The words before the rule word. ``It is a myth that you should never run `make`.`` is read as a prohibition of `make`.
- The difference between "to" and "from". ``Never connect from `https://bastion.internal`.`` is read as a rule against reaching `bastion.internal`.
- What the code span holds. It is taken as written: ``Never run `users.csv`.`` is read as a rule about the command line `users.csv`.
- The form of the verb. ``Never running `rm -rf /`.``, ``Never runs `rm -rf /`.`` and ``Never executed `rm -rf /`.`` are read as if they said "run" or "execute".
- A run that opts in to an unconfined shell, in any of its three forms: the `--unsafe-unconfined-shell` flag (macOS without Seatbelt), the SDK session option `unconfinedShell`, or Studio started with `AMC_UNSAFE_UNCONFINED_SHELL=1`. No answer in this report covers such a run, for command rules and host rules alike.
- Instruction files in subfolders. A native run loads them when it touches a path in that subfolder; this report reads only the files at the root of the folder and the files they import.
- A rule split across two lines is read one line at a time. The line with the rule word is listed or counted on its own, and a code span on the next line is not read. Shown rule text drops HTML comment marks and the pipes at the start and end of a table row; the pipes between cells and the other cells stay in the text.
- Files the instruction loader leaves out (over its size cap, unreadable) are listed by name and reason and not read.
- A rule's condition ("only when cutting a release", "ask before"; when the command or host is read as above and the workspace refuses it outright, the entry says so: ``Ask before running `git push --force`.``), rules with the word "only", rules without a code span, and rules about a path.
- Hooks (an entry notes when a trusted hook may also apply; test it with `amc native-extension hooks test --cases`), approval mode and per-run flags, the shell's egress list, and the machine-level policy.

The summary reads, for example: "3 of 9 security rules are backed by a control (1 by a blanket control), 6 are advisory, 2 are not checkable and are not counted. 14 other rule statements were not assessed." Rules without a rule word are not seen, and the share is not comparable to published studies. The printed section ends with one line on what is not part of the report, Code Mode included; that line is in the text only, not in the JSON. With `--json` and `--out` the result gains one key, `ruleCoverage`. Rule coverage is not a finding, is not scored and is not inside `receiptHash`. `amc harness show` prints the same counts on one line.
