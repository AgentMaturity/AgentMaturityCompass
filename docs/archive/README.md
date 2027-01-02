> **Archived — historical, not current behaviour.** It may describe removed commands, simulated personas or unmeasured numbers. Do not cite it as evidence.

# Archive

These files are kept for the record. They are not product documentation, they are not published on the docs site, and nothing in them is a current measurement. Each was moved here unchanged except for the banner on its first line. Current guides start at [`docs/INDEX.md`](../INDEX.md); the command reference is the generated [`docs/CLI_COMMAND_INVENTORY.md`](../CLI_COMMAND_INVENTORY.md).

## Moved on 2026-12-25 (guides sorted by job)

| File | Why it is archived |
| --- | --- |
| `COMPARE_AMC.md` | Compared AMC with kinds of tools and gave no sources. [`HOW_AMC_COMPARES.md`](../HOW_AMC_COMPARES.md) compares it with four named tools and names a page for each answer. |
| `WHY_AMC.md` | Position paper. The [README](../../README.md) says what AMC does and what it cannot do. |
| `USE_CASES.md` | Six outlines that began with the old 1.1.1 installer. The eight jobs in [`INDEX.md`](../INDEX.md#what-do-you-want-to-do) take their place. |
| `SOLO_DEV_PATH.md` | A list of file names for people who work alone. [`SOLO_DEV_QUICKSTART.md`](../SOLO_DEV_QUICKSTART.md) has the steps. |
| `PLATFORM_PATH.md` | A list of file names for engineering teams. [`RUN_AMC_FOR_A_FIRM.md`](../RUN_AMC_FOR_A_FIRM.md) has the steps. |
| `SECURITY_PATH.md` | A list of file names for security and compliance. [`SHOW_AN_AUDITOR.md`](../SHOW_AN_AUDITOR.md) has the steps. |

## Moved on 2026-12-01 (G20 — relabel simulated-persona ratings)

| File | Why it is archived |
| --- | --- |
| `REAL_PEOPLE_COUNCIL.md` | Ratings and verdicts produced by 20 simulated AI personas, not real people. |

## Moved on 2026-12-01 (gap G18, docs consolidation)

| File | Why it is archived |
| --- | --- |
| `ECOSYSTEM_VIEW.md` | Older duplicate of [`ECOSYSTEM_COMPARATIVE_VIEW.md`](../ECOSYSTEM_COMPARATIVE_VIEW.md); it named a developer's local path and console routes that are not the current `benchCompare`/`benchmarks` pages. |
| `PAIRING_LAN_PWA.md` | Merged into [`PAIRING.md`](../PAIRING.md); its `amc pair create --ttl 10m` example used a flag that is not registered (the flag is `--ttl-min`). |
| `COMPATIBILITY_OVERVIEW.md` | Positioning note listing framework names; the maintained answer is [`COMPATIBILITY_MATRIX.md`](../COMPATIBILITY_MATRIX.md). |
| `HOMEPAGE_TRUST_SIGNALS.md` | Website copy note, not product documentation. |
| `CONTENT_CALENDAR.md` | Blank marketing calendar template. |
| `BENCHMARK_VULNERABLE_VS_HARDENED.md` | Superseded in 2.0.0 (P0-18): its recorded run was removed and the page only said so; the QA harness it names is described in [`EVIDENCE_TRUST.md`](../EVIDENCE_TRUST.md). |

`SOURCE_REVIEW_GAP_0591.md` was not archived: it moved beside the other source reviews as [`source-reviews/GAP-0591-langchain-go-vs-python.md`](../source-reviews/GAP-0591-langchain-go-vs-python.md).

## Moved on 2026-10-11 (plan item P0-28, docs truth reset)

| File | Why it is archived |
| --- | --- |
| `AGENT_COUNCIL_100_RATINGS.md` | Ratings produced by simulated AI personas, not people. |
| `AGENT_COUNCIL_100_REPORT.md` | Report of automated persona testing against a March 2026 build; its ratings come from simulated AI personas, not people. |
| `AUDIT_50_AGENTS_BATCH1.md` to `AUDIT_50_AGENTS_BATCH10.md` (10 files) | Persona audit transcripts. The personas and their scores were produced by simulated AI personas, not people, against March 2026 builds; several commands they name were never registered. |
| `UX_AUDIT_REPORT.md`, `UX_FINAL_AUDIT.md` | Novice-user persona audits; the personas and ratings were produced by simulated AI personas, not people. |
| `AUDIT_SAFETY_RESEARCH_LANE.md` | One-off audit record from March 2026 with test totals from that date. |
| `DOGFOOD_REPORT.md` | AMC scoring itself in March 2026; a self-assessment, not a measurement of the current release. |
| `AMC_LIFECYCLE_COMPLETION_BACKLOG.md` | Implementation tracker created from the May 2026 gap audits; current work is planned in [`docs/program/READY_TO_DEPLOY.md`](../program/READY_TO_DEPLOY.md). |
| `ECC_GAP_ANALYSIS_AND_ACTION_PLAN.md` | March 2026 working paper and rewrite plan. |
| `enterprise-readiness-checklist.md` | Self-assessed `PASS`/`PARTIAL`/`FAIL` checklist with no evidence record. |
| `FULL_MODULE_ROADMAP.md` | Mapping from the legacy Python platform to TypeScript modules. |
| `INNOVATION_THESIS.md` | February 2026 position paper. |
| `MARKET_INTELLIGENCE_MARCH_2026.md` | March 2026 market notes. |
| `NEW_GAPS_RESEARCH.md`, `RESEARCH_GAPS_MARCH_2026.md`, `RESEARCH_PAPERS_2026.md`, `RESEARCH_PAPERS_MARCH_2026.md`, `PAPER_IMPLEMENTATION_AUDIT.md`, `RESEARCHER_EXODUS_GAP_ANALYSIS.md` | Research working papers from February and March 2026; several cite pack and question counts that have since changed. |
| `VSCODE_EXTENSION.md` | Describes a `src/vscode/` scaffold that does not exist in this repository. |
| `EVIDENCE_CHAIN.md` | Describes a legacy Python API and quotes an unmeasured "1,247 receipts verified". Current evidence guides: [`EVIDENCE_TRUST.md`](../EVIDENCE_TRUST.md) and [`RECEIPTS.md`](../RECEIPTS.md). |
| `CLI_WRAPPERS.md` | Documents the deprecated `amc wrap`; use `amc adapters run` ([`ADAPTERS.md`](../ADAPTERS.md)). |
| `AMC_MASTER_REFERENCE.md` | A second, hand-written CLI reference beside the generated inventory. On 2026-10-11, 271 of its 272 command rows named registered commands and their descriptions repeat the inventory; the one stale row was `amc assurance cert issue` (registered as `amc assurance cert-issue`). Its telemetry paragraph described opt-in telemetry that AMC does not have (no `amc telemetry` command is registered), its badge section invited self-made maturity badges, and its remaining prose note is already in [`GETTING_STARTED.md`](../GETTING_STARTED.md). |

## Earlier

| File | Why it is archived |
| --- | --- |
| `THREAT_MODEL-2026-02.md` | Superseded on 2026-10-07 by [`docs/security/THREAT_MODEL.md`](../security/THREAT_MODEL.md) (plan item P0-11). |
