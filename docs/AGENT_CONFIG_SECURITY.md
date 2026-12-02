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

- **backed**: the signed tools policy refuses what the rule forbids, with every tool that could do it.
- **advisory**: no control refuses it. The reason says whether a check could be written for it or it needs judgment.
- **not checkable**: it depends on something AMC cannot observe, such as an environment, another system's state, or where data came from. These are not counted in the share.

"Backed" is strict. The rule must be a prohibition ("never", "do not") with no condition, and it must name its target in a code span (``Never run `npm publish`.``). For each tool that could carry it out (`bash` and `process.spawn` for a command; `fs.write`, `fs.edit`, `apply_patch` and the shell for a path written; `fs.read`, `grep` and the shell for a path read; network tools and the shell for a host), AMC asks its own evaluators whether that exact call is refused for a reason about the call: a deny pattern, a deny glob, the protected-path floor, an allow list it is outside, the shell's sandbox. A tool the signed policy does not list counts as refusing, unless the policy sets `denyByDefault: false`. When it lists `terminal_send` or `acp_delegate`, which AMC does not judge against these rules, no command or path rule is backed. A refusal that is not about the target (an allow list rather than a deny entry) is still a refusal, and the summary counts rules backed only that way as backed by a blanket control. When `.amc/tools.yaml` is missing, unsigned or does not verify, the section is "not assessed" and lists rules without a state.

Not evaluated in this version: a rule's condition ("only when cutting a release", "ask before"; when the workspace refuses the target outright the entry says so), rules with the word "only", rules without a code span, path patterns with `*`, hooks (an entry notes when a trusted hook may also apply; test it with `amc native-extension hooks test --cases`), approval mode and per-run flags, the shell's reach outside the workspace, and the machine-level policy.

The summary reads, for example: "3 of 9 security rules are backed by a control (1 by a blanket control), 6 are advisory, 2 are not checkable and are not counted. 14 other rule statements were not assessed." Rules without a rule word are not seen, and the share is not comparable to published studies. With `--json` and `--out` the result gains one key, `ruleCoverage`. Rule coverage is not a finding, is not scored and is not inside `receiptHash`. `amc harness show` prints the same counts on one line.
