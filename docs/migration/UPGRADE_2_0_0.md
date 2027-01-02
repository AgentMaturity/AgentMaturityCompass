# Upgrade from AMC 1.1.1 to 2.0.0

Use this checklist after 2.0.0 is published. AMC 1.1.1 is the previous published version; 1.2.0 was not published. For the full set of breaking changes, see the [release notes and per-changeset migration reference](../releases/2.0.0.md#migration-from-111).

## 1. Preserve a rollback copy

1. Stop workspace writers and record `amc --version` and `amc verify all --json` with the old CLI. Keep the verification output as a baseline, not as proof that 2.0.0 trusts the same evidence.
2. Run `amc backup create --out ../before-update.amcbackup` in the workspace with AMC 1.1.1 or the new AMC. The new AMC can [make and check the signed copy](../BACKUPS.md#before-you-update) without updating the older folder. Supply the backup passphrase through `AMC_BACKUP_PASSPHRASE_FILE`. Keep the backup, its passphrase and an independently recorded auditor public key outside the workspace. Verify that you can restore the backup to a separate directory before updating the live workspace.
3. Record the trusted monitor public key fingerprint outside the workspace (for vault-backed signing, `shasum -a 256 .amc/keys/monitor_ed25519.pub` or `sha256sum .amc/keys/monitor_ed25519.pub`). Preserve any separate deployment state and control checkpoints following the [reference backup procedure](../deploy/reference/BACKUP_RESTORE.md).

**Do not run `amc verify --repair` on 1.1.1.** It can delete evidence. Opening the ledger and unlocking the vault with 2.0.0 changes on-disk formats; reinstalling 1.1.1 does not undo those changes.

## 2. Rehearse with 2.0.0 on a restored copy

Install the versioned package for your deployment method and confirm `amc --version` resolves to 2.0.0. Use Node 22 or 24 for npm installations. See [Verify this release](../releases/2.0.0.md#verify-this-release) for package and artifact verification.

Use the monitor fingerprint recorded before the upgrade, not a key offered by the artifact you are verifying. Run `amc verify all --expect-monitor <sha256> --json`. An older workspace can report `INCOMPLETE` for a component whose setup cannot be established; follow the [verification and trust reference](../releases/2.0.0.md#verification-and-trust) rather than assuming the check passed or deleting missing-state records.

| If you use… | Change before switching over |
| --- | --- |
| Vault, signing keys or lease revocations | Set the real vault passphrase before unlocking. Review and explicitly migrate unsigned 1.x key history. Persist AMC home state separately from the workspace. When re-signing a lease revocation list, supply the digest of the bytes you reviewed. See [Vault and signing keys](../releases/2.0.0.md#vault-and-signing-keys) and [Commands and flags](../releases/2.0.0.md#commands-and-flags). |
| Artifact verifiers, imports or CI | Replace embedded keys and caller-selected evidence tiers with independent pins and provenance-based trust. Handle exit 2 as integrity-only and exit 3 as not clean; an explicitly accepted status can still carry `ok: false` on exit 0. Handle `NOT_CONFIGURED` separately from pass/fail and do not treat a missing signature or unavailable check as success. See [Verification and trust](../releases/2.0.0.md#verification-and-trust) and [After the upgrade](../releases/2.0.0.md#after-the-upgrade-steps-a-person-takes). |
| Reports, scoring or Industry Pack automation | Treat `null` or not evaluated as missing measurement, not zero or a pass. Consume the claim and status fields, regenerate reports with control-bound evidence, and re-answer versioned pack questions under their new IDs. Remove entitlement-based score handling. Compare models using two recorded runs rather than model names. See [Results, scores and JSON shapes](../releases/2.0.0.md#results-scores-and-json-shapes). |
| Studio lease clients | Send an explicit agent ID, duration and permission list. For text access, review the server in `GET /leases/status` and send its digest as `destinationSha256`. Use [the Studio request example](../SDK.md). Confirm a text-only request reaches the intended model and that revoking the ID stops the next call. |
| CLI wrappers, MCP, SDKs or Claude Code hooks | Move AMC or runtime environment settings out of `amcconfig.yaml` into the calling environment or supported signed config. Remove badge override flags, refresh reviewed MCP catalog digests, and reinstall existing Claude Code control hooks in control mode. The runtime and SDK client must agree on execution API v1; allow the new result `execution` field. See [Commands and flags](../releases/2.0.0.md#commands-and-flags) and [SDK and execution API](../releases/2.0.0.md#sdk-and-execution-api). |
| Native sessions, gateway or compiled policies | Allow time for the first SQLite history check. Review held memory before accepting it and resolve unknown consequential calls before retrying. Update gateway policy for explicitly intended destinations, review signed request bounds, and recompile and reactivate old plans using signed tools and an active user principal. See [Runtime, gateway and actions](../releases/2.0.0.md#runtime-gateway-and-actions) and [Compiled control plans](../releases/2.0.0.md#compiled-control-plans). |
| Helm | Provision all five bootstrap Secret values before upgrading, retain a chart-managed Secret from chart 0.1.0 before replacing it, and keep `replicaCount: 1`. Replacing a Secret does not re-encrypt an existing vault. Preserve the state claim and review [chart-specific upgrade steps](../KUBERNETES_HELM_DEPLOYMENT.md#upgrade-and-rollback). |

## 3. Cut over or restore

Before switching production, repeat your backup and trust-pin checks and stop old writers. On the upgraded workspace, rerun pinned verification and check the output and exit status. Exercise the reports, session starts, hook health checks and approval workflows your deployment uses before resuming normal traffic.

If you must roll back, stop 2.0.0 writers. Restore the pre-upgrade backup using 1.1.1 in a fresh directory; do not start 1.1.1 against the migrated workspace. For a reference deployment, follow the [rollback runbook](../deploy/reference/ROLLBACK.md) to restore associated state and confirm active stop records before restarting.
