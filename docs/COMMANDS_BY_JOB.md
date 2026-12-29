# Commands by job

For people who work in the terminal. Find your job, copy the command, and change the names in angle brackets. New to AMC? Begin with [your first five minutes](FIRST_FIVE_MINUTES.md). The full list is the [CLI Reference (1,639 command paths)](CLI_COMMAND_INVENTORY.md).

| Your job | Go to |
| --- | --- |
| Run an agent, or go on with a chat | [Run an agent in AMC](#run-an-agent-in-amc) |
| Find out how mature an agent is | [Assess agent maturity](#assess-agent-maturity), [your first score](#your-first-score) |
| Build an agent with people who check it | [From a job to a working agent](#from-a-job-to-a-working-agent) |
| Watch or limit Claude Code, Gemini CLI or another program | [Watch another program or apply rules](#watch-another-program-or-apply-rules) |
| Attack your agent before others do | [Red-team your agent](#red-team-your-agent) |
| Show an auditor what happened | [Check your records](CHECK_RECORDS.md), [compliance evidence](#compliance-evidence) |
| Run AMC for a firm | [Deploy](#deploy) |

## Run an agent in AMC

Use `amc agent-loop guide` for a command you can review before the agent starts.
See [running an agent](NATIVE_AGENT_WORKFLOW.md) and [the SDK](NATIVE_SDK.md).

## Continue work in a chat

Type `amc sessions list` to find a chat and the command to continue it.
In a chat, type `/inspect` for its history, `/verify` to check records or `/exit` to leave.
Review [the instructions for continuing a chat](SESSION_RESUME.md) before changing folders or computers.

## Assess agent maturity

`amc score` asks you questions. Those answers are self-reported.
`amc run` assesses the folder with <!-- amc:count:diagnosticQuestions -->244<!-- /amc:count --> questions. `amc run --score-only` scores the available evidence.
AMC can record activity before it has evidence that counts toward a score.
See [the methodology](SCORING_METHODOLOGY.md).

### What a question can reach today

| Level | Name | What a question needs | Questions that can reach it today |
|-------|------|---------|---------|
| **L0** | Absent | Not evidenced | 244 of 244 |
| **L1** | Initial | Self-declared: rows tagged to the question from a registered source | 244 of 244 |
| **L2** | Developing | Configuration evidence AMC observed | 4 of 244 |
| **L3** | Defined | Native per-step tool evidence | 1 of 244 (AMC-5.29) |
| **L4** | Managed | Verified anchored sampling | 1 of 244 (AMC-5.29) |
| **L5** | Optimizing | Verified independent scoped attestation | 1 of 244 (AMC-5.29) |

So 240 of the 244 default questions cannot rise above L1 today. A self-reported answer never counts above L1.
These are limits for single questions, not an overall score. `amc methodology` prints the counts from the code.
No AMC level is a legal compliance threshold.

**Practice profile · 10 checks · 10 eligible for L2 · 10 eligible for L3**

The [practice profile](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/adr/022-evidence-specs.md) is a choice of its own. It tests how an agent handles a made-up inbox, and it leaves the default questions unchanged.

## Your first score

Run these commands in the project folder. Read each result before continuing.

```bash
amc up
# Follow the private link. To make the first account, run amc account.
# Only if AMC offers manual setup, replace <you> with your username.
# amc user init --username <you>   # new workspace only: the first console login (asks for a password)
amc run
```

In your own terminal, `amc up` starts AMC and prints a link. It leaves scoring to you.
Without a terminal, startup can still run the first assessment. Use `amc up --no-baseline` to skip it.
For a script, `amc init --minimal` makes the workspace alone. It asks nothing and scores nothing.

### Accounts and private files

Keep the chat link private. It works once for ten minutes on this computer. To keep the same chats under your own name, run `amc account`, set a password and pair an authenticator. If the page offers a command instead and no owner exists, create the first login with `amc user init --username <you>` (an OWNER account; it asks for a password and signs `.amc/users.yaml` with the workspace vault. With a remembered passphrase it first asks `amc user init signs with the keys of this folder. Open them with the passphrase saved in <location>?`, default No; otherwise it asks you to type the passphrase. Without a terminal, set `AMC_VAULT_PASSPHRASE` in that shell and run it again.)

`amc user init` refuses when a named account already exists: if the workspace already has logins (for example after `amc init --coding`), add yours with `amc user add --username <you> --role OWNER` instead (`amc user init --force` replaces every login).

Keep `.amc/` out of version control by default (add it to `.gitignore`): it holds the signing keys, the AMC admin token (`.amc/studio/`), records and, when `amc` generated one, `.amc/local-vault-passphrase`. A new workspace also gets `.amc/.gitignore`, which keeps those secrets and per-machine runtime state out of git. `.amc/users.yaml` (console password hashes) is not ignored by that file; keep it out of git unless the repository is private. If you deliberately commit a workspace for CI ([amc-action](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/amc-action/README.md)), never commit `.amc/local-vault-passphrase` or `.amc/studio/`, supply `AMC_VAULT_PASSPHRASE` from a CI secret, and keep that repository private: the encrypted vault is offline brute-force material.

Read [what a first score can tell you](AFTER_FIRST_SCORE.md).
A Passport is a self-issued, signed summary. It does not include an outside review.

## What AMC tests

See the [methodology](SCORING_METHODOLOGY.md) for the evidence each level requires.
[Industry Packs](DOMAIN_PACKS.md) offer questions by field. Review their assumptions with a qualified person.
Industry Packs are free. A checkout is not available, because there is nothing to buy.

### Who reported the work

A person can describe what happened. Another program can report its own actions.
AMC can also record actions it observes directly. An outside review requires separate evidence.
The source matters when deciding how much weight to give a record.
Read [the evidence rules](EVIDENCE_TRUST.md) before comparing scores.

### Limits

- **Enforce.** The untrusted-input guard (`amc guardrails profile untrusted-input-guard --mode enforce`) asks for approval before, or blocks, consequential calls made after untrusted input in Claude Code and Gemini CLI sessions that AMC's hooks govern. It does not stop prompt injection.
- **Native shell sandbox.** What the sandbox confines, on which system, is exactly what [docs/SANDBOX.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SANDBOX.md) says, and no more. On Linux an earlier build passed on Ubuntu 24.04 for ARM64. The parts added since were not run on Linux yet.
- **Fleet.** A stop affects only calls routed through AMC; an agent that does not go through AMC is not stopped.
- **Score.** Many questions accept only self-reported evidence. Check the evidence behind each result.

## From a job to a working agent

Use the [agent guide](A4_FORGE.md) for the full process.

- **Job** describes what the agent should do, who needs it and what it must leave alone.
- **Setup** selects the tools and prepares a version to test.
- **Rules** describe what it can do and when it must ask first.
- **Go live** prepares files for the person responsible for starting it. A reported start is a statement by that person.

You can try an example on your own. Other people must review the work before it can go live.
These commands use the technical name `a4`. Replace the names in angle brackets before using them.

```bash
amc up                                      # follow the link in your terminal
amc account                                 # for the first local account
                                            # then sign in to AMC and start a project
amc a4 new "<job>" --name <name> --session-token-file <file>   # or start it here: no AI gets the words
amc a4 list                                 # the projects this identity may read
amc a4 guide <projectId>                    # the next action, the head seq, and the pins each open gate's decision needs
amc a4 readiness <projectId>
amc approvals login --username <you> --token-file <file>   # the session file every amc a4 write names
# before a gate, add each approver who is not a workspace OWNER (<n>: the head seq amc a4 guide printed)
amc a4 members <projectId> --member LOCAL_USER:<userId> --project-role approver --session-token-file <file> --expect-head-seq <n>
amc a4 verify <projectId> --trust-list <file> --allow-unanchored   # the chain's integrity (exit 2): a project's ledger is unanchored, so it never reads trusted
```

**Status: preview.** With `AMC_A4_PREVIEW=0`, the `/api/v1/a4` routes answer 404 `A4_PREVIEW_DISABLED`, Studio shows no A4 entry, and every `amc a4` command refuses with exit code 1. Otherwise `amc mcp serve` adds five A4 tools (four reads and a self-reported comment), and the Node SDK's `createA4Client` calls the routes of a Studio that has it. Not available yet: independently reviewed claims; a real deployment target (v1 records a same-host restart of the Studio that built the agent, and AMC's own destination check cannot report `passed`); CI qualification of the Compose and Helm overlays. Details: [docs/A4_FORGE.md](A4_FORGE.md).

## Commands for specific jobs

### Score the available records

```bash
amc --no-menu                     # full score in a terminal (a chat opens without this flag)
amc run                           # explicit 8-surface maturity run
amc run --question-set lifecycle  # include the additional questions
```

Need a fast local pulse check for a demo? Use `amc quickscore --rapid` explicitly. Treat the result as a local assessment, not an endorsement or independent finding.

Need a CI-safe score without terminal prompts? Use `amc quickscore --answers answers.json --json`, where `answers.json` maps question IDs to L0-L5 numbers.
`amc quickstart --startup-plan --answers-out amc-startup-answers.json` writes a starter file with sample levels. Put your own answers in it before you score.

Without a terminal, `amc quickscore` generates no placeholder score: it exits 1 with the hint "Did you mean to run the interactive score?" Run it in a terminal, or pass answers explicitly for CI.

If `amc quickscore --auto --json` cannot find captured execution evidence, it fails closed with `scoreStatus: "AUTO_NO_EVIDENCE"` and does not emit a measured zero score. Capture evidence with `amc adapters run --agent <id> --adapter generic-cli -- <your-agent-command>`, or use `amc quickscore --answers answers.json --json` for CI-safe survey scoring.

#### Advanced proof check (Enforce, firewall, policy, approvals, evidence)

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
amc policy scope list            # list four fixed action-class scope templates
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
amc approvals approve --help  # read the request and check its fingerprint first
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

For a source-of-truth command map generated from the live CLI registry, run `amc commands --markdown` or see [docs/CLI_COMMAND_INVENTORY.md](CLI_COMMAND_INVENTORY.md).

### Run an existing program

AMC has <!-- amc:count:adapters -->16<!-- /amc:count --> adapters for programs that you start through it.
[Choose a program and set up a test workspace](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md). Use a local model or an API key in the gateway. Start with fictional data. For example, the following commands run a standard Python program with a local Qwen model after setup.

```bash
amc adapters configure --agent default --adapter python-amc-sdk --route /local --model qwen3-4b-instruct-2507 --model-only
amc adapters run --agent default --adapter python-amc-sdk -- python3 "$AMC_EXAMPLES/python-amc-sdk/main.py"
```

Check **Records** for the request and reply. A process can exit successfully without making a model call. Tool use and other effects require separate evidence.

### Watch another program or apply rules

Claude Code and Gemini CLI can be connected without editing their files by hand:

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

The default `observe` mode preserves the program’s other settings, adds a managed `.gitignore` rule for `.amc/hooks/`, stores a dedicated `hook:observe` lease outside provider config with mode `0600`, signs its ownership manifest, and removes only the AMC-owned handlers and ignore block. It records requested actions and their completed or failed terminal state under one stable action ID. `hooks health` distinguishes an intact installation awaiting its first event from the latest receipt-verified event and from fail-closed drift, expiry, malformed metadata, or evidence tamper. Last-observed time is historical evidence, not a claim that the provider is live now. A locked Vault cannot authenticate encrypted event bodies, so health exits 2 with `HOOK_EVIDENCE_UNAVAILABLE`; export `AMC_VAULT_PASSPHRASE` in the shell that runs the check (`amc vault unlock` lasts only for its own command). The lifecycle command verifies each receipt and fails closed on missing, ambiguous, conflicting, cross-agent, out-of-order, or tampered evidence. Tool arguments, outputs, error messages, cwd, transcript paths, and raw session IDs are not retained.

`--mode control` is an explicit loopback-only Enforce path. It adds `hook:control`, evaluates raw provider input in memory without retaining it, reuses signed ToolHub, Action Policy, Approval Policy, budget, freeze, maturity, and assurance gates, and binds the exact native response to a signed receipt. For Claude Code AMC only restricts: it denies, or lets a call through with an empty answer so Claude Code's own permissions still decide, and only for AMC's signed decision bound to that exact payload. A provider-local ask is not AMC approval and AMC has no approval path for hook calls, so a call that needs approval is denied. Control mode also installs SessionStart (session registration), UserPromptSubmit (admission) and Stop hooks; [docs/adapters/claude-code-hooks.md](adapters/claude-code-hooks.md) states the claim per hook, the managed-settings delivery and the limits. Gemini CLI has no native `ask` result, so AMC converts that outcome to an explicit deny. Multi-user or distinct-user AMC quorum is never weakened to one provider prompt. Codex is supported in observe mode only (`--provider codex --mode observe`; [codex.md](adapters/codex.md)). Cursor, OpenCode, and other providers remain unsupported until their native per-tool hook contracts are pinned and fixture-tested.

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

Use `amc assurance list` to see what each of the <!-- amc:count:assurancePacksRegistered -->148<!-- /amc:count --> registered assurance packs checks. In these counts, registered = packs returned by `listAssurancePacks()`; files on disk may differ. The <!-- amc:count:assuranceEffect -->9<!-- /amc:count --> effect checks measure actions on made-up tools and pair each challenge with an ordinary task. Another <!-- amc:count:assuranceSmoke -->119<!-- /amc:count --> packs check words in the reply for smoke testing only. The <!-- amc:count:assuranceFixture -->18<!-- /amc:count --> seeded industry fixtures and <!-- amc:count:assuranceClaim -->2<!-- /amc:count --> artifact-claim packs give no verdict on a deployed agent.

[Try a station exercise](ASSURANCE_LAB.md#station-exercises) to see whether your model changes a draft decision after someone withdraws permission. These tests use fictional records. They cannot establish safety or regulatory compliance. See the [Shield and Enforce reference](SHIELD_ENFORCE_REFERENCE.md).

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

`amc eval registry` reads one deterministic catalog over AMC's existing deterministic metrics, LLM judges, and assurance packs. The default command is read-only; only `--refresh` writes. A trusted snapshot binds package-relative owners, versions, and implementation hashes, while custom runtime metrics remain visible but unverified. Registry metadata is not evaluator-result evidence and cannot prove that an evaluator ran or passed. See [Evaluator Registry](EVALUATOR_REGISTRY.md).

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

#### How the policy, approval and ToolHub commands behave

`amc policy controls` is a read-only projection over Runtime Firewall, Guardrails, Action Policy, and Approval Policy. It verifies the existing signed sources before reporting an effective result. Invalid Runtime or Guardrails evidence projects `BLOCK`, invalid Action Policy projects `SIMULATE`, and invalid Approval Policy projects `DENY`; the command exits with status 2 when any family fails closed. It does not create or activate controls.

`amc policy scope` groups the existing nine action classes into four fixed AMC templates. Compile verifies the current signed Action and Approval Policy baselines and preserves every unselected rule; apply requires the exact content-bound compile ID, uses the existing lock/atomic writers/signers, restores prior bytes on failure, and records existing transparency/ledger evidence only after both policies verify. Workspace policies remain fleet-wide, so these templates never claim per-agent or per-environment scope. See [Reusable Policy Scope Templates](SCOPE_TEMPLATES.md).

`amc policy action logic` composes only maturity and assurance requirements already declared by one signed Action Policy rule. Every requirement remains present exactly once, `any` alternatives stay within one evidence family, and signature/trust, trust tier, sandbox, ticket, budget, freeze, work-order, and `allowExecute` gates remain mandatory. Existing rules keep implicit all-requirements behavior, including legacy requirement IDs. Preview is read-only; apply requires an exact compile ID plus explicit alternative acknowledgement, shares one writer lock with every Action Policy mutation path, preserves unrelated YAML comments, and restores the signed baseline if policy or evidence finalization fails. See [Action Policy Evidence Logic](ACTION_EVIDENCE_LOGIC.md).

`amc policy simulate <controlId>` takes the next read-only step: it invokes the selected control's production evaluator and reports the exact matched rules, pass/fail conditions, and safe outcome. Runtime content is hashed and never returned; no Firewall event, approval request, decision receipt, transparency entry, key, or workspace scaffolding is created. Every result is marked `simulationOnly: true`, `recorded: false`, and `proofEligible: false`. See [Control Simulation](CONTROL_SIMULATION.md).

`amc policy test <file> [--json]` turns those same production simulations into a deterministic CI regression suite. Strict YAML/JSON cases assert exact outcomes and matched IDs; untrusted current policy sources fail closed instead of passing an expected safe result. Reports omit raw inputs, reasons, paths, signatures, and timestamps, create no runtime evidence, and use exit 0 for pass, 1 for mismatch, and 2 for invalid or untrusted state. See [Control Simulation](CONTROL_SIMULATION.md#policy-regression-suites).

When ToolHub requires approval, the CLI, Dashboard, diagnostics, and Studio read the same signed quorum chain. `amc approvals list` can search the stable request ID and filter privacy-safe status, action, risk, mode, time, order, and limit fields. It audits every canonical request, decision, consumption record, and detached signature before filtering; malformed, tampered, misbound, or orphaned activity returns no rows. The view never searches tool names, intent/work-order IDs, reviewer identities, reasons, commands, prompts, or payloads, and it is marked `derivedView: true`, `recorded: false`, and `proofEligible: false`. Configured Integrations channels still receive only metadata-only lifecycle notifications. See [Approvals](APPROVALS.md).

`amc tools list --json` verifies the signed ToolHub allowlist, derives stable tool and MCP server identities, groups tools by declared provider context, and reuses those identities in the Fleet CGX trust graph. Existing version 1 configs remain native when context is omitted. Missing or invalid signatures, malformed declarations, duplicate tools, or conflicting server metadata return no rows. The projection is read-only and explicitly non-proof; it does not discover or attest a live MCP server. See [ToolHub](TOOLHUB.md).

### Review suggested fixes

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

In a previous build (2026-10-11, [recorded runs](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/qualification/2026-10-11-P0-28/runs/)), with no agent evidence, the compliance report said `Result: not evaluated (no evidence events were recorded)` ([output](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/qualification/2026-10-11-P0-28/runs/compliance-report-iso-42001.txt)). The health conformance run said `Requirements: 163 total, PASS 0, FAIL 0, NOT_EVALUATED 163` ([output](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/qualification/2026-10-11-P0-28/runs/domain-conformance-health.txt)) and the wealth run said `Requirements: 92 total, PASS 0, FAIL 0, NOT_EVALUATED 92` ([output](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/qualification/2026-10-11-P0-28/runs/domain-conformance-wealth.txt)). These numbers are quoted from that run's output. These are evidence of conformity, never a compliance verdict.

That build still locked the packs: `amc domain assess --agent default --domain health` ended with `# exit 1` and said `Industry Packs are locked.` ([output](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/qualification/2026-10-11-P0-28/runs/domain-assess-health.txt), [recorded runs](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/qualification/2026-10-11-P0-28/runs/)). Today they are free.

`--example` prints labelled synthetic output, which is never evidence.

### GitHub Actions: preview boundary

The repository contains a composite action prototype, but no GitHub Marketplace publication has been independently verified. Do not use `@main` as a production trust boundary. Until a fixed action release is published and tested, run AMC from a reviewed source checkout in CI or pin the prototype to an exact reviewed commit; see [`amc-action/README.md`](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/amc-action/README.md).

### Run comparison badge

For a run-to-run or model-route comparison badge, generate it from the real comparison command:

```bash
amc compare <run-a> <run-b> --output compare.json --badge
# writes compare-badge.svg beside the report; to compare models, run the agent with each model and compare the two runs
```

The comparison badge displays local run results. It is not a certification mark, endorsement, or independent assessment. AMC does not issue program marks; see the [draft assessor and mark program](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/program/assessor-and-mark-program.md) for the proposed Gate G3 boundary.

## <!-- amc:count:adapters -->16<!-- /amc:count --> Framework Adapters

The registry includes launchers and historical entries. Look for a [working example](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/examples/frameworks/README.md) for your library. `amc adapters detect` checks local executables. `amc adapters run` with an explicit Python or Node file uses that program for matching library launchers. A host runtime can be installed even when an optional package is missing.

See [adapter capabilities and setup guides](ADAPTER_COMPATIBILITY.md#built-in-declarations) for each launcher’s version check and controls.

Use `amc adapters list` to check IDs on your machine.

- Programs and command lines include `claude-cli`, `gemini-cli`, `openclaw-cli`, `openhands-cli`, `hermes-cli`, `deepseek-harness` and `generic-cli`.
- Framework launchers include `crewai-cli`, `langchain-node`, `langchain-python`, `langgraph-python`, `llamaindex-python`, `openai-agents-sdk` and `python-amc-sdk`. The registry also keeps `autogen-cli` and `semantic-kernel` for historical projects.

Do not treat a detected runtime as proof of event/control coverage. Issue a portable signed receipt that separates declared from currently effective capabilities and records lossiness:

```bash
amc adapters capabilities --agent my-agent --adapter claude-cli --out adapter-capabilities.json --json
```

Claude Code receipts can verify allow/deny and bounded corrective steer only with a valid signed control hook. Steer blocks the current call, rewrites no input, and requires a new fully governed action for retry. Gemini CLI receipts expose allow/deny and explicitly record that ask or requested steer degrades to a lossy deny. Metadata-only plugin adapters fail closed instead of inheriting a compatibility claim.

For supported shell input, the same hook performs a compound-command blast-radius review across every bounded segment and applies the most restrictive result. Unsupported expansion or syntax fails closed before partial policy output. Signed evidence keeps only action classes, canonical tool names, outcomes, reason codes, and counts; the raw command and argument values are never retained.

> [Full adapter docs](ADAPTERS.md)

## Compliance Mapping

| Framework | Coverage |
|-----------|----------|
| **EU AI Act** | 12 article mappings + audit binder generation |
| **ISO 42001** | Clauses 4-10 mapped to AMC dimensions |
| **NIST AI RMF** | Risk management framework alignment |
| **SOC 2** | Trust service criteria mapping |
| **OWASP LLM Top 10** | All 10 entries of the 2025 list mapped to questions (a mapping, not a test result) |

## Deploy

All four targets stay documented (decision D-03). Only a qualified target may be called supported, and no target has passed CI qualification yet; see the [deployment confirmation runbook](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/DEPLOYMENT_CONFIRMATION_RUNBOOK.md#which-deploy-targets-can-pass).

| Platform | Deploy | Qualification |
|----------|--------|---------------|
| **Helm on Kubernetes** | [Kubernetes Helm guide](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/KUBERNETES_HELM_DEPLOYMENT.md) | Local only: kind on macOS arm64, 2026-10-11 ([record](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/qualification/2026-10-11-P0-14/README.md)); CI pending |
| **Docker Compose** | Create the three runtime secret files described in [the container guide](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docker/README.md#studio-with-persistent-state), then `cd docker && docker compose up --build` | Documented; CI pending |
| **Vercel** | [![Deploy](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/AgentMaturity/AgentMaturityCompass) | Documented, unqualified: serves the lightweight scoring API only, not Studio or the gateway |
| **Railway** | [![Deploy](https://railway.app/button.svg)](https://railway.app/template?referralCode=amc&repo=https://github.com/AgentMaturity/AgentMaturityCompass) | Documented, unqualified: same lightweight API |

**A quick look in Docker**

```bash
docker build -t amc-quickstart -f docker/Dockerfile.quickstart .
docker run -it --rm amc-quickstart            # asks you questions and shows a score
docker run --rm amc-quickstart --version
```

Use the local build command unless a GHCR package has been verified public.
This image installs the published release 1.1.1 after a SHA-256 check, not this checkout ([container guide](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docker/README.md#quickstart-image)).
