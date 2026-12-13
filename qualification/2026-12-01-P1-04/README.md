# P1-04: replay and reconciliation qualification

The compiled Lighthouse finance factory and its owned Unix-socket provider run in separate processes. This qualification uses that shipped opt-in factory and the compiled owner CLI, not a live payment integration. It extends the existing cold-lookup test and adds an operator-resolution case; production code is unchanged.

- **Provider settlement.** A granted payment commits once but its reply is dropped. A pre-aborted reconciliation in a fresh AMC process leaves `outcome_unknown` without provider traffic. Another fresh process settles from one GET, verifies the signed receipt chain and checks the ledger claim is `OBSERVED`. Reconciliation of the settled head makes no request. Submitting the original approval again is denied as `approval_consumed`, with no second POST or commit.
- **Recorder failure and operator settlement.** The payment commits, but the supplied recorder throws. The pipeline refuses a later call, and a fresh pipeline refuses the payment with `blocked_by_unreconciled`. Removing the owned lookup preimage prevents provider lookup and leaves the head unchanged. The compiled `amc action resolve` first files a request without settling; a second invocation with a separately granted two-reviewer approval settles the head. The CLI, verified chain and signed ledger metadata distinguish the resulting `SELF_REPORTED` statement from an observed adapter settlement. The provider sees no requests during resolution and retains exactly one POST and one commit.
- **Cancellation guard control.** Removing `deadline.throwIfAborted()` in a detached checkout makes the existing pre-aborted case call the adapter and advance the receipt when it should stay unknown. No production source on this branch was mutated.

Build first with `pnpm run build`. Then run:

```sh
npx vitest run tests/actions tests/toolPipeline.test.ts tests/lighthouse tests/resumeReconciliation.test.ts
```

The generic resume runner accepts a caller-supplied reconciliation adapter map. The Lighthouse finance factory is opt-in; this packet does not wire a finance adapter into default native CLI/ACP resume, prove recovery behavior of a deployed product, or close G24. P1-03 remains first in review order; the tests here exercise behavior already on the branch base.
