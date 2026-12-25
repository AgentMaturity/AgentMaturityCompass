# AMC Empirical Validity Studies — Preregistration Protocol (V1)

**Preregistration ID:** `amc-validity-prereg-v1`
**Version:** `1.0.0` | **Authored:** `2026-12-01` | **Program Gap:** `G11` (`P0-28`, `P2-21`, `P3-18`)
**Machine-Readable Manifest:** [`spec/validity/preregistration-v1.json`](../spec/validity/preregistration-v1.json)
**Validator & Admission Guard:** [`src/score/validityPreregistration.ts`](../src/score/validityPreregistration.ts)
**Snapshot re-pin (2026-12-10, before sign-off):** this protocol was authored on 2026-12-01 against `2026.11.16-r227`. Section 1 now pins `2026.12.04-r229`, the live methodology when the protocol was merged, because the validator admits only the live methodology. `2026.12.01-r228` gave `AMC-5.29` evaluated `L3`, `L4` and `L5` gates; `2026.12.04-r229` renamed trace-evaluation identifiers and kept thresholds and formulas. The canonical digest changed with the pin. No sign-off existed and no outcome had been observed.

**December 14, 2026 update before sign-off.** The local r230 snapshot now includes the ledger writer signature requirement above L1, same-run penalties, selection of the newest measured assurance result, and limits on excluded questions. The hash update does not constitute study approval or a result.

**Snapshot re-pin (2026-12-13, before sign-off):** Section 1 now pins `2026.12.13-r230`, again because the validator admits only the live methodology. `2026.12.13-r230` counts level evidence above `L1` only for the agent it was recorded for, outside the workspace system session; thresholds, formulas and the level ceiling are unchanged. The manifest hash and the canonical digest changed with the pin. No sign-off existed and no outcome had been observed.

> **Status: PREREGISTERED — AWAITING INDEPENDENT STATISTICIAN SIGN-OFF AND RECRUITMENT.**
> No empirical validity study has been executed under this protocol. Independent statistician sign-off (`statisticianSignOff.status: "pending"`), independent rater recruitment (`P2-21`), and enterprise cohort recruitment (`P3-18`) are open human-gated actions. Gap `G11` remains **open** in [`docs/program/gaps.json`](program/gaps.json) until independent sign-off and empirical execution receipts (V2 and V3) are completed.

---

## 1. Frozen Score, Rubric, and Evidence Snapshot

Every study executed under this preregistration binds to an exact, immutable scoring methodology snapshot exported via `amc methodology --json` and `amc methodology --reproducibility --json`:

| Field | Pinned Value |
|---|---|
| Methodology ID | `amc-public-scoring-methodology` |
| Methodology Version | `2026.12.13-r230` |
| Release Date | `2026-12-13` |
| Manifest SHA-256 | `ae02532e920668fa4ebef52346c11ad9eaea9ec91b02b3e055b635d664e68a31` |
| Versioning Assurance SHA-256 | `a3f1538965ccd92421a14d5c0924a1499ced4eb7ed651eb4b74b4b8d7b8eabc7` |
| Default Question Set | `amc-legacy-240-v1` (244 default diagnostic questions) |
| Lifecycle Expansion Set | `amc-lifecycle-2026-v1` (264 questions: 244 default + 20 lifecycle expansion) |

### Scope and Naming Dispositions
- **`amc-legacy-240-v1` (G5-04):** The identifier `amc-legacy-240-v1` is preserved as a stable reference token for backward hash verification while the compiled default question bank holds **244** diagnostic questions. Public prose must state `244 default diagnostic questions`, never `240`.
- **Lifecycle Expansion (G5-06):** The optional lifecycle set expands the 244-question default bank by 20 questions to **264** total questions.
- **Evaluable Level Ceiling (r228 to r230):** Under cumulative level gates (`docs/SCORING_METHODOLOGY.md`), self-reported and attested inputs cap at `L1`; only 4 of 244 default questions have `L2` emitter maps; 1 of 244 (`AMC-5.29`) has evaluated `L3`, `L4` and `L5` gates; no other question is evaluated above `L2`. Any change to the rubric, emitter registry, or level ceiling before study lock requires a prospective protocol amendment and new canonical digest.
- **Cross-Gap Dependencies:**
  - `G5`: Final confirmation of score semantics and level-ceiling scope before locking cohort scoring.
  - `G9`: Reviewed regulatory citations before claiming regulatory-aligned construct validity.
  - `G22`: Typed score units (`Likert1to5`, `Level0to5`, `Percent0to100`) and non-certifying claim vocabulary remain binding on all study artifacts.
  - `G15` / `G20`: Human recruitment and governance coordination for external raters and enterprise partners.
  - `G23`: Privacy, residency, consent, and legal-hold floor before collecting live participant or production incident data.

---

## 2. Study 1 (P2-21): Independent Inter-Rater Agreement Protocol

**Objective:** Measure inter-rater agreement between independent human assessors applying AMC's pinned rubric and evidence rules—distinct from single-harness repeatability/determinism.

### Design & Blinding
- **Blinded Independent Pairs:** At least 2 independent assessors rate each target system (`minimumRatersPerTarget: 2`) across at least 30 stratified targets (`minimumRatedTargets: 30`).
- Assessors are blinded to peer ratings and, where operationally feasible, to the subject organization/vendor identity during rating.
- Assessors must disclose conflicts of interest, be independent from AMC authors, and complete standardized calibration on non-study training examples before rating study targets.

### Case Mix
- Stratified across observed maturity bands (`L0`–`L2` currently evaluable on runtime evidence, plus `L3`–`L5` candidate artifacts as mapped).
- Covers at least four agent archetypes: customer support, coding/DevOps, data pipeline/orchestration, and regulated workflow agents.
- Includes both automated-evidence questions and human-judgment organizational questions so assessor variance on subjective items is directly measured rather than excluded.

### Adjudication
- Raw ratings from each assessor are cryptographically hashed and locked in a sealed intake store **before** any cross-rater discussion.
- Primary agreement statistics are computed strictly on locked **pre-adjudication** ratings.
- Disagreements exceeding 1 maturity level on a question or 10 points on a dimension enter a separately logged adjudication review with a third independent reviewer; adjudicated scores are reported only as secondary diagnostics.

### Uncertainty, Missingness, and Reporting Thresholds
- **Ordinal question levels (`L0`–`L5`):** Quadratic-weighted Cohen's $\kappa$ (for pairs) and Krippendorff's $\alpha$ (ordinal, supporting missingness and >2 raters).
- **Continuous composite and dimension scores:** Two-way random-effects, absolute-agreement intraclass correlation $\text{ICC}(2,1)$.
- **Uncertainty:** 95% stratified bootstrap confidence intervals (2,000 resamples), exact pair counts, and full missingness/unrateable counts reported alongside point estimates.
- **Preregistered Acceptance Thresholds:** Lower bound of the 95% CI $\ge 0.70$ for ordinal agreement and $\ge 0.75$ for $\text{ICC}(2,1)$.
- **Mandatory Disclosure:** Null, mixed, or adverse findings must be published in full; disagreements and unrateable items are never dropped.

---

## 3. Study 2 (P3-18): Matched Longitudinal Incident Outcome Protocol

**Objective:** Test whether baseline AMC scores (`T0`) predict real-world production incident rates, detection/resolution speed, and cost variance over longitudinal observation windows.

### Cohort & Power
- **Target Sample:** `n = 50` analyzable organizations to detect $r \ge 0.40$ (two-sided, $\alpha = 0.05$, power $= 0.80$) or an equivalent adjusted incident-rate ratio.
- **Recruitment Target:** `n = 70` organizations to absorb up to 30% attrition without post-hoc recruitment extensions.
- **Observation Windows:** `T+90`, `T+180`, and `T+365` days post-`T0` baseline.

### Matched Baseline & Confounders
- Every cohort participant receives a pinned `T0` assessment under `2026.12.13-r230`.
- Higher-maturity and lower-maturity baseline strata are matched prior to outcome observation on: industry sector, agent autonomy tier, organization/team size, and baseline production request volume.
- **Preregistered Confounders:** team size, industry sector / regulatory regime, agent complexity and autonomy tier, production request volume and exposure hours, underlying model provider/version changes during the window, and concurrent security/observability tooling changes.

### Independently Reviewed Outcomes
1. **`OUT-SEC` (Security Incidents):** Independently reviewed confirmed prompt-injection, unauthorized tool action, or data-egress incidents per 10,000 agent sessions.
2. **`OUT-REL` (Unplanned Downtime & Failure Rate):** Independently reviewed severity-1/severity-2 outages and customer-reported agent failures normalized by exposure hours.
3. **`OUT-OPS` (MTTD & MTTR):** Median and IQR minutes from incident onset to detection and verified remediation.
4. **`OUT-COST` (LLM Cost Variance):** Absolute and directional percentage variance between approved monthly budget and actual billed spend.

### Missingness, Privacy/Consent/Hold Floor (G23), and Stop Rules
- **Missingness:** Retain every recruited organization in an intention-to-observe disposition table. Primary analysis uses multiple imputation (MAR) paired with preregistered MNAR worst-case sensitivity bounds for attrited or decommissioned agents.
- **Privacy, Consent, and Legal Hold Floor (G23-Aligned):**
  - Pseudonymized study IDs only in study packets; participant identities and signed consent forms live in a separate access-controlled ledger.
  - Informed consent, residency boundaries, retention schedules, and legal holds must be active before ingesting any live record.
  - Participant names, email addresses, API keys/credentials, raw customer PII, and unredacted production prompts are strictly prohibited in study packets.
- **Stop Rules & Prospective Amendments:**
  - Halt ingestion immediately on any privacy, residency, consent, or legal-hold violation.
  - Halt or declare inconclusive if attrition exceeds 45% before `T+180` or if >20% of `T0` baselines fail independent verification.
  - No early stopping for favorable interim significance; interim checks cover data integrity, safety, and recruitment only.
  - Protocol amendments are prospective-only, require a new version and canonical SHA-256 digest, and prohibit post-hoc outcome switching.
- **Reporting Thresholds:** Primary pre-specified adjusted regression at `T+180` and `T+365` with 95% CIs and Benjamini-Hochberg FDR control across secondary outcomes; null or adverse results must be disclosed in full (and if acceptance criteria are not met, revise prospectively and repeat or hold 2.0.0 validity claims).

---

## 4. Provider Qualification Protocol & Transparent Reporting Thresholds

Real-provider qualification follows [`docs/AMC_1512_EVIDENCE_PROTOCOL.md`](AMC_1512_EVIDENCE_PROTOCOL.md):
- **Dated Pilot Disposition Preserved:** The September 8, 2026 local-model pilot recorded **0 qualified passes, 5 qualified failures, and 4 inconclusive trials** (with 6 completed responses) and does **not** qualify as remote-provider evidence. The September 8 scripted-loopback receipt is explicitly excluded from real-provider, human-usability, and answer-quality claims.
- **Sealed Manifest & Minimum Chain:** V2 requires a sealed commit/package/environment manifest, approved remote provider endpoint and model pin, and completion of the `RP-01`–`RP-04` chain with independent useful-result rubric review.
- **Prohibited Substitutions:** Scripted loopback endpoints, vendor/stub fallbacks, unlogged retests, cherry-picked passing subsets, and LLM-judge substitutions for independent human review are rejected.
- **Transparent Reporting:** All attempted cases, failures, and inconclusives must be retained and reported against preregistered criteria.

---

## 5. Analytic Fixtures Are Never Empirical Study Data

The modules `src/score/predictiveValidity.ts` and `src/score/metricValidity.ts` implement statistical calculation utilities and evaluation-pack boundaries—they are **not** empirical validity studies.

`validateEmpiricalStudyDataset` in `src/score/validityPreregistration.ts` enforces fail-closed admission rules:
- Rejects any dataset before independent statistician sign-off (`statisticianSignOff.status !== "signed"` or digest mismatch).
- Rejects any row with `claimKind` of `synthetic_example` or `self_reported`.
- Rejects any row with `dataOrigin` of `analytic_fixture`, `synthetic_example`, `scripted_loopback`, `stub`, or `unit_test`.
- Rejects any observation timestamped prior to `statisticianSignOff.signedAt`.
- Rejects datasets whose row count is smaller than `plannedCaseCount` (preventing silent omission of failed, inconclusive, or dropped cases).

---

## 6. Open Human-Gated Items (Still Open After PR V1)

PR V1 delivers the versioned preregistration manifest, protocol specification, admission/readiness guards, and normalized public claims. The following remain **open** and require human action before V2/V3 execution or G11 closure:

1. **Independent Statistician Sign-Off (Human Gate):** External, conflict-free statistician review and signed digest of `spec/validity/preregistration-v1.json` before observing any study outcomes.
2. **Independent Rater Recruitment (P2-21 / G15 / G20):** Recruiting, vetting, and calibrating independent assessors for blinded paired ratings.
3. **Enterprise Cohort Recruitment & Consent (P3-18 / G15 / G20 / G23):** Recruiting 70 partner organizations (target 50 analyzable) with executed consent, residency, and legal-hold agreements.
4. **Approved Real-Provider Execution (AMC-1512 / V2):** Operator-approved remote provider execution and independent useful-result review.
