# Try AMC in a terminal

Use the [source install](INSTALL.md#option-b-from-github-development) for this guide. For the browser, follow [one recorded action](START_HERE.md#first-recorded-action).
In an empty folder, type `amc chat --provider stub --tools none`.
Ask “What is missing from a meeting notice without a date?”
AMC repeats your words to test recording. No AI answers. Type `/exit`, then `amc verify`.
If the key is unfamiliar, [check the fingerprint](GETTING_STARTED.md#pin-your-monitor-key-once-per-workspace).

For a real answer, use `amc chat --tools none`, then choose the AI from the list.
For an agent with tools, read [the setup guide](NATIVE_AGENT_WORKFLOW.md) before giving access.
Run `amc up` for a private link to Chat on this computer. Use `amc down` in the same folder to stop it.

## Prerequisites

- **Node.js 22 or 24 LTS** ([download](https://nodejs.org/)). Use a supported LTS release for production; the package's minimum engine declaration is a compatibility floor.
- **pnpm 10.33.0** for the source build. `corepack enable` selects it from the repository's `packageManager` field; if Corepack is unavailable, run `npm install --global pnpm@10.33.0`.

---

## 1. Install AMC

**From source (the current build; this page is written for it):**

```bash
corepack enable
git clone https://github.com/AgentMaturity/AgentMaturityCompass.git
cd AgentMaturityCompass
pnpm install --frozen-lockfile
pnpm run build
npm link            # makes `amc` available globally
```

Then change to the project you want to work in. [The source installation](INSTALL.md#option-b-from-github-development) has the details.

**The published 1.1.1 release (older):** it has no `amc agent-loop` commands, `amc init --coding` or native SDK, so use the source build for Chat and the SDK below. Most of steps 2 to 5 apply in their 1.1.1 form; `amc connect hooks` (step 3) is new in the source build.

```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
```

Windows PowerShell:

```powershell
irm https://agentmaturity.co/install.ps1 | iex
```

The installers pin the 1.1.1 GitHub release and verify SHA-256 before execution. Use Node.js 22 or 24 LTS with npm.

Verify it worked:

```bash
amc --version
```

<a id="run-a-native-task"></a>

## Give an agent a job

Open the folder where you want to keep the record and type this command.

```bash
amc agent-loop guide
```

It inspects local setup and shows the next explicit action. It does not initialize a workspace, save credentials, start services or contact an AI company. If setup is missing, follow the shown command and rerun the guide. Credential setup uses the existing masked prompt; never put a secret value in command arguments.

For a real task, choose an AI company and a model you can access. Replace `YOUR_MODEL_ID` before running this example:

```bash
amc agent-loop guide --provider openai --model YOUR_MODEL_ID
```

Anthropic is also supported with `--provider anthropic`. The guide shows a bounded task that asks for three acceptance tests, disables tools and limits the model steps and output tokens. Local credential metadata does not prove remote authentication or model access. If the AI company refuses a request, AMC reports the error.

For a keyless recording demonstration:

```bash
amc agent-loop guide --provider stub
```

Follow the explicit stub/echo command it prints. This exercises local recording, not a real model or repository-editing task. Native commands pin the selected agent: explicit `--agent`, then `AMC_AGENT_ID`, the workspace's current agent, and finally `default`. See [Start here](START_HERE.md) for shared skills, credential-home/file selection and cumulative recorded usage.

### First governed turn in three actions (keyless)

A new workspace starts with signed rules for its tools (`--tools workspace`). `fs.read`,
`ls` and `glob` run on their own inside the folder, and so does `skill.load`, which reads
skills that a person accepted, or that a trusted folder brings. `fs.write` and `fs.edit` ask
first and run after one person says yes. There is no shell and no network tool, and files that
usually hold secrets stay closed. See [Starting rules](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#starting-rules). A
workspace made by an earlier version denies every workspace tool call with
`missing-policy` until `amc firewall enable` has signed its Runtime Firewall policy.

The keyless stub turn uses the `echo` demonstration seam, which the firewall and
allowlist do not govern. It demonstrates signed recording and verification:

```bash
export AMC_VAULT_PASSPHRASE='<a passphrase you keep>'   # every signing command reads it from the shell
amc init --minimal                                        # 1. workspace, keys and signed starting rules
shasum -a 256 .amc/keys/monitor_ed25519.pub              #    record the monitor fingerprint outside the workspace
amc --agent default agent-loop run "Check recording with a local demonstration." --provider stub --model amc-stub-1 --tools echo --max-steps 2 --max-tokens 512   # 2. governed keyless turn
amc agent-loop verify <session-id> --expect-monitor <monitor sha256>   # 3. verify the recorded evidence (the run prints the session id)
```

Since P0-09, verification fails when the ledger is unanchored: the monitor key lives inside the workspace, so a verdict anchored only to it shows internal consistency, not authorship. Pin the fingerprint you recorded with `--expect-monitor` (or `AMC_EXPECTED_MONITOR_FINGERPRINT`); `--allow-unanchored` gives an integrity-only result with exit code 2. The same pin is what lets AMC issue anything positive about the workspace (audit packets, binders, session proofs, bundles, certificates, verified reports): run `amc trust pin-monitor` once at a terminal in the workspace (it shows the fingerprint to compare with the one you recorded, checks the evidence verifies under it, asks for the vault passphrase typed at its prompt, and pins the key in the AMC home trust list), or export `AMC_EXPECTED_MONITOR_FINGERPRINT=<monitor sha256>` in your shell. A workspace with neither gets refusals that name this step (see [EVIDENCE_TRUST.md](EVIDENCE_TRUST.md), "What issuers verify").

The `export` line is optional in your own terminal. If `AMC_VAULT_PASSPHRASE` is not set
there, `amc init --minimal` generates a passphrase and remembers it on this computer
(the macOS Keychain, service `amc-vault`, or `~/.config/amc/vault-credentials.json`)
without printing it; it says where it is kept. `amc vault passphrase` sets one you know,
and `amc vault forget` removes the remembered copy. Signing commands such as
`amc firewall enable` then ask `amc firewall enable signs with the keys of this folder.
Open them with the passphrase saved in <location>?` (the default is No; answer `y`). Where nothing can keep it
(`AMC_VAULT_REMEMBER=0`, no terminal, CI, or an agent's shell), `amc init --minimal`
prints the `export` line once instead; save it, because without it every signing
command refuses with `Vault locked`.
In a new workspace `amc firewall enable` writes nothing and says so, because the policy
is there already; changing `--mode` writes a new signed revision.

Measured on 2026-09-14, when a new workspace still started without the firewall policy,
in the integrating root checkout at commit `d635a5e2` (Darwin
25.6.0 arm64, Node v25.5.0, `dist/cli.js` built from that source, a fresh temporary
workspace, stub provider; [receipt](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/AMC_OS/RESEARCH/2026-09-14-fleet-sequential/README.md)):
`init --minimal` 1.19 s, `amc doctor` before enabling 1.86 s (`runtime-firewall-policy`
WARN naming the fix), `firewall enable` 0.94 s (revision 1) and 0.80 s when repeated
("nothing was written"), the stub turn 0.85 s (1 turn, 2 steps, 1 tool call, 24 events),
`agent-loop verify` 0.83 s reporting VERIFIED with 2/2 requests derived and the trust
root UNANCHORED (internal consistency only, not authorship), `amc doctor` afterwards
PASS — about 3.7 s of command time across the four operator commands, well inside the
five-minute target. The fleet agent's earlier measurement in its worktree at `910e6d97`
plus this change gave the same shape (1.21 / 0.75 / 0.84 / 0.73 s). Before
`amc firewall enable`, the same stub turn runs identically: its `echo` tool result is
recorded `outcome OK, denied false` (read from the ledger row meta at `d635a5e2`),
because the echo seam is a demonstration outside the firewall and allowlist. The
deny-by-default behaviour of a workspace without that policy is covered by
`tests/firewallDenyByDefault.test.ts` and `tests/agentToolsetWiring.test.ts`, and a
`--tools workspace` run refuses up front ("the workspace toolset is not ready") naming
`amc firewall enable`; `amc doctor` names the same fix. These are single measured
sessions on one machine, not a platform qualification.

For a setup problem, `amc doctor` runs local diagnostics without issuing a
diagnostic lease, contacting the notary or sending gateway model requests. Its
native SQLite probe uses only an in-memory database. `--strict` requires an
initialized workspace but does not opt into live probes. `amc doctor --live-probes`
explicitly permits the existing notary signing and gateway requests, which may
incur provider charges. See [Doctor](DOCTOR.md) for exact scope and fix hints.

After a run, use the reported session ID to verify its evidence separately:

```bash
amc agent-loop verify YOUR_REPORTED_SESSION_ID --json --expect-monitor <monitor sha256>
amc session verify --json --expect-monitor <monitor sha256>
```

The run summary is a record of the response; verification checks evidence integrity. Neither proves the answer correct or changes an evidence baseline to `READY`. Ctrl-C cancels the active turn; incomplete or failed results remain visible. Existing session continuation is available through `amc agent-loop run --help`.

### TypeScript SDK path (keyless, synthetic)

`amc init --coding` creates a ready, signed workspace in one command: `fs.read`, `fs.write`, `fs.edit` and an
OS-confined `bash` without network access that cannot open secret files such as `.env`, a `warn` firewall, signed budgets and config, and you as the ACTIVE OWNER
in a signed `users.yaml`. It asks for the owner's Studio login (or reads `AMC_BOOTSTRAP_OWNER_USERNAME` and
`AMC_BOOTSTRAP_OWNER_PASSWORD` in a non-interactive shell) and prints the monitor fingerprint to pin. The signed tools
also list `session.spill_read` (read-only), which reads back output a session kept. AMC asks before each command, except
for commands that only look, for example `ls src`, `cat README.md` and `git status`. A chat can also use
[helpers](HELPERS.md) once you switch them on in it.

`amc init --coding --kit` also writes five starter files next to `.amc`: `AGENTS.md` (headings, a Verify section that
points to `amc tools checks suggest`, and an Escalate section), `PROGRESS.md`, `docs/decisions/0000-template.md`,
`docs/decisions/declined/.gitkeep` and `docs/CLEAN_STATE.md`. Each is written only where no file is: an existing file
is reported `kept` and left as it is. A symbolic link at one of these paths or at `docs`, `docs/decisions` or
`docs/decisions/declined`, or a directory where a file goes, refuses the kit. When a write fails part way, it stops and lists the files it wrote, the one that failed and those it did not try. The files are not
signed. `--kit` is refused without `--coding`. In a folder that already has the coding setup, init changes nothing
there and writes the kit; like the move below, that needs you at your own terminal. The templates hold no command in
a code span and no rule word, so `amc harness show` reports zero listed sentences for the new `AGENTS.md` and
`amc rules propose` proposes nothing from it.

A folder you already set up with bare `amc` can move to the same setup in place: choose **Set up file edits and commands (asks you first)** in `amc menu`, or run `amc init --coding` there in your own terminal. It shows what
the setup allows (the file tools never open `.env` or key files, but a command you approve can read anything your
account can), changes nothing until you type the phrase it shows, keeps the folder's keys, records and history, and
asks you to type a vault passphrase of your own and the owner's login (it never takes them from the environment or a
`*_FILE` variable). It is refused when signing is off (`AMC_NO_SIGN=1`) and in a folder whose accounts, approval
policy, tools or Action Policy someone already changed. It is refused when AMC recognises an agent (an agent marker,
agent mode, or no terminal); a program running as you that hides this and drives a terminal is not recognised, so it
could make the move, and it can read the passphrase AMC generated for the menu's folder. The move writes signed
records before (`WORKSPACE_CODING_SETUP_STARTED`) and after (`WORKSPACE_CODING_SETUP_ADOPTED`, with the digest of
every file written); if it stops half way, running it again puts the earlier files back or finishes it. In a chat with
the built-in echo (`--provider stub`) a plain sentence gets a reply that names a tool request to type, because that
model cannot choose a tool itself.

Until the next release is published, `npm install agent-maturity-compass` installs 1.1.1, which has neither the native SDK nor `amc init --coding`. Install your source build instead: in the checkout from step 1, after `pnpm run build`, run `npm pack --ignore-scripts` (without that flag `npm pack` first runs the full release gate), then `npm install <the .tgz it wrote>` in your project.

```bash
npm install <the .tgz that npm pack --ignore-scripts wrote in the checkout>   # not the npm 1.1.1 release
export AMC_VAULT_PASSPHRASE='<a passphrase you keep>'
npx amc init --coding
export AMC_EXPECTED_MONITOR_FINGERPRINT=<the fingerprint init printed>
node quickstart.mjs        # a copy of examples/sdk/quickstart.mjs
```

The quickstart starts `AMCNativeClient` on the stub provider, makes one governed `fs.write` call (`hello.txt`), then
`closeAndVerify()` and prints the session id, the verification result and the receipt digest. `amc init --coding`
signs an Action Policy that runs a file edit or a shell command only after a person approves that call. The quickstart
asks nobody, so its call is recorded as SIMULATE and `hello.txt` is not written. In chat
(`amc chat --provider stub`) you are asked before each edit and command, and the one you approve runs
(see `executeOnApproval` in `docs/GOVERNOR.md`). The file tools never read or
write `.amc`, `.git` or common secret files such as `.env`, private keys and `.ssh`. Every line is labelled
`[synthetic]`: the stub runs no model, so this is a demonstration of the governed path, never a real-model result.
For a regulated starting point, `amc init --regulated` adds a `block` firewall, a signed approval preset and a signed,
not yet active Layer 0 control plan (experimental). See [TypeScript SDK](sdk/TYPESCRIPT_SDK.md) for the API contract,
the semver policy and both starter profiles.

---

## 2. Run AMC in your agent project

Release 1.1.1 has most of the evidence-score steps in an older form; `amc connect hooks` (step 3) is new in the source build.

```bash
mkdir my-agent && cd my-agent
amc
```

In a project with files, type `amc menu` and choose **Give an agent a job** to write a plan, or watch a signed-in helper. For the [guided example](A4_FORGE.md#try-one-task-before-asking-for-approval), open **More** on Home.
`amc` opens a chat in the terminal, and `amc up` prints a link to the chat in your browser. For a score, run `amc --no-menu` in the project folder.
A new folder without a terminal needs `amc --yes` before AMC can set it up.

On a clean project, the report can be signed and `VALID` while evidence readiness is `INSUFFICIENT_EVIDENCE`. This is the honest first baseline: the artifact is intact, but AMC has not yet observed enough execution evidence to support external claims.

> **Tip:** For a demo workspace with sample data, run `amc setup --demo` and then `amc`.

For a stripped-down startup setup that skips the vault prompt and immediate full-score prompt:

```bash
amc init --minimal
amc quickscore --rapid
```

For a startup action plan without the full interactive score:

```bash
amc quickstart --startup-plan --role cto --answers-out amc-startup-answers.json
amc quickstart --what-broken
amc quickscore --answers amc-startup-answers.json --json
```

`--startup-plan` detects common agent frameworks, writes optional sample L0-L5 answers for non-interactive scoring, and explains the vault passphrase environment variable before signed evidence capture. `--what-broken` prints only the startup blockers and next commands.

Want to see the live gateway demo before setup?

```bash
amc demo run --no-vault
```

This starts an ephemeral demo workspace and gateway without touching your current vault. Output is labeled `DEMO_ONLY`; use `amc setup` or `amc init` for production audit evidence.

Running a sales or stakeholder walkthrough?

```bash
amc demo prospect
amc demo share --public-base-url https://reports.example.com/amc-demo
```

`amc demo prospect` prints a five-minute flow that includes `amc demo gap --fast`, `amc demo run --no-vault`, `amc compare <run-a> <run-b>`, and `amc leaderboard show`. `amc demo share` writes a static leave-behind bundle; publish the generated directory to the matching base URL before sending the link.

---

## 3. Read your result

```bash
amc --no-menu       # or amc menu, then "Score this folder"
```

AMC returns a maturity level from **L0** (no governance) to **L5** (self-governing), plus a gap analysis showing what to fix first.

Read the two status lines independently:

| Status | What it answers |
|---|---|
| Artifact status: `VALID`, `INVALID`, or `UNSIGNED` | Is this report intact and verifiable? |
| Evidence readiness: `READY`, `LIMITED`, `INSUFFICIENT_EVIDENCE`, or `UNVERIFIED` | Is the evidence strong enough for external claims? |

Only `READY` is claim-eligible. A signature shows the record is unchanged, not that there is enough evidence.

**Optional expanded assessment:**

```bash
amc run --question-set lifecycle    # include lifecycle questions
```

**Optional fast pulse check:**

```bash
amc quickscore --rapid    # lightweight pulse check, not the full score
amc badge                 # passport badge line from what AMC recorded
```

For CI or other non-interactive runs, pass answer levels as JSON instead of relying on a TTY prompt:

```bash
amc quickscore --answers answers.json --json
amc quickscore --rapid --answers '{"AMC-1.1":3,"AMC-2.1":4}' --json
```

Without a terminal, `amc quickscore` generates no placeholder score: it exits 1 with the hint "Did you mean to run the interactive score?" so first-run users know to rerun in a terminal or pass answer JSON.

If `amc quickscore --auto --json` cannot find captured execution evidence, it returns `scoreStatus: "AUTO_NO_EVIDENCE"` and no measured score fields. Use `amc adapters run --agent <id> --adapter <id> -- <your-agent-command>` to capture evidence first, or use `amc quickscore --answers answers.json --json` when you want CI-safe survey scoring.

For Claude Code or Gemini CLI, observe native tool requests with one reversible project setup:

```bash
amc connect hooks install --provider claude-code --agent my-agent --dry-run
amc connect hooks install --provider claude-code --agent my-agent
amc connect hooks status --provider claude-code
amc connect hooks lifecycle --agent my-agent --action <action-id>
```

Replace `claude-code` with `gemini-cli` for Gemini CLI. The observer retains no raw tool input, output, error message, or session ID and makes no allow or deny decision. It records requested actions and completed or failed terminal events under one stable action ID; ambiguous terminal correlation fails closed. Run `amc connect hooks remove --provider claude-code` to remove only AMC's owned handlers and revoke its lease.

To opt into signed pre-tool control, keep Studio/Bridge on the loopback interface and install control mode:

```bash
amc up
amc connect hooks install --provider claude-code --mode control --agent my-agent
```

Control reuses signed ToolHub, Action Policy, Approval Policy, budget, freeze, maturity, and assurance gates. Raw tool input crosses only the loopback connection, is evaluated in memory, and is not retained. Claude Code supports native `allow`, `deny`, and `ask`; Gemini CLI does not support `ask`, so AMC fails that outcome closed as `deny`. Multi-user AMC quorum is never represented as one provider-local ask.

---

## 4. Import eval results from your framework (optional)

Already running evals? Import them directly — AMC signs and stores them as tamper-evident evidence.

Imported results are SELF_REPORTED and recorded at import time; an export with cases more than 24 hours old (or more than 5 minutes in the future) is refused unless you pass `--historical`. See [EVIDENCE_TRUST.md](EVIDENCE_TRUST.md).

### LangSmith

```bash
amc eval import --format langsmith --file langsmith-export.json
```

### DeepEval

```bash
amc eval import --format deepeval --file deepeval-results.json
```

### Promptfoo

```bash
amc eval import --format promptfoo --file promptfoo-output.json
```

### OpenAI Evals

```bash
amc eval import --format openai --file openai-evals.jsonl
```

### Weights & Biases

```bash
amc eval import --format wandb --file wandb-export.json
```

### Langfuse

```bash
amc eval import --format langfuse --file langfuse-traces.json
```

Check coverage after import:

```bash
amc eval status
```

---

## 5. Auto-generate guardrails

```bash
amc guide --go
```

This auto-detects your framework (LangChain, CrewAI, Claude Code, Cursor, OpenClaw, etc.), generates severity-tagged guardrails (🔴 Critical / 🟡 High / 🔵 Medium), and adds them to the instruction file of your agent, such as `AGENTS.md` or `CLAUDE.md`. Without such a file it writes nothing and names the command that creates one.

Run the full score again to see improvement:

```bash
amc --no-menu
amc guide --diff    # Shows closed gaps, new gaps, level changes
```

---

## Framework-Specific Examples

### LangChain (Python)

```bash
cd examples/langchain-python
pip install -r requirements.txt

amc up                                          # Start AMC Gateway
amc adapters run --agent my-agent --adapter langchain-python -- python main.py     # Run with evidence capture
```

### CrewAI

```bash
cd examples/crewai
pip install -r requirements.txt

amc up
amc adapters run --agent my-agent --adapter crewai-cli -- python main.py
```

### OpenAI Agents SDK

```bash
cd examples/openai-agents-sdk
pip install -r requirements.txt

amc up
amc adapters run --agent my-agent --adapter openai-agents-sdk -- python main.py
```

### LangGraph

```bash
cd examples/langgraph-python
pip install -r requirements.txt

amc up
amc adapters run --agent my-agent --adapter langgraph-python -- python main.py
```

### OpenClaw

```bash
amc up
amc adapters run --agent my-agent --adapter openclaw-cli -- openclaw run
```

### Generic CLI Agent

```bash
amc up
amc adapters run --agent my-agent --adapter generic-cli -- your-agent-command
```

> See [the examples](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/README.md). AMC sees requests routed through its gateway. Check which requests your agent sends there.

---

## What's Next

| Goal | Command |
|------|---------|
| Score the default questions | `amc run --score-only` |
| Include lifecycle questions | `amc run --question-set lifecycle` |
| EU AI Act compliance check | `amc compliance report --framework EU_AI_ACT` |
| Red-team your agent | `amc assurance run --pack security-starter --ai ollama/llama3.2` |
| Check that governed resources did not drift | `amc resource snapshot` / `amc resource validate` |
| Protect live traffic | `amc firewall enable --mode block` / `amc firewall events` |
| Inspect effective guardrails | `amc guardrails list` / `amc guardrails enable prompt-injection-detection` |
| Confirm security findings safely | `amc shield confirm scope-write --file security-scope.json` / `amc shield confirm run --task finding-task.json` |
| Import existing run evidence | `amc import ./agent-run --dry-run` / `amc import ./agent-run` |
| Create a board one-pager | `amc executive brief --run latest --out board-brief.html` |
| Compare scored runs with badge output | `amc compare <run-a> <run-b> --output compare.json --badge` |
| Compare model routes | `amc strategy compare --file strategies.json` / `amc strategy compare --file strategies.json --apply --approve` |
| Track connected runs | `amc runtime create --run live-1` / `amc runtime inspect live-1` |
| Coordinate role workspaces | `amc org run --roles REV_PRODUCT_MANAGER,REV_TECH_LEAD,REV_QA_LEAD` |
| Validate fleet topology | `amc fleet graph write --file graph.json` / `amc fleet graph validate` |
| Inspect fleet lifecycle | `amc fleet lifecycle list` / `amc fleet lifecycle show <run>` |
| Inspect org run evidence | `amc org runs` / `amc org inspect <run> --redacted` |
| Inspect lifecycle artifacts | `amc evidence lifecycle list` / `amc evidence lifecycle inspect <run>` |
| Export shareable lifecycle proof | `amc evidence lifecycle export <run> --out lifecycle.json --redacted` |
| Inspect full-score evidence episodes | `amc evidence episodes list` / `amc evidence episodes inspect <id>` |
| Run release gate | `npm run release:gate` |
| Export a shareable episode | `amc evidence episodes export <id> --out episode.json --redacted` |
| Inspect recommendation receipts | `amc evidence decisions list` / `amc evidence decisions inspect <id>` |
| Observe receipt outcomes | `amc evidence decisions observe <run>` |
| Inspect decision observability | `amc evidence observability list` / `amc evidence observability inspect <run>` |
| Write governed reasoning memory | `amc memory writeback <episode>` / `amc memory show <id> --accept <digest>` / `amc memory retrieve --consumer studio` |
| Name a diagnostic run | `amc run-alias set q1-assessment latest` |
| Review uncertainty gates | `amc report <run>`, also with an alias or `latest` / Studio low-confidence filters |
| Mine recurring trace failures | `amc trace index` / `amc trace failures` |
| Generate governed fix RCA | `amc mechanic rca run <run>` / `amc mechanic rca list` |
| Compare governed fix candidates | `amc experiment optimize --rca latest` / `amc experiment optimizer-list` |
| CI/CD release gate | `amc run --score-only --ci --fail-below regression`. [Prepare the folder first](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GITHUB_ACTION.md) |
| Auto-fix gaps | `amc fix` |
| HTML report for stakeholders | `amc report q1-assessment --html report.html` |
| Shareable report URL | `amc report q1-assessment --share --public-base-url https://reports.example.com/amc` |
| Continuous monitoring | `amc guide --watch --apply` |
| Score timeline + anomaly detection | `amc observe timeline` / `amc observe anomalies` |
| Inspect sessions and tool calls | `amc trace list` / `amc trace inspect` |
| Curate golden datasets | `amc dataset create` / `amc dataset add-case` |
| Run business-specific evals | `amc dataset run <name>` |
| Score a non-agent LLM app | `amc lite-score` |
| Correlate maturity to outcomes | `amc business kpi` / `amc business report` |
| Quantify expected annual loss | `amc business risk --maturity 3 --baseline-frequency 4 --incident-cost 50000 --json` |
| Run a calibrated loss scenario | `amc business fair-scenario --scenario claims-ai-data-leak --maturity 3 --frequency-min 2 --frequency-most-likely 5 --frequency-max 9 --loss-min 20000 --loss-most-likely 75000 --loss-max 250000 --out fair-scenario.md` |
| Calculate cost-of-trust-gap ROI | `amc business roi --current-maturity 2 --target-maturity 3 --baseline-frequency 5 --incident-cost 20000 --annual-control-cost 15000 --implementation-cost 5000` |
| Create a portfolio risk heatmap | `amc business heatmap --portfolio risk-portfolio.json --out risk-heatmap.md` |
| Export a GRC treatment plan | `amc business grc-export --portfolio risk-portfolio.json --out grc-treatment-plan.csv` |
| Compare agents internally | `amc leaderboard show` |
| Export anonymized public leaderboard data | `amc leaderboard public-export --output public-leaderboard` |

---

## Troubleshooting

**`amc: command not found`** — Make sure `npm` global bin is in your PATH. Run `npm config get prefix` and add `<prefix>/bin` to your PATH.

**`better-sqlite3` build errors** — Install build tools: `sudo apt install build-essential python3` (Linux) or `xcode-select --install` (macOS).

**Forgot passphrase** — The vault is encrypted and cannot be opened without it. If `amc` set up the folder on this computer, the passphrase is in `.amc/local-vault-passphrase`, and a local terminal can use it. If it is lost, start in a new folder: this computer refuses a new vault in a folder that already had one (the previous evidence chain is unrecoverable). More first-run fixes: [Troubleshooting](TROUBLESHOOTING.md#first-run-problems).

---

📖 [Full documentation](./GETTING_STARTED.md) · 🧪 [Assurance Lab](./ASSURANCE_LAB.md) · 🏗️ [Architecture](./ARCHITECTURE_MAP.md)
