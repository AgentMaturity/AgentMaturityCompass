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
amc retention status --workspace "$WORKSPACE"
amc retention run --workspace "$WORKSPACE" --dry-run
amc retention run --workspace "$WORKSPACE"
amc retention verify --workspace "$WORKSPACE"
```

### Protected SQLite guard cutover and legacy custody

1. Stop workspace writers and readers, including guard emitters and backup jobs. Inventory the legacy guard database and its `-wal`, `-shm`, and `-journal` files, the live ledger and its sidecars, older signed retention segments, pre-restore directories, backup bundles, and external or volume snapshots. Record each source workspace, applicable evidence/blob/guard holds, and the preservation destination. Treat unknown ownership or unverifiable holds as held.
2. Before changing or moving anything, preserve required copies on admitted encrypted storage with restricted access. Keep SQLite databases and their sidecars together; a WAL may contain committed records absent from the database file. Record digests and custody, and verify the copy before relying on it. Keep legacy signed archives, manifests and signatures byte-for-byte. Protected migration refuses a workspace with plaintext retention archives, even on encrypted storage; stop and arrange an approved archive migration rather than removing or rewriting proofs to get past the refusal. Do not restore an old plaintext snapshot over the protected workspace.
3. Sign the protected ops policy and run `amc evidence-stores encrypt` from the selected workspace. With writers still stopped, run `amc evidence-stores parity --workspace "$WORKSPACE"`; use `backfill --workspace "$WORKSPACE"` in that command group only for missing consolidated rows, then rerun parity. Investigate divergent rows rather than discarding either copy. Run `amc evidence-stores cutover --workspace "$WORKSPACE"` only after parity. A hold, a broken chain or a busy WAL checkpoint can prevent the signed cutover record; resolve the refusal before restarting. A missing or invalid record disables guard storage on the protected profile, not just the legacy copy.
4. After cutover the consolidated encrypted guard store is authoritative. Verify the signed cutover record, guard hash continuity and decision receipts, and run retention dry-run and verification. Protected guard retention preserves the latest chain anchor and never touches the frozen legacy store. Move the frozen legacy database and its sidecars out of active storage only under the approved custody procedure. Protected backup refuses an in-scope plaintext guard copy, even for a workspace with a signed cutover record.
5. Do not auto-delete any held record, sidecar, or snapshot. Compliance approves custody, release and any later disposal; an AMC delete must be storage-admitted and pass the owning workspace's deletion gate. Multi-source backups inherit all source holds. Do not treat backups as caches or run unmanaged `rm` against them. For external storage use its owner-approved hold, release and disposal controls, and record that evidence separately. SQLite compaction and acknowledged WAL truncation on the active database are not proof of physical-media erasure.

## 3) Backup / Restore

Create and verify encrypted signed backup:

```bash
amc backup create --workspace "$PWD" --out .amc/backups/latest.amcbackup
amc backup verify .amc/backups/latest.amcbackup --pubkey <recorded-auditor.pub>
```

Restore drill:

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
amc blobs reencrypt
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
