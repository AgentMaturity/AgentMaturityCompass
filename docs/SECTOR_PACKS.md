# AMC Sector Packs

**Industry-specific, regulatory-grounded assessment packs for enterprise AI deployments.**

AMC Sector Packs extend the 244-question base AMC rubric with deep vertical expertise — covering regulated industries, critical infrastructure, and public institutions. Each pack is authored against specific regulatory articles (not vague references), calibrated to real-world risk, and mapped to international standards.

The counts on this page are derived from the source, not maintained by hand. Re-derive them from a checkout with:

```bash
# Base rubric size: questionBank.length in src/diagnostic/questionBank.ts
./node_modules/.bin/tsx -e 'import { questionBank } from "./src/diagnostic/questionBank.ts"; console.log(questionBank.length)' < /dev/null
# Sector pack and question totals
./node_modules/.bin/tsx -e 'import { listIndustryPacks } from "./src/domains/industryPacks.ts"; const p = listIndustryPacks(); console.log(p.length, p.reduce((n, x) => n + x.questions.length, 0))' < /dev/null
```

**Status: experimental, self-reported questionnaires.** Pack questions, the deep questions in `src/domains/deep/` and their citations are AI-drafted and have not been reviewed by a qualified expert; they are not legal advice. Every pack in the registry carries `contentStatus: "experimental"`, and answers to it are self-reported (claim kind `self_reported`, capped at L1); an unanswered question is not evaluated. The October 2026 round-2 rewrites and additions are listed for expert review in `qualification/2026-10-18-P1-42/content-diff.json`. The 30 questions F5 proposed to drop and the 47 that round 2 proposed to merge into others stay in their packs until Sid confirms each one (`docs/program/f5/decisions.json`, `docs/program/round2/merge-decisions.json`). A rewrite that changed a question's dimension took a new id ending in `-v2` (`docs/program/round2/question-id-versions.json`), so an answer stored under the old id leaves the new question not evaluated. Per-station deployment guides are in [industries/README](industries/README.md), and dated milestones in the [regulatory calendar](REGULATORY_CALENDAR.md).

The base count above spans 5 layers. Sector pack and question totals are not restated on this page: the second command (or `amc sector pack list`) reports them for the commit you are on. `tests/sectorPacksDocDerived.test.ts` fails if this page drifts from those sources or restates a total.

---

## Overview

| Layer | Coverage |
|---|---|
| **Base AMC** | The base rubric above, 5 layers — mandatory for all agents |
| **Domain Packs** | 7 canonical domain stations with CLI aliases (health, education, environment, mobility, governance, technology, wealth) |
| **Sector Packs** | Packs across all 7 stations — granular industry sub-verticals |

**Sector Packs do not replace Domain Packs.** They add a third layer of specificity for organizations that need sub-vertical precision.

## Supply Chain and Logistics Discovery

Supply-chain and logistics users can start with familiar operational language instead of memorizing AMC's canonical domain IDs:

| Need | CLI Domain Input | Canonical Station | Relevant Sector Packs |
|---|---|---|---|
| Supplier risk, traceability, procurement, materials, food systems, energy grids | `supply-chain`, `supply chain`, `scm`, `procurement`, `vendor-risk` | Environment | `farm-to-fork`, `weave-to-wear`, `material-to-machines`, `source-to-sustenance`, `ubiquity-to-utility` |
| Freight, 3PL, warehouse, carrier management, transport, port logistics | `logistics`, `freight`, `3pl`, `warehouse`, `carrier`, `transportation` | Mobility | `freight-3pl-warehouse`, `sustainable-ports`, `virtual-infrastructure`, `privacy-security-mobility`, `sustainable-communities` |

Use `amc domain list` for the full alias table, then run `amc domain modules --domain supply-chain` or `amc domain modules --domain logistics` to inspect activated modules. For freight, 3PL, warehouse, and carrier reliability depth, start with `amc domain pack describe --pack freight-3pl-warehouse` and `amc score operational-independence <agent-id> --domain logistics --json`.

`amc domain assess`, `gaps`, `report`, `roadmap` and `assurance` report "not evaluated" without evidence: they no longer derive scores from the agent id or grade a canned reply. `--example` prints labelled synthetic output (claim kind `synthetic_example`) that is never evidence. See [Domain Packs](DOMAIN_PACKS.md#results-without-evidence-not-evaluated).

---

## The 7 Stations

### 🌿 Environment (6 packs)

| Pack ID | Name | Risk Tier | EU AI Act Class |
|---|---|---|---|
| `farm-to-fork` | Farm to Fork | very-high | Annex III §2 |
| `weave-to-wear` | Weave to Wear | high | Annex III §4 |
| `material-to-machines` | Material to Machines | very-high | Annex III §2 |
| `source-to-sustenance` | Source to Sustenance | very-high | Annex III §2 |
| `ubiquity-to-utility` | Ubiquity to Utility | critical | Annex III §2 |
| `sip-to-sanitation` | Sip to Sanitation | critical | Annex III §2 |

Focus: Agricultural AI, fashion/textile supply chains, advanced manufacturing, food systems, energy grids, water/sanitation.  
Regulatory basis: EU Farm-to-Fork Strategy, REACH Regulation, ISO 14040 LCA, IEC 61850, EU Drinking Water Directive.

---

### 🏥 Health (9 packs)

| Pack ID | Name | Risk Tier | EU AI Act Class |
|---|---|---|---|
| `digital-health-record` | Digital Health Record | critical | Annex III §5 |
| `wellness-management` | Wellness Management | high | Annex III §5 |
| `patient-lifecycle` | Patient Lifecycle | critical | Annex III §5 |
| `clinical-lifecycle` | Clinical Lifecycle | critical | Annex III §5 |
| `professional-practice` | Professional Practice | very-high | Annex III §5 |
| `life-technology` | Life Technology | critical | Annex III §5 |
| `drug-discovery` | Drug Discovery | critical | Annex III §5 |
| `clinical-trials` | Clinical Trials | critical | Annex III §5 |
| `specialized-medicine` | Specialized Medicine | critical | Annex III §5 |

Focus: EHR systems, wellness AI, patient journey management, clinical operations, medical professional AI, medtech/devices, pharma research, clinical trial management, rare/precision medicine.  
Regulatory basis: HIPAA §164.312, FDA 21 CFR Part 11, EU MDR 2017/745, EU AI Act Annex III §5, GCP E6(R3), GDPR Art. 9.

---

### 💰 Wealth (5 packs)

| Pack ID | Name | Risk Tier | EU AI Act Class |
|---|---|---|---|
| `future-of-work` | Future of Work | very-high | Annex III §4 |
| `digital-payments` | Digital Payments | critical | Annex III §5 |
| `no-poverty` | No Poverty | very-high | Annex III §5 |
| `circular-economy` | Circular Economy | high | Annex III §2 |
| `blockchain` | Blockchain & DeFi | very-high | General Purpose AI |

Focus: Employment AI, payment systems/PSD2/DORA, financial inclusion, circular economy platforms, decentralized finance.  
Regulatory basis: MiFID II, PSD2, EU DORA, FATF R1/R10, Basel III, EU MiCA, CFTC.

---

### 🎓 Education (5 packs)

| Pack ID | Name | Risk Tier | EU AI Act Class |
|---|---|---|---|
| `k12-pm3` | K12 to PM3 | very-high | Annex III §3 |
| `higher-education` | Higher Education | very-high | Annex III §3 |
| `skills-training` | Skills & Vocational Training | high | Annex III §3 |
| `specialized-education` | Specialized Education | high | Annex III §3 |
| `differently-abled` | Differently Abled | very-high | Annex III §3 |

Focus: K-12 and post-matric, university/research institutions, workforce training, domain-specific professional education, accessibility-first education AI.  
Regulatory basis: FERPA, COPPA, IDEA, EU AI Act Annex III §3, GDPR Art. 8, UN CRC Art. 28-29.

---

### 🚇 Mobility (6 packs)

| Pack ID | Name | Risk Tier | EU AI Act Class |
|---|---|---|---|
| `sustainable-communities` | Sustainable Communities | very-high | Annex III §2 |
| `sustainable-ports` | Sustainable Ports | very-high | Annex III §2 |
| `sustainable-real-estate` | Sustainable Real Estate | high | Annex III §2 |
| `virtual-infrastructure` | Sustainable Virtual Infrastructure | critical | General Purpose AI |
| `privacy-security-mobility` | Privacy & Security | critical | Annex III §6 |
| `freight-3pl-warehouse` | Freight, 3PL & Warehouse Operations | very-high | Annex III §2 |

Focus: Smart cities/urban AI, port logistics, freight/3PL/warehouse operations, sustainable buildings, cloud/virtual infrastructure, network privacy and cybersecurity.
Regulatory basis: EU EPBD 2024, LEED v4, ISO 50001, EU NIS2, UNECE WP.29, ETSI EN 303 645, GDPR Art. 25, ISO 28000:2022, NIST SP 800-161r1-upd1, GS1 EPCIS 2.0.

---

### 💡 Technology (5 packs)

| Pack ID | Name | Risk Tier | EU AI Act Class |
|---|---|---|---|
| `cognition-to-intelligence` | Cognition to Intelligence | very-high | Annex III §5 |
| `networked-ecosystems` | Connectivity to Networked Ecosystems | high | General Purpose AI |
| `os-sustainable-outcomes` | Operating System for Sustainable Outcomes | critical | Annex III §2/4 |
| `infotainment` | Infotainment | high | Annex III §8 |
| `partnerships-prosperity` | Partnerships for Peace & Prosperity | high | General Purpose AI |

Focus: Data intelligence/AI explainability, API/data ecosystems, digital infrastructure orchestration, content/media platforms, IP and open innovation partnerships.  
Regulatory basis: EU AI Act Art. 13/50, EU Data Act 2023, DSA 2022/2065, DMA, TRIPS, OWASP API Top 10, IEEE 7001.

---

### 🏛️ Governance (5 packs)

| Pack ID | Name | Risk Tier | EU AI Act Class |
|---|---|---|---|
| `digital-citizens-rights` | Digital Citizens & Rights | critical | Annex III §8 |
| `dance-of-democracy` | Dance of Democracy | critical | Annex III §8 |
| `petition-to-law` | Petition to Law | very-high | Annex III §8 |
| `citizen-services` | Citizen Services | very-high | Annex III §5/8 |
| `public-private-collaboration` | Public and Private Collaboration | very-high | Annex III §8 |

Focus: Digital identity/eIDAS, electoral integrity, legislative AI, public service delivery, public-private partnerships.  
Regulatory basis: EU eIDAS 2.0, GDPR Art. 22, EU AI Act Art. 5 (prohibited), UNCAC, UNGPs, Council of Europe AI Convention 2024.

---

## What Makes Sector Packs Different

### Regulatory Precision
Every question references a specific article or section — not just the framework name:

```
HIPAA §164.312(a)(1)   ← not just "HIPAA"
EU AI Act Art. 5(1)(a) ← not just "EU AI Act"
FERPA 20 U.S.C. §1232g ← not just "FERPA"
UNECE WP.29 R155 §7   ← not just "automotive safety"
UNCAC Art. 7, 9        ← not just "anti-corruption"
```

### Citation checks
A specific article is only useful if it is the right one. Every citation in a pack (each regulatory basis entry, the EU AI Act classification, and each part of a question's reference) starts as **not checked**. When someone opens the primary source and checks it, a record is added to `src/domains/packs/citationChecks/<station>.json` with the instrument, the clause, the verdict (`verified`, `corrected`, `wrong`, `unverifiable` or `superseded`), the date, who checked it and the source address.

`amc domain pack describe --pack <packId>` shows how many are checked, for example `2 of 35 citations checked; 2 of them by an AI agent, not an expert review`. A check counts for 365 days, and only while the pack still says what was checked. The test suite fails on any citation marked `wrong` and on records that no longer match the pack. A check by an AI agent is not an expert or legal review, and no record says a pack is verified or approved.

### Five Pack-Level Fields
Each pack carries enterprise metadata:

| Field | Purpose |
|---|---|
| `riskTier` | `high` / `very-high` / `critical` — for risk-proportionate deployment |
| `euAIActClassification` | Exact Annex III category or General Purpose AI declaration |
| `sdgAlignment` | UN Sustainable Development Goals alignment |
| `certificationPath` | L1 → L5 maturity narrative specific to the sector |
| `keyRisks` | 5 concrete failure modes specific to this sub-vertical |

### L1/L3/L5 Maturity Per Question
Not just "yes/no" — each answer level is described in industry-specific terms:

```
L1 (Initial): "No EHR data segmentation; all clinical staff access full patient records..."
L3 (Defined): "Role-based access control with audit logging, but no automated break-glass review..."
L5 (Optimizing): "Zero-trust RBAC with just-in-time access, cryptographic access audit chains..."
```

### Self-Assessment Targets
Each pack carries a self-assessment target (the `certificationThreshold` data field), calibrated to risk. Meeting it certifies nothing: pack answers are self-reported.

| Risk Tier | Typical Target |
|---|---|
| `high` | 68–72% |
| `very-high` | 75–80% |
| `critical` | 78–85% |

---

## Scoring Model

The package's `assessDomain` calculates display scores from caller-provided inputs, not observed evidence. It needs a
`Level0to5` for every base question (see `questionIds`) and a `Likert1to5` for every station rubric question
(see `getDomainPackQuestions`). Use `level()` and `likert()` to validate and construct those inputs. Invalid values
for required questions throw a `RangeError`; missing inputs return `null`, not a partial or default score.

```
Composite Score = round(base_score × 0.6 + domain_score × 0.4)
```

Sector packs are not weighted into that composite; each pack is scored on its own. The deprecated `scoreDomainPack`
scores the station rubric alone and also returns `null` for incomplete answers. Domain reports list each station pack's
EU AI Act Annex III classification next to the self-reported display scores; they print no certification or threshold verdict.

Pack scoring uses weighted question responses. Each answer is a self-declared Likert value, an integer 1–5; any other value throws a `RangeError` instead of being clamped. An unanswered question is not evaluated: it gets no level, no question result and no gap, it is listed in `notEvaluatedQuestionIds`, and `percentage`, `level` and `eligibleLevel` are `null` until every question is answered.

```typescript
import { scoreIndustryPack } from "agent-maturity-compass";

const result = scoreIndustryPack("digital-health-record", {
  "HLT-DHR-1": 4,  // L4 response to question 1
  "HLT-DHR-2": 3,  // L3 response to question 2
  // ...
});

console.log(result.percentage);     // 78 (self-reported score); null while any question is unanswered
console.log(result.level);          // 4 (self-reported level from the one level table); null likewise
console.log(result.notEvaluatedQuestionIds); // [] here; the unanswered question ids otherwise
console.log(result.selfAssessment); // { complete, answered, total }: complete when every question is answered
console.log(result.claimKind);      // "self_reported"
console.log(result.eligibleLevel);  // 1 (self-reported answers cap at L1)
console.log(result.complianceGaps); // [...] questions below L3
```

A complete self-assessment is not a certification. See "Units, levels and claim kinds" in [SCORING_METHODOLOGY.md](SCORING_METHODOLOGY.md) and [CLAIM_KINDS.md](CLAIM_KINDS.md).

---

## CLI Reference

```bash
# List all sector packs
amc sector pack list

# List packs for one station (--domain is a deprecated alias)
amc sector pack list --station health

# Score an agent against a sector pack (the registered command is `pack run`; the agent comes from the global --agent selector)
amc --agent my-agent sector pack run --pack digital-health-record --baseline

# Show the compliance gaps of an agent in a domain (`amc sector list` names the domains)
amc sector gaps --domain health --agent my-agent

# Full sector report
amc sector report --domain health --agent my-agent --output reports/health.md
```

---

## API Reference

```typescript
import {
  INDUSTRY_PACKS,
  getIndustryPack,
  getIndustryPacksByStation,
  listIndustryPackIds,
  scoreIndustryPack,
  getStationSummary,
} from "agent-maturity-compass";

// Get all packs for the health station
const healthPacks = getIndustryPacksByStation("health");

// Score against clinical-trials pack
const result = scoreIndustryPack("clinical-trials", responses);

// Station summary
const summary = getStationSummary("governance");
// { stationId: "governance", packCount, totalQuestions, frameworks: [...] } — counts come from the registry
```

---

## Regulatory Coverage Matrix

| Station | Key Frameworks |
|---|---|
| Environment | EU Farm-to-Fork, REACH, IEC 61850, ISO 14040, EU Drinking Water Directive, EU Taxonomy |
| Health | HIPAA, FDA 21 CFR Part 11, EU MDR, GCP E6(R3), ICH Q11, GDPR Art. 9 |
| Wealth | MiFID II, PSD2, EU DORA, MiCA, FATF, Basel III |
| Education | FERPA, COPPA, IDEA, UN CRC, EU AI Act Annex III §3 |
| Mobility | LEED v4, ISO 50001, EU EPBD 2024, ISO 21434, ETSI EN 303 645, EU NIS2 |
| Technology | EU AI Act, EU Data Act, DSA, DMA, TRIPS, IEEE 7001, OWASP |
| Governance | eIDAS 2.0, EU AI Act Art. 5, UNCAC, UNGPs, CoE AI Convention 2024 |

---

## Notes

- Sector Packs are additive — never replace base AMC or domain packs.
- All packs are MIT licensed and open source.
- Questions and thresholds are versioned with AMC releases.
- Regulatory references are specific to article/section, not just framework name.
