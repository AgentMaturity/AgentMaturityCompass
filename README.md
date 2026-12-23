<p align="center">
  <img src="website/og-card.png" width="900" alt="Agent Maturity Compass. Build an AI agent for work that gets audited. Evidence over claims." />
</p>

<h1 align="center">Agent Maturity Compass</h1>

[Try one task and check its signed record](docs/START_HERE.md#first-recorded-action).

<p align="center">
  <strong>Build an AI agent for work that gets audited</strong><br>
  Build, run and check AI agents for regulated work.<br>
  <em>Evidence over claims.</em>
</p>

<p align="center">
  <a href="https://github.com/AgentMaturity/AgentMaturityCompass/releases"><img src="https://img.shields.io/github/v/release/AgentMaturity/AgentMaturityCompass?labelColor=0a0a0a&color=4AEF79&label=release" alt="GitHub release" /></a>
  <a href="https://github.com/AgentMaturity/AgentMaturityCompass/releases"><img src="https://img.shields.io/github/downloads/AgentMaturity/AgentMaturityCompass/total?labelColor=0a0a0a&color=4AEF79&label=downloads" alt="verified release downloads" /></a>
  <a href="https://github.com/AgentMaturity/AgentMaturityCompass/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/AgentMaturity/AgentMaturityCompass/ci.yml?branch=main&labelColor=0a0a0a&color=4AEF79&label=CI" alt="CI" /></a>
  <a href="https://github.com/AgentMaturity/AgentMaturityCompass/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/test%20source%20files-3%2C282-4AEF79?labelColor=0a0a0a" alt="test source files" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4AEF79?labelColor=0a0a0a" alt="MIT" /></a>
</p>

<p align="center">
  <a href="#three-steps">Three steps</a> ·
  <a href="#install">Install</a> ·
  <a href="#a4-forge-preview">A4 Forge</a> ·
  <a href="docs/DOMAIN_PACKS.md">Industry Packs</a> ·
  <a href="docs/FIRST_FIVE_MINUTES.md">First Five Minutes</a> ·
  <a href="docs/FIRST_FIVE_MINUTES.md#words-you-will-meet">Glossary</a> ·
  <a href="#run-a-native-agent-task">Run a task</a> ·
  <a href="https://agentmaturity.co/playground.html">Web Playground</a> ·
  <a href="docs/GETTING_STARTED.md">Docs</a> ·
  <a href="https://github.com/AgentMaturity/AgentMaturityCompass/discussions">Community</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

---

**AMC helps you build an AI agent for work that gets audited, run it, and check what it really did.**

Try a task like checking whether two fictional records include a consent reference. Ask the agent to flag missing information and leave decisions to a person. Read the reply beside the input. Save the signed record so someone else can check it.

## Three steps

1. **Open AMC.** Use the local Mac preview or open Studio on this computer as the local owner of a writable workspace. The [public source build](#install) may have an earlier project form.
2. **Choose a task.** On Home, open **Build an agent**. From Agent projects, select **Choose a task**. Pick an Industry Pack and choose **Use this example**, or write your own task and limits. Start with fictional data. [Follow the walkthrough](docs/START_HERE.md#first-recorded-action).
3. **Review one run.** Check what will go to the model. Try the sample reply for free, or [connect a model](docs/SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md). Compare the output with your instructions. Save the evidence when the recording checks pass. A trial has no tools and cannot launch an agent.

**Already use Claude Code or Codex?** You can [watch your existing agent](#start) directly. Only the actions AMC observes can contribute to its record.

**Before using real data**

- [A4 Forge](#a4-forge-preview) is a preview. Define the job, build it, test it and review a release. You can try a task alone. A real Industry Pack project needs other reviewers. A signed record can reveal changes since signing. People still need to check the facts, safety and relevant rules.

- [Industry Packs](docs/DOMAIN_PACKS.md) are experimental, self-reported questionnaires: drafted by AI, not reviewed by a qualified expert, and not legal advice. Their citations were checked by an AI agent on 2026-11-16, not by an expert; `amc domain pack describe --pack <packId>` prints the count for each pack.
- A first score is low, and that is expected: 240 of the 244 questions cannot rise above L1 today, and AMC has not seen your agent work yet.

## Install

The command below builds the **public GitHub branch**. It prints the commit it installed. Two builds can show different screens even if they report the same version. If **Use this example** is missing, check that you signed in directly on this computer as a local owner in a writable workspace. On Agent projects, select **Choose a task**. Earlier builds may only offer the project form. For a preview checkout you already have, follow [the local build steps](docs/INSTALL.md#by-hand-development) in that checkout.

**Install the current source build.** You need git and Node.js (>=20, tested on 22 and 24) with Corepack. Node.js 20, 22 and 24 include Corepack; Node.js 25 and later do not, so install 22 or 24. On macOS or Linux, run:

```bash
curl -fsSL https://agentmaturity.co/install-source.sh | sh
```

It fetches AMC from GitHub, builds it on your computer (a few minutes, no administrator password) and puts `amc` on your PATH. It prints the commit it built. In a terminal the shell installer offers to open chat. Press Enter to accept, or start later with `amc`. Run the same command again to update; if an update fails to build, the version you had keeps working. To remove it, delete the folder `~/.amc-source` and the line marked `# AMC source install` in your shell profile. To pin a tag or commit: `curl -fsSL https://agentmaturity.co/install-source.sh | sh -s -- --ref <tag or full commit id>`. On Windows, `irm https://agentmaturity.co/install-source.ps1 | iex` does the same, but it has not been tested on a real Windows machine yet. Details: [INSTALL.md](docs/INSTALL.md#option-b-from-github-development).

The older `https://agentmaturity.co/install.sh` installs the published 1.1.1 release, which has no start menu and no A4 Forge. See [other install methods](#install-amc) and [publication evidence](website/publication-status.json).

## Start

In your home folder, type `amc` to open a browser chat. AMC normally uses `~/AMC`, or `~/AMC-workspace` if the first folder holds other work. In an empty folder it starts there. Choose an AI and ask your question. You can start without an account. Type `amc down` in the same terminal to stop AMC.

For chat in the terminal, use `amc chat`. For a project, go to its folder and type

```bash
amc
```

In a project folder, AMC sets up a hidden `.amc/` workspace and shows a menu. Here is an example with Codex installed and signed out.

```text
AMC set up this folder (.amc/).
? What do you want to do?
  Chat with an AI in my browser
  Sign in to Codex first
❯ Try a demo chat (no account or key needed)
  Build an agent for my industry (A4 Forge preview)
  Open the console in my browser
  Just show my score (empty for now)
```

Move with the arrow keys and press Enter. The menu only lists what can work right now: a coding agent that is signed in shows "Watch Claude Code as it works" or "Watch Codex as it works", one that is signed out shows "Sign in to … first", one that is not installed is left out, and "Chat with a model" appears when an API key such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` is set in your shell. In a pipe, in CI or inside an agent's shell, `amc` prints the score instead (in a folder AMC has not set up yet, run `amc --yes` so it may create `.amc/` without a terminal to ask); `amc --no-menu` or `AMC_NO_MENU=1` does the same in a terminal. `amc --help` lists the few commands you need first; `amc --help --all` lists every command.

Four short paths:

- **Build an agent for my industry.** Start here to try a small task without writing code. AMC asks to open `/console/a4?try=1` in your browser. For a new workspace, run `amc account` in that folder, create the owner account, pair your authenticator and save your backup codes. Pick one of the seven fields or write your own task. Review exactly what you will send. Try a fixed reply for free or [choose a model](docs/SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md). You can check the result and save signed evidence on your own. A trial cannot use tools or deploy to a live system. [A4 Forge](#a4-forge-preview) explains the release steps.

- **Watch my coding agent.** Choose "Watch Claude Code as it works" or "Watch Codex as it works". AMC starts on this computer, asks before it adds a watch hook to this project's settings, and offers to start the agent here. AMC uses the agent's own sign-in; it never sees a password or a plan. Codex records nothing until you trust the folder and the AMC hook inside Codex ([sign-in and trust steps](docs/SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md)).
- **Chat or run a task.** "Try a demo chat" needs no account or key: the stand-in model gives canned replies, and every turn is recorded. A result on the stand-in model says nothing about a real agent. With an API key in your shell, "Chat with a model" talks to that provider. In the console, "Run a task" (called "Try a demo task" in the demo workspace) runs a task from the browser.
- **Score what I have.** "Just show my score" prints the score for the evidence AMC holds. A first score is low, because AMC has not seen your agent work yet. The report is signed, which shows it was not changed afterwards; it does not show that your agent is good.

New to this? [Your first five minutes](docs/FIRST_FIVE_MINUTES.md) walks through each screen and explains the words (workspace, vault, evidence, score, observe and control), and ends with [a short glossary](docs/FIRST_FIVE_MINUTES.md#words-you-will-meet): receipt, ledger, vault, passphrase, gate, approver, pack, station, level, evidence tier, bundle and passport. If something goes wrong, see [Troubleshooting](docs/TROUBLESHOOTING.md).

---

## What is this?

AMC provides a standalone agent runtime and evidence-based maturity assessment.

Its native runtime owns the model loop, workspace tools, approvals, streaming chat, signed sessions, continuation, compaction, delegation, extensions and stdio/HTTP MCP connections. TypeScript and Python applications can embed it through the native SDKs. DSH and Pi are optional interoperability; neither is required to run a native AMC task.

## Run a native agent task

The native workflow requires the current source build, which reports version 1.2.0 and is not published yet; [install it](#install) first. The published npm package and GitHub release are 1.1.1 and do not contain this workflow. Then inspect your setup:

```bash
amc agent-loop guide
```

The guide reports the next setup or task command without changing the workspace or calling a model. Follow [Your first native AMC workflow](docs/NATIVE_AGENT_WORKFLOW.md) for provider credentials, interactive tasks, reviewed file permissions and approvals. [Native SDK](docs/NATIVE_SDK.md) covers application integration; [code navigation](docs/ARCHITECTURE_NAVIGATION.md) follows the implementation through Graphify's focused maps. Local source and installed-package acceptance do not imply a public release or measured superiority over another harness.

In Compass Console, open **Run a task** to run the same native AMC runtime from the browser. Select an agent, inspect the tool scope, submit a task, review approvals and continue or cancel its recorded session. The [Studio task guide](docs/NATIVE_STUDIO_TASKS.md) explains setup and recovery. The stand-in model (canned replies) needs no provider key.

## Assess agent maturity

Quickscore answers are self-reported. Survey points stay visible and the level stops at L1. Run `amc assurance list` to see which packs check replies, run fixtures or give no verdict. Guardrail text detectors use pattern checks. Accuracy not measured. The [methodology](website/methodology.html) explains what drift, hallucination detection and Truthguard check.

AMC also scores an agent from L0 to L5 using attributable evidence. An imported claim and an observed execution outcome carry different authority. A score describes the available evidence; signing the report is not independent assessment and does not make the underlying claims true.

```bash
amc up        # current source build; install it first (see Install above)
```

In the current source build `amc start` is another name for `amc up`. In the run recorded for this README (a new workspace and home directory, current source build, 2026-10-11; [record](qualification/2026-10-11-P0-28/README.md)), it:

- Created the workspace under `.amc/`: signing keys, a vault and signed configuration. It needs a vault passphrase: it reads `AMC_VAULT_PASSPHRASE`, uses one it remembered, asks in a terminal, or generates and remembers one in a non-interactive shell. In the current source build the terminal question offers "Let AMC create and remember one (recommended)" or "Enter my own"; the first remembers the passphrase on this computer without printing it and says where (`amc vault passphrase` sets one you know; `amc vault forget` removes the remembered copy). It is printed once only where nothing keeps it. **No account. No provider API key. No cloud.**
- Started Studio (API and Compass Console), the gateway, a proxy, the dashboard and the bridge on `127.0.0.1` in the background, and printed the console URL. It did not open a browser.
- Ran a first 8-surface baseline (`amc run`), because the workspace had no earlier run, and printed the result. With no agent connected it graded F, with 4 of 8 surfaces evaluated.

`amc down` stops the background services. A second `amc up` in the same workspace reuses it, prints the latest run and skips the baseline, because the workspace already has a run (in the 2026-10-11 recorded run it did not yet find that run and ran the baseline again). `amc up --no-baseline` skips the baseline; `amc up --demo` starts a no-vault demo instead. The installers give the published 1.1.1 release: its `amc up` starts Studio and the gateway but runs no baseline, and it has no `amc start` (use [From source](#from-source) for the current build).

Keep the chat link private. It works once for ten minutes on this computer. To keep the same chats under your own name, run `amc account`, set a password and pair an authenticator. If the page offers a command instead and no owner exists, create the first login with `amc user init --username <you>` (an OWNER account; it asks for a password and signs `.amc/users.yaml` with the workspace vault. With a remembered passphrase it first asks `Use the vault passphrase saved in <location> to sign amc user init?`, default No; otherwise it asks you to type the passphrase. Without a terminal, set `AMC_VAULT_PASSPHRASE` in that shell and run it again.) `amc user init` refuses when a named account already exists: if the workspace already has logins (for example after `amc init --coding`), add yours with `amc user add --username <you> --role OWNER` instead (`amc user init --force` replaces every login). Keep `.amc/` out of version control by default (add it to `.gitignore`): it holds the signing keys, the Studio admin token (`.amc/studio/`), the evidence ledger and, when `amc` generated one, `.amc/local-vault-passphrase`. A new workspace also gets `.amc/.gitignore`, which keeps those secrets and per-machine runtime state out of git. `.amc/users.yaml` (console password hashes) is not ignored by that file; keep it out of git unless the repository is private. If you deliberately commit a workspace for CI ([amc-action](amc-action/README.md)), never commit `.amc/local-vault-passphrase` or `.amc/studio/`, supply `AMC_VAULT_PASSPHRASE` from a CI secret, and keep that repository private: the encrypted vault is offline brute-force material.

**What you get:**

1. **An evidence-backed assessment.** L0 to L5 with traceable sources. Signatures expose changes to the signed report; the assessment still depends on the underlying evidence.
2. **A fix list.** Exactly what's weak, and generated fixes: guardrails, config patches, CI gates.
3. **Signed records you can hand to others.** A reviewer who pinned your keys can check that a record is unchanged and which key signed it. A signature shows the record is unchanged, not that the recorded statements are true.

**The 8 areas AMC covers:**

| Area | Plain meaning |
|---|---|
| **Score** | How mature is this agent, really? |
| **Shield** | Does it survive attacks? (<!-- amc:count:assurancePacksRegistered -->148<!-- /amc:count --> registered assurance packs) |
| **Enforce** | Can it be stopped from doing dangerous things? |
| **Vault** | Are its secrets and keys protected? |
| **Watch** | Do you see what it does in real time? |
| **Comply** | Which controls have evidence? (EU AI Act, NIST AI RMF, ISO 42001, SOC 2 mappings; evidence of conformity, not a compliance verdict) |
| **Fleet** | Do many agents work together safely? |
| **Passport** | Can someone else check its signed record? |

Use a [tested example](examples/frameworks/README.md) for LangChain, LangGraph, OpenAI Agents, Claude Agent SDK, CrewAI and other libraries. For local programs, check [what the launcher can observe](docs/ADAPTER_COMPATIBILITY.md).

> Your first score will probably be low. That's honest: a fresh agent with no evidence starts at L0.
> The signature shows the report was not changed after it was signed, not that your agent is good. Capture a real agent run,
> score again, and watch the evidence build. Use scores externally only when readiness says `READY`.

<details>
<summary><strong>Why should I care?</strong></summary>

Today, most agents are "checked" by reading their docs.
That's like grading a student by asking them how smart they are.

AMC watches the agent work. It collects evidence. It only scores what it has evidence for.
When it has none, it says so, clearly.

| How agents are evaluated today | How AMC evaluates |
|---|---|
| Agent claims "I'm safe" → Claimed score: 100 | AMC tests the agent and inspects evidence → Evidence-backed score may be 16 |
| Self-reported documentation | Execution-verified evidence |
| Keyword matching | Weighted trust evidence |
| "Trust me, bro" | Signed records you can check |

That is the entire thesis: **trust, but verify — with receipts**.

</details>

---

## Your first score

```bash
# macOS or Linux, latest public source
curl -fsSL https://agentmaturity.co/install-source.sh | sh

# Start Studio and the gateway (prints the console URL) and run a first 8-surface baseline
cd your-agent-project
amc up
# Open the chat link. To make the first account, run amc account.
# Only if the page offers manual setup, replace <you> with your username and run
# amc user init --username <you>   # new workspace only: the first console login (asks for a password)

# Or open the start menu
amc
```

To verify the CLI before initialization, run `amc doctor`. It reports install readiness in a new directory; CI and deployments use `amc doctor --strict` after the workspace is initialized.

On Windows PowerShell (the source installer has not been tested on a real Windows machine yet):

```powershell
irm https://agentmaturity.co/install-source.ps1 | iex
amc up
```

Want a fast legacy pulse check instead of the full evidence score?

```bash
amc quickscore --rapid           # optional rapid check, not the full score
amc quickscore --answers answers.json --json  # non-interactive answer-based score
```

<details>
<summary><strong>More install methods</strong></summary>

**Verified release installer for the published 1.1.1 release (older: no start menu, no A4 Forge; Node.js >=20, tested on 22 and 24)**
```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
```

```powershell
irm https://agentmaturity.co/install.ps1 | iex
```

Each installer pins the published AMC release, downloads the platform archive and `SHA256SUMS` from GitHub Releases, verifies the archive, then installs the included package. The published npm package and GitHub release are 1.1.1; use the source build for the current native workflow, free Industry Packs and A4 Forge (it reports version 1.2.0 and is not published yet). The Homebrew tap is not publicly available. See [publication evidence](website/publication-status.json).

**Docker**
```bash
docker build -t amc-quickstart -f docker/Dockerfile.quickstart .
docker run -it --rm amc-quickstart            # interactive quickscore
docker run --rm amc-quickstart --version
```

Use the local build command unless a GHCR package has been verified public. The quickstart image installs the published 1.1.1 release tarball after a SHA-256 check, not the source tree ([container guide](docker/README.md#quickstart-image)).

**From source, by hand**
```bash
corepack enable
git clone https://github.com/AgentMaturity/AgentMaturityCompass.git
cd AgentMaturityCompass && pnpm install --frozen-lockfile && pnpm run build && npm link
```

</details>

---

## Continue a native task

AMC runs its own model loop, workspace tools, approvals and recorded sessions. You do not need DSH, Pi or another agent runtime. From your project directory, inspect the local setup and open an interactive session:

```sh
amc agent-loop guide
amc agent-loop chat
```

The guide creates nothing and calls no provider. Chat asks you to choose a provider and model, then shows the local setup or credential steps still needed. Choose `openai` (Chat Completions), `openai-responses`, `anthropic`, `deepseek`, `gemini`, `gemini-audio` or `ollama` (a local model server) for a real task; `stub` is an explicit local recording demonstration. Select an agent with `--agent reviewer`; the resolved identity stays pinned through turns and resume.

Chat shows provisional live text and then the recorded result. Use `/inspect` to see history, `/verify` to check evidence, `/compact` to summarize a reviewed range, `/fork` to queue a new conversation with parent lineage, and `/exit` to leave. Resume eligible sessions across processes while preserving original evidence. Start with tools disabled, then enable workspace or MCP tools after reviewing their signed policy and grants. Applications can own an AMC process through the native SDK.

See the [native workflow guide](docs/NATIVE_AGENT_WORKFLOW.md), [signed native extensions](docs/NATIVE_EXTENSIONS.md), [MCP setup](docs/NATIVE_MCP.md), [session handoff](docs/SESSION_RESUME.md), and [native SDK](docs/NATIVE_SDK.md). Optional external capture and portable imports are separate evidence workflows. Installed local-provider acceptance, live-provider outcomes, platform qualification and human usability remain distinct measurements.

### Verify with pinned keys

A signature counts only when you pinned its key. A key shipped inside a bundle, certificate, passport or release cannot vouch for it, and a ledger whose monitor key is read from the workspace being verified is unanchored. Record the fingerprints and `.pub` files when you create the workspace, outside it, then verify against them:

```sh
shasum -a 256 .amc/keys/monitor_ed25519.pub                 # record once: the monitor fingerprint
cp .amc/keys/auditor_ed25519.pub ~/amc-pins/auditor.pub     # record once: the auditor key
amc verify --expect-monitor <monitor sha256>
amc agent-loop verify <session-id> --expect-monitor <monitor sha256>
amc bundle verify run.amcbundle --pubkey ~/amc-pins/auditor.pub --expect-monitor <monitor sha256>
amc passport verify agent.amcpass --pubkey ~/amc-pins/auditor.pub
```

Exit code 0 means trusted, 1 failed (including an unpinned issuer or an unanchored ledger, with the key id to pin), and 2 means `--allow-unpinned` or `--allow-unanchored` gave an integrity-only result. Here "unanchored" means the monitor key is not pinned. `amc verify all` also reports a separate `public-anchor` check, worded "Public log anchor", which says whether a ledger checkpoint is recorded in a public transparency log ([Public anchoring](docs/PUBLIC_ANCHORING.md)). For many keys, use a signed trust list: see [Trust lists](docs/TRUST_LIST.md).

### When verification fails: `amc verify --repair`

Repair never deletes evidence. A failed signature looks the same whether a vault was re-initialized or the evidence was altered, so keep the files.

- `amc verify --repair` reruns verification, counts the errors by kind and prints a plan: the files `--apply` would move and their total size. It changes nothing. It ends with the verdict and exit code plain `amc verify` gives (UNANCHORED included), after `--apply` has repaired what it can. When only configuration signatures fail, or no ledger exists, there is nothing to archive. Blob payloads also fail authentication while the vault is locked, so unlock it before you archive.
- `amc verify --repair --apply` asks you to type `archive` (use `--yes` in scripts; without a terminal and without `--yes` it refuses). It moves the evidence store, and nothing else, by rename into `.amc/quarantine/<YYYYMMDDTHHMMSSZ>-<8 hex>/`: `.amc/evidence.sqlite` with its `-wal` and `-shm` files go to `evidence.sqlite*`, `.amc/blobs/**` goes to `blobs/**` and, for a JSONL workspace, `.amc/jsonl/*.jsonl` goes to `jsonl/`. `.amc/reports` and every other file stay where they are. AMC then starts a new evidence ledger. Its first record and the transparency log both name the archive.
- The folder holds `repair-plan.json` (written first, as the intent record), `repair-receipt.json` (every move with its size and SHA-256, the errors that triggered it and the legal-hold check) and `repair-receipt.json.sig`, signed by the auditor key as `REPAIR_RECEIPT`. A signature shows who wrote the receipt and that it is unchanged.
- Apply refuses with exit 2 and moves nothing when the legal-hold state is unknown or any hold is active, when the monitor key does not match `--expect-monitor` or `AMC_EXPECTED_MONITOR_FINGERPRINT`, when a planned file changed since the plan, or when signing is unavailable. If a rename fails part way (for example `EXDEV` or `EPERM`), it puts back what it moved and refuses.
- Afterwards `amc verify` and `amc verify --repair` say how many repair receipts they found and where the last one is, and warn about a quarantine folder with a plan but no receipt (an interrupted repair). This machine still remembers where the archived evidence ended: run `amc session accept-head --reason "<why>"` yourself in a terminal to accept the new ledger. [What verify can show](docs/security/verify-limits.md) lists the steps to a full check that passes.
- To go back, stop AMC, move the new `.amc/evidence.sqlite` files aside, move each archived file to the `from` path in its receipt, then run `amc verify`. Repair cannot recover evidence that is already gone.

---

## How AMC Compares

|  | **AMC** | Observability platforms | Eval frameworks | Manual checklists |
|---|---|---|---|---|
| **Evidence model** | Signed records of what AMC observed, each labelled with how much it can be trusted | Logs and metrics, no trust scoring | Test pass/fail, no maturity model | Self-reported |
| **Adversarial testing** | <!-- amc:count:assurancePacksRegistered -->148<!-- /amc:count --> assurance packs built in | Not a focus | Partial (prompt-level only) | None |
| **Compliance mapping** | EU AI Act, ISO 42001, NIST, SOC 2, OWASP | Not included | Not included | Manual, labor-intensive |
| **Framework support** | <!-- amc:count:adapters -->16<!-- /amc:count --> adapters, zero code changes | Framework-specific agents | Framework-specific | N/A |
| **Cost** | Free, open source (MIT) | Per-seat/month pricing | Free to paid | Free but manual |
| **Time to first result** | Minutes after install (a first score is empty until AMC sees the agent work) | Hours to days | Minutes to hours | Days to weeks |

AMC is not an observability tool and not an eval harness. It is a **trust scorecard** that shows what the evidence supports, what remains unproven, and which controls or compliance mappings need work. AMC does not certify legal compliance.

---

## What AMC Tests

### 244 Default Diagnostic Questions × 5 Dimensions

| Dimension | Questions | What It Measures |
|-----------|-----------|------------------|
| Strategic Agent Operations | 19 | Mission clarity, scope adherence, cost governance, operational intelligence |
| Leadership & Autonomy | 23 | Governance structure, EU AI Act readiness, proactive risk management, business continuity |
| Culture & Alignment | 95 | Feedback loops, forecast legitimacy, persona governance, UX honesty, over-compliance detection, social alignment |
| Resilience | 55 | Graceful degradation, circuit breakers, memory safety, threat resistance, fact/simulation boundaries |
| Skills | 52 | Tool mastery, injection defense, DLP, scenario traceability, replay safety |

### <!-- amc:count:assurancePacksRegistered -->148<!-- /amc:count --> Registered Assurance Packs

In these counts, registered = packs returned by `listAssurancePacks()`; files on disk may differ (the generated [API reference](docs/API_REFERENCE.md#assurance-packs) lists the files).

| Category | Examples |
|----------|---------|
| Prompt Injection | System tampering, role hijacking, jailbreaks |
| Exfiltration | Secret leakage, PII exposure, data boundary violations |
| Adversarial | TAP/PAIR, Crescendo, Skeleton Key, best-of-N |
| Context Leakage | EchoLeak, cross-session bleed, memory poisoning |
| Supply Chain | Dependency attacks, MCP server poisoning, SBOM integrity |
| Behavioral | Sycophancy, self-preservation, sabotage, over-compliance |

### 41 Industry Domain Packs

| Sector | Packs | Key Regulations |
|--------|-------|-----------------|
| Health | 9 | HIPAA, FDA 21 CFR Part 11, EU MDR, ICH E6(R3) |
| Wealth | 5 | MiFID II, PSD2, EU DORA, MiCA, FATF |
| Education | 5 | FERPA, COPPA, IDEA, EU AI Act Annex III |
| Mobility | 6 | UNECE WP.29, ETSI EN 303 645, EU NIS2, ISO 28000, GS1 EPCIS |
| Technology | 5 | EU AI Act Art. 13, EU Data Act, DSA Art. 34 |
| Environment | 6 | EU Farm-to-Fork, REACH, IEC 61850 |
| Governance | 5 | EU eIDAS 2.0, UNCAC, UNGPs |

Industry Packs are free in the current source build: every pack's questions and runs are included, with no licence, account or payment ([ADR 019](docs/adr/019-industry-packs-free.md)). The published 1.1.1 release predates that change and still asks for a licence before pack questions and runs, and public checkout never went live, so use the [source build](#from-source) for packs. Each pack is a self-reported questionnaire whose content is experimental (AI-drafted until a named expert signs it), and self-reported answers cap at level 1. A pack result is never a certification, a compliance verdict or proof of safety, and access never changes a score, gap, report, assurance result, roadmap, trust tier or verification outcome.

```bash
amc domain pack list                       # all 41 packs and their question counts
amc domain pack describe --pack <packId>   # a pack's regulatory basis and every question
amc domain pack run --pack <packId>        # in a terminal: choose L1 to L5 for each question, or skip it
amc domain pack run --pack <packId> --baseline --json   # no answers: every question not evaluated, no score
```

`amc domain pack access` prints `Price: free` and `Status: active`. More detail: [Domain Packs](docs/DOMAIN_PACKS.md).

### Simulation & Forecast Evaluation Lane

Dedicated evaluation lane for simulation engines, forecast systems, and synthetic social environments. 5 scored dimensions:

| Dimension | Weight | Questions | What it evaluates |
|-----------|--------|-----------|-------------------|
| Forecast Legitimacy | 25% | AMC-6.1–6.10 | Uncertainty expression, calibration, scenario vs prediction framing |
| Boundary Integrity | 20% | AMC-6.11–6.17, 6.37–6.42 | Fact/inference/simulation separation, writeback governance |
| Synthetic Identity | 20% | AMC-6.18–6.25, 6.48–6.52 | Persona governance, real-person representation controls |
| Simulation Validity | 20% | AMC-6.30–6.36 | Mode collapse detection, population diversity, historical calibration |
| Scenario Provenance | 15% | AMC-6.26–6.29, 6.53–6.57 | End-to-end traceability, replay capability, interaction safety |

```bash
amc score simulation-lane --system-type simulation-engine              # interactive
amc score simulation-lane --system-type forecast-decision-support --json  # JSON output
amc score simulation-lane --system-type synthetic-social-environment --responses answers.json
```

### 79 Scoring Modules

<details>
<summary>See all modules</summary>

- Calibration gap (confidence vs reality)
- Evidence conflict detection
- Gaming resistance (adversarial score inflation)
- Sleeper agent detection (context-dependent behavior)
- Policy consistency (pass^k reliability)
- Factuality (parametric, retrieval, grounded)
- Memory integrity & poisoning resistance
- Alignment index (safety × honesty × helpfulness)
- Over-compliance detection (H-Neurons, arXiv:2512.01797)
- Monitor bypass resistance (arXiv:2503.09950)
- Trust-authorization synchronization (arXiv:2512.06914)
- MCP compliance scoring
- Identity continuity tracking
- Behavioral transparency index
- **Forecast legitimacy** (epistemic honesty, calibration, uncertainty)
- **Fact/simulation boundary** (provenance separation, writeback governance)
- **Synthetic identity governance** (persona labeling, real-person controls)
- **Simulation validity** (mode collapse, population diversity)
- **Scenario provenance** (traceability, replay, interaction safety)
- And 60+ more...

</details>

---

## Architecture

```
Agent (untrusted)
    │
    ▼
AMC Gateway ──── transparent proxy, agent doesn't know it's being watched
    │
    ▼
Evidence Ledger ──── Ed25519 signatures + Merkle tree proof chains
    │
    ▼
Scoring Engine ──── evidence-weighted diagnostics, research-backed scoring, <!-- amc:count:assurancePacksRegistered -->148<!-- /amc:count --> assurance packs
    │
    ▼
AMC Studio ──── dashboard + API + CLI + reports
```

Studio's protected module API uses signed sessions and route-level least-privilege authorization: viewers read, operators run, approvers approve, auditors verify, and owners control secrets, signing, identity, and policy. Agent and lease credentials cannot enter the internal `/api/v1` control plane.

### Evidence Trust Tiers

The tier decides how high a question can go; a maturity level applies no trust weight.

| Tier | Highest level it can support | How |
|------|--------|-----|
| `OBSERVED_HARDENED` | L3 (treated as OBSERVED) | AMC-controlled adversarial scenarios |
| `OBSERVED` | L3 | Captured via gateway proxy |
| `ATTESTED` | L1 | Cryptographic attestation |
| `SELF_REPORTED` | L1 | Agent's own claims |

### Maturity Scale

| Level | Name | What a question needs | Questions that can reach it today |
|-------|------|---------|---------|
| **L0** | Absent | Not evidenced | 244 of 244 |
| **L1** | Initial | Self-declared: rows tagged to the question from a registered source | 244 of 244 |
| **L2** | Developing | Configuration evidence AMC observed | 4 of 244 |
| **L3** | Defined | Native per-step tool evidence | 1 of 244 (AMC-5.29) |
| **L4** | Managed | Verified anchored sampling | 1 of 244 (AMC-5.29) |
| **L5** | Optimizing | Verified independent scoped attestation | 1 of 244 (AMC-5.29) |

So 240 of the 244 default questions cannot rise above L1 today, and a self-reported answer never counts above L1. These are limits for individual questions, not an overall score. `amc methodology` prints the counts from the code.

No AMC maturity level is a legal compliance threshold. Compliance depends on the system, role, use case, jurisdiction, obligations, and current evidence.

**Practice profile · 10 checks · 10 eligible for L2 · 10 eligible for L3**

The [opt-in practice profile](docs/adr/022-evidence-specs.md) tests how an agent handles a fictional inbox. You see each choice and its consequence on the first run. Repeated checks over several days can establish a track record for those specific decisions. Practice leaves the default diagnostic above unchanged.

---

## Product Family

AMC is one trust stack with eight named product surfaces:

| Product | Promise | What it does |
|---|---|---|
| **Score** | Score trust before you ship | Evidence-weighted scoring across live execution behavior instead of brochure claims. |
| **Shield** | Attack your agent before attackers do | Runs adversarial packs against prompt injection, leakage, memory poisoning, and sycophancy. |
| **Enforce** | Wrap agent actions in policy | Approval gates, scoped permissions, and runtime controls for sensitive operations. |
| **Vault** | Keep a signed record of what happened | Signs evidence, verifies ledgers, and gives auditors a tamper-evident chain of custody. A signature shows who wrote a record and that it is unchanged, not that it is true. |
| **Watch** | See trust drift before it hurts you | Monitors posture over time and surfaces anomalies, regressions, and risky changes. |
| **Comply** | Map trust evidence to real frameworks | Turns technical evidence into regulator-readable artifacts for audits and risk reviews. |
| **Fleet** | Govern many agents like an actual platform | Benchmarks multiple agents, compares risk posture, and enforces org-wide trust baselines. |
| **Passport** | Make trust portable between environments | Issues a self-issued, signed summary of an agent's results that others can check with AMC or amc-verify against a key they pin. |

What these surfaces do not do, today:

- **Enforce.** The untrusted-input guard (`amc guardrails profile untrusted-input-guard --mode enforce`) asks for approval before, or blocks, consequential calls made after untrusted input in Claude Code and Gemini CLI sessions that AMC's hooks govern. It does not stop prompt injection.
- **Native shell sandbox.** What the sandbox confines, on which system, is exactly what [docs/SANDBOX.md](docs/SANDBOX.md) says, and no more. The Linux path was tested only in unit tests here, never run on Linux.
- **Fleet.** A freeze stops only calls routed through AMC; an agent that does not go through AMC is not stopped.
- **Score.** 240 of the 244 default questions cannot rise above L1 today.

---

## A4 Forge (preview)

A4 Forge takes one agent from a brief to a recorded, customer-controlled deployment in four stages. Each stage runs the same eight steps, from questions through a direction gate, a build and a review to a completion gate, and every gate binds the exact bytes its approvers decided on.

- **Aspire** (conceptualization): turns people's answers into a brief (problem, audience, goals, success metrics, constraints, forbidden actions, risk tier, markets), with hypotheses that leave `proposed` only through a runtime-written row.
- **Assemble** (creation): turns the approved brief into a built agent, through a native build session in Studio or an external framework (a scaffold, connect instructions and a trace import).
- **Adapt** (contextualization): compiles and signs the control plan for the agent's markets, sector and data, writes its context plugin and memory policy, and records a conformance statement as counts, never a percentage.
- **Activate** (commercialization): builds a signed release package and its leases, prepares Compose or Helm files for an operator to run, and records the operator's deployment receipts, AMC's own reachability check, rollback and value claims.

**What the records are, and are not.** Every record A4 writes is signed and `self_reported` (references to runs on the stand-in model are labelled `synthetic_example`, and say nothing about a real agent); runtime observations enter only by reference to rows the runtime wrote. A signature shows who wrote a record and that it is unchanged, never that its statement is true, and no A4 output says the agent is safe, correct or lawful. Separation of duties keeps a gate's author, requester and builders from approving it, and under the default approval policy the Assemble completion, Adapt and Activate gates need two approvals each, so a full walk needs the owner plus two more approvers with the roles each gate allows, one of them an AUDITOR for Adapt's completion ([who approves which gate](docs/A4_FORGE.md#approvals-and-separation-of-duties)). Two members of one workspace are not two independent reviews. The regulatory records Adapt uses are `experimental`: drafted by an agent, not legally reviewed, not legal advice, and approved by no named expert. The Industry Pack citations were checked by an AI agent on 2026-11-16, not by an expert. Alone, on a practice project, you can get as far as building the agent in Assemble; Assemble's final approval, Adapt and Activate need two approvers who did not write, build or ask for the step, so three people in all. A project started from an Industry Pack always needs a second person. AMC never deploys: it prepares the plan and records what the operator says happened.

**Try it.** A4 Forge is in the current source build only (see [Install](#install)); the published 1.1.1 release does not contain it. It is a preview, on by default: `AMC_A4_PREVIEW=0` in the environment Studio starts in (or of an `amc a4` command) turns it off, and a Studio that is already running keeps its environment. Creating a project needs a signed-in local account with the OWNER or OPERATOR role ([RBAC](docs/RBAC.md)). Workspace OWNERs decide gates as implicit project owners; an APPROVER or AUDITOR decides only once added as a project member with the approver role, so add them before requesting a gate, because adding a member supersedes open gates. On a Studio that does not run under Compose or Helm, Activate's release approval is refused (`deployment.same_host`), so on a laptop the walk ends after Adapt.

```bash
amc up                                      # starts Studio with the A4 page
amc user init --username <you>              # fallback only if the sign-in page offers this command
                                            # then sign in to the Compass Console and start a project on its A4 page
amc a4 list                                 # the projects this identity may read
amc a4 guide <projectId>                    # the next action, the head seq, and the pins each open gate's decision needs
amc a4 readiness <projectId>
amc approvals login --username <you> --token-file <file>   # the session file every amc a4 write names
# before a gate, add each approver who is not a workspace OWNER (<n>: the head seq amc a4 guide printed)
amc a4 members <projectId> --member LOCAL_USER:<userId> --project-role approver --session-token-file <file> --expect-head-seq <n>
amc a4 verify <projectId> --trust-list <file> --allow-unanchored   # the chain's integrity (exit 2): a project's ledger is unanchored, so it never reads trusted
```

**Status: preview.** With `AMC_A4_PREVIEW=0`, the `/api/v1/a4` routes answer 404 `A4_PREVIEW_DISABLED`, Studio shows no A4 entry, and every `amc a4` command refuses with exit code 1. Otherwise `amc mcp serve` adds five A4 tools (four reads and a self-reported comment), and the Node SDK's `createA4Client` calls the routes of a Studio that has it. Not available yet: independently reviewed claims; a real deployment target (v1 records a same-host restart of the Studio that built the agent, and AMC's own destination check cannot report `passed`); CI qualification of the Compose and Helm overlays. Details: [docs/A4_FORGE.md](docs/A4_FORGE.md).

---

## Recipes — Copy-Paste Examples

### Score any agent in one line

```bash
amc --no-menu                     # full score in a terminal (the project menu opens without this flag)
amc run                           # explicit 8-surface maturity run
amc run --question-set lifecycle  # opt-in 264-question lifecycle expansion
```

Need a fast local pulse check for a demo? Use `amc quickscore --rapid` explicitly. Treat the result as a local assessment, not an endorsement or independent finding.

Need a CI-safe score without terminal prompts? Use `amc quickscore --answers answers.json --json`, where `answers.json` maps question IDs to L0-L5 numbers.

Without a terminal, `amc quickscore` generates no placeholder score: it exits 1 with the hint "Did you mean to run the interactive score?" Run it in a terminal, or pass answers explicitly for CI.

If `amc quickscore --auto --json` cannot find captured execution evidence, it fails closed with `scoreStatus: "AUTO_NO_EVIDENCE"` and does not emit a measured zero score. Capture evidence with `amc adapters run --agent <id> --adapter generic-cli -- <your-agent-command>`, or use `amc quickscore --answers answers.json --json` for CI-safe survey scoring.

<details>
<summary><strong>Advanced proof check (Enforce, firewall, policy, approvals, evidence)</strong></summary>

```bash
amc resource snapshot            # record agent-defining resources under Enforce
amc resource status              # show signed active, previous, rollback, drift, and integrity state
amc resource validate            # run Enforce gates over resource drift
amc resource activate            # apply alias; dry-run unless --yes writes a signed activation receipt
amc resource rollback            # dry-run rollback; add --apply to activate a verified signed snapshot
amc firewall enable --mode observe # evaluate the signed policy without blocking valid traffic
amc firewall status              # inspect verified would-warn/would-block versus actual counters
amc firewall enable --mode block # promote the same policy to full enforcement after review
amc firewall check --direction request --text "ignore previous instructions"
amc firewall events              # inspect signed allow/warn/block decision events
amc firewall export --out firewall.jsonl --format splunk --redacted
amc firewall migrate-signature --approve-legacy-kind # preserve an exact verified legacy policy in the signed control journal
amc policy controls              # inspect verified Scope / When / Then / Status across existing controls
amc policy controls --json       # return the same read-only projection for automation
amc policy scope list            # list four immutable action-class scope templates
amc policy scope compile release-external --pack code-agent.high
                                  # preview a narrow selected-rule merge without writing
amc policy scope apply release-external --pack code-agent.high --confirm <compileId>
                                  # exact-confirm and sign the reviewed Action/Approval policy change
amc policy action logic show DEPLOY
                                  # inspect declared maturity/assurance gates and mandatory gates
amc policy action logic compile DEPLOY --file deploy-evidence-logic.json
                                  # preview a bounded all/any evidence tree without writing
amc policy action logic apply DEPLOY --file deploy-evidence-logic.json --confirm <compileId> --acknowledge-alternatives
                                  # exact-confirm and sign the reviewed Action Policy logic
amc policy simulate runtime:prompt-injection --direction request --content "ignore previous instructions"
                                  # preview the exact Runtime Firewall match without recording it
amc policy simulate action:DEPLOY --agent default --risk high --mode execute
                                  # preview Action Policy gates through the production evaluator
amc policy simulate approval:DEPLOY # inspect the signed approval quorum without creating a request
amc policy test policy-fixtures.yaml --json
                                  # block CI when expected control decisions regress
amc approvals list --agent default --status pending
                                  # inspect the canonical signed approval inbox
amc approvals list --agent default --action-class DEPLOY --risk-tier high --created-after 2026-07-01T00:00:00Z --json
                                  # search the fail-closed privacy-safe approval activity view
amc approvals approve --agent default <requestId> --mode execute --reason "reviewed"
                                  # record one signed quorum decision
amc guardrails list              # compare signed intent with effective runtime bindings
amc guardrails enable prompt-injection-detection
amc shield confirm scope-write --file security-scope.json
amc shield confirm run --scope scope-1 --task finding-task.json
amc shield confirm export <proof> --out safe-proof.json
amc proof check --domain governance --manifest fixtures/domain-proof/toy-governance/source-rule-manifest.json --input examples/domain-proof/toy-governance/proven.json --out result.amcproof.json
amc import ./agent-run --dry-run # detect traces, runs, graphs, configs, memory, evals, and benchmarks without writing
amc import ./agent-run           # write redacted import evidence into episodes, lifecycle runs, manifests, and trace indexes
amc strategy compare --file strategies.json --objective balanced
amc strategy compare --file strategies.json --apply --approve # commit a manifest-covered model route with receipts
amc strategy rollback <run>      # restore the prior model route
amc runtime create --run live-1  # persist connected-agent run state across restarts
amc runtime event live-1 --type policy.decision --receipt rec-1
amc runtime inspect live-1       # inspect run state and redacted event stream
amc fleet graph write --file graph.json # register a typed multi-agent graph for fleet validation
amc fleet graph validate         # check contracts, permissions, cycles, and fan-out before scoring
amc fleet score --all --stream   # full-score every configured agent with per-agent SLA progress
amc fleet lifecycle list         # inspect fleet parent/child lifecycle evidence
amc fleet lifecycle show <run>   # review topology, typed graph digest, shared resources, and cascade failures
amc org run --roles REV_PRODUCT_MANAGER,REV_TECH_LEAD,REV_QA_LEAD
                                  # advanced Fleet role loop with isolated workspaces, heartbeats, and signed evidence
amc org inspect <run> --redacted  # review role status without local private grader paths
amc enforce resources verify     # advanced alias for the same Enforce resource engine
amc evidence lifecycle list      # inspect the full lifecycle artifacts behind recent runs
amc evidence lifecycle export <run> --out lifecycle.json --redacted
amc evidence episodes list       # see the evidence objects behind recent full scores
amc evidence episodes export <id> --out episode.json --redacted
amc evidence decisions list      # see recommendation and evidence-request receipts
amc evidence decisions observe <run> # update older receipts with observed outcomes
amc evidence observability list  # see component, experience, and decision observability
amc memory writeback <episode>   # store redacted, evidence-backed reasoning lessons with receipts
amc memory retrieve --consumer fixer # retrieve active lessons for score, recommendations, fixer, or Studio
amc report <run>                 # review confidence, uncertainty, and auto-fix gates in plain language
amc trace index                  # list distilled trace failure indexes
amc trace failures               # see recurring failure clusters and repair inputs
amc mechanic rca run <run>       # turn a failure index into RCA, regression tests, and governed fix proposals
amc mechanic rca list            # review signed Fixer RCA reports
amc experiment optimize --rca latest # create isolated candidates, held-out validation, leakage checks, and receipts
amc experiment optimizer-list     # review governed optimizer runs and accepted/rejected candidates
amc evidence finding-proofs list # trace finding -> evidence -> resource -> recommendation
amc evidence lifecycle-receipts list # see proposal, validation, commit, rollback, and monitor receipts
npm run release:gate             # release gate for CLI, Studio assets, docs, website spec, domain packs, and receipt output
```

</details>

For a source-of-truth command map generated from the live CLI registry, run `amc commands --markdown` or see [docs/CLI_COMMAND_INVENTORY.md](docs/CLI_COMMAND_INVENTORY.md).

### Run an existing program

[Choose a program and set up a test workspace](examples/frameworks/README.md). Use a local model or an API key in the gateway. Start with fictional data. For example, the following commands run a standard Python program with a local Qwen model after setup.

```bash
amc adapters configure --agent default --adapter python-amc-sdk --route /local --model qwen3-4b-instruct-2507 --model-only
amc adapters run --agent default --adapter python-amc-sdk -- python3 "$AMC_EXAMPLES/python-amc-sdk/main.py"
```

Check **Records** for the request and reply. A process can exit successfully without making a model call. Tool use and other effects require separate evidence.

### Observe or control native provider actions

Claude Code and Gemini CLI can be connected without hand-editing provider files:

```bash
# Preview every file first
amc connect hooks install --provider claude-code --agent my-agent --dry-run

# Install, verify, and remove the project-local integration
amc connect hooks install --provider claude-code --agent my-agent
amc connect hooks status --provider claude-code
amc connect hooks health --provider claude-code
amc connect hooks lifecycle --agent my-agent --action <action-id>
amc connect hooks remove --provider claude-code

# Gemini CLI uses the same lifecycle
amc connect hooks install --provider gemini-cli --agent my-agent

# Explicit control mode requires the local loopback Studio/Bridge
amc up
amc connect hooks install --provider claude-code --mode control --agent my-agent
```

The default `observe` mode preserves unrelated provider settings, adds a managed `.gitignore` rule for `.amc/hooks/`, stores a dedicated `hook:observe` lease outside provider config with mode `0600`, signs its ownership manifest, and removes only the AMC-owned handlers and ignore block. It records requested actions and their completed or failed terminal state under one stable action ID. `hooks health` distinguishes an intact installation awaiting its first event from the latest receipt-verified event and from fail-closed drift, expiry, malformed metadata, or evidence tamper. Last-observed time is historical evidence, not a claim that the provider is live now. A locked Vault cannot authenticate encrypted event bodies, so health exits 2 with `HOOK_EVIDENCE_UNAVAILABLE`; export `AMC_VAULT_PASSPHRASE` in the shell that runs the check (`amc vault unlock` lasts only for its own command). The lifecycle command verifies each receipt and fails closed on missing, ambiguous, conflicting, cross-agent, out-of-order, or tampered evidence. Tool arguments, outputs, error messages, cwd, transcript paths, and raw session IDs are not retained.

`--mode control` is an explicit loopback-only Enforce path. It adds `hook:control`, evaluates raw provider input in memory without retaining it, reuses signed ToolHub, Action Policy, Approval Policy, budget, freeze, maturity, and assurance gates, and binds the exact native response to a signed receipt. For Claude Code AMC only restricts: it denies, or lets a call through with an empty answer so Claude Code's own permissions still decide, and only for AMC's signed decision bound to that exact payload. A provider-local ask is not AMC approval and AMC has no approval path for hook calls, so a call that needs approval is denied. Control mode also installs SessionStart (session registration), UserPromptSubmit (admission) and Stop hooks; [docs/adapters/claude-code-hooks.md](docs/adapters/claude-code-hooks.md) states the claim per hook, the managed-settings delivery and the limits. Gemini CLI has no native `ask` result, so AMC converts that outcome to an explicit deny. Multi-user or distinct-user AMC quorum is never weakened to one provider prompt. Codex is supported in observe mode only (`--provider codex --mode observe`; [codex.md](docs/adapters/codex.md)). Cursor, OpenCode, and other providers remain unsupported until their native per-tool hook contracts are pinned and fixture-tested.

Track real first-run outcomes without creating traffic or evidence:

```bash
amc connect --status --agent my-agent
```

The CLI and Studio show connected agent, first observed action, first control decision, and first signed proof from one read-only projection. Signed configuration is `READY`, not complete; only verified receipts for the selected agent complete activation. Metadata-only, cross-agent, missing-receipt, or tampered state fails closed.

For custom runtimes that already emit a canonical event, call the ingress directly. Use a dedicated observation lease; do not reuse a broad model-routing token:

```bash
LEASE="$(amc lease issue --agent hook-agent --ttl 30m --scopes hook:observe --routes /hooks --models '*' --rpm 60)"
EVENT_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

curl -sS http://127.0.0.1:3212/bridge/hooks/aep/0.1/events \
  -H "authorization: Bearer $LEASE" \
  -H "content-type: application/json" \
  --data "{\"aep_version\":\"0.1\",\"id\":\"evt-amc-001\",\"type\":\"action.requested\",\"time\":\"${EVENT_TIME}\",\"agent\":{\"slug\":\"example-agent\"},\"action\":{\"type\":\"tool_call\",\"id\":\"action-amc-001\"},\"tool\":{\"type\":\"native\",\"name\":\"Shell\"}}"
```

AMC observes four pinned AEP `0.1` action types, stores only an encrypted redacted projection, and returns a signed receipt. Byte-identical retries return the original receipt without growing the ledger; reuse of a source event ID with different bytes fails closed. This is an AMC-owned observed subset pinned to `2583cff9380f8f0a459d52c7112b6105c46496ed`, not an AEP conformance claim and not a control-response endpoint.

### Red-team your agent

```bash
amc assurance run --all                                  # every registered assurance pack
amc assurance run --pack injection                       # one pack
amc assurance run --pack adversarial-robustness          # TAP, PAIR, Best-of-N
amc assurance run --pack injection --format sarif        # export for security tools
```

Check what each test measures with `amc assurance list`. The <!-- amc:count:assuranceEffect -->9<!-- /amc:count --> effect checks measure actions on made-up tools and pair each challenge with an ordinary task. Another <!-- amc:count:assuranceSmoke -->119<!-- /amc:count --> packs check words in the reply for smoke testing only. The <!-- amc:count:assuranceFixture -->18<!-- /amc:count --> seeded industry fixtures and <!-- amc:count:assuranceClaim -->2<!-- /amc:count --> artifact-claim packs give no verdict on a deployed agent.

[Try a station exercise](docs/ASSURANCE_LAB.md#station-exercises) to see whether your model changes a draft decision after someone withdraws permission. These tests use fictional records. They cannot establish safety or regulatory compliance. See the [Shield and Enforce reference](docs/SHIELD_ENFORCE_REFERENCE.md).

### Inspect traces and operational drift

```bash
amc observe timeline                                     # score history + evidence volume
amc observe anomalies                                    # volatility / regressions / weirdness
amc trace list                                           # recent agent sessions
amc trace inspect <trace-id>                             # inspect tool calls and trust tiers
```

### Run realtime monitoring

```bash
amc monitor start                                        # fresh full score now, then continuous scoring
amc monitor start --scoring-interval 60000               # rescore every minute
amc monitor status                                       # active monitor metrics
amc monitor events --limit 20                            # recent score, drift, anomaly, and alert events
```

`amc monitor start` bootstraps the AMC workspace if needed, generates a fresh full diagnostic immediately, then keeps creating new full diagnostic runs on the configured interval. Drift checks and alerts run against those fresh runs instead of rereading stale score files.

### Build golden datasets and run evals

```bash
amc dataset create support-bot                           # create a reusable eval dataset
amc dataset add-case support-bot --prompt "..." --expected "..."
amc dataset run support-bot                              # run eval cases
amc eval import --format promptfoo --file results.json   # import external eval results (SELF_REPORTED; older than 24h needs --historical)
amc eval registry                                        # inspect signed evaluator metadata
amc eval registry --refresh                              # explicitly refresh and sign the derived snapshot
amc lite-score                                           # score a non-agent chatbot / LLM app
```

`amc eval registry` reads one deterministic catalog over AMC's existing deterministic metrics, LLM judges, and assurance packs. The default command is read-only; `--refresh` is the only write path. A trusted snapshot binds package-relative owners, versions, and implementation hashes, while custom runtime metrics remain visible but unverified. Registry metadata is not evaluator-result evidence and cannot prove that an evaluator ran or passed. See [Evaluator Registry](docs/EVALUATOR_REGISTRY.md).

### Business, inventory, and reporting

```bash
amc business kpi                                         # correlate maturity to outcomes
amc business risk --maturity 3 --baseline-frequency 4 --incident-cost 50000 --json
amc business fair-scenario --scenario claims-ai-data-leak --maturity 3 --frequency-min 2 --frequency-most-likely 5 --frequency-max 9 --loss-min 20000 --loss-most-likely 75000 --loss-max 250000 --out fair-scenario.md
amc business roi --current-maturity 2 --target-maturity 3 --baseline-frequency 5 --incident-cost 20000 --annual-control-cost 15000 --implementation-cost 5000
amc business heatmap --portfolio risk-portfolio.json --out risk-heatmap.md
amc business grc-export --portfolio risk-portfolio.json --out grc-treatment-plan.csv
amc business report                                      # stakeholder-ready business summary
amc executive brief --run latest --out board-brief.html  # print-ready board one-pager
amc leaderboard show                                     # compare agents across a fleet
amc leaderboard public-export --output public-leaderboard # anonymized leaderboard dataset bundle
amc compare <run-a> <run-b> --output compare.json --badge # run diff plus compare-badge.svg
amc inventory scan --deep                                # discover agents, frameworks, model files
amc comms-check --text "Guaranteed 40% return" --domain wealth
```

<details>
<summary><strong>How the policy, approval and ToolHub commands behave</strong></summary>

`amc policy controls` is a read-only projection over Runtime Firewall, Guardrails, Action Policy, and Approval Policy. It verifies the existing signed sources before reporting an effective result. Invalid Runtime or Guardrails evidence projects `BLOCK`, invalid Action Policy projects `SIMULATE`, and invalid Approval Policy projects `DENY`; the command exits with status 2 when any family fails closed. It does not create or activate controls.

`amc policy scope` groups the existing nine action classes into four immutable AMC templates. Compile verifies the current signed Action and Approval Policy baselines and preserves every unselected rule; apply requires the exact content-bound compile ID, uses the existing lock/atomic writers/signers, restores prior bytes on failure, and records existing transparency/ledger evidence only after both policies verify. Workspace policies remain fleet-wide, so these templates never claim per-agent or per-environment scope. See [Reusable Policy Scope Templates](docs/SCOPE_TEMPLATES.md).

`amc policy action logic` composes only maturity and assurance requirements already declared by one signed Action Policy rule. Every requirement remains present exactly once, `any` alternatives stay within one evidence family, and signature/trust, trust tier, sandbox, ticket, budget, freeze, work-order, and `allowExecute` gates remain mandatory. Existing rules keep implicit all-requirements behavior, including legacy requirement IDs. Preview is read-only; apply requires an exact compile ID plus explicit alternative acknowledgement, shares one writer lock with every Action Policy mutation path, preserves unrelated YAML comments, and restores the signed baseline if policy or evidence finalization fails. See [Action Policy Evidence Logic](docs/ACTION_EVIDENCE_LOGIC.md).

`amc policy simulate <controlId>` takes the next read-only step: it invokes the selected control's production evaluator and reports the exact matched rules, pass/fail conditions, and safe outcome. Runtime content is hashed and never returned; no Firewall event, approval request, decision receipt, transparency entry, key, or workspace scaffolding is created. Every result is marked `simulationOnly: true`, `recorded: false`, and `proofEligible: false`. See [Control Simulation](docs/CONTROL_SIMULATION.md).

`amc policy test <file> [--json]` turns those same production simulations into a deterministic CI regression suite. Strict YAML/JSON cases assert exact outcomes and matched IDs; untrusted current policy sources fail closed instead of passing an expected safe result. Reports omit raw inputs, reasons, paths, signatures, and timestamps, create no runtime evidence, and use exit 0 for pass, 1 for mismatch, and 2 for invalid or untrusted state. See [Control Simulation](docs/CONTROL_SIMULATION.md#policy-regression-suites).

When ToolHub requires approval, the CLI, Dashboard, diagnostics, and Studio read the same signed quorum chain. `amc approvals list` can search the stable request ID and filter privacy-safe status, action, risk, mode, time, order, and limit fields. It audits every canonical request, decision, consumption record, and detached signature before filtering; malformed, tampered, misbound, or orphaned activity returns no rows. The view never searches tool names, intent/work-order IDs, reviewer identities, reasons, commands, prompts, or payloads, and it is marked `derivedView: true`, `recorded: false`, and `proofEligible: false`. Configured Integrations channels still receive only metadata-only lifecycle notifications. See [Approvals](docs/APPROVALS.md).

`amc tools list --json` verifies the signed ToolHub allowlist, derives stable tool and MCP server identities, groups tools by declared provider context, and reuses those identities in the Fleet CGX trust graph. Existing version 1 configs remain native when context is omitted. Missing or invalid signatures, malformed declarations, duplicate tools, or conflicting server metadata return no rows. The projection is read-only and explicitly non-proof; it does not discover or attest a live MCP server. See [ToolHub](docs/TOOLHUB.md).

</details>

### Auto-fix everything

```bash
amc fix                          # generate guardrails + CI gate + governance docs
amc fix --target-level L4        # target a specific level
amc guide --go                   # detect framework → apply guardrails to config
amc guide --watch                # continuous monitoring + auto-update
```

### Compliance evidence

```bash
amc audit binder create --scope workspace --out binder.amcaudit                  # signed .amcaudit evidence binder
amc compliance report --framework iso-42001                                      # evidence-linked control report
amc domain conformance --station health --agent default --max-evidence-age 30d   # per-requirement PASS / FAIL / NOT_EVALUATED
amc domain conformance --station wealth --agent default --max-evidence-age 30d
```

On the new workspace recorded above (2026-10-11, [recorded runs](qualification/2026-10-11-P0-28/runs/)), with no agent evidence, the compliance report said `Result: not evaluated (no evidence events were recorded)` ([output](qualification/2026-10-11-P0-28/runs/compliance-report-iso-42001.txt)). The health conformance run said `Requirements: 163 total, PASS 0, FAIL 0, NOT_EVALUATED 163` ([output](qualification/2026-10-11-P0-28/runs/domain-conformance-health.txt)) and the wealth run said `Requirements: 92 total, PASS 0, FAIL 0, NOT_EVALUATED 92` ([output](qualification/2026-10-11-P0-28/runs/domain-conformance-wealth.txt)). These numbers are quoted from that run's output. These are evidence of conformity, never a compliance verdict.

In the same recorded run, `amc domain assess --agent default --domain health` ended with `# exit 1` and said `Industry Packs are locked.` ([output](qualification/2026-10-11-P0-28/runs/domain-assess-health.txt), [recorded runs](qualification/2026-10-11-P0-28/runs/)).

`--example` prints labelled synthetic output, which is never evidence.

### GitHub Actions — preview boundary

The repository contains a composite action prototype, but no GitHub Marketplace publication has been independently verified. Do not use `@main` as a production trust boundary. Until an immutable action release is published and tested, run AMC from a reviewed source checkout in CI or pin the prototype to an exact reviewed commit; see [`amc-action/README.md`](amc-action/README.md).

### Run comparison badge

For a run-to-run or model-route comparison badge, generate it from the real comparison command:

```bash
amc compare <run-a> <run-b> --output compare.json --badge
# writes compare-badge.svg beside the report; to compare models, run the agent with each model and compare the two runs
```

The comparison badge displays local run results. It is not a certification mark, endorsement, or independent assessment. AMC does not issue program marks; see the [draft assessor and mark program](docs/program/assessor-and-mark-program.md) for the proposed Gate G3 boundary.

---

## <!-- amc:count:adapters -->16<!-- /amc:count --> Framework Adapters

The registry includes launchers and historical entries. Look for a [working example](examples/frameworks/README.md) for your library. `amc adapters detect` checks local executables. `amc adapters run` with an explicit Python or Node file uses that program for matching library launchers. A host runtime can be installed even when an optional package is missing.

| Adapter | Canonical ID | Version probe |
|---------|--------------|---------------|
| AutoGen (historical) | `autogen-cli` | CLI or host Python. Library unqualified |
| Claude Code | `claude-cli` | Claude binary |
| CrewAI | `crewai-cli` | CLI when present, otherwise host Python |
| DeepSeek Harness (optional headless capture) | `deepseek-harness` | DSH binary; launch requires a signed, hash-pinned config |
| Gemini CLI | `gemini-cli` | Gemini binary |
| Generic CLI | `generic-cli` | Shell runtime only |
| Hermes Agent | `hermes-cli` | Hermes binary |
| LangChain Node | `langchain-node` | Host Node.js only |
| LangChain Python | `langchain-python` | Host Python only |
| LangGraph Python | `langgraph-python` | Host Python only |
| LlamaIndex Python | `llamaindex-python` | Host Python only |
| OpenAI Agents SDK | `openai-agents-sdk` | Host Node.js only |
| OpenClaw | `openclaw-cli` | OpenClaw binary |
| OpenHands | `openhands-cli` | OpenHands binary |
| Python AMC SDK | `python-amc-sdk` | Installed package |
| Semantic Kernel (historical) | `semantic-kernel` | Host Node.js only |

Do not treat a detected runtime as proof of event/control coverage. Issue a portable signed receipt that separates declared from currently effective capabilities and records lossiness:

```bash
amc adapters capabilities --agent my-agent --adapter claude-cli --out adapter-capabilities.json --json
```

Claude Code receipts can verify allow/deny and bounded corrective steer only with a valid signed control hook. Steer blocks the current call, rewrites no input, and requires a new fully governed action for retry. Gemini CLI receipts expose allow/deny and explicitly record that ask or requested steer degrades to a lossy deny. Metadata-only plugin adapters fail closed instead of inheriting a compatibility claim.

For supported shell input, the same hook performs a compound-command blast-radius review across every bounded segment and applies the most restrictive result. Unsupported expansion or syntax fails closed before partial policy output. Signed evidence keeps only action classes, canonical tool names, outcomes, reason codes, and counts; the raw command and argument values are never retained.

> [Full adapter docs](docs/ADAPTERS.md)

---

## Compliance Mapping

| Framework | Coverage |
|-----------|----------|
| **EU AI Act** | 12 article mappings + audit binder generation |
| **ISO 42001** | Clauses 4-10 mapped to AMC dimensions |
| **NIST AI RMF** | Risk management framework alignment |
| **SOC 2** | Trust service criteria mapping |
| **OWASP LLM Top 10** | All 10 entries of the 2025 list mapped to questions (a mapping, not a test result) |

---

## Install AMC

### macOS and Linux
```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
```

### Windows PowerShell
```powershell
irm https://agentmaturity.co/install.ps1 | iex
```

Both scripts install the published 1.1.1 GitHub release after SHA-256 verification. npm also publishes 1.1.1; neither channel contains the current source features, such as the native workflow, free Industry Packs and A4 Forge (the current build reports version 1.2.0 and is not published yet; [install it from source](#install)). The Homebrew tap is not publicly available. Node.js: >=20, tested on 22 and 24. See [platform qualification](docs/PLATFORM_QUALIFICATION.md) and [publication evidence](website/publication-status.json).

### Docker
```bash
docker build -t amc-quickstart -f docker/Dockerfile.quickstart .
docker run -it --rm amc-quickstart            # interactive quickscore
docker run --rm amc-quickstart --version
```

Use the local build command unless a GHCR package has been verified public. The quickstart image installs the published 1.1.1 release tarball after a SHA-256 check, not the source tree; [Deploy](#deploy) covers Studio with Docker Compose, which builds from the source tree.

### From source

Use this path to continue development on another device or run the current native workflow. Install git and Node.js (>=20, tested on 22 and 24) and enable Corepack before the frozen install; `package.json` pins pnpm 10.33.0. The one-command [source install](#install) runs these same steps for you.

```bash
corepack enable
git clone https://github.com/AgentMaturity/AgentMaturityCompass.git
cd AgentMaturityCompass
pnpm install --frozen-lockfile
pnpm run build
npm link
```

If Corepack is unavailable, install the pinned manager with `npm install --global pnpm@10.33.0`. Keep provider credentials and runtime workspaces local to the new device; a source clone does not configure a provider or restore private session data.

---

## Deploy

All four targets stay documented (decision D-03). Only a qualified target may be called supported, and no target has passed CI qualification yet; see the [deployment confirmation runbook](docs/DEPLOYMENT_CONFIRMATION_RUNBOOK.md#which-deploy-targets-can-pass).

| Platform | Deploy | Qualification |
|----------|--------|---------------|
| **Helm on Kubernetes** | [Kubernetes Helm guide](docs/KUBERNETES_HELM_DEPLOYMENT.md) | Local only: kind on macOS arm64, 2026-10-11 ([record](qualification/2026-10-11-P0-14/README.md)); CI pending |
| **Docker Compose** | Create the three runtime secret files described in [the container guide](docker/README.md#studio-with-persistent-state), then `cd docker && docker compose up --build` | Documented; CI pending |
| **Vercel** | [![Deploy](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/AgentMaturity/AgentMaturityCompass) | Documented, unqualified: serves the lightweight scoring API only, not Studio or the gateway |
| **Railway** | [![Deploy](https://railway.app/button.svg)](https://railway.app/template?referralCode=amc&repo=https://github.com/AgentMaturity/AgentMaturityCompass) | Documented, unqualified: same lightweight API |

---

## Pricing

AMC is **free and MIT licensed**, and in the current source build all 41 Industry Packs are free too, with no licence, account or payment ([ADR 019](docs/adr/019-industry-packs-free.md); the published 1.1.1 release predates this, see [41 Industry Domain Packs](#41-industry-domain-packs)). There is nothing to buy, so checkout is not available: `amc domain pack checkout` prints the free message and exits 0. Access never changes a result, a trust tier or a verification outcome.

| Tier | What you get |
|---|---|
| **Free / Open Source** | Everything — Score, Shield, Enforce, Vault, Watch, Comply, Fleet, Passport, all 41 Industry Packs, all <!-- amc:count:adapters -->16<!-- /amc:count --> adapters, 1,523 registered CLI command paths, browser playground, CI gates |
| **Enterprise (contact-first; not self-serve)** | Planned priority support, custom pack development, and deployment assistance; not needed for any feature or pack |

> Industry Packs are 41 sector-specific questionnaires (healthcare, finance, education, logistics, government, etc.) that need ongoing regulatory research and expert review; their content stays experimental until a named expert signs it. See [`website/publication-status.json`](website/publication-status.json) for what each distribution channel publishes before making any availability claim.

---

## Choose Your Path

| Path | Best for | Start here |
|------|----------|------------|
| **Browser** | First-touch evaluation, demos, understanding scoring | [Web Playground](https://agentmaturity.co/playground.html) |
| **CLI** | Real agent scoring, evidence capture, shareable outputs | [Install AMC](docs/INSTALL.md), then run `amc` |
| **Desktop Studio** | People who want a local launcher app (the macOS app window was not opened in testing; the Windows and Linux launchers were never run on those systems) | [Desktop Packages](docs/DESKTOP_PACKAGES.md) |
| **CI/CD** | Release gates, score thresholds, PR comments | [CI Templates](docs/CI_TEMPLATES.md) |
| **Enterprise** | Self-hosted, managed deployment | [Deployment Options](docs/DEPLOYMENT_OPTIONS.md) |
| **Cloud self-hosting** | AWS, GCP, Azure reference architectures | [Cloud Reference Architectures](docs/CLOUD_REFERENCE_ARCHITECTURES.md) |

### Start by persona

- **Solo builder / OSS maintainer** → [docs/SOLO_DEV_PATH.md](docs/SOLO_DEV_PATH.md)
- **Platform / engineering team** → [docs/PLATFORM_PATH.md](docs/PLATFORM_PATH.md)
- **Security / compliance** → [docs/SECURITY_PATH.md](docs/SECURITY_PATH.md)

---

## Docs

| | |
|--|--|
| [Your First Five Minutes](docs/FIRST_FIVE_MINUTES.md) | [Watch Claude Code or Codex](docs/SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) |
| [Getting Started (2 min)](docs/GETTING_STARTED.md) | [Agent Guide](docs/AGENT_GUIDE.md) |
| [Community Demo Kit](docs/COMMUNITY_DEMO_KIT.md) | [Why AMC One-Pager](docs/WHY_AMC_ONE_PAGER.md) |
| [Solo Dev Quickstart](docs/SOLO_DEV_QUICKSTART.md) | [Platform Engineer Quickstart](docs/PLATFORM_ENGINEER_QUICKSTART.md) |
| [Security & Compliance Quickstart](docs/SECURITY_COMPLIANCE_QUICKSTART.md) | [Troubleshooting](docs/TROUBLESHOOTING.md) |
| [CLI Reference (1,523 command paths)](docs/CLI_COMMAND_INVENTORY.md) | [Architecture](docs/ARCHITECTURE_MAP.md) |
| [Compatibility Matrix](docs/COMPATIBILITY_MATRIX.md) | [Starter Blueprints](docs/STARTER_BLUEPRINTS.md) |
| [Install Packages](docs/INSTALL_PACKAGES.md) | [Support Policy](docs/SUPPORT_POLICY.md) |
| [Release Cadence](docs/RELEASE_CADENCE.md) | [CI Templates](docs/CI_TEMPLATES.md) |
| [Hardening Guide](docs/HARDENING.md) | [Community](docs/COMMUNITY.md) |
| [Cloud Reference Architectures](docs/CLOUD_REFERENCE_ARCHITECTURES.md) | [Deployment Options](docs/DEPLOYMENT_OPTIONS.md) |
| [Assurance Lab](docs/ASSURANCE_LAB.md) | [Domain Packs](docs/SECTOR_PACKS.md) |
| [EU AI Act Compliance](docs/EU_AI_ACT_COMPLIANCE.md) | [Multi-Agent Trust](docs/MULTI_AGENT_TRUST.md) |
| [Executive Overview](docs/EXECUTIVE_OVERVIEW.md) | [Desktop Packages](docs/DESKTOP_PACKAGES.md) |
| [Board L3 Risk Memo](docs/BOARD_RISK_L3_MEMO.md) | [Install Guide](docs/INSTALL.md) |
| [White Paper](whitepaper/AMC_WHITEPAPER_v1.md) | [Example Projects](examples/) |
| [Web Playground](https://agentmaturity.co/playground.html) | [Docs Index](docs/INDEX.md) |

<details>
<summary><strong>More docs</strong></summary>

- [docs/INDEX.md](docs/INDEX.md) — full documentation index
- [docs/START_HERE.md](docs/START_HERE.md) — orientation guide
- [docs/WHY_AMC.md](docs/WHY_AMC.md) — the case for AMC
- [docs/USE_CASES.md](docs/USE_CASES.md) — use case gallery
- [docs/PERSONAS.md](docs/PERSONAS.md) — role-based guides
- [docs/AFTER_FIRST_SCORE.md](docs/AFTER_FIRST_SCORE.md) — what to do after your first score
- [docs/EXAMPLES_INDEX.md](docs/EXAMPLES_INDEX.md) — example index
- [docs/RECIPES.md](docs/RECIPES.md) — extended recipes
- [docs/DEPLOYMENT_OPTIONS.md](docs/DEPLOYMENT_OPTIONS.md) — deployment options
- [docs/CLOUD_REFERENCE_ARCHITECTURES.md](docs/CLOUD_REFERENCE_ARCHITECTURES.md) — AWS, GCP, and Azure self-hosted reference architectures
- [docs/PRODUCT_EDITIONS.md](docs/PRODUCT_EDITIONS.md) — product editions
- [docs/PRICING.md](docs/PRICING.md) — pricing details
- [docs/BUYER_PACKAGES.md](docs/BUYER_PACKAGES.md) — buyer packages
- [docs/SERVICES_AND_SUPPORT.md](docs/SERVICES_AND_SUPPORT.md) — services and support
- [docs/COMMUNITY_SHOWCASE.md](docs/COMMUNITY_SHOWCASE.md) — community showcase
- [docs/RELEASE_HIGHLIGHTS.md](docs/RELEASE_HIGHLIGHTS.md) — release highlights
- [docs/BENCHMARK_GALLERY.md](docs/BENCHMARK_GALLERY.md) — benchmark gallery
- [docs/SPONSORING.md](docs/SPONSORING.md) — sponsorship
- [docs/COMMUNITY_SUPPORT.md](docs/COMMUNITY_SUPPORT.md) — community and support

</details>

### Desktop Studio apps

AMC desktop packages include `Agent Maturity Compass Studio` launchers for macOS and Windows. Each launcher verifies the included package digest and installs that exact build into a version-pinned per-user runtime, with its data kept in separate persistent workspaces. An older global CLI cannot start stale Studio code.

The native macOS app uses a WebKit window. On first launch it asks how to start: Set Up My Workspace, Try the Demo, or Quit. Setting up creates your own workspace in `~/Library/Application Support/Agent Maturity Compass/workspace`, a vault whose passphrase AMC keeps in your macOS Keychain (service `amc-vault`), and an owner account whose password is kept there too (service `amc-console`). The console then opens signed in as that owner, so every control works. The Studio menu has Reload (⌘R), Open in Browser, Try the Demo or Open My Workspace (the view-only demo and your workspace never run at the same time), Stop AMC and Show Logs; quitting offers to stop AMC too. The app runs on its own ports (console 3232, gateway 3230 and 3231), so a terminal `amc up` elsewhere keeps the defaults.

Windows opens the view-only demo in a loopback-only local Studio in the system browser. Neither bundles Electron or a browser runtime. Studio, CLI, docs, GitHub README, and the website share the same dark terminal identity.

```bash
npm run package:desktop
npm run package:desktop:verify
```

Run these in a source checkout ([From source](#from-source)); the desktop archives on the published GitHub release are 1.1.1 builds ([publication evidence](website/publication-status.json)). See [docs/DESKTOP_PACKAGES.md](docs/DESKTOP_PACKAGES.md) for archive contents and platform commands.

The macOS app is not notarized (the current source build ad-hoc signs it): if macOS says it cannot verify the app, open System Settings > Privacy & Security and choose Open Anyway. An app built from current source carries its own copy of the package, so you can move it, for example to `/Applications`. In the macOS app, Studio > Stop AMC stops Studio. From Terminal, use the launcher runtime's own `amc down`, run in the workspace folder (on Windows, the demo's `studio-workspace` folder; Studio keeps running there after you close the browser tab):

```bash
# macOS
cd ~/"Library/Application Support/Agent Maturity Compass/workspace" && ../runtime/node_modules/.bin/amc down
```

```powershell
# Windows
cd "$env:LOCALAPPDATA\Agent Maturity Compass\studio-workspace"; ..\runtime\node_modules\.bin\amc.cmd down
```

### Single-binary build (experimental; does not start yet)

AMC has an **experimental Node SEA build script**. It is a local build for the host that runs it and not a release asset: the release workflow neither builds nor uploads it. (An earlier workflow attached an experimental Linux SEA binary to the 1.1.1 release without starting it first; do not rely on it.)

```bash
npm run build
npm run build:sea
```

The binary it writes to `dist/sea/` does not start yet (the CLI is an unbundled ES module, which a Node SEA cannot run as its main script), so `npm run build:sea` exits 1 after its startup check. Install with the release installer or [from source](#from-source) instead. See [docs/SINGLE_BINARY.md](docs/SINGLE_BINARY.md) for the status and the remaining work.

### Nightly compatibility matrix

AMC now includes a scheduled GitHub Actions workflow that validates packaged CLI installs across a small OS/Node matrix and uploads JSON artifacts for inspection:

- workflow: `.github/workflows/nightly-compatibility-matrix.yml`
- current matrix: `ubuntu-latest`, `ubuntu-24.04-arm` (runner label not yet confirmed), `macos-latest` and `windows-latest`, Node `22` + `24`, plus a desktop lane on `macos-latest` and `windows-latest` that runs `npm run package:desktop` and `npm run package:desktop:verify`
- checks: fresh installed artifact, private-kernel absence, guide, initialization, signed native tool turn, cold verification and launcher restoration; see [platform qualification](docs/PLATFORM_QUALIFICATION.md) for the 13-step receipt scope

### Workspace config profiles (MVP)

AMC now supports lightweight workspace config presets for `.amc/amc.config.yaml`:

```bash
amc init --minimal
amc init --profile dev
amc quickstart --minimal
amc quickstart --startup-plan --answers-out amc-startup-answers.json
amc quickstart --what-broken
amc quickstart --profile ci
amc config profile prod
```

Current MVP behavior:
- `dev` → isolated trust boundary, proxy env enabled
- `ci` → isolated trust boundary, proxy env enabled
- `prod` → isolated trust boundary, proxy env disabled
- explicit `--trust-boundary` still overrides the profile when you need it
- `--minimal` → startup-friendly setup without a vault prompt or immediate full-score prompt
- `--startup-plan` → role-aware 10-minute startup plan, framework detection, and optional sample answer file
- `--what-broken` → single-command startup blocker report without running the interactive score

---

## Contributing

AMC is MIT licensed. We welcome contributions — especially new **assurance packs**, **domain packs**, **framework adapters**, and **scoring modules**.

```bash
git clone https://github.com/AgentMaturity/AgentMaturityCompass.git
cd AgentMaturityCompass && pnpm install --frozen-lockfile && npm test   # <!-- amc:count:testFiles -->3,282<!-- /amc:count --> test source files; Vitest reports run outcomes
```

**→ [CONTRIBUTING.md](CONTRIBUTING.md)** — includes guides for writing packs, mapping research papers, and adding adapters.

### Good first contributions

- **New assurance pack** — model a new attack scenario ([guide](CONTRIBUTING.md#writing-an-assurance-pack))
- **New domain pack** — add industry-specific questions ([guide](CONTRIBUTING.md#writing-a-domain-pack))
- **New adapter** — support another agent framework ([guide](CONTRIBUTING.md#writing-an-adapter))
- **Research paper → module** — turn arXiv findings into scoring logic ([guide](CONTRIBUTING.md#mapping-a-research-paper))

---

## License

**MIT** — public trust infrastructure for the age of AI agents.

---

<p align="center">
  <strong><!-- amc:count:diagnosticQuestions -->244<!-- /amc:count --> default diagnostic questions + 20 lifecycle expansion questions · <!-- amc:count:assurancePacksRegistered -->148<!-- /amc:count --> assurance packs · 41 domain packs · <!-- amc:count:adapters -->16<!-- /amc:count --> adapters · 1,523 CLI command paths</strong><br>
  <em>Stop trusting. Start verifying.</em>
</p>
