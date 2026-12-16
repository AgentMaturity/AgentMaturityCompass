# Migration Runbook (Data + Config Safety)

Use this checklist when upgrading AMC versions that may impact data, signatures, policy files, or runtime config.

---

## SQLite ledger version 21

The first writable open builds a session index for recording and checking events in the order they arrived.
It preserves the original events, timestamps and signatures. SQLite serializes writers during the build.
Schedule a maintenance window, pause writers and measure build time and free space on a restored copy of
your largest ledger first. Keep the backup from step 2. Older builds with the downgrade guard refuse writable opens of a newer ledger.
To roll back, restore that backup into a separate workspace with the earlier build. Preserve the newer
workspace and reconcile any later activity before switching traffic.

## Signed captures and development captures

Before upgrading, pause writers, back up the whole workspace and run `amc blobs verify` in the signed workspace.
Keep a separately protected copy of your last verified receipts and public keys. Repeat the check on the
restored workspace after upgrading. For encrypted blobs, AMC matches the original path and payload hash
to the signed content index, even after retention clears the live path. It reads retained SQLite evidence,
the local JSONL session log when present, and the PostgreSQL session chain when selected in this workspace.
Keep the PostgreSQL driver and the private connection file available for this check. Restore the data
and the workspace together. Legacy plaintext files have a separate hash check when present.

Before the first signed write in a process and after another writer changes the index, the default
writer checks the existing chain and these retained references. The provider-backed writer checks
them before every append. Both refuse an incomplete record or a blank line inside the index.
This can detect an older index and signature when the newer ledger survives. If someone
rolls back both together, or the file has no ledger reference, you need independent evidence of the last
accepted state. A signature by itself cannot establish freshness.

Locked development runs with `AMC_NO_SIGN=1` now use `.amc/unsigned/blobs/index.jsonl`. Their encrypted
files stay under `.amc/blobs/`. They have no durable signature and do not become signed evidence when
you unlock the vault. A signed check covers the signed records only. It reports an unsigned-only workspace
as unverified.

If a previous build left an unsigned entry in the signed index, or a write stopped between the row and
its signature, preserve the failed workspace. Do not truncate the index or sign it again to clear the
error. Compare the ledger and receipts with a separately retained checkpoint. Restore the last verified
backup into a separate workspace, or start a fresh signed workspace and retain the old material for review.
An old role key can still verify a historical record. To extend the index, AMC requires a key authorized
for artifact signing.

## 1) Pre-migration checks

```bash
amc status
shasum -a 256 .amc/keys/monitor_ed25519.pub   # the monitor fingerprint: record it outside the workspace
amc verify all --json --expect-monitor <monitor sha256>
amc maintenance stats
```

The 1.1.1 CLI has no `--expect-monitor`; on 1.1.1 run `amc verify all --json` without it. In the current source
build and from 2.0.0, `verify all` without a monitor pin (this flag, `AMC_EXPECTED_MONITOR_FINGERPRINT` or a trust
list) reports the ledger UNANCHORED and exits 1.

Record current:
- AMC version
- workspace path
- active mode (`owner` / `agent`)
- latest verification output location

---

## 2) Backup and restore drill (mandatory)

Create signed encrypted backup:

```bash
amc backup create --out .amc/backups/pre-migration-<ts>.amcbackup
amc backup verify .amc/backups/pre-migration-<ts>.amcbackup --pubkey <recorded-auditor.pub>
```

Restore to isolated path and verify:

If the workspace's key records carry a named workspace id, as they do for a workspace created at a path that ends in `workspaces/<id>`, a restore into a plain folder such as `/tmp/amc-restore-<ts>` is refused before anything is written there, and the message names the id. Restore into a path that ends in `workspaces/<id>` instead, for example `/tmp/amc-restore-<ts>/workspaces/<id>`, and use that path in place of `/tmp/amc-restore-<ts>` in the commands below. See `docs/BACKUPS.md`, Restore Behavior.

```bash
amc backup restore .amc/backups/pre-migration-<ts>.amcbackup --to /tmp/amc-restore-<ts> --pubkey <recorded-auditor.pub>
```

Expected: restore succeeds and key files exist under the restore path.

---

## 3) Prepare release artifact

Prefer signed bundle verification before apply:

```bash
amc release verify /path/to/amc-<version>.amcrelease --pubkey <published-release-signing.pub>
```

If verification fails, stop.

---

## 4) Apply upgrade

- Deploy new binary/container image
- Keep rollout progressive (single workspace/canary first)
- Watch health endpoints:
  - `/healthz`
  - `/readyz`

---

## 5) Post-migration verification

Run immediately after upgrade:

```bash
amc verify all --json --expect-monitor <monitor sha256>
amc retention verify
amc transparency verify
```

If using notary/trust hardening:

```bash
amc trust status
```

Expected: no signature/integrity failures.

---

## 6) Failure and rollback criteria

Rollback immediately when:
- `amc verify all` reports integrity/signature failures
- readiness remains unhealthy beyond agreed SLO window
- critical operator workflows fail (`run`, `verify`, `backup verify`)

Rollback steps:
1. Revert deployment to last known-good release
2. Restore verified pre-migration backup if needed
3. Re-run verification suite
4. Escalate incident with evidence report and version delta

---

## 7) Change record (required)

Capture in incident/release note:
- from-version -> to-version
- backup file + hash
- restore drill result
- post-migration verify result
- rollback required (Y/N)
- owner sign-off
