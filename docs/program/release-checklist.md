# Release checklist (weekly train, P1-41)

Copy this block into each release's `RELEASED` record and tick it as you go. The steps follow [RELEASE_CADENCE.md](../RELEASE_CADENCE.md) and [RELEASE_RUNBOOK.md](../RELEASE_RUNBOOK.md); a gate that is red is fixed forward, never waived, and a week that cannot pass is skipped.

```text
Release vX.Y.Z · <YYYY-MM-DD> · operator <name>
[ ] Changesets reviewed: each states its behaviour exactly, in the claim vocabulary; a major has a Sid decision
[ ] docs/releases/X.Y.Z.md reviewed; the weekly-train summary edited by hand
[ ] Version pull request merged: <PR URL>, merge commit <sha>
[ ] CI green on the merge commit, including the release-notes claim-word check: <run URL>
[ ] Tag pushed from a fresh clone: git tag -a vX.Y.Z <sha> -m "AMC X.Y.Z"; git push origin vX.Y.Z
[ ] Release run: check-release-candidate and check-release-notes passed in the gate job: <run URL>
[ ] release environment approved for approve, sign and release, for this version only
[ ] npm: npm view agent-maturity-compass@X.Y.Z version dist.integrity dist.attestations --json; latest = X.Y.Z
[ ] GitHub release has SHA256SUMS, the tarball, amc-X.Y.Z.amcrelease, sbom.cdx.json and image-digests.json
[ ] Signed bundle verifies against the pinned key from the tag (amc release verify ... --pubkey)
[ ] Studio image digests: the post-publish digest equals indexDigest in image-digests.json
[ ] post-publish-verify.yml green: <run URL>; artifacts copied to qualification/<YYYY-MM-DD>-release-X.Y.Z/
[ ] website/publication-status.json records X.Y.Z; installer pins updated if this release moves them: <PR URL>
[ ] Distribution row added to the Monday status (not measured stays "not measured")
[ ] RELEASED record posted
```

For a bad release, follow the [rollback and deprecation policy](../RELEASE_RUNBOOK.md#5-rollback-and-deprecation-policy): deprecate, never unpublish.

## After deploy

After Sid deploys, the watcher runs the public probes from an up-to-date checkout using the confirmed hosted API origin:

```sh
node scripts/check-published-release.mjs --go-live --api-origin "https://<confirmed-api-host>" --out tmp/go-live/receipt.json
```

This checks `/api/health`, the website and its docs manifest, and compares live npm and GitHub latest versions with
`website/publication-status.json`. Omit `--api-origin` only for a public-distribution check; hosted API health then
remains **not evaluated**. Website revision drift from that dated record is informational; compare the receipt's
live revision with the approved Pages deployment commit before confirming go-live.

After Sid publishes the release, inspect the automatically triggered **Post-publish verify** run for the exact-version
npm install smoke. To run it again, use `gh workflow run post-publish-verify.yml -f version=X.Y.Z` and inspect the
`post-publish-receipt` artifact, including `npm-install-smoke.txt` for the installed CLI version.
