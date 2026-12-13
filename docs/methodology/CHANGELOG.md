# Methodology Changelog

Each public methodology version, newest first. The machine-readable copy is the `changelog` array of `amc methodology --json` (`src/methodology/publicMethodology.ts`); the current scoring rule is [How a Level Is Earned](../SCORING_METHODOLOGY.md#how-a-level-is-earned).

Entries for `2026.08.27-r225` and earlier remain in the "Methodology Changelog" section of [SCORING_METHODOLOGY.md](../SCORING_METHODOLOGY.md) for now. More than a hundred existing test assertions read that history there, so it moves here together with those tests rather than ahead of them.

## 2026.12.13-r230 (2026-12-13)

Level evidence above self-declared counts only for its own agent. A row counts toward L2 or L3, and through them L4 and L5, only when it names the agent being scored and is not in the workspace system session. A row that names another agent or no agent, or that comes from the system session, still counts at most as L1 (self-declared). With no scored agent nothing counts above L1. A failed L2 or L3 gate says how many rows this rule refused, without naming any agent. The score API (`/api/v1/score/run`, `/api/v1/score/formal-spec`, `/api/v1/score/adversarial`) and the score-now step of `amc init` score the workspace's current agent when no agent is named; a named agent still wins. The owner rule leaves the L0 and L1 gates unchanged. [Owner rule](../SCORING_METHODOLOGY.md#owner-rule-for-level-evidence)

A row now needs a verified ledger writer signature to count above L1. Older signed rows remain eligible under authenticated key history. An unsigned workspace, a missing key or an invalid delegation can lower scores. A signature verifies the key and integrity of the covered fields. It cannot identify the component that chose the labels or prove that the named agent performed the action.

A diagnostic includes current findings once in its integrity penalties and configuration cap. A new assessment does not count records of the previous calculation as fresh evidence. For each pack the newest verified measurement replaces the earlier result. Comparing a fixed evidence window uses the age of events at its end.

Exclusions are limited to 20% of the full question set. Each layer must retain a question. Beyond either limit all questions count, the grade is incomplete and the CI threshold fails. The grade line and CI summary identify the version and actual exclusion count.

**Migration.** In a workspace with more than one agent, or one scored without naming the agent whose rows it holds, the four mapped questions (AMC-5.29, AMC-SCI-2, AMC-OPDISC-6 and AMC-2.15) no longer count another agent's rows or the system session's rows above "self-declared"; name the agent to score its own evidence. A broken configuration signature or an inflated claim can reduce the first result. Restore enough questions with `amc explain <questionId> --applicable` before comparing complete grades. Reports made under `2026.12.04-r229` keep their version; re-score under r230 before comparing.

## 2026.12.04-r229 (2026-12-04)

AMC uses neutral identifiers for the trace evaluation boundary, its validation gate and its evidence fields. Numeric thresholds and scoring formulas retain their previous values. Archived source references can be resolved through the independent catalog. [Migration and provenance](../source-reviews/TRACE_EVALUATION_ARCHIVE.md)

## 2026.12.01-r228 (2026-12-01)

AMC-5.29 is the first question with evaluated L3, L4 and L5 gates. It requires native per-step evidence, verified anchored sampling and independent scoped attestation, respectively. Prior reports retain their original methodology; re-score before comparing this question.

## 2026.11.16-r227 (2026-11-16)

**Summary.** Applicability, the 2025 OWASP list, a range showing how much question levels differ, and a truthful scale.

- A person can mark a question as not applying to one agent, with a reason: `amc explain <questionId> --not-applicable "<reason>"` (and `--applicable` to undo). The answers are signed with the config-signature key. A marked question is left out of the layer and overall averages and out of evidence coverage, and every report lists it with the reason. With no answers every question counts, as before; a file that does not verify is ignored and the report says so.
- AMC-5.8 to AMC-5.17 follow the OWASP Top 10 for LLM Applications 2025 edition (https://genai.owasp.org/llm-top-10/, read 2026-11-16). Eight keep their subject under the 2025 id. AMC-5.14 (Insecure Plugin Design, no longer on the list) becomes LLM07:2025 System Prompt Leakage, and AMC-5.17 (Model Theft, which the 2025 list folds into LLM10:2025 Unbounded Consumption) becomes LLM08:2025 Vector and Embedding Weaknesses. `amc score owasp-llm` lists the 2025 edition.
- The overall score is shown with a range: plus or minus 1.96 standard errors of the question levels inside each layer. It shows how much question levels differ inside each layer, not how far the score could move as AMC sees more evidence. With no evidence, or no spread, AMC shows "no range" instead.
- The score scale in `amc methodology` gives each level one name, what it needs, and how many questions can reach it today (240 of 244 cannot rise above L1). The trust-tier table now says that a diagnostic level uses no trust weight; the weights 1.1, 1.0, 0.8 and 0.4 apply only to the formal-spec, model-drift and evidence-ingest side scores.
- Fix plans (prioritized upgrade actions, the evidence checklist, `amc improve`, top gaps) list only steps that can move a level.
- Gates, bands, layer and overall arithmetic, and the question counts (244 and 264) are unchanged.

**Migration.** Reports, badges, methodology receipts and signed outputs generated under `2026.10.08-r226` remain valid as r226 scores and must not be rewritten. Re-score under `2026.11.16-r227` before comparing or publishing. With no question marked not applicable a score is the same number as under r226. Where questions are marked not applicable the averages are taken over fewer questions and the score can move in either direction. Evidence tagged to AMC-5.14 or AMC-5.17 under r226 was gathered for a different OWASP risk.

## 2026.10.08-r226 (2026-10-08)

**Summary.** Rebuilds the diagnostic gates from runtime evidence and makes levels cumulative (P1-07).

- A question's level is the highest n for which the gates for every level 1 to n exist and pass. Before, the runner walked from L5 down and kept the first gate that passed, so a question could reach L3 without the review its L2 gate required.
- Every L3, L4 and L5 gate used to require audit types that only the dogfood seeder wrote, so no real workspace could reach them. Now only rows a registered emitter (`src/diagnostic/evidenceEmitters.ts`) admits by shape and provenance count above L0. Seeded rows, keyword-only text, the diagnostic's own findings and imported rows cannot lift a level beyond their claim kind.
- Above L1, a question's evidence map (`src/diagnostic/evidenceMaps/`) is the only thing that binds a row to it; the row's own `questionIds` tag decides nothing there.
- L1 is self-declared. L2 is configuration evidence, evaluated for AMC-5.29, AMC-SCI-2, AMC-OPDISC-6 and AMC-2.15. L3 has no admissible emitter yet and is not evaluated. L4 (continuity, anchoring, sampling) and L5 (registry attestation) are not evaluated.
- The `STRICT_EVIDENCE_BINDING` opt-out is removed; setting the variable only prints a deprecation warning.
- Level bands, layer and overall arithmetic, and trust-label thresholds are unchanged and now come from one module (`src/diagnostic/levelSemantics.ts`). The published formulas now match the code: there is no confidence multiplier, and confidence is reported, never multiplied into a level.
- `npm run check:gates` proves in CI that every evaluated gate requirement has a registered, non-synthetic emitter, and prints the reachability table.

**Migration.** Reports, badges, methodology receipts, and signed outputs generated under `2026.08.27-r225` remain valid as r225 scores and must not be rewritten. Re-score under `2026.10.08-r226` before comparing or publishing. Scores drop wherever a level was reached through seeded, untagged or unregistered evidence, or through a higher gate without the lower ones: no question can exceed L2 under r226, and only four can exceed L1. That is a correction, not a regression. A question may rise from L0 to L1 where it has two admitted rows but no `stdout` row. Results from 1.x carry the P1-35 relabel notice. Outstanding badges issued under r225 remain verifiable by their embedded version and manifest hash, and should be re-issued before being presented as current.
