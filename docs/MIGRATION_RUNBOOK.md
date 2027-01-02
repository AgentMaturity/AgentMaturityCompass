# Migration Runbook (Data + Config Safety)

Use this checklist when upgrading AMC versions that may impact data, signatures, policy files, or runtime config.

---

## Before you open the folder with the update

**Make a copy first.** Keep the working AMC program and its version number. Stop Studio, jobs and all writers.
Keep a private, offline copy of the entire stopped folder, including hidden files, at a separate location.
Keep your existing AMC home, checkpoints, trusted public keys and passwords available separately.
Never reset the computer's record of the latest evidence to make a copy pass.

When AMC warns that the earlier version cannot open the updated folder, choose **Back**.
Run the displayed command in that folder. The new AMC can [make and check the signed copy](BACKUPS.md#before-you-update) without updating the folder.
Save it under a new name outside the folder. Check the copy before returning to choose **Go on**.
Services, containers, scripts without a terminal, CI and `--yes` print the warning and continue.
Make the copy before starting them.

AMC updates the ledger on its first writable open. The session index keeps original events, times and signatures.
Plan time and disk space for it. Updating key history also changes what the earlier program can read.
Use the earlier AMC only with the pre-update copy. Once you save a new kind of chat, the earlier AMC
can refuse the entire chat list on this computer. Work done after the copy stays in the updated folder.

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

## 1) Check and copy with the earlier program

These steps use the earlier AMC for its checks. If you already installed the new AMC, follow [Before you update](BACKUPS.md#before-you-update) first.

Run these commands from the original workspace in one terminal. Use a private, unused sibling directory
on a protected volume. Keep a second copy off the machine. Unlock the vault and supply the backup password
as described in [Backups](BACKUPS.md). Keep the same password for verification and recovery.

```bash
original="$PWD"
safe="$(mktemp -d "$(dirname "$original")/amc-before-update.XXXXXXXX")"
amc --version
amc status
cp .amc/keys/auditor_ed25519.pub "$safe/auditor.pub"
monitor="$(shasum -a 256 .amc/keys/monitor_ed25519.pub | cut -c1-64)"
printf '%s\n' "$monitor" > "$safe/monitor.sha256"
amc backup create --help
```

Compare both public keys with records you trust. Stop on any mismatch or failed check.
For AMC 1.0.0 and 1.1.1 use the following commands. The stopped copy below also gives the earlier
restore command the original public keys it reads from the working directory.

```bash
amc verify all --json
amc backup create --out "$safe/before.amcbackup"
amc backup verify "$safe/before.amcbackup" --pubkey "$safe/auditor.pub"
cp -Rp "$original" "$safe/stopped"
```

If help requires a workspace, use this sequence instead. Keep the original path for signed controls.

```bash
export AMC_EXPECTED_MONITOR_FINGERPRINT="$monitor"
amc verify all --json
amc backup create --workspace "$original" --out "$safe/before.amcbackup"
amc backup verify "$safe/before.amcbackup" --pubkey "$safe/auditor.pub" --checkpoint-workspace "$original"
```

## 2) Rehearse the return before updating

For the 1.0.0 and 1.1.1 commands, leave the stopped copy untouched except for this restore.
Use a fresh destination each time. Keep any named workspace ending in `workspaces/<id>` as described in [Backups](BACKUPS.md).

```bash
cd "$safe/stopped"
amc backup verify "$safe/before.amcbackup" --pubkey "$safe/auditor.pub"
amc backup restore "$safe/before.amcbackup" --to "$safe/rehearsal"
cd "$safe/rehearsal"
amc status
amc verify all --json
cd "$original"
```

For the workspace option, use an initialized operator workspace on the same filesystem.
Follow [the recovery procedure](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/ROLLBACK.md) for the original path and checkpoints.
An inspection restore in another folder can exit 2. Keep that copy offline.
Check the original records, decisions, agent names, scores and active stops before continuing.
The archive can predate the audit entry for its own creation.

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

Use the monitor fingerprint saved above. Run `amc doctor`. If it requests key history review,
follow [Existing workspaces](KEY_HISTORY.md) for monitor, auditor, lease and session.
Review each file and independently confirm any earlier keys before approving them. Then run

```bash
export AMC_EXPECTED_MONITOR_FINGERPRINT="$(cat "$safe/monitor.sha256")"
amc status
amc verify all --json
amc doctor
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

Stop all writers. Preserve the updated workspace and the verification output. Account for later
activity and stops before resuming work. Select the saved earlier program and confirm its version with
`amc --version`. For the tagged versions, repeat step 2 with `"$safe/return"` in place of
`"$safe/rehearsal"`. Stay in that recovered directory after verification. Use it only after all checks
pass and the owner has reconciled newer work. For path-bound controls use the original-path recovery
procedure above. Never point the old service at the updated store.

---

## 7) Change record (required)

Capture in incident/release note:
- from-version -> to-version
- backup file + hash
- restore drill result
- post-migration verify result
- rollback required (Y/N)
- owner sign-off
