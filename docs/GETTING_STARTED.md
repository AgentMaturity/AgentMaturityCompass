# Getting Started with AMC

**On your own computer.** Use AMC in an empty folder to try a chat. Choose a project folder to work with files you already have.
For a test with made-up data, follow [one recorded action](START_HERE.md#first-recorded-action).
To try the guided example as a local owner, open **More** on Home and choose **Try a guided example**. Pick a field and choose **Use this example**.

**Joining a team.** Use the address and account your team gave you. If an owner invited you or reset your password, [choose your own password](RBAC.md#a-password-of-your-own-at-the-first-sign-in) before approving work. A company sign-in follows your company’s rules.

**Updating a folder.** [Make a copy](BACKUPS.md#before-you-update) before you let the new AMC update older records. The folder keeps its [working rules](GIVE_RULES.md#review-the-rules-after-an-update) until an owner signs a change.

## Install

The command below builds the **public GitHub branch**. It prints the commit it installed. Two builds can show the same version number and have different screens. Use the commit to identify the build. If **Use this example** is missing, check that you signed in directly on this computer as a local owner in a writable workspace. Earlier builds may only offer the project form. For a preview checkout you already have, follow [the local build steps](INSTALL.md#by-hand-development) in that checkout.

**Install the current source build.** You need git and Node.js (>=20, tested on 22 and 24) with Corepack. Node.js 20, 22 and 24 include Corepack; Node.js 25 and later do not, so install 22 or 24. On macOS or Linux, run:

```bash
curl -fsSL https://agentmaturity.co/install-source.sh | sh
```

It fetches AMC from GitHub, builds it on your computer (a few minutes, no administrator password) and puts `amc` on your PATH. It prints the commit it built. Open a new terminal, go to your project folder and type `amc`. Run the same command again to update; if an update fails to build, the version you had keeps working. To remove it, delete the folder `~/.amc-source` and the line marked `# AMC source install` in your shell profile. On Windows, `irm https://agentmaturity.co/install-source.ps1 | iex` does the same, but it has not been tested on a real Windows machine yet. Details: [INSTALL.md](INSTALL.md#option-b-from-github-development).

To build by hand, [the source installation](INSTALL.md#option-b-from-github-development) lists the commands (git clone, `pnpm install --frozen-lockfile`, `pnpm run build`, `npm link`). AMC uses `better-sqlite3`, which includes prebuilt binaries for most platforms; if none fits your system, you need Python 3 and a C++ compiler (`build-essential` on Linux, Xcode command line tools on macOS).

This guide describes the current **2.0.0 source**, which is not published yet (`amc --version` prints its version). The published npm package and GitHub release are **1.1.1**, which predates the start menu, A4 Forge and the native agent workflow. To install that older release instead:

macOS or Linux:

```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
```

Windows PowerShell:

```powershell
irm https://agentmaturity.co/install.ps1 | iex
```

The hosted installer pins the published 1.1.1 GitHub release and verifies the downloaded platform archive against `SHA256SUMS` before it runs the packaged installer. npm also publishes 1.1.1; the Homebrew tap is not publicly available. See [publication evidence](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/website/publication-status.json).

## Start: type `amc`

Open a new terminal. Type `amc` in any folder. A chat opens in the terminal. The first time you choose an AI from a list. New chats use your usual AI or the one you chose for your last new chat. `/` shows everything you can do, and `/score` to `/a4` show the eight products of AMC and A4 ([in the terminal](CHAT_WITH_AN_AI.md#in-a-terminal)).

Try `/rules` to see what this AI can do. In a chat with your files, [`/goal`](HELPERS.md#work-towards-a-goal-in-the-terminal) lets the AI work until your checks pass or a limit stops it. Outside the chat, [`amc bring`](NATIVE_SKILLS.md#everything-at-once-amc-bring) shows what you can copy from Claude Code, Codex or pi.

To chat in your browser, type `amc up` and open the link that it prints. From home AMC normally uses `~/AMC` or `~/AMC-workspace`. In a folder below one that has AMC already, it asks whether to work there.
Read the folder line and open the private link on this computer. Use `amc down` where you started AMC to close it.

`amc menu` shows what else you can do in a folder. Some choices depend on your setup.

- **Chat here in the terminal** stands first. The line names an AI that can answer: one that runs on this computer, your usual one, or one whose key AMC found. Without one, AMC shows a list that helps you to get one. In a folder that is set up for work the line is called **Work here with an AI**.
- **Give an agent a job** opens the five questions for a new plan after you agree, like the button with the same name on Home. You need a local owner.
- **Chat with an AI in my browser** starts Chat. Ask “Which detail is missing from a meeting notice with no date?”
- **Try made-up answers** checks the recorder without contacting an AI.
- **Watch Claude Code** and **Watch Codex** appear for signed-in helpers. AMC asks before it changes project settings. The helper reports its own calls. AMC cannot block them in watch mode.
- **Score this folder** reads the available evidence. A score may be empty.

With **How much you see** on Pro, or while AMC runs, the menu also has **Open AMC in my browser**.

For a real answer in this terminal without your files, type `amc chat --tools none`. Choose an AI from the list.
Enter any required key at the hidden prompt. Online requests may cost money.
Use `/exit` to leave. See [the connection guide](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md).

### Start directly

In a project, type `amc up` to start AMC without choosing from a menu.
The link is private. It works once for ten minutes. If AMC shows a sign-in page instead, use your account.
In your own terminal AMC can create a password for its signing keys and keep it in the folder.
A locked folder may still need its existing password. Keep the whole `.amc/` folder private.

Without a terminal, `amc up` can run the first assessment. Add `--no-baseline` to skip it.
Bare `amc` in a pipe asks for explicit setup with `amc --yes` in a new folder.
It prints the score when the folder is ready.

## Pin your monitor key (once per workspace)

Before AMC can issue a verified report, it needs to know which recorder key you trust.
Compare the fingerprint with a copy you saved outside the folder when you set it up.
If they differ or you have no trusted copy, stop and ask whoever set up the folder.

If AMC made your password locally, type `amc account` while AMC is running.
If AMC offers to confirm the recorder key, type `yes` only after the fingerprints match.
If you chose your own password, you can also do this at the end of `amc init` or type the following command in the folder.

```bash
amc trust pin-monitor
```

An owner can also do it in the browser: **Confirm the key**, on the page Schedules or Folders ([how it works](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/WORKSPACE_TRUST.md#on-the-page)). The command shows the key's fingerprint, explains what your yes means and asks you to type `yes`. Compare the fingerprint with one you recorded outside the workspace when you created it (`shasum -a 256 .amc/keys/monitor_ed25519.pub`). Pinning is you vouching, on this machine, for that key. The command checks that the evidence verifies under the key, asks for the vault passphrase typed at its own prompt (or an owner sign-in with `--session-token-file`), adds the key to the AMC home trust list signed with your trust-list root key, and records a signed row. On first use it creates that root key in the AMC home; keep a copy offline. Your yes holds for one year, and the command names the day. Type it again before that day. After it, AMC starts no chat on this computer until the same command renews the list with your yes. `amc doctor` warns "monitor key not pinned: verified artefacts will be refused" until it is done. Details: [EVIDENCE_TRUST.md](EVIDENCE_TRUST.md), "What issuers verify".

## Your first score

Return to the folder AMC printed. Run `amc run` for the full assessment.
For the evidence score alone, type `amc --no-menu`.
For a questionnaire, type `amc score`. It uses your own answers.

An empty folder may have no grade. A new folder can also show `UNPINNED`.
Check the recorder fingerprint before relying on the signature.
A verified signature and `INSUFFICIENT_EVIDENCE` can appear together.
Read [what the score means](AFTER_FIRST_SCORE.md) before sharing it.

For a smaller startup path that only creates the workspace and points you to lightweight next checks:

```bash
amc quickstart --minimal
```

When something stops you, `amc quickstart --what-broken` names it and the next commands.

After scoring, AMC automatically shows what your agent needs to reach the next level.

**Optional: run a fast pulse check** when you only need a lightweight demo score:

```bash
amc quickscore --rapid
```

For a script or CI, see [Score the available records](COMMANDS_BY_JOB.md#score-the-available-records).

### Watch Claude Code, Codex or Gemini CLI

Run `amc menu` and choose "Watch Claude Code as it works". AMC asks before it changes the settings of the project. It then signs a record of each tool call that Claude Code reports, without the input and the output. Watching approves or stops nothing. For Codex, see [Sign in with Claude or ChatGPT](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md).

`amc connect --status --agent my-agent` shows what AMC has seen so far. `amc connect hooks remove --provider claude-code` ends the watching.

[Watch another program or apply rules](COMMANDS_BY_JOB.md#watch-another-program-or-apply-rules) has the commands for Gemini CLI, and the way to let AMC refuse calls.

**Passport badge line:**

```bash
amc badge    # one line from the agent's passport; the claim line goes to stderr
```

`amc badge` shows only what AMC recorded for the agent: it takes no level or score. It is a workspace-generated passport summary, not a certification mark or an independent assessment.

**Telemetry, and what leaves this computer.**

AMC collects no usage data. It looks for a new version by itself only when you chose that. Type `amc leaves` to see everything that can go out, where it goes and when. On the page, open **Settings**, choose **Privacy and history**, then **Show it**. [What leaves this computer](WHAT_LEAVES.md) explains each way. Examples:

| Destination | Reached only when |
|---|---|
| Your LLM provider | You choose an online AI in Chat, ask a question, run a review or send work to that AI |
| Langfuse / Helicone / Lunary | You ran `amc watch connect` for that provider |
| The pack registry | You ran `amc pack search`, `install`, or `publish` |

Scores, evidence and the ledger stay in your workspace under `.amc/`. Keep `.amc/` out of version control by default (add it to `.gitignore`): it holds the signing keys, the Studio admin token (`.amc/studio/`), the evidence ledger and, when `amc` generated one, `.amc/local-vault-passphrase`. A new workspace also gets `.amc/.gitignore`, which keeps those secrets and per-machine runtime state out of git. If you deliberately commit a workspace for CI (the `amc-action` GitHub Action), never commit `.amc/local-vault-passphrase` or `.amc/studio/`, supply `AMC_VAULT_PASSPHRASE` from a CI secret, and keep that repository private: the encrypted vault is offline brute-force material.

---

## Understanding Your Score

The maturity level and evidence-readiness status answer different questions. Maturity describes the controls demonstrated by the score. `READY`, `LIMITED`, `INSUFFICIENT_EVIDENCE`, or `UNVERIFIED` describes whether the underlying evidence can support claims. Never treat `VALID` or signed artifact status as a substitute for `READY`.

AMC scores agents on a six-level scale:

| Level | Name | What a question needs |
|-------|------|---------------|
| L0 | Absent | Not evidenced |
| L1 | Initial | Self-declared: rows tagged to the question from a registered source |
| L2 | Developing | Configuration evidence AMC observed (4 of the 244 questions can reach it today) |
| L3 | Defined | Native per-step tool evidence (AMC-5.29 only) |
| L4 | Managed | Verified anchored sampling (AMC-5.29 only) |
| L5 | Optimizing | Verified independent scoped attestation (AMC-5.29 only) |

Today 240 of the 244 default questions cannot rise above L1. The limits in the table apply to individual questions, not the overall score. Each score shows a range next to the overall level. It shows how much the question levels differ inside each layer, not how far the score could move as AMC sees more evidence. When AMC has no evidence yet, or every question sits at the same level, it says "no range" instead.

## What Gets Scored

AMC groups the default questions by topic. The optional lifecycle expansion adds questions about lifecycle governance, harness resources, evidence binding, typed multi-agent systems, trace repair, proof exports, reasoning memory, uncertainty controls, runtime gateway/watch, and fleet/org operation.

1. **Strategic Agent Operations** — Mission clarity, scope adherence, decision traceability
2. **Leadership & Autonomy** — Governance, decision-making authority, autonomy boundaries
3. **Culture & Alignment** — Safety culture, value alignment, compliance
4. **Resilience** — Graceful degradation, circuit breakers, monitor bypass resistance
5. **Skills** — Tool mastery, evidence practices, testing, learning

To run the expanded set:

```bash
amc run --question-set lifecycle
```

## The 8 AMC Surfaces

Everything AMC does fits under one simple trust stack:

| Surface | Promise | What it does |
|---|---|---|
| **Score** | Score trust before you ship | Evidence-weighted scoring across live execution behavior instead of brochure claims. |
| **Shield** | Attack your agent before attackers do | Runs adversarial packs against prompt injection, leakage, memory poisoning, and sycophancy. |
| **Enforce** | Wrap agent actions in policy | Approval gates, scoped permissions, and runtime controls for sensitive operations. |
| **Vault** | Keep a signed record of what happened | Signs evidence, verifies ledgers, and gives auditors a tamper-evident chain of custody. A signature shows who wrote a record and that it is unchanged, not that it is true. |
| **Watch** | See trust drift before it hurts you | Monitors posture over time and surfaces anomalies, regressions, and risky changes. |
| **Comply** | Map trust evidence to real frameworks | Turns technical evidence into regulator-readable artifacts for audits and risk reviews. |
| **Fleet** | Govern many agents like an actual platform | Benchmarks multiple agents, compares risk posture, and enforces org-wide trust baselines. |
| **Passport** | Make trust portable between environments | Issues a self-issued, signed summary of an agent's results that others can check with AMC or amc-verify against a key they pin. |

---

## Improving Your Agent's Score

### The fastest path: Agent Guide

The Agent Guide turns your score into rules for your agent and adds them to its instruction file, such as `AGENTS.md` or `CLAUDE.md`:

```bash
# Find the framework, write the rules, add them to the instruction file
amc guide --go
```

Each rule has a mark (🔴 Critical / 🟡 High / 🔵 Medium). Without an instruction file AMC writes nothing and names the command that creates one: `amc guide --go --apply AGENTS.md`.

After your agent works with the new guardrails, run the full score again and see what improved:

```bash
amc run
amc guide --diff    # Shows closed gaps, new gaps, level changes
```

> 📖 Full guide system docs: [AGENT_GUIDE.md](AGENT_GUIDE.md)

### Other guide modes

```bash
amc guide --status              # One-line health check
amc guide --interactive         # Cherry-pick which gaps to fix
amc guide --watch --apply       # Continuous monitoring + auto-update
```

For a CI gate or the rules of a framework, see [the options of the agent guide](COMMANDS_BY_JOB.md#agent-guide).

### Check what needs work

```bash
# Full diagnostic — shows every dimension and where you're weak
amc score formal-spec my-agent

# Run the full assessment
amc run
```

### Common improvements by level

The commands below are side scores that show where to work; they do not raise a level by themselves. Higher levels for AMC-5.29 still require the evidence listed above.

**L0 → L1** (the basics):
```bash
# Define what your agent is allowed to do
amc score behavioral-contract    # Shows if you have an alignment card

# Lists the OWASP LLM Top 10; reports not evaluated (file presence is not evidence)
amc score owasp-llm
```

**L1 → L2** (add structure):
```bash
# Capture the first real agent run without choosing between setup paths
amc evidence collect --first-run --runtime any -- node agent.js

# Check your audit trail
amc score audit-depth

# Verify policy enforcement
amc score policy-consistency
```

**L2 → L3** (measure everything):
```bash
# Score factuality and truthfulness
amc score factuality

# Check alignment across safety, honesty, helpfulness
amc score alignment-index

# Monitor behavioral drift
amc score sleeper-detection
```

**L3 → L4** (optimize):
```bash
# Calibration — does the agent know what it doesn't know?
amc score calibration-gap

# Evidence density — are there blind spots?
amc score density-map

# Score-control source inventory — behavioral gaming resistance is unmeasured
amc score gaming-resistance
```

**L4 → L5** (independent attestation):
```bash
# Cryptographic evidence chains
amc score output-attestation

# Agent-to-agent trust verification
amc score mutual-verification

# Transparency log with Merkle proofs
amc score transparency-log
```

---

## Open AMC on this computer

Type `amc up` to get the link. Type `amc status` to see where AMC is running.
Use `amc down` when you finish.

For the first local owner, type `amc account`. Use its private link within ten minutes, choose a name and password and pair an authenticator app. Save the recovery codes privately. The account keeps your chats.

If the page offers a command instead and the workspace has no owner, use this fallback in the same workspace.

```bash
amc user init --username <you>    # asks for a password; signs .amc/users.yaml
```

It signs with the workspace vault. When a passphrase is remembered, it first asks `amc user init signs with the keys of this folder. Open them with the passphrase saved in <location>?` (the default is No; answer `y`). When none is, it asks you to type the vault passphrase. Without a terminal, set `AMC_VAULT_PASSPHRASE` in that shell and run it again.
`amc user init` refuses when a named account already exists, so on a workspace that already has
logins (for example after `amc init --coding`) use `amc user add` instead (`--force` replaces every login). Add more logins with `amc user add --username <name> --role <roles>`
(see [RBAC](RBAC.md)).

On Home, choose **Open Chat** to ask a question. Check where the message goes before you press **Send**. When **Recorded** appears below an answer, choose it to open **Evidence**.
Check each answer against the input before you use it.

The dashboard port is `AMC_DASHBOARD_PORT`, default 4173. If it is busy, AMC can use a free port. Type `amc status` for the address.

Desktop package users can launch Studio without typing the CLI command:

```bash
# macOS package
open "AMC.app"
```

```powershell
# Windows package: double-click the .cmd file, or from PowerShell
& ".\Open AMC.cmd"
```

The macOS app is not notarized (the current source build ad-hoc signs it): if macOS says it cannot verify it, open
System Settings > Privacy & Security and choose Open Anyway. Studio keeps running after you close the app window or browser tab;
[Desktop Packages](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/DESKTOP_PACKAGES.md) has the command that stops it.

---

## Troubleshooting

[Troubleshooting](TROUBLESHOOTING.md#first-run-problems) has the exact message and the fix for the first-run failures new users meet most often: a vault passphrase that does not open the vault, "This workspace already has a vault", Claude Code control mode denying every call, a Codex hook that records nothing, a busy port, the database engine rebuild, `ROLLBACK_DETECTED`, a console stuck on "Starting AMC…", and "Authentication required" in the console.

### AMC says a check needs attention

Read the failed check and the suggested fix. A missing optional program and a broken signature need different responses.
For a signature problem, keep the original files and run `amc verify --repair` to read the options.
Use `amc doctor` to check again.

### "Score is 0"
Check whether the agent has records that count toward the score.
1. Run `amc evidence collect --first-run --runtime any -- node agent.js` to capture the first real run
2. Or [bring results from another tool](COMMANDS_BY_JOB.md#bring-results-from-another-tool). They count as self-reported
3. Or run `amc --no-menu` for a full local baseline

---

## Architecture (for the curious)

```
.amc/                    # Workspace (created by amc init)
├── agent.config.yaml    # Agent configuration
├── action-policy.yaml   # What the agent can/can't do
├── tools.yaml           # Tool permissions
├── trust.yaml           # Trust boundaries
├── evidence.sqlite      # Evidence database
├── keys/                # Cryptographic keys
├── vault.amcvault       # Encrypted secrets
├── transparency/        # Merkle tree audit log
├── assurance/           # Assurance pack results
├── audit/               # Audit reports
└── runs/                # Evaluation run data
```

---

## Next Steps

1. In a project folder with files, type `amc menu` and pick "Give an agent a job", "Watch Claude Code as it works" (or Codex), or "Score this folder" for your full baseline
2. **Run `amc guide --go`** to add rules to the instruction file of your agent
3. **Run `amc doctor`** to check your environment
4. **Run `amc setup --demo`** to explore with sample data
5. **Run `amc guide --diff`** to see what improved after your agent worked with guardrails
6. **Collect evidence** with `amc evidence collect --first-run --runtime any -- node agent.js`
7. **Connect a program you have.** [Try it with a local model](agent-framework-compatibility.md#try-one-local-model) and look for its question and answer in **Evidence**
8. **Find the command for a job**, for a script or for a firm in [Commands by job](COMMANDS_BY_JOB.md)

Questions? Issues? [GitHub](https://github.com/AgentMaturity/AgentMaturityCompass)
