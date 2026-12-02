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

- **Deterministic and hashed** — every scan carries a `receiptHash`, a SHA-256 over its canonical content, so the same input gives the same hash. The hash is not signed: it shows that a saved result was not changed by accident, not who produced it.
- **On the same L0–L5 model** as the rest of AMC — the config posture sits alongside Score, Shield, Enforce, Watch, and Comply instead of being a separate silo.
- **Composable with evidence** — pair it with `amc bundle export` / `amc bundle verify` so a third party can check the result without trusting you, and with `amc shield mcp-ledger` for a signed, ongoing MCP inventory.

Scan configs statically here; test behavior at runtime with `amc assurance run` and enforce it with the Enforce surface.

## Rules in instruction files

After its findings, `amc shield scan-config [dir]` lists the rules written in the instruction files a native run loads for that folder (`AGENTS.md`, `CLAUDE.md`, `AMC.md`, their local overlays and the files they import with `@path`). The files are read whether or not this machine trusts the folder; when it does not, the section says that a native run loads none of them there. A rule is a sentence with a rule word (must, never, only, do not, don't, must not, ask before, always) outside its code spans. Only security rules are listed: those about secrets, personal data, network access, destructive actions or approval, and those that name a command, path or host in a code span. Each gets one of three states:

- **backed**: the exact command, path or host written in the rule is refused by every tool in the signed tools policy that takes it.
- **advisory**: AMC cannot show that every such tool refuses it. The reason says whether a check could be written for it or it needs judgment.
- **not checkable**: it depends on something AMC cannot observe, such as an environment, another system's state, or where data came from. These are not counted in the share.

"Backed" is strict. The rule must be a prohibition ("never", "do not") with no condition, and it must name its target in a code span (``Never run `npm publish`.``). For each kind of rule, every tool the signed policy lists is in one of three groups. Some tools AMC judges with the check the real guard or tool body runs on the argument that carries the target: `bash` and `process.spawn` for a command (and `git.push` or `git.commit` for a `git push` or `git commit` command, by their own deny list); `fs.write`, `fs.edit`, `apply_patch` and the shell's sandbox for a path written; `fs.read`, `fs.edit`, `apply_patch`, `grep` and the shell's sandbox for a path read; `http.fetch`, `web_fetch` and the shell's sandbox for a host. Some tools have no argument that could carry that kind of action (`glob` and `ls` return names, not file content). Every other tool counts as able to do it: `process.spawn` for paths and hosts (it starts a program outside any sandbox), `terminal_send`, `acp_delegate`, `job_start`, `git.push` for a host, `web_search`, and any tool from an MCP server or an extension. A tool the policy does not list counts as refusing; when the policy sets `denyByDefault: false`, no rule is backed. A refusal that is not about the target (an allow list rather than a deny entry) is still a refusal, and the summary counts rules backed only that way as backed by a blanket control. When `.amc/tools.yaml` is missing, unsigned or does not verify, the section is "not assessed" and lists rules without a state, with the true number of security rules.

`grep` searches a folder and prints matching lines, so its own path globs never count: it refuses a read rule only for a path inside a folder its walk never enters (`.git`, `.amc`, `node_modules`, `dist`, `coverage`, `.next`). A path is judged where the file tools resolve it: links on the existing part are followed, a folder on disk is read as a folder with or without a trailing slash, and the same workspace named through a link gives the same answer.

What "backed" does not cover, in this version:

- Only the exact text. ``Never `git push --force`.`` is backed by a deny pattern for that text while `git push origin main --force` or `git push -f` may still pass; ``Never send anything to `example.com`.`` is backed while `api.example.com` may be allowed.
- A program started by an allowed command, for example a script run by an allowed `node`.
- `process.spawn`, delegates (`acp_delegate`, `delegate`) and interactive terminals, which are never counted as refusing.
- A path that does not exist yet is judged as written; a link created there later is not seen.
- A file with more than one name (a hard link) is never counted as refused.
- A rule split across two lines is not seen. Shown rule text drops HTML comment marks and table pipes.
- Files the instruction loader leaves out (over its size cap, unreadable) are listed by name and reason and not read.
- A rule's condition ("only when cutting a release", "ask before"; when the workspace refuses the target outright the entry says so), rules with the word "only", rules without a code span, and path patterns with `*`.
- Hooks (an entry notes when a trusted hook may also apply; test it with `amc native-extension hooks test --cases`), approval mode and per-run flags, the shell's reach outside the workspace, and the machine-level policy.

The summary reads, for example: "3 of 9 security rules are backed by a control (1 by a blanket control), 6 are advisory, 2 are not checkable and are not counted. 14 other rule statements were not assessed." Rules without a rule word are not seen, and the share is not comparable to published studies. With `--json` and `--out` the result gains one key, `ruleCoverage`. Rule coverage is not a finding, is not scored and is not inside `receiptHash`. `amc harness show` prints the same counts on one line.
