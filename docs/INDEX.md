<p align="center">
  <img src="https://agentmaturity.co/og-card.png" width="900" alt="AMC. Put AI agents to work. Keep the evidence." />
</p>

<p align="center">
  <a href="https://agentmaturity.co/">Product</a> ·
  <a href="https://agentmaturity.co/docs/">Web Docs</a> ·
  <a href="GETTING_STARTED.md">Getting Started</a> ·
  <a href="CLI_COMMAND_INVENTORY.md">CLI</a> ·
  <a href="API_REFERENCE.md">API</a>
</p>

# AMC Documentation

**Put AI agents to work. Keep the evidence.** *Evidence over claims.*

Start with a question, give an agent a job or check a signed record. Historical guides and audit notes live in `docs/archive/`.

## What Do You Want To Do?

| Job | Guide |
| --- | --- |
| **Start** | [Your first five minutes](FIRST_FIVE_MINUTES.md), or [one answer and its record](START_HERE.md) |
| **Chat with an AI** | [Ask, get a better answer, find your chats again](CHAT_WITH_AN_AI.md) |
| **Let an AI work in a folder** | [See each change and take it back](WORK_IN_A_FOLDER.md) |
| **Connect AIs and tools** | [An AI on your computer, a plan, a key, then tools and skills](CONNECT_AIS_AND_TOOLS.md) |
| **Give an AI rules** | [What it may do, what it asks first, what it never does](GIVE_RULES.md) |
| **Build an agent** | [One job, its own rules, and people who agree to it](BUILD_AN_AGENT.md) |
| **Show an auditor** | [Check the records and hand over one file](SHOW_AN_AUDITOR.md) |
| **Run AMC for a firm** | [Accounts, common rules, copies, a server of your own](RUN_AMC_FOR_A_FIRM.md) |

Looking for one thing?

- **Install AMC** → [Install](INSTALL.md)
- **Find a command** → [Commands by job](COMMANDS_BY_JOB.md) and the [CLI Command Inventory](CLI_COMMAND_INVENTORY.md)
- **Repair something** → [Troubleshooting](TROUBLESHOOTING.md) and [Doctor](DOCTOR.md)
- **Compare AMC with Claude, Codex, pi and DeepSeek Harness** → [38 questions in one table](HOW_AMC_COMPARES.md)
- **Understand a score** → [After the first score](AFTER_FIRST_SCORE.md)
- **Interpret `VALID`, readiness, and claim eligibility** → [Evidence Trust](EVIDENCE_TRUST.md)
- **Find a reference** → [Commands, APIs, libraries, controls and deployment](#reference)
- **Find your way in the source code** → [Code Graph](CODE_GRAPH.md)

## Reference

| Look up | References |
| --- | --- |
| Commands and settings | [CLI inventory](CLI_COMMAND_INVENTORY.md) · [Configuration layers](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/DECLARATIVE_CONFIG.md) · [Session storage commands](SESSION_SPILL_COMMANDS.md) |
| Interfaces | [HTTP API](API_REFERENCE.md) · [OpenAPI surfaces](API_SURFACES.md) · [OpenAPI file](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/website/openapi.yaml) · [Package exports](PACKAGE_API_REFERENCE.md) · [Execution API](sdk/EXECUTION_API.md) |
| Program libraries | [SDK](SDK.md) · [TypeScript](sdk/TYPESCRIPT_SDK.md) · [Native agent](NATIVE_SDK.md) · [Runtime](RUNTIME_SDK.md) · [Versions](SDK_VERSIONING.md) |
| Connections | [Launcher capabilities](ADAPTER_COMPATIBILITY.md#built-in-declarations) · [Harness hooks](adapters/SUPPORT_MATRIX.md) · [AI routes](NATIVE_PROVIDERS.md) · [Model capabilities](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/providers/CAPABILITY_MATRIX.md) · [MCP server](MCP_SERVER.md) · [MCP tools](NATIVE_MCP.md) |
| Controls and evidence | [Shield and Enforce](SHIELD_ENFORCE_REFERENCE.md) · [Database schemas](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/db-schemas.md) · [Shared trace references](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SHARED_TRACE_REFERENCES.md) · [Receipts](RECEIPTS.md) · [Export a session](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SESSION_EXPORT.md) |
| Deployment | [Cloud architectures](CLOUD_REFERENCE_ARCHITECTURES.md) · [Topology](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/TOPOLOGY.md) · [Install](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/INSTALL.md) · [Compose](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/COMPOSE.md) · [Add a tenant](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/TENANT_ONBOARDING.md) |
| Operations | [Monitoring](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/MONITORING.md) · [API latency](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/HOSTED_API_LATENCY.md) · [App checks](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/GUI_CHECKLIST.md) · [Offline verification](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/OFFLINE_VERIFICATION.md) · [Key service outage](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/KEY_PROVIDER_OUTAGE.md) |
| Updates and recovery | [Workspace migration](MIGRATION_RUNBOOK.md) · [Upgrade](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/UPGRADE.md) · [Rollback](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/ROLLBACK.md) · [Backups](deploy/reference/BACKUP_RESTORE.md) · [Recovery targets](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/RECOVERY_TARGETS.md) · [Crash recovery](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/CRASH_RECOVERY.md) |

## Choose Your Path

| You are | Start with | Continue with |
| --- | --- | --- |
| Solo builder or OSS maintainer | [Solo Developer Quickstart](SOLO_DEV_QUICKSTART.md) | [Build an agent](BUILD_AN_AGENT.md) |
| Platform or engineering team | [Platform Engineer Quickstart](PLATFORM_ENGINEER_QUICKSTART.md) | [Run AMC for a firm](RUN_AMC_FOR_A_FIRM.md) |
| Security, compliance, or governance | [Security and Compliance Quickstart](SECURITY_COMPLIANCE_QUICKSTART.md) | [Show an auditor](SHOW_AN_AUDITOR.md) |
| Executive or buyer | [Executive Overview](EXECUTIVE_OVERVIEW.md) | [Buyer Packages](BUYER_PACKAGES.md) |

## Eight AMC Surfaces

| Surface | User outcome | Primary guide |
| --- | --- | --- |
| Score | Establish an evidence-weighted maturity baseline | [Getting Started](GETTING_STARTED.md) |
| Shield | Run adversarial assurance before attackers do | [Red Teaming Guide](RED_TEAMING_GUIDE.md) |
| Enforce | Apply runtime policy, approvals, and scoped controls | [Shield and Enforce Reference](SHIELD_ENFORCE_REFERENCE.md) |
| Vault | Keep a signed record of what happened | [Vault](VAULT.md) |
| Watch | Detect drift, incidents, and evidence loss | [Continuous Monitoring](CONTINUOUS_MONITORING.md) |
| Fleet | Govern and compare multiple agents | [Fleet](FLEET.md) |
| Passport | Hand others a self-issued, signed summary they can check | [Agent Passport](AGENT_PASSPORT.md) |
| Comply | Map technical evidence to regulatory frameworks (evidence of conformity, not a compliance verdict) | [Compliance](COMPLIANCE.md) |

## Industry Packs And A4 Forge

- [Industry Domain Packs](DOMAIN_PACKS.md): 41 self-reported sector questionnaires whose content is experimental, AI-drafted and not legal advice (citations checked by an AI agent on 2026-11-16, not by an expert); free in the current source build, while the published 1.1.1 release still asks for a licence ([Pricing](PRICING.md))
- [A4 Forge](A4_FORGE.md): a preview in the current source build only, on by default (`AMC_A4_PREVIEW=0` turns it off)

## Native Agent Orchestration

- [Native delegation limits and agent definitions](NATIVE_DELEGATION_LIMITS.md): child stop conditions, `.amc/agents/<name>.md` roles that only narrow a delegate, kept-open delegates (`delegate_continue`) and parallel delegation
- [Native workflows](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_WORKFLOWS.md): `agent`, `verify`, `parallel` and `pipeline` plans, durable progress, and the headless `agent-loop run --workflow-plan` (in the repository; not yet a site page)

## Build And Integrate

- [Compatibility Matrix](COMPATIBILITY_MATRIX.md)
- [Starter Blueprints](STARTER_BLUEPRINTS.md)
- [Framework Adapters](ADAPTERS.md)
- [Provider Configuration](PROVIDERS.md)
- [Native Provider Routes](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_PROVIDERS.md): the routes `--provider` accepts, reasoning flags, cache retention, retry delays, and their limits
- [SDK](SDK.md)
- [Agent Loop Continuity](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/AGENT_LOOP_CONTINUITY.md): `--continue`, plan mode, steering over IPC, `--stop` run limits, AMC.md and `@path` imports, per-turn context accounting
- [Ask one question](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/ASK.md): `amc ask` at a terminal, behind a pipe and in a script
- [Have a change reviewed](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/REVIEW.md): `amc review` for the changes of a folder, a branch or a file
- [Review pull requests on GitHub](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GITHUB_REVIEW.md): a workflow to copy, with one job that reads and one that writes
- [Let a program of your own read from AMC](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/PROGRAM_PASS.md): `amc pass` for scores, records and what runs now, without a sign-in
- [Headless native runs](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_HEADLESS.md): stdin prompt, `--output-format text|json|stream-json`, exit codes
- [Agent Client Protocol](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/ACP.md): `amc acp` for Zed and JetBrains, permission requests, tool kinds, negotiation with the SDKs
- [ACP delegates and cross-vendor review](ACP_DELEGATES.md): AMC as an ACP client that hands one task to a reviewed external agent, what it controls and what it does not, and `amc eval cross-review`
- [Remote execution seam](REMOTE_EXECUTION_SEAM.md): the contract a future container, SSH or virtual-machine backend for the native shell must meet; no remote backend ships
- [Native Command Hooks](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_HOOKS.md)
- [Declarative Config Layers And Provenance](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/DECLARATIVE_CONFIG.md)
- [Native Agent Workflow](NATIVE_AGENT_WORKFLOW.md): the built-in tools (`fs.read`, `fs.write`, `fs.edit`, `apply_patch`, `ls`, `glob`, `grep`, `bash`), their bounds, and how the signed policy grants them
- [Native Tools: web, ask-user, todo, plan](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NATIVE_TOOLS.md): `web_fetch` rendering and egress, `web_search`, signed session records, and `amc tools list --schemas`
- [API Reference](API_REFERENCE.md)
- [OpenAPI Surfaces](API_SURFACES.md)
- [CI Templates](CI_TEMPLATES.md)
- [Source Intake (GitHub observations, admission, proposals)](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SOURCE_INTAKE.md)
- [Examples Index](EXAMPLES_INDEX.md)

## Native Harness Controls

- [Sandbox](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SANDBOX.md): the confined native shell (Bubblewrap on Linux, Seatbelt on macOS), what each boundary enforces and what it does not
- [Approvals](APPROVALS.md): the signed approval engine, the tool approval gate and `--approval-mode plan|default|accept-edits|untrusted|refuse`
- [Electronic Signatures](ELECTRONIC_SIGNATURES.md): opt-in signatures with a meaning, password re-entry at every signing and a manifest bound to the record; the controls AMC supplies and the customer's part
- [Tool Output Redaction](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/TOOL_OUTPUT_REDACTION.md): secrets in tool output replaced before the model, the session and evidence see them
- [Workspace Trust](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/WORKSPACE_TRUST.md): a cloned workspace's signed configuration applies only after the operator trusts it on this machine
- [Your Chats](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/CHATS.md): how you sort, find and close chats, and where AMC keeps your order
- [About You](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/ABOUT_YOU.md): what you tell AMC about yourself, which AI gets it, and what deleting does
- [What this folder tells the AI](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/FOLDER_INSTRUCTIONS.md): which instruction files count, why one does not, and how to change them
- [What was this AI told?](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/WHAT_AN_AI_WAS_TOLD.md): every part that went to an AI for one answer, word for word
- [Settings](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SETTINGS.md): how you change the way AMC looks and works for you, where AMC keeps it, and which value counts
- [AMC in the network of a company](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/COMPANY_NETWORK.md): the proxy and the certificate of a company, and what AMC refuses
- [Helpers](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/HELPERS.md): how the AI of a chat sends out other AIs that read for it, what they may do, how AMC asks an AI at set times, and what the record holds
- [A Summary of Some Days](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/EVIDENCE_SUMMARY.md): one readable page about what happened, to hand to somebody without AMC
- [What Leaves This Computer](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/WHAT_LEAVES.md): every way out that AMC has, what goes there, and who sees it
- [List of Settings](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SETTINGS_LIST.md): every setting with its values

## Operate And Deploy

- [Operations](OPERATIONS.md)
- [Deployment Options](DEPLOYMENT_OPTIONS.md)
- [Cloud Reference Architectures](CLOUD_REFERENCE_ARCHITECTURES.md)
- [Deployment Checklist](DEPLOYMENT_CHECKLIST.md)
- [Hardening](HARDENING.md)
- [Incident Response Readiness](INCIDENT_RESPONSE_READINESS.md)
- [AMC Service Down Runbook](runbooks/amc-service-down.md)
- [Evidence Corruption Runbook](runbooks/evidence-corruption.md)
- [Observability: OpenTelemetry Export, Usage Reports, Session Export](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/OBSERVABILITY.md)
- [Eval Suites Against The Native Agent](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/EVAL_SUITES.md)
- [The Evaluator: Criteria, Timing, Ranking And Calibrated Judges](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/EVALUATOR.md)
- [Agent Evolution: Persona Changes Measured On Held-Out Cases](AGENT_EVOLUTION.md)

## More guides

- [Agent Guide](AGENT_GUIDE.md)
- [Community Demo Kit](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/COMMUNITY_DEMO_KIT.md)
- [Why AMC One-Pager](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/WHY_AMC_ONE_PAGER.md)
- [Architecture](ARCHITECTURE_MAP.md)
- [Install Packages](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/INSTALL_PACKAGES.md)
- [Support Policy](SUPPORT_POLICY.md)
- [Release Cadence](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/RELEASE_CADENCE.md)
- [Community](COMMUNITY.md)
- [Domain Packs](SECTOR_PACKS.md)
- [EU AI Act Compliance](EU_AI_ACT_COMPLIANCE.md)
- [Multi-Agent Trust](MULTI_AGENT_TRUST.md)
- [Desktop Packages](DESKTOP_PACKAGES.md)
- [Board L3 Risk Memo](BOARD_RISK_L3_MEMO.md)
- [Role-based guides](PERSONAS.md)
- [Extended recipes](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/RECIPES.md)
- [Product editions](PRODUCT_EDITIONS.md)
- [Services and support](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SERVICES_AND_SUPPORT.md)
- [Community showcase](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/COMMUNITY_SHOWCASE.md)
- [Release highlights](RELEASE_HIGHLIGHTS.md)
- [Benchmark gallery](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/BENCHMARK_GALLERY.md)
- [Sponsorship](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SPONSORING.md)
- [Community and support](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/COMMUNITY_SUPPORT.md)
- [White paper](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/whitepaper/AMC_WHITEPAPER_v1.md) · [Example projects](https://github.com/AgentMaturity/AgentMaturityCompass/tree/main/examples) · [Playground](https://agentmaturity.co/playground.html)

## Understand The Proof

- [Evidence Trust](EVIDENCE_TRUST.md)
- [Receipts](RECEIPTS.md)
- [Session Export](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SESSION_EXPORT.md): one sealed native session verified offline with a pinned monitor fingerprint
- [Assurance Lab](ASSURANCE_LAB.md): packs, sealed reports and the provenance gate
- [Compliance Frameworks](COMPLIANCE_FRAMEWORKS.md): framework ids, aliases and evidence bindings
- [Claim Provenance](CLAIM_PROVENANCE.md)
- [Scoring Methodology](SCORING_METHODOLOGY.md)
- [Evaluator Registry](EVALUATOR_REGISTRY.md)
- [Validity Framework and Limitations](VALIDITY_FRAMEWORK.md)
- [Audit Binder](AUDIT_BINDER.md)
- [Whitepaper](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/whitepaper/AMC_WHITEPAPER_v1.md)

The web documentation at [agentmaturity.co/docs](https://agentmaturity.co/docs/) uses the same AMC wordmark, evidence promise, public catalog, and verified install contract as the website and README.
