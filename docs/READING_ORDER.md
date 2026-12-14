<!-- Written 2026-09-14 by the integrating root session from the impl:docs-reading-order fleet agent's
     report (run wf_3cdbc4a3-f55, REPORT_ONLY; the record is not in the repository).
     Static reading at commit 505a28ce; every "registered" claim means a Commander registration found in non-test src.
     Updated 2026-10-11 by plan item P0-28: archived papers moved to docs/archive/, fixed "fix first" items cleared. -->

# Reading order

### 0. Shortest path: README first screen → a running governed keyless turn

Six reads, four commands. Every command below is registered at 505a28ce (`init` src/cli.ts chained form; `firewall` top-level; `agent-loop run/verify` src/cli-agent-commands.ts:168 and the `verify` sibling; `doctor` top-level).

| # | Read | Why (one line) |
|---|---|---|
| 1 | `README.md` — "Run a native agent task" (README.md:40-49) | First screen already names `amc agent-loop guide` and links the native workflow; nothing else on the first screen is needed. |
| 2 | `docs/INSTALL.md` | The verified install paths; the README's `curl … install.sh \| sh` is one of them. |
| 3 | `docs/QUICKSTART.md#first-governed-turn-in-three-actions-keyless` (QUICKSTART.md:83-131) | The keyless path itself: `export AMC_VAULT_PASSPHRASE=…`, `amc init --minimal`, `amc firewall enable`, `shasum -a 256 .amc/keys/monitor_ed25519.pub` (recorded outside the workspace), `amc --agent default agent-loop run "…" --provider stub --model amc-stub-1 --tools echo --max-steps 2 --max-tokens 512`, `amc agent-loop verify <session-id> --expect-monitor <monitor sha256>` (without the pin the verdict is UNANCHORED and it exits 1). It needs the current source build; the published 1.1.1 has no `agent-loop` commands. Timing is quoted there from a dated run (2026-09-14, commit d635a5e2; the record is not in the repository) — **not re-measured in this run**. |
| 4 | `docs/DOCTOR.md` | Only if a step refuses: `amc doctor` names the missing precondition (`runtime-firewall-policy`, `vault`) and the fixing command. |
| 5 | `docs/NATIVE_AGENT_WORKFLOW.md` | What the stub turn does and does not demonstrate; what `--tools workspace`, credentials and approvals require before a real provider turn. |
| 6 | `docs/EVIDENCE_TRUST.md` | What `VERIFIED` with trust root `UNANCHORED` means (internal consistency, not authorship) before anyone quotes the verify output. |

`docs/START_HERE.md` duplicates step 3's command block (START_HERE.md:17-30); keep it as the role hub (section 1), not as a second copy of the path.

### 1. Everyone, after the first turn (hub and orientation)

| Guide | Why |
|---|---|
| START_HERE | Role hub: native task / assess evidence / connect an agent, in one table. |
| INDEX | The public map; states that audit papers and plans are not promoted. |
| GETTING_STARTED | Full first-score walk-through. |
| AFTER_FIRST_SCORE | What a first score does and does not license you to claim. |
| TROUBLESHOOTING | Refusals and their fixes, indexed by symptom. |
| CLI_COMMAND_INVENTORY | The command reference to search before guessing a flag. |
| RECEIPTS | The unit of evidence every later guide assumes. |
| ARCHITECTURE_BRIEF | The one durable "what AMC is" explanation; DOCS_DRIFT_CLEANUP_PLAN names it the canonical anchor. |
| WHY_AMC, USE_CASES, PERSONAS | Positioning and role routing; read once, then pick a path below. |

### 2. Solo developer path

Start: `SOLO_DEV_QUICKSTART` (fast path `curl … \| sh && amc`), then `SOLO_DEV_PATH`.

| Guide | Why |
|---|---|
| AGENT_GUIDE | The guide system behind `amc agent-loop guide`. |
| NATIVE_STUDIO_TASKS | Same runtime from the browser, with approvals and resume. |
| NATIVE_MCP | Governed stdio/HTTP MCP mounts and the catalog-digest pin. |
| NATIVE_EXTENSIONS | Signed context files and prompt commands. |
| NATIVE_DELEGATION_LIMITS | Child-agent bounds; awaiting combined qualification per NATIVE_AGENT_WORKFLOW. |
| NATIVE_SDK | Embedding the runtime from Node/Python (`AMCNativeClient`). |
| SESSION_RESUME, SESSION_EVENT_HISTORY | Resume/recovery rules and reading persisted evidence after restart. |
| TOOLHUB, APPROVALS, BUDGETS | The three signed policies a workspace turn runs under. |
| PROVIDERS | Provider routes and native tool-name identity. |
| COMPATIBILITY_MATRIX, agent-framework-compatibility, ADAPTER_COMPATIBILITY | What is supported and what "supported" is proven by. |
| ADAPTERS | Current integration path (`amc adapters run`); already labels `wrap` as legacy at :169. |
| adapters/autogen (compatibility only), claude-code, crewai, gemini, generic-cli, langchain-node, langchain-python, langgraph-python, llamaindex, openai-agents-sdk, openclaw, openhands, python-amc-sdk, semantic-kernel | Launcher instructions and limits for each integration. |
| adapters/LANDING_CLAUDE_CODE, LANDING_CREWAI, LANDING_GENERIC_CLI, LANDING_LANGCHAIN, LANDING_OPENAI | Entry pages per framework. |
| CUSTOM_ADAPTER | Authoring an adapter when none fits. |
| SDK, SDK_VERSIONING, MCP_SERVER | Wrapper surfaces (reality map: shells around the runtime) and the MCP server. |
| STARTER_BLUEPRINTS, EXAMPLES_INDEX | Copy-paste starting points. |
| BROWSER_SANDBOX, PLAYGROUND | Exploration only; reality map classes them "experimental or partial". |
| STUDIO, CONSOLE, DASHBOARD, ACCESSIBILITY | The UI surfaces and their boundaries. |
| SCORING_METHODOLOGY, QUESTION_BANK, AMC_QUESTIONS_IN_DEPTH, ARCHETYPES, EVALUATOR_REGISTRY | How a score is produced and which evaluators exist. |
| VALIDITY_FRAMEWORK, self-calibration, METRICS, OUTCOMES, BENCHMARKS | Limits of the score; VALIDITY_FRAMEWORK states that no validity study has been run and marks what is not measured. |
| score-history | Honest placeholder (:114 says the command does not exist yet); read to avoid expecting it. |
| MEMORY_MATURITY | Memory assessment (`amc memory assess`). |
| MULTI_MODEL_VALIDATION, AGENT_VS_WORKFLOW, CANON | Classification and cross-model checks. |
| MIGRATION_FROM_PROMPTFOO_DEEPEVAL | Only if migrating from those tools. |
| OPEN_RUBRIC_STANDARD, OPEN_STANDARD | The rubric/standard the score claims to implement. |

### 3. Platform engineer path

Start: `PLATFORM_ENGINEER_QUICKSTART`, then `PLATFORM_PATH`.

| Guide | Why |
|---|---|
| DEPLOYMENT_OPTIONS, DEPLOYMENT, DEPLOYMENT_CHECKLIST, CLOUD_REFERENCE_ARCHITECTURES | Where and how to run it; checklist before production. |
| OPERATIONS, BACKUPS, MIGRATION_RUNBOOK | Day-2 operations and data/config safety. |
| CI_TEMPLATES, integrations/ci-cd | CI gates and pipelines. |
| SINGLE_BINARY | Experimental local SEA build: the binary it builds does not start yet, and it is not a release asset. |
| CONTINUOUS_MONITORING, DRIFT_ALERTS, INCIDENT_RESPONSE_READINESS | Watch surface and incident posture. |
| runbooks/amc-service-down, runbooks/evidence-corruption, runbooks/score-dispute | The three operator runbooks. |
| REALTIME, API_REFERENCE, API_SURFACES, PACKAGE_API_REFERENCE | HTTP/SSE and package APIs. |
| RUNTIMES, RUNTIME_SDK | Runtime integrations through `amc adapters run`. |
| SYSTEM_CAPABILITIES, ARCHITECTURE_MAP, CODE_GRAPH | Code-backed capability matrix and the (generated, never committed) code graph. |
| deep-dive/INDEX, runtime-control-plane, trust-evidence-plane, governance-execution-plane, evaluation-assurance-plane, operations-ecosystem-plane | Subsystem deep dives, one per plane. |
| STUDIO_AGENT_AUTH, IDENTITY, RBAC, LEASES | Who may do what, and the lease model behind gateway capture. |
| SESSION_SPILL_LIFECYCLE, SESSION_SPILL_COMMANDS | Retained-output lifecycle and operator commands. |
| NATIVE_SANDBOX_UBUNTU, PLATFORM_QUALIFICATION | What was qualified on which platform — read before claiming platform support. |
| HUMAN_FIRST_USE_STUDY, _CAPTURE, _OBSERVER, _MODEL_REVISION, _CREDENTIAL_TRANSITIONS, AMC_1512_HUMAN_FIRST_USE_PROTOCOL, AMC_1512_EVIDENCE_PROTOCOL | The measurement protocols behind any usability or provider claim (brief §7 measurement protocol). |
| REGISTRY, FLEET, MULTI_AGENT_TRUST, ENTERPRISE | Multi-agent and org surfaces. |
| DOMAIN_PACKS, DOMAIN_PROOF_LANE, SECTOR_PACKS | Industry packs. |
| [industries/README](industries/README.md) and the seven station guides | Per-station deployment guides generated from source (`npm run gen-industry-guides`): sector packs, frameworks named, assurance packs, controls and evidence outputs. Experimental, AI-drafted, not legal advice. |
| PRODUCT_EDITIONS, PRICING, BUYER_PACKAGES, EXECUTIVE_OVERVIEW, BOARD_RISK_L3_MEMO, RELEASE_HIGHLIGHTS | Buyer-facing; their pack counts are generated (`npm run gen-counts`). |
| SUPPORT_POLICY, COMMUNITY | Support terms and community. |

### 4. Security / compliance path

Start: `SECURITY_COMPLIANCE_QUICKSTART`, then `SECURITY_PATH`.

| Guide | Why |
|---|---|
| SECURITY, SECURITY_ARCHITECTURE_OVERVIEW, THREAT_MODEL (`docs/security/THREAT_MODEL.md`), HARDENING, SECURITY_DEPLOYMENT | The security model, threat model and hardening story in that order. |
| SHIELD_ENFORCE_REFERENCE, RED_TEAMING_GUIDE, ASSURANCE_LAB | Shield/Enforce/Watch CLI, red-teaming from zero, the assurance lab. |
| VAULT, KEY_HISTORY, ENCRYPTION_AT_REST, HARDWARE_TRUST, NOTARY, ZERO_KEYS | Signing boundary and key custody. |
| SUPPLY_CHAIN, PLUGIN_SUPPLY_CHAIN | Dependency and plugin provenance. |
| GOVERNANCE, MODEL_GOVERNANCE, CONTROL_PROJECTION, CONTROL_SIMULATION, ACTION_EVIDENCE_LOGIC | Governance framework and how controls project onto evidence. |
| SCOPE_TEMPLATES, POLICY_PACKS, PROMPT_POLICY, DUAL_CONTROL_APPROVALS, WAIVERS | Policy artefacts and exception handling. |
| EVIDENCE_REQUESTS, ATTESTATION_EVIDENCE_PATHS, CLAIM_PROVENANCE | Requesting, locating and tracing evidence. |
| TRANSPARENCY, TRANSPARENCY_MERKLE, TRANSPARENCY_REPORT, EXTERNAL_EVIDENCE_PROFILE, AGENT_PASSPORT | Tamper-evidence, portable proof and identity carried between environments. |
| AUDIT_BINDER, COMPLIANCE, COMPLIANCE_MAPS, COMPLIANCE_FRAMEWORKS | Binder and maps. |
| EU_AI_ACT_COMPLIANCE, ISO_42001_ALIGNMENT, GDPR_ARTICLE_COMPLIANCE, MITRE_ATLAS_MAPPING, STANDARDS_MAPPING | Framework mappings, one each. |
| [REGULATORY_CALENDAR](REGULATORY_CALENDAR.md), [industries/README](industries/README.md) | Dated regulatory milestones generated from the registers (each date flagged verified or not; re-verify before relying on one) and the station deployment guides. Experimental, AI-drafted, not legal advice. |
| compliance/eu-ai-act-checklist, compliance/iso-42001-aims-manual, compliance/nist-rmf-profile, compliance/SOC2_TYPE_II_CONTROLS_MAPPING | The promoted checklists and manuals. |
| catalog/CONTROL_RECORD | The Regulated Control Catalog record, loader, support gates, digests and lockfile (P1-09; experimental content, evidence of conformity only). |
| catalog/GOVERNANCE | Catalog content governance: review records and the two-person rule, currency reviews, the changelog, F5 and re-verify lists (P1-34; draft awaiting Sid's approval). |

### 5. Contributors and maintainers (not promoted; keep in the repo, not in the public collection)

| Guide | Why |
|---|---|
| IMPLEMENTATION_REALITY_MAP, DOCS_DRIFT_CLEANUP_PLAN | The four-bucket implementation map and the drift policy every doc edit must follow. |
| ARCHITECTURE_NAVIGATION, CONTEXT_GRAPH | Graph-guided source navigation (`graphify-out/` is git-ignored: CODE_GRAPH.md:5). |
| DOCS_PROCESS, RELEASE_RUNBOOK, RELEASING, RELEASE_CADENCE, PUBLISHING, CI, INSTALL_PACKAGES, DESKTOP_PACKAGES, KUBERNETES_HELM_DEPLOYMENT, GITHUB_ACTION, OPS_HARDENING, sbom, db-schemas, PACKAGE_API_INTRO, SOLO_USER, RECIPES | Contributor and packaging references; not user paths. |
| BRIDGE, BRIDGE_PROMPT_ENFORCEMENT, CONNECT, PAIRING, INTEGRATIONS, ECOSYSTEM, ECOSYSTEM_COMPARATIVE_VIEW, COMPARE_AMC | Bridge/pairing internals and ecosystem views; bridge endpoints verified present (src/bridge/bridgeModelRouter.ts:51, bridgeServer.ts:617). |
| GOVERNOR, LOOP, MODES, WHATIF, EQUALIZER_TARGETS, MECHANIC_MODE, MECHANIC_WORKBENCH, UPGRADE_AUTOPILOT, PREDICTIVE_MAINTENANCE, FORECASTING, TRUTHGUARD, TICKETS, WORK_ORDERS, FEDERATION, SCIM, SSO_OIDC, SSO_SAML, SANDBOX, ONE_COMMAND_FIX, ONE_CLICK_FIX, NO_CODE_GOVERNANCE, POLICY_EXPORT, CASEBOOKS, BUNDLES, BOM, CERTIFICATION, ASSURANCE_CERTS, ANTI_HALLUCINATION, AGENT_CONFIG_SECURITY, CONTINUOUS_RECURRENCE, EXPERIMENTS, IDENTITY_STABILITY, DIAGNOSTIC_BANK, BENCH_REGISTRY, BENCHMARKING, BENCHMARK_GALLERY, HARNESS_COMPARISON, METHODOLOGY_CROSSWALK, ECONOMIC_SIGNIFICANCE, PREDICTION_LOG, VALUE_CONTRACTS, VALUE_GATES, VALUE_INGESTION, VALUE_REALIZATION, ORG_COMPASS, ORG_EOC, RECEIPT_INTERCHANGE, CHAIN_ARCHITECTURE, SAFETY_RESEARCH_LANE, INDUSTRY_PACK_AUDIT, AMC_STANDARD_RFC | Feature-level references whose lead commands are registered (checked by the audit script: `governor`, `loop`, `mode`, `whatif`, `target`, `transform`, `mechanic`, `forecast`, `advisory`, `truthguard`, `ticket`, `workorder`, `federate`, `scim`, `identity provider`, `sandbox`, `run --fix` at src/cli.ts:5327, `fix` at src/guide/fixCli.ts:78, `cgx`, `blobs`, `transparency merkle`). Promote individually only after a per-doc check; several are one-screen stubs. |
| NATIVE_ACP_IMAGE_INPUT, NATIVE_CHAT_IMAGE_INPUT, NATIVE_RESPONSES_IMAGE_INPUT, NATIVE_ORDERED_IMAGE_INPUT, NATIVE_SIGNED_IMAGE_INPUT, NATIVE_SIGNED_AUDIO_INPUT, NATIVE_GEMINI_PROTOCOL, NATIVE_DEEPSEEK_WIRE, NATIVE_PROVIDER_CACHE_REPORT, NATIVE_SCHEDULES, PI_CALLBACK_TELEMETRY | Native protocol notes; NATIVE_DEEPSEEK_WIRE's title says "source authored, unqualified" — keep that label. |
| PYTHON_MODULE_MAPPING | `platform/python/` lineage map; reality map classes that tree as legacy. |
| adr/001-007 | Decisions; cite, do not route users through them. |
| COMMUNITY_DEMO_KIT, COMMUNITY_SHOWCASE, COMMUNITY_SUPPORT, SPONSORING, SERVICES_AND_SUPPORT, PRICING_FAQ, WHY_AMC_ONE_PAGER, GO_TO_MARKET_PACK, LAUNCH, OSS_ADOPTION_ROADMAP, NORTHSTAR_PROMPTS | Marketing/plan material (several already INTERNAL); no reading-order slot. |

### 6. Not guides — archived out of `docs/`

On 2026-12-01 (G20), `REAL_PEOPLE_COUNCIL.md` (20 simulated AI personas and ratings, not real people) moved to `docs/archive/` behind the archive banner.

On 2026-10-11 (plan item P0-28) these moved to `docs/archive/` behind a banner, with the reason for each in `docs/archive/README.md`: AUDIT_50_AGENTS_BATCH1-10, AGENT_COUNCIL_100_RATINGS/REPORT, UX_AUDIT_REPORT, UX_FINAL_AUDIT, RESEARCHER_EXODUS_GAP_ANALYSIS, RESEARCH_GAPS_MARCH_2026, RESEARCH_PAPERS_2026, RESEARCH_PAPERS_MARCH_2026, MARKET_INTELLIGENCE_MARCH_2026, PAPER_IMPLEMENTATION_AUDIT, NEW_GAPS_RESEARCH, ECC_GAP_ANALYSIS_AND_ACTION_PLAN, AUDIT_SAFETY_RESEARCH_LANE, DOGFOOD_REPORT, AMC_LIFECYCLE_COMPLETION_BACKLOG, enterprise-readiness-checklist, FULL_MODULE_ROADMAP, INNOVATION_THESIS, VSCODE_EXTENSION, EVIDENCE_CHAIN, CLI_WRAPPERS and AMC_MASTER_REFERENCE (a second CLI reference beside the generated CLI_COMMAND_INVENTORY). On 2026-12-01 (gap G18) ECOSYSTEM_VIEW, PAIRING_LAN_PWA (merged into PAIRING), COMPATIBILITY_OVERVIEW, HOMEPAGE_TRUST_SIGNALS, CONTENT_CALENDAR and BENCHMARK_VULNERABLE_VS_HARDENED followed, and SOURCE_REVIEW_GAP_0591 moved to `docs/source-reviews/`. They are persona transcripts, working papers and retired guides; several audit transcripts name commands that never existed (`amc baddge`, `amc otel`, `amc sla`, `amc fairness-audit`, `amc model-risk`, `amc sector-pack`, `amc deploy`, `amc infra`, `amc directory`, `amc xxx`).

Still in `docs/` and not yet dispositioned (tests and `gen-counts` read some of them): wave4-* (8), docs/content/* (launch drafts), docs/internal/* (competitive notes), docs/council/*, docs/research/* and docs/source-reviews/*.

---

---

Source commit for the original reading: `505a28ce` (static reading of `docs/`, `website/docs/docs.js`,
`README.md` and non-test `src/`; no command was run). Its "fix first" items (false commands in promoted
guides, the hand-typed pack count) were cleared by 2026-10-11; `npm run check:docs-drift` now fails any
`amc` command in a promoted guide that the CLI inventory does not register.
