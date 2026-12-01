---
"agent-maturity-compass": minor
---

Preregister AMC empirical validity studies (gap G11 / PR V1) and normalize public validity and test-count claims.

- Add `spec/validity/preregistration-v1.json` and `docs/VALIDITY_STUDY_PREREGISTRATION.md` pinning methodology `2026.11.16-r227`, the independent inter-rater agreement protocol (`P2-21`), the matched longitudinal incident outcome protocol (`P3-18`), and provider qualification thresholds (`AMC-1512`), with independent statistician sign-off and recruitment explicitly open.
- Add `src/score/validityPreregistration.ts` with fail-closed validation, readiness checks, and an empirical-dataset admission guard that rejects analytic fixtures, synthetic examples, scripted loopbacks, stubs, unit tests, self-reported rows, pre-sign-off observations, and dropped planned cases.
- Normalize public claims in `whitepaper/AMC_WHITEPAPER_v1.md`, `docs/VALIDITY_FRAMEWORK.md`, and `qa/README.md`, and include `qa/README.md` in `scripts/gen-counts.mjs` managed surfaces.
