# Back up and restore the reference deployment

Backups are signed by the workspace auditor key and encrypted with `AMC_BACKUP_PASSPHRASE_FILE`. SQLite files use consistent online snapshots (P2-09). If a Studio turn advances its task descriptor, blob records, human audit, or pairing records while a backup is being prepared, the CLI takes a fresh snapshot, with up to four attempts in total. Each attempt checks the original authority and destination. File removals, changes outside those Studio records, and failures after publication begins are terminal. If writes exhaust the attempts, run the backup again during a quiet interval.

The deployment probe submits one task. A backup can append an audit record during verification. If Studio reports only that the ledger changed during the check, the probe reads the closed task again and requests a fresh verification. The task, session and closed revision must still match. The probe records `verificationAttempts` and stops after three attempts or the timeout. A trust failure, a changed task, or an unavailable refresh fails the check. A verified prefix still leaves the named live sessions open.

1. Record the source policy before backup. For BR-1, use a disposable rehearsal workspace with an enabled, signed firewall policy. In that source workspace, set `AMC_EXPECTED_MONITOR_FINGERPRINT` to the independently recorded pin. Confirm that `amc firewall status --json` reports a trusted, committed policy. Save the mode, revision and SHA-256 from `rollout.currentPolicy` with the backup and checkpoint inventory. Keep a separate trusted copy of that inventory. A pin alone or an empty checkpoint archive cannot establish this result.

    While the workload runs, use `amc backup create --workspace /data/amc --out <file>` in the Studio pod. Copy it off the volume. (check BR-1) The chart has no values key for the backup passphrase: feed it on stdin into a file in `/tmp` and delete it in the same command, so it never reaches argv, a values file or the volume:

    ```bash
    kubectl -n <ns> exec -i deploy/<fullname> -c amc-studio -- sh -c 'umask 077; cat > /tmp/amc-backup-pass; cd /data/amc && AMC_BACKUP_PASSPHRASE_FILE=/tmp/amc-backup-pass AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc backup create --workspace /data/amc --out /tmp/amc-backup.amcbackup >&2 && cat /tmp/amc-backup.amcbackup; status=$?; rm -f /tmp/amc-backup-pass /tmp/amc-backup.amcbackup; exit $status' < ./backup-passphrase.txt > ./amc-<ts>.amcbackup
    ```

    The bundle does not contain the signed-control checkpoints, which the chart keeps on the state claim (`<amcHomeState.mountPath>/control-checkpoints`, by default `/home/amc/.config/amc/state/control-checkpoints`). Archive them with the bundle:

    ```bash
    kubectl -n <ns> exec deploy/<fullname> -c amc-studio -- tar -czf - -C /home/amc/.config/amc/state control-checkpoints > ./amc-control-checkpoints-<ts>.tgz
    ```

    If the sibling `control-checkpoints.shards` exists on the state claim, include it as a second path in the archive. Restore both paths together. See [checkpoint storage and upgrades](../../runbooks/GUARDRAIL_CONTROL_STATE.md#checkpoint-storage-and-upgrades).

    Keep the firewall, guardrails, legal holds and compiled controls unchanged from the source policy check through the end of the checkpoint archive. Check the source policy again. If a control changed, repeat the policy check and both captures. Keep the two files and the inventory together.

    These Helm forms ran on a throwaway kind cluster on 2026-11-09 ([What was run](#what-was-run)); the Compose forms are in [COMPOSE.md](COMPOSE.md#backup).
2. Prepare a new isolated namespace with the same image, only the required vault and backup secrets, and an empty workspace volume. Mount that volume at `/data` so the target `/data/amc` does not exist yet. Use `/tmp` as the working directory. Restore the checkpoint archive and any sibling shards to the private state claim first. Mount it at the original location. Restoring a workspace without its checkpoint archive leaves every signed control that requires a checkpoint failing closed. Extract only a trusted archive into the empty, isolated state claim.

    ```bash
    kubectl -n <ns> exec -i <recovery-pod> -- tar -xzf - -C /home/amc/.config/amc/state < ./amc-control-checkpoints-<ts>.tgz
    ```

    Mount the policy store at `/home/amc/.config/amc/state`. Set `AMC_CONTROL_CHECKPOINT_DIR=/home/amc/.config/amc/state/control-checkpoints`. Check the owner and permissions on the separate state claim. Keep the original volume and any newer machine records intact.

    In the recovery pod, run `amc backup verify <file> --checkpoint-workspace /data/amc --pubkey <auditor.pub> --json` with the passphrase file set. Use an auditor key recorded separately from the backup. A standalone archive with signed journals fails this check. (check BR-1)
3. Initialize a separate operator workspace such as `/data/.operator` outside the target on the same staging filesystem. The restore commits by renaming the staged directory. Keep the target absent until restore. Supply the independently saved monitor fingerprint through `AMC_EXPECTED_MONITOR_FINGERPRINT`. Run `amc backup restore <file> --workspace <operator> --to /data/amc --pubkey <auditor.pub>`. Keep the source's absolute path because it is part of the signed checkpoint identity.
4. Inspect any `RESTORE_WARNING.txt`. Before any further write, run `amc verify --json --require-head-anchor` in `/data/amc` with the same monitor pin. Require exit zero, `ok: true` and a checked, matched head at the restored event count. Inspect session seals and any gaps. Confirm that the evidence before the restore audit is a prefix of the source chain and `PRAGMA integrity_check` returns `ok`. Check the policy again with the same monitor pin. Require the same trusted, committed policy, mode, revision and SHA-256. If any recovery check fails, keep the copy offline and preserve it for diagnosis. Treat temporary accounts as active. After successful verification, revoke temporary probe accounts on the isolated copy and check their status. (BR-1)
5. **Prepare the runtime volume before restarting.** The Helm chart mounts the workspace claim at `/data/amc`. A claim containing `amc/.amc` would put the database one directory too deep. With Studio stopped and the recovery workspace idle, copy the contents of `/data/amc/` including dotfiles to the **root of a separate, empty runtime claim**. Use a consistent filesystem snapshot or an offline copy preserving modes and ownership. Keep the operator on the staging volume. Compare the file inventory and digests between the copy and source. Never overwrite a nonempty claim.
6. Release the mounts. Mount the runtime claim at `/data/amc` and the checked state claim at `/home/amc/.config/amc/state` in a verification pod with the same image, keys, user and environment as Studio. Check for `/data/amc/.amc/evidence.sqlite`. Repeat the pinned verification from step 4 and check the signed control status. Compare the latest event IDs with the earlier report and any intervening probe revocation. Keep Studio stopped on any failure. Only then release the verification pod and point Studio at these exact claims with `bootstrap.enabled=false`. Confirm readiness and run a governed test before routing traffic.
7. Measure recovery using a separate disposable rehearsal namespace and an empty replacement volume. Record RPO and RTO against [RECOVERY_TARGETS.md](RECOVERY_TARGETS.md). Preserve the original and any newer high-water records. (BR-2)
8. In a disposable environment check refusals for a changed backup, missing backup password and an attempted restore into another tenant. Verify the refusal reason, absence of partial results and unchanged tenant data and external controls. (BR-3)

Volume usage: alert on `amc_db_size_bytes` ([MONITORING.md](MONITORING.md)). Evidence that fails verification after a restore: [docs/runbooks/evidence-corruption.md](../../runbooks/evidence-corruption.md).

## What was run

On 2026-11-09, on a throwaway kind cluster (kind v0.33.0, node image `kindest/node` v1.37.0, helm v4.3.0, kubectl v1.37.1) in a colima VM (linux/arm64, Docker 29.5.2, 4 vCPUs, 6 GB) on a shared macOS arm64 host. The image was a build of the follow-up branch (`amc-studio:fu1109`), loaded with `kind load docker-image` and deployed by digest (`scripts/deploy/kind-image-digest.mjs`, `image.requireDigest=true`), with the chart's defaults otherwise (`runAsUser` 10001, `fsGroup` 10001, read-only root, the bootstrap secrets as a projected volume at `/run/secrets`).

- Install: `helm upgrade --install --atomic --wait` succeeded in 15 s. The pod bootstrapped from the projected secret volume: `/run/secrets/amc_vault_passphrase` is a symlink through `..data` to a root-owned file (group 10001, mode 0644) on a read-only tmpfs whose directory mode is 3777. This build reads that file as `AMC_VAULT_PASSPHRASE_FILE` for every command ([VAULT.md](../../VAULT.md)), so `amc firewall enable --mode observe`, run with `kubectl exec` and no passphrase in the environment, published revision 1 with its checkpoint under `/home/amc/.config/amc/state/control-checkpoints`.
- Step 1, as written, while Studio ran: the stdin backup wrote a 225,389-byte bundle in 2 s and left `/tmp` empty; the checkpoint archive held the revision-1 checkpoint and the trust pin.
- Step 2: `amc backup verify --pubkey <artifact-seal.pub> --json` on the host: ok, trusted. The source was then moved to firewall revision 2.
- Step 3, into a new namespace: the `amc-bootstrap` Secret copied in; the chart's two claims (`amc-amc`, `amc-amc-state`) created first, labelled for adoption by the release; a pod with the same image mounting both claims ran `amc backup restore --to /data/amc/.restore --pubkey` (exit 0; one `INFO:` note naming the gateway session open at backup time, no `RESTORE_WARNING.txt`), moved the restored `.amc` to `/data/amc`, and unpacked the checkpoint archive onto the state claim with the `tar -xzf -` line above; that pod was deleted and the chart installed with `bootstrap.enabled=false` (12 s, the claims adopted). On the restored workspace `amc firewall status --json` read `integrity: trusted`, revision 1, mode `observe`, and `amc verify` passed, naming the restored session and the new Studio's gateway session as open.
- The same restore into a third namespace without the checkpoint archive (the negative control): the firewall read `integrity: invalid`, `Signed runtime-firewall-policy uncommitted journal revision 1 exists without a checkpoint`, as step 3 says.

Not run: steps 4 to 6 (the prefix and `PRAGMA integrity_check` comparison, the RPO and RTO measurement, the refusal cases), `helm test`, and any multi-node, cloud or amd64 cluster. The cluster was deleted after the run.

