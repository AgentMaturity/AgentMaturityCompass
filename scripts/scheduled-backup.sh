#!/bin/sh
# Run under a dedicated account. The mount and checkpoint store must belong to this workspace.
set -eu
umask 077
: "${AMC_WORKSPACE:?Set the source workspace}" "${AMC_CONTROL_CHECKPOINT_DIR:?Set a dedicated external checkpoint directory}"
: "${AMC_BACKUP_MOUNT:?Set a private encrypted off-host mount}" "${AMC_AUDITOR_PUB:?Pin the recorded auditor key}"
: "${AMC_BACKUP_PASSPHRASE_FILE:?Set a file readable only by the backup account}"
source_dir=$(cd "$AMC_WORKSPACE" && pwd -P)
store=$(cd "$AMC_CONTROL_CHECKPOINT_DIR" && pwd -P)
mount_dir=$(cd "$AMC_BACKUP_MOUNT" && pwd -P)
case "$mount_dir/" in "$source_dir/"*|"$store/"*) echo "Backup destination must be separate" >&2; exit 1;; esac
# Require an operator-created marker on the volume so a missing mount cannot fall back to a local folder.
test -f "$mount_dir/.amc-backup-volume" || { echo "Backup volume is unavailable" >&2; exit 1; }
staged=$(mktemp -d "$mount_dir/.pending.XXXXXXXX")
amc backup create --workspace "$source_dir" --out "$staged/workspace.amcbackup"
cp -R "$store" "$staged/checkpoints"
if test -d "$store.shards"; then cp -R "$store.shards" "$staged/checkpoints.shards"; fi
AMC_CONTROL_CHECKPOINT_DIR="$staged/checkpoints" amc backup verify "$staged/workspace.amcbackup" \
  --checkpoint-workspace "$source_dir" --pubkey "$AMC_AUDITOR_PUB" --json > "$staged/verification.json"
mv "$staged" "$mount_dir/$(date -u +%Y%m%dT%H%M%SZ)-${staged##*.}"
