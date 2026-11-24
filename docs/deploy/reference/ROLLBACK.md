# Roll back the reference deployment

Before starting an older image, verify on an offline copy that it reads the checkpoint layouts in use and recognizes the expected active kill records. An image that reads only the legacy flat directory cannot enforce a stop that survives solely in a sharded mirror. Keep the workload stopped until a compatible image or a verified offline migration makes those records visible.

1. Without a schema change: `helm rollback amc-rd <revision> --wait`. Run the governed turn again; the chain before the rollback must remain a prefix of the chain after it, so receipts issued earlier still bind events that exist unchanged. (check RB-1)
2. Across a migration: an older AMC refuses a ledger a newer AMC migrated (`ledger schema version <n> is newer than this AMC; restore the pre-upgrade backup or upgrade AMC`, the P2-09 downgrade guard). The pod does not become Ready. (check RB-2)
3. To go back anyway, restore the pre-upgrade backup taken in [UPGRADE.md](UPGRADE.md) step 2 (check RB-2):
    1. `kubectl scale deploy/<fullname> --replicas=0` and wait for the pod to go.
    2. Start a tool pod on the same workspace and state claims with the older image and the `amc-bootstrap` Secret.
    3. `amc backup restore <file> --to /data/amc/.restore --pubkey <auditor.pub>` (a fresh directory, never `--force` over the live workspace, so stale SQLite WAL files cannot meet the restored database).
    4. Replace `/data/amc/.amc` with `/data/amc/.restore/.amc`.
    5. Replace the signed-control checkpoints on the state claim with the archive taken with that backup ([BACKUP_RESTORE.md](BACKUP_RESTORE.md) step 1). Remove stale journal checkpoints while retaining every `kill-switch` directory and its contents, including post-backup stops and signed releases in legacy or sharded workspace locations. `kubectl -n <ns> exec -i <tool pod> -- sh -c 'mkdir -p /home/amc/.config/amc/state/control-checkpoints && find /home/amc/.config/amc/state/control-checkpoints -depth -mindepth 1 ! -name kill-switch ! -path "*/kill-switch/*" \( ! -type d -o -empty \) -delete && tar -xzf - -C /home/amc/.config/amc/state' < ./amc-control-checkpoints-<ts>.tgz`. Without this step, a control published after the backup leaves its journal `truncated behind checkpoint revision <n>`, and that control fails closed. Re-apply the control changes made after the backup.
    6. Use the rollback image to check the restored checkpoints and active kill records at the original workspace path before deleting the tool pod and scaling back to 1.
4. Confirm `PRAGMA integrity_check` returns `ok`, the chain equals the pre-upgrade chain, and a governed turn passes. (check RB-2)

For Compose, the image switch and the restore are in [COMPOSE.md](COMPOSE.md#rollback), rehearsed by `scripts/deploy/compose-rehearsal.mjs`; the container-level drill (`scripts/deploy/rollback-drill.mjs`) uses `docker run`. See [docs/runbooks/amc-service-down.md](../../runbooks/amc-service-down.md) when Studio does not come back.
