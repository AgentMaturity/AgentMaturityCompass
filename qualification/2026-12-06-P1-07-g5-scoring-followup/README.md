# P1-07 / G5: post-merge scoring follow-up

Baseline: `818670c2fd886cbb501c37599058ec4984ce2d71`. The [failed Node 22 CI shard](https://github.com/AgentMaturity/AgentMaturityCompass/actions/runs/47467034032/job/145657942341) reported ten failed tests.

| Failures in the shard | Classification and disposition |
|---|---|
| Three question score explainability assertions | Obsolete wording: AMC-1.1 and AMC-1.3 still cannot reach the affected levels. Require the new provider-specific “Not evaluated” reasons and retain the rest of each signed-evidence assertion. |
| One tuning upgrade plan assertion | Obsolete assumption: AMC-5.29 now has real L3–L5 gates. Test the L3 native receipt requirements and use AMC-2.3 to test an unavailable L3. |
| One delegated approval-mode assertion | Obsolete receipt selection: a native step admission records what the runtime offered, not the execution mode. Select actual tool-decision receipts and still require a simulated child write and no filesystem effect. |
| One assurance test and four provider-validation tests | Left untouched: CI reported an assurance timeout and an in-workspace checkpoint root, respectively, not score or gate assertion failures. |

The baseline reproduced all five stale assertions. Three additional red-to-green tests identified a real remediation regression not tested by the failing shard: the reachable L4/L5 steps in upgrade plans, guides, and score repair hints omitted the signed provider requirements. They now name reviewer-signed sampling bound to a verified checkpoint and an independent scoped attestation from a pinned issuer. No maturity formula, evidence binding, acceptance rule, or signature verifier changed.

The candidate reruns the signed runner fixture and both banks’ reachability tests. The unchanged fixture earns L3 with native evidence, L4 with verified sampling and L5 with independent attestation. A lower issuer sequence returns L4; a broken checkpoint or insufficient days in the signed review window returns L3. Wrong reviewer, scope, expiry, trust, and replay checks remain in place.

The [receipt](receipt.json) records the before-and-after runs and local checks. Test typechecking fails with the same TS2367 in `protectedLedgerProfile.test.ts:97` on baseline and candidate; source typechecking passes. No hosted CI was dispatched for this branch and the full shard was not rerun. This receipt does not close any new gap or qualify a production verifier provider.
