# P0-09 qualification: staged project issuer list

The maintainer tool stages a new, unsigned list containing only AMC's tracked release public key, for the `release` purpose. It does not create a trusted project default. The signing and portable artifact checks use generated fixture keys, not the project release or root private keys.

## Reproduce

```sh
pnpm install --frozen-lockfile && pnpm run build
npx vitest run --disableConsoleIntercept --maxWorkers=2 tests/trust tests/ledgerTrustRootAnchorCli.test.ts tests/verifier/parityWithAmc.test.ts
npm run typecheck && npm run typecheck:tests && npm run lint
npm run check:counts && npm run check:docs-drift && npm run check:architecture-boundaries
npm run check:clean-source && npm run check:freeze && npm run check:qualification
```

The staging regression initially failed because `stage-project` did not exist. The mutation substituted `artifact-seal` for `release` in the staged issuer's purpose through a Node loader; it did not change the checkout. The regression rejected the altered candidate. See [regression and mutation evidence](regression-and-mutation.txt). The normal test run verifies the listed release key, refusal of public-key overrides and output overwrites, and successful verification only after both required fixture roots sign.

The [CLI transcript](cli-transcript.txt) records the fixture verdicts and exits. The bundle, certificate, passport and assurance certificate are checked against a separately authenticated fixture list in a fresh AMC home. Passport verification also uses an independent, initialized consumer workspace because it writes a local transparency audit entry. A release-only purpose cannot admit these artifact issuers. Workspace verification requires separate admission of the monitor for `ledger-row`; no monitor pin is inferred from the workspace. The standalone parity suite checks the same signed-list admission rules, including altered lists.

This is local qualification, not a full repository test run. No real owner signing, root ceremony, project-list publication, public-log submission or release action was performed. [Owner-only distribution steps](../../docs/TRUST_LIST.md#project-issuer-list-staged-not-published) remain pending, and G1 stays open in the gap register.
