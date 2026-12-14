# Upgrade the reference deployment

Every upgrade has an outage. With `strategy: Recreate` the old pod stops before the new one is ready. The harness records the duration in `downtimeMs`.

From chart 0.4.2, a failed bootstrap stops startup. Check the failed Studio container in the new pod from a private terminal. After a restart, use `kubectl logs <new-pod> -c amc-studio --previous`. Confirm both mounted volumes and the bootstrap Secret before retrying.

1. Run the workload fixture and record the ledger head hash, event count and receipt ids. (check UPG-1)
2. Take a backup before upgrading: `amc backup create --out <file>` in the Studio pod with `AMC_BACKUP_PASSPHRASE_FILE` set; copy the file off the volume, and archive the signed-control checkpoints with it as [BACKUP_RESTORE.md](BACKUP_RESTORE.md) step 1 does. RB-2 restores both. (check UPG-1)
3. Upgrade by digest: `helm upgrade amc-rd deploy/helm/amc --reuse-values --set image.digest=sha256:<N> --wait`. (check UPG-1)
4. Confirm the pre-upgrade chain is a byte-identical prefix of the new chain, every migration version appears once, and `PRAGMA integrity_check` returns `ok`. (check UPG-1)
5. Run `helm test` and `scripts/deploy-verify.mjs` again. (check UPG-1)
6. If the new image never becomes Ready (for example a migration throws), the ledger file must be unchanged; run `helm rollback amc-rd <previous revision> --wait`. (check UPG-2)

Chart 0.4.1 changes from 0.4.0: the ConfigMap sets `AMC_CONTROL_CHECKPOINT_DIR` to `<amcHomeState.mountPath>/control-checkpoints` on the state claim, so signed control journals (firewall, guardrails, legal holds, compiled controls) can write their checkpoints; on 0.4.0 the default root was on the read-only root filesystem.

Chart 0.4.0 changes from 0.3.0: the PodDisruptionBudget defaults to `maxUnavailable: 1` (0.3.0 used `minAvailable: 1`, which blocked every drain), and `metrics.*`, `keyProvider.*` and `ledgerEncryption.*` values are new; their defaults render nothing new.
