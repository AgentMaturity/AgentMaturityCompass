# Releasing AMC

The [release runbook](RELEASE_RUNBOOK.md) describes the production workflow. Steps 2 through 4 below describe a separate local bundle. Never replace the trusted production public key as part of a rehearsal.

## 1) Create a changeset

```bash
npm run changeset
```

Commit the generated `.changeset/*.md` file in your PR.

## 2) Prepare a release key

Initialize release signing metadata:

```bash
amc release init
```

To write a private key file:

```bash
amc release init --write-private-to .amc/release/keys/release-signing
```

For CI, provide one of:
- `AMC_RELEASE_SIGNING_KEY_FILE`
- `AMC_RELEASE_SIGNING_KEY` (base64 of PEM)

## 3) Build and pack release bundle

```bash
amc release pack --out dist/amc-<version>.amcrelease
```

Bundle contents include:
- npm tarball
- CycloneDX SBOM
- dependency license inventory
- provenance record
- secret scan report
- signed manifest + public key

## 4) Verify offline

```bash
amc release verify dist/amc-<version>.amcrelease --pubkey <published-release-signing.pub>
```

`--pubkey` takes one key; the bundle's own `keys/release-signing.pub` never vouches for it. To pin release keys through a signed trust list instead:

```bash
amc release verify dist/amc-<version>.amcrelease --trust-list <trust-list.json> --trust-root <root key sha256>
```

## 5) Tag-driven GitHub release

The version workflow in `.github/workflows/npm-publish.yml` prepares a version pull request. Only a `v*.*.*` tag push starts `.github/workflows/release.yml`. Re-run the existing tag workflow for a retry. It checks the candidate commit, builds and packs once, records the package digest, SBOM and licences, runs the full release gate, and rehearses publication of the tarball. The protected release jobs sign the bundle and verify it against `trust/amc-release-signing.pub`. Publication uses that gated tarball. Follow `.github/workflows/post-publish-verify.yml` and confirm the installed version and digest before reporting success.

## 6) Operational runbooks (required)

Before cutting a release, execute:
- [`docs/RELEASE_RUNBOOK.md`](./RELEASE_RUNBOOK.md)
- [`docs/MIGRATION_RUNBOOK.md`](./MIGRATION_RUNBOOK.md)

These define required backup/restore drills, post-release verification, and rollback triggers.

## Key Rotation

Generate a new release keypair and distribute the new public key to verifiers:

```bash
amc release init --write-private-to /secure/path/release-signing
```

Do not commit private keys.
