# Operations Runbook (Production)

This runbook is for post-launch AMC operation with verifiable controls.

## 1) Upgrade Procedure

1. Build + test candidate:
   ```bash
   pnpm install --frozen-lockfile
   npm test
   npm run build
   ```
2. Roll deployment (compose/helm).
3. Verify runtime:
   ```bash
   amc studio healthcheck
   amc doctor --strict --json
   amc verify all --json --expect-monitor <monitor sha256>
   ```
   `<monitor sha256>` is `shasum -a 256 .amc/keys/monitor_ed25519.pub`, recorded outside the workspace when it was
   created. Without that pin (or `AMC_EXPECTED_MONITOR_FINGERPRINT`, or a trust list), the ledger check reports
   UNANCHORED and `verify all` exits 1.
   To run it on a schedule, with the exit codes to alert on and what it cannot see, follow [Scheduled verification](DEPLOYMENT_CHECKLIST.md#scheduled-verification).
4. Verify trust and transparency state:
   ```bash
   amc trust status
   amc transparency verify
   amc transparency merkle root
   ```

## 2) Retention Lifecycle

Use signed retention controls (dry-run first):

```bash
amc retention status
amc retention run --dry-run
amc retention run
amc retention verify
```

## 3) Backup / Restore

Create and verify encrypted signed backup:

```bash
amc backup create --workspace "$PWD" --out .amc/backups/latest.amcbackup
amc backup verify .amc/backups/latest.amcbackup --pubkey <recorded-auditor.pub>
```

Restore drill:

If the workspace's key records carry a named workspace id, as they do for a workspace created at a path that ends in `workspaces/<id>`, a restore into a plain folder such as `/tmp/amc-restore` is refused before anything is written there, and the message names the id. Restore into a path that ends in `workspaces/<id>` instead, for example `/tmp/amc-restore/workspaces/<id>`, and use that path in place of `/tmp/amc-restore` in the commands below. See `docs/BACKUPS.md`, Restore Behavior.

```bash
amc backup restore .amc/backups/latest.amcbackup --workspace <operator-workspace> --to /tmp/amc-restore --force --pubkey <recorded-auditor.pub>
AMC_WORKSPACE_DIR=/tmp/amc-restore amc verify all --json --expect-monitor <monitor sha256>
```

## 4) Maintenance Tasks

```bash
amc maintenance stats
amc maintenance vacuum
amc maintenance reindex
amc maintenance rotate-logs
amc maintenance prune-cache
```

## 5) Encryption-at-Rest Key Lifecycle (blobs)

```bash
amc blobs key init
amc blobs verify
amc blobs key rotate
amc blobs reencrypt --from <old version> --to <new version>
```

## 6) Vault/Signing Key Rotation

```bash
amc vault rotate-keys
```

If using containerized secret files, rotate mounted secrets and restart controlled workloads.

## 7) Metrics and SLO Monitoring

```bash
amc metrics status
curl -fsS http://127.0.0.1:9464/metrics
```

Track:
- API and bridge request latency/error rate
- readiness failures
- evidence storage growth (db/blob/segments)
- backup age and verification status
- retention throughput and failures

## 8) Incident / DR Baseline

If integrity checks fail:
1. Freeze change paths (owner/operator controls only).
2. Preserve artifacts and logs.
3. Run:
   - `amc verify all --json --expect-monitor <monitor sha256>`
   - `amc transparency verify`
   - `amc trust status`
4. Restore from last known-good `.amcbackup` if recovery is required.

## Evidence Pointers

- CLI surfaces: `src/cli.ts`
- Retention: `src/ops/retention/`
- Backup: `src/ops/backup/`
- Maintenance: `src/ops/maintenance/`
- Metrics: `src/ops/metrics/`
- Transparency log + merkle: `src/transparency/`
- Trust mode + notary checks: `src/trust/`, `src/notary/`
