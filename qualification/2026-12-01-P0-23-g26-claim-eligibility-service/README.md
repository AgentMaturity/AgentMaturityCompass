# G26 — one claim-eligibility service

This is evidence for strategic gap G26 in `docs/program/gaps.json`. The record stays open until a merged SHA can be recorded. The tested source and exact commands are in [receipt.json](receipt.json).

## What was still open at base 380e4bcdc

P0-22 and P0-23 had already moved every surface onto `evaluateClaimEligibility`, and Industry Packs are free, so the paid gate in the historical title is gone. Three parts were still open:

- The stored-run claim was assembled four times (CLI `runClaimEnvelope`, MCP `agentRunClaim`, API `resultEnvelope`, Studio `studioStoredRunReport`), and the API differed: it labelled an unsealed or tampered run, and an unsealed 1.x run, as an unbound result.
- The pack score and its claim were assembled separately by the CLI, two MCP tools and Studio.
- `src/audit/reviewerIndependence.ts` (committed since; exported, used by no surface) accepted any decision value and any truthy second-review decision, and was not connected to the signed approval engine.

## Change

`src/claims/claimEligibilityService.ts` is the one service: `storedRunClaim`, `industryPackClaim` and `reviewForClaim` (Review state from `reviewStatusFor`, the signed review records; independent only with a verified independence receipt). All four surfaces call it. The reviewer-independence receipt now refuses an unknown decision, a decision time that is not a date, and a rejected or escalated second review on a high-risk approval, and exposes `reviewerIndependenceEvidence` for the service. See `docs/CLAIM_KINDS.md#one-service`.

## Before and after

| Run | Result |
| --- | --- |
| Base, `tests/claims/claimSurfaceParity.test.ts` stored-run cases | 3 of 5 failed: the API's answer for current-unsealed, current-tampered and legacy-unsealed runs differed from the CLI, MCP and Studio |
| Candidate, same file | all passed; all four surfaces equal the CLI's base answer |
| Candidate, focused claim, surface, parity and reviewer suites | 49 files, 1,830 tests passed |
| Candidate, whole suite locally in CI's eight shards | 44,497 passed, 92 failed, 85 skipped; no failure comes from G26 (receipt.json notes) |

Intended difference: for those three runs the API now gives the stored-run claim (evidence untrusted, or the 1.x legacy notice) instead of an unbound result (evidence incomplete). The claim kind (self-reported) and result (not evaluated) are unchanged on every surface. No surface prints `independently_reviewed` yet.
