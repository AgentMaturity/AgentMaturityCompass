# Run AMC with Docker Compose (single host)

Status in D-03 vocabulary: **documented; not qualified**. A deployment is "qualified within scope S, versions V, window W" only with the receipts and agreed recovery targets [TOPOLOGY.md](TOPOLOGY.md) describes; no Compose deployment has them. What was run, and where, is listed under [What was run](#what-was-run). Recovery cadence, RPO and RTO are Sid's to agree in [RECOVERY_TARGETS.md](RECOVERY_TARGETS.md); this runbook does not set them.

Stacks, all built from the root `Dockerfile` `studio` target:

| Stack | File | Use |
|---|---|---|
| TLS | `deploy/compose/docker-compose.tls.yml` | The single-host stack for live users: Caddy terminates TLS on `AMC_TLS_PORT` (default 8443) with a private CA (`tls internal`), Studio and the notary stay on the internal network. Named volumes `amc_data`, `amc_state`, `amc_control_checkpoints`, `amc_notary_data`, `caddy_data`. |
| HTTP | `deploy/compose/docker-compose.yml` | Loopback or a private network only: ports publish on `AMC_PUBLISH_ADDRESS` (default `127.0.0.1`). Volumes `amc_data`, `amc_state`, `amc_control_checkpoints`, scoped to the Compose project (`<project>_amc_data`, ...). |
| Source | `docker/docker-compose.yml` | The same Studio for a source checkout, with the one-shot `verify` profile. Service `amc-studio`. |

Every command below runs in `deploy/compose` and is written for the TLS stack (`-f docker-compose.tls.yml`, service `amc-studio`); for the HTTP stack use `-f docker-compose.yml` and service `studio`, and for the source stack run from the repository root with `-f docker/docker-compose.yml` and service `amc-studio`. Keep three volumes together through every backup, upgrade and rollback: the workspace (`/data/amc`), the state volume (`/home/amc/.config/amc/state`: this machine's anti-rollback marks and key-set recovery copies) and the signed-control checkpoint volume (`/workspace`, `AMC_CONTROL_CHECKPOINT_DIR=/workspace/control-checkpoints`). Never run `docker compose down -v`: it deletes them.

## Install

1. `cp .env.example .env`, then set in `.env`:
    - `AMC_TLS_HOST` (TLS stack): the exact hostname or IP clients use, without scheme, port or path.
    - `AMC_STUDIO_IMAGE`: leave `amc-studio:local` for the first build; it names the image every later upgrade and rollback switches.
    - `AMC_EXTRA_ORIGINS`: any further browser origins (`scheme://host[:port]`, no path), for example a LAN address. The stack's own origin is always admitted.
    - `AMC_PUBLISH_ADDRESS` (HTTP stack): keep `127.0.0.1` unless clients on other machines must reach it; the CIDR gate is not a bind restriction.
2. Create the secret files under `secrets/` from the `.example` templates, each with your own value, readable by uid 10001 and nobody else you do not trust: `amc_vault_passphrase.txt`, `amc_owner_username.txt`, `amc_owner_password.txt`, `amc_backup_passphrase.txt`, and for the TLS stack `amc_notary_passphrase.txt` and `amc_notary_auth_secret.txt`. Compose refuses to start while one is missing.
3. Build and start: `docker compose -f docker-compose.tls.yml up -d --build` (HTTP: `docker compose up -d --build`). The image's build step needs about 4 GB of free memory for `tsc`. Record the image you run: `docker image inspect --format '{{.Id}}' amc-studio:local`. `--build` is for this first build only: Compose tags the image it builds with the `AMC_STUDIO_IMAGE` name, so once `.env` names a release tag or an image id, never run `docker compose up --build`. A newer checkout's code would take the recorded tag, and the image you would roll back to would lose it (`docker image prune` then deletes it). Build each release with `docker build -t` and start it with `up -d --no-build`, as under [Upgrade](#upgrade-n-1-to-n).
4. Wait for `docker inspect --format '{{.State.Health.Status}}' amc-studio` to read `healthy` (HTTP: `docker compose ps studio`). The healthcheck probes `/healthz` and `/readyz` every 30 s after a 120 s start period.
5. TLS: export only the public CA certificate and trust it in each client: `docker compose -f docker-compose.tls.yml cp caddy:/data/caddy/pki/authorities/local/root.crt ./amc-local-ca.crt`, then `curl --cacert ./amc-local-ca.crt https://<AMC_TLS_HOST>:<AMC_TLS_PORT>/readyz`.
6. Pin the monitor key before anyone relies on a verdict: `docker compose -f docker-compose.tls.yml exec amc-studio sha256sum /data/amc/.amc/keys/monitor_ed25519.pub`, keep the value outside the host, put it in `.env` as `AMC_EXPECTED_MONITOR_FINGERPRINT=<sha256>` (uncomment the line `.env.example` ships) and run `up -d --no-build` again. Until it is set, native-task verdicts are unanchored and do not count as verified. Keep the line commented until you have the value: an empty `AMC_EXPECTED_MONITOR_FINGERPRINT=` is no pin (every `amc` command reads it as unset; Studio's entrypoint unsets it too, and the Compose files pass the variable only when it is set).
7. Pair and sign in: the containers run in LAN mode, so `/auth/login` answers 403 until the browser claims a one-time pairing code. Mint one with `docker compose -f docker-compose.tls.yml exec -w /data/amc amc-studio sh -c 'AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc pair create --ttl 10m'`, enter it on the pairing page, then sign in as the owner. Every device pairs once.

Sizing: the two `deploy/compose` Studio services are limited to `AMC_STUDIO_CPUS` CPUs (default 2) and 2 GB of memory with a 512 MB reservation, because the backup and verify commands you run inside the container share its cgroup. Docker refuses to create a container whose CPU limit exceeds the host's CPU count, so on a 1-vCPU host set `AMC_STUDIO_CPUS=1` in `.env`. The Helm chart's values (1 CPU, 2 Gi limit, 200m and 512 Mi requests) are a cluster value with a scheduler. Measured values are listed under [What was run](#what-was-run).

## Backup

If `/workspace/control-checkpoints.shards` exists, include `workspace/control-checkpoints.shards` in the volume archive below. Preserve both layouts and all emergency stops when comparing checkpoints.

A backup is two files taken at one moment with Studio stopped: the signed bundle of the workspace, and an archive of the state and checkpoint volumes, which the bundle does not contain. The signed-control journals (firewall, guardrails, legal holds, compiled controls) live in the workspace and their checkpoints in the checkpoint volume. A control published between the two copies would leave that control failing closed after a restore, so neither copy is taken while Studio runs; Studio is down for the length of the two commands. A running Studio also changes files while `tar` reads them (GNU tar then exits 1).

`amc backup create` writes a signed bundle encrypted with `AMC_BACKUP_PASSPHRASE_FILE` (the `amc_backup_passphrase` secret). It runs in a one-off container of the Studio service, in the workspace, with the vault passphrase exported from its file inside `sh -c` (images built from this release also read the mounted secret themselves, [VAULT.md](../../VAULT.md); the export keeps the commands working with older images), and writes to `/tmp`, the service's tmpfs, which goes away with the container: a bundle never lands inside the next bundle and never stays on the volume it protects. `docker compose cp` cannot read a tmpfs, so the command streams the bundle to your machine.

TLS stack:

1. Stop Studio, and name the pair once: `docker compose -f docker-compose.tls.yml stop amc-studio`, then `ts=$(date -u +%Y%m%dT%H%M%SZ)`.
2. Create the bundle and stream it out (the CLI's own messages go to stderr):

    ```bash
    docker compose -f docker-compose.tls.yml run --rm --no-deps -T -w /data/amc --entrypoint sh amc-studio -c 'AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc backup create --workspace /data/amc --out /tmp/amc-backup.amcbackup >&2 && cat /tmp/amc-backup.amcbackup' > ./amc-$ts.amcbackup
    ```

    A non-zero exit means no usable bundle: delete the output file and read the message.
3. Archive the state and checkpoint volumes through the same service, which uses each stack's real volume names:

    ```bash
    docker compose -f docker-compose.tls.yml run --rm --no-deps -T --entrypoint tar amc-studio \
      -czf - -C / home/amc/.config/amc/state workspace/control-checkpoints > ./amc-volumes-$ts.tgz
    ```

4. Start Studio: `docker compose -f docker-compose.tls.yml start amc-studio`. Keep `amc-$ts.amcbackup` and `amc-volumes-$ts.tgz` together: a restore needs both.
5. Record `/data/amc/.amc/keys/artifact-seal.pub` and the monitor fingerprint from a separate trusted source at installation. Verify the bundle with the backup passphrase and `amc backup verify ./amc-<ts>.amcbackup --checkpoint-workspace /data/amc --pubkey <recorded artifact-seal.pub> --json` in an isolated container with access to the matching checkpoint archive. Signed control history requires the original absolute path.

HTTP stack: the same commands with `-f docker-compose.yml` and service `studio`. The source stack mounts no backup secret, so its step 2 feeds the backup passphrase on stdin (its `/tmp` holds 64 MB):

```bash
docker compose -f docker/docker-compose.yml run --rm --no-deps -T -w /data/amc --entrypoint sh amc-studio -c 'read -r AMC_BACKUP_PASSPHRASE; export AMC_BACKUP_PASSPHRASE; AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc backup create --workspace /data/amc --out /tmp/amc-backup.amcbackup >&2 && cat /tmp/amc-backup.amcbackup' < ./backup-passphrase.txt > ./amc-$ts.amcbackup
```

`/tmp` is a tmpfs: without a size it may grow to half the host's memory, and its pages count against the Studio container's 2 GB memory limit; the source stack sets `size=64m`. For a workspace whose bundle does not fit, an owner-signed ops-policy change that adds `.amc/backups` to `backups.excludePaths`, followed by `--out /data/amc/.amc/backups/<file>`, is the alternative; copy the bundle off the host the same way.

## Upgrade (N-1 to N)

1. Record the current image: `grep AMC_STUDIO_IMAGE .env` and `docker image inspect --format '{{.Id}}' <that value>`. Keep that image: `docker image prune` deletes an untagged rollback image.
2. Back up as above: the bundle and the volume archive, with Studio stopped.
3. Build the new image from the new checkout: `docker build --target studio -t amc-studio:<git sha> .` (repository root), then `docker image inspect --format '{{.Id}}' amc-studio:<git sha>`.
4. Set `AMC_STUDIO_IMAGE=amc-studio:<git sha>` (or the image id) in `.env`. Change it there, never as a one-shot prefix on the command line: the next `up -d` would revert it.
5. `docker compose -f docker-compose.tls.yml up -d --no-build`. The volumes stay; only the containers are replaced. Studio has 40 s (`stop_grace_period`) to drain and seal its session.
6. Verify:
    - `curl --cacert ./amc-local-ca.crt https://<AMC_TLS_HOST>:<AMC_TLS_PORT>/readyz` answers 200.
    - `docker compose -f docker-compose.tls.yml exec -w /data/amc amc-studio sh -c 'AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc doctor --strict --json'`.
    - `amc verify all --json --expect-monitor <sha256>` in the same way. While Studio runs, the ledger check passes and names Studio's own gateway session as open (`1 session open: <id> (gateway; last signed activity … min ago)`); that is not an error. A run without the vault passphrase reports the payloads as not evaluated and exits 1, so keep the `AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")"` prefix.
    - For one governed turn, create a separate workspace account with `amc user add --username <name> --role OPERATOR --password-file <private-file>`. Keep that name and password in `secrets/amc_probe_username.txt` and `secrets/amc_probe_password.txt`. Use a new pairing code for each run. The probe stops before submission if the account has any other role. After checking the result, run `amc user revoke <name> --yes` and retire the files.
    - Run `NODE_EXTRA_CA_CERTS=./amc-local-ca.crt node ../../scripts/deploy/governed-turn-probe.mjs --base-url https://<AMC_TLS_HOST>:<AMC_TLS_PORT> --username-file secrets/amc_probe_username.txt --password-file secrets/amc_probe_password.txt --pairing-code-file <file with a fresh pairing code> --ready-timeout-ms 60000`. It exits 0 on `verified` or `verified-prefix`.

## Upgrade from 1.1.1

The 1.1.1 HTTP stack (`git show v1.1.1:deploy/compose/docker-compose.yml`) ran service `studio` **as root** from `/app` (`node dist/cli.js`), with the workspace in the project volume `amc_data` (`<project>_amc_data`; from `deploy/compose` the default project is `compose`, so `compose_amc_data`; confirm with `docker volume ls --filter label=com.docker.compose.volume=amc_data`). The 2.0.0 image runs as uid 10001 on a read-only root and cannot read a root-owned volume. The 1.1.1 TLS stack already ran the root `Dockerfile` as uid 10001 with the global volumes `amc_data` and `amc_notary_data`; skip step 3 there.

1. On the running **1.1.1** stack, record the monitor fingerprint (`docker compose exec studio sha256sum /data/amc/.amc/keys/monitor_ed25519.pub`) and take the signed backup 1.1.1 requires (it refuses without a backup passphrase), feeding the backup passphrase on stdin so it never reaches argv:

    ```bash
    docker compose exec -T -w /data/amc studio sh -c 'read -r AMC_BACKUP_PASSPHRASE; export AMC_BACKUP_PASSPHRASE; AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" node /app/dist/cli.js backup create --out /tmp/amc-1.1.1.amcbackup >&2 && cat /tmp/amc-1.1.1.amcbackup; status=$?; rm -f /tmp/amc-1.1.1.amcbackup; exit $status' < ./backup-passphrase.txt > ./amc-1.1.1-$(date -u +%Y%m%dT%H%M%SZ).amcbackup
    ```

    Never run `amc verify --repair` on 1.1.1. Read [docs/releases/2.0.0.md](../../releases/2.0.0.md), "Migration from 1.1.1", and [docs/MIGRATION_RUNBOOK.md](../../MIGRATION_RUNBOOK.md) before the next step: once 2.0.0 unlocks the vault, 1.1.1 cannot read it.
2. `docker compose down` (never `down -v`).
3. HTTP stack only, once: `docker run --rm -v compose_amc_data:/data/amc alpine:3.20 chown -R 10001:10001 /data/amc` (use your project's volume name).
4. Check out 2.0.0, create the new secret file `secrets/amc_backup_passphrase.txt`, set `AMC_BOOTSTRAP=0` in `.env` (the workspace exists), and start the 2.0.0 stack: `docker compose up -d --build`. The state and checkpoint volumes are created empty.
5. Follow the release notes' migration steps (key history migration, the monitor pin as `AMC_EXPECTED_MONITOR_FINGERPRINT`), then verify as in [Upgrade](#upgrade-n-1-to-n) step 6.

These steps are documented and were not run: no 1.1.1 Compose stack was available for the 2026-11-08 run.

## Rollback

Before starting an older image, verify on an offline copy that it reads the checkpoint layouts in use and recognizes the expected active kill records. An image that reads only the legacy flat directory cannot enforce a stop that survives solely in a sharded mirror. Keep the workload stopped until a compatible image or a verified offline migration makes those records visible.

1. Set `AMC_STUDIO_IMAGE=<previous image>` in `.env` and run `docker compose -f docker-compose.tls.yml up -d --no-build`. The volumes stay; never `down -v`.
2. Across a ledger migration the older image refuses the newer ledger (`ledger schema version <n> is newer than this AMC; restore the pre-upgrade backup or upgrade AMC`, the P2-09 downgrade guard, as in [ROLLBACK.md](ROLLBACK.md) step 2) and never becomes healthy. That is the designed outcome, not a fault.
3. To go back anyway, restore the pre-upgrade backup with the older image:
    1. `docker compose -f docker-compose.tls.yml stop amc-studio`.
    2. Inspect the matching, trusted volume archive in a fresh private directory. Use a separate recovery machine when the source host is untrusted. Verify the archive source and digest before extracting. Check the recorded policies, key revocations and `kill-switch` entries, including sibling shards. Leave the live state volume untouched. If newer records exist, preserve them and reconcile them with the owner before proceeding.

        ```bash
        mkdir -m 700 ./amc-review && tar -xzf - -C ./amc-review < ./amc-volumes-<ts>.tgz
        ```

    3. For the named TLS volumes, set `AMC_STUDIO_IMAGE` and `AMC_EXPECTED_MONITOR_FINGERPRINT` in `.env` from the original trusted installation. The offline service in `docker-compose.recovery.yml` has no network. It mounts the workspace volume at `/data`, the original state volume at its usual path and the current control checkpoints read-only. This leaves `/data/amc` free and keeps a separate operator on the same filesystem. The service refuses missing volumes. Copy the original public key to `./artifact-seal.pub` and substitute the timestamp for `<ts>`.

        ```bash
        docker compose -f docker-compose.recovery.yml run --rm --no-deps -T \
          -v "$PWD/artifact-seal.pub":/in/artifact-seal.pub:ro amc-recovery -eu -c '
          umask 077
          test -d /data/.amc && test ! -e /data/amc && test ! -L /data/amc || exit 1
          cat > /tmp/restore.amcbackup
          export AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")"
          amc backup verify /tmp/restore.amcbackup --checkpoint-workspace /data/amc --pubkey /in/artifact-seal.pub --json
          mkdir /data/.operator
          (cd /data/.operator && AMC_WORKSPACE_DIR=/data/.operator amc init --trust-boundary isolated)
          amc backup restore /tmp/restore.amcbackup --workspace /data/.operator --to /data/amc --pubkey /in/artifact-seal.pub
          cd /data/amc
          amc verify --json
          ' < ./amc-<ts>.amcbackup
        ```

        If the checkpoint archive differs from the current controls, verification can refuse the backup. Preserve the refusal. For the HTTP or source stacks use their actual named volumes and passphrase files in an isolated tool container with the same layout. Never run the TLS recovery service against unrelated data.

    4. Follow [the offline checks and owner decision](ROLLBACK.md) before moving anything. Require the correct pre-upgrade chain, all current controls, a clean restore and a checked, matched `headAnchor`. An earlier end of the evidence history needs human review. Preserve the original `/data/.amc` privately before putting the candidate `/data/amc/.amc` in its place. Keep the operator and the original copy outside the active workspace before restarting. Perform the next check with the normal mount layout.

    5. Keep Studio stopped for the complete-ledger check. Set the shell variable `pin` from the monitor fingerprint recorded before the upgrade. Run the previous image as a one-off container on the restored workspace.

        ```bash
        docker compose -f docker-compose.tls.yml run --rm --no-deps -T -w /data/amc --entrypoint sh amc-studio \
          -c 'AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc verify all --json --expect-monitor "$1"' sh "$pin"
        ```

        Continue only after exit 0 and PASS for both `ledger-hash-chain` and `ledger-trust-root`. The check runs before Studio can open a new gateway session, which older images require for complete verification.
    6. `docker compose -f docker-compose.tls.yml up -d --no-build`. Check TLS readiness, run `amc doctor --strict`, and run a governed turn as in [Upgrade](#upgrade-n-1-to-n) step 6. The turn must verify against the pinned monitor. When you check the signed controls, `docker compose -f docker-compose.tls.yml exec -w /data/amc amc-studio amc firewall status --json` must not report `"integrity": "invalid"` or `"controlIntegrity": "invalid"` (`trusted`, or `uninitialized` for a control the workspace never published).

An older backup cannot recover later ledger rows by itself. Preserve the newer records, revocations and accepted key sets. See [key recovery](../../KEY_LIFECYCLE.md) and [the version 2 migration notes](../../releases/2.0.0.md).

The image-switch rehearsal in `scripts/deploy/compose-rehearsal.mjs` runs image A, then B, then A again on one Compose project through `AMC_STUDIO_IMAGE`, with READY, a pairing code and one governed turn per phase. Use the steps above for the backup restore and complete-ledger check. A stop at the downgrade guard when A comes back after B is recorded as the documented outcome; a guard on the first deploy or on B fails the rehearsal. It refuses a project that already has containers or volumes, so it never touches a running deployment, and it never runs `down -v`; `--cleanup` then removes only the volumes the run created.

## TLS for a public hostname

Documented; not run; not qualified. The TLS stack issues its certificate from Caddy's private CA. For a public hostname, edit `Caddyfile` in one of two ways:

- An operator certificate: bind-mount it (for example `./certs:/certs:ro` on the `caddy` service) and replace `tls internal` with `tls /certs/<host>.crt /certs/<host>.key`.
- ACME: remove `tls internal`, publish port 80 as well as 443 (`"80:80"` on `caddy`), and point the public DNS name at the host.

Three statements an operator must accept:

1. The certificate key must be readable by the uid Caddy runs as (root in the official image) with mode 0600: the service drops every capability, so even root in the container has no `DAC_OVERRIDE` to read a file it does not own.
2. Studio admits a client only when its address, taken from `X-Forwarded-For` (`AMC_TRUSTED_PROXY_HOPS=1`), is inside `AMC_ALLOWED_CIDRS`; the default is the private ranges and loopback. A public audience needs the operator to list its client ranges there, keeping `127.0.0.1/32` for the in-container healthcheck. `0.0.0.0/0` is not recommended. Widening it is the operator's security decision.
3. LAN pairing still applies: every device claims a pairing code before it can sign in.

## A4 Forge

A4 Forge's generated Compose overlay targets the HTTP stack's `studio` service and pins its image by tag, so it bypasses `AMC_STUDIO_IMAGE` and does not apply to the TLS stack. The generated Helm plan's `helm upgrade -f values.a4-<releaseId>.yaml` line must be run with `--reuse-values` added, or the release loses `image.digest` and the monitor pin. Both are A4 follow-ups, stated here as limits.

## What was run

On 2026-11-08, in a colima VM (linux/arm64, Docker 29.5.2, 4 vCPUs, 6 GB) on a shared macOS arm64 host whose load average stayed between 24 and 36. One image was built from this repository (`docker build --target studio`, 262 s, `sha256:6ea064c8...`); every Compose run used it.

- Container smoke (`scripts/container-smoke.mjs`, Studio in this layout: state and checkpoint volumes, no tmpfs home): 19 of 19 checks passed. READY 12 s after start; a signed firewall control and `high-water.json` survived the restart; both cold verifiers held. `docker stats`: 216.8 MiB after READY, 422.6 MiB at 143% CPU while the firewall command ran in Studio's cgroup.
- Rehearsal, HTTP stack, A = B = that image: all three phases passed; each governed turn returned `verified-prefix`.
- Rehearsal, HTTP stack, A = an older build (`amc-studio:drill-held`, `sha256:27c085d4...`), B = that image, then A again: all three phases passed with the containers replaced (READY 9.0, 12.1 and 9.0 s after each `up`); each governed turn returned `verified-prefix` naming only the running session, so every graceful stop had sealed the previous one. The downgrade guard did not trigger: the two builds share the ledger schema.
- TLS stack (`caddy:2.8@sha256:226d1f05...`, pulled once, anonymously, that day): the notary was healthy after about 5 s and Studio after about 15 s; `/readyz` through Caddy with the exported CA answered 200 READY. After the monitor pin: pairing, sign-in and one governed turn through Caddy (`verified-prefix`; the native-task GETs answered 200). `amc firewall enable`, then `docker compose restart amc-studio`: the control was still enabled and trusted, checkpointed under `/workspace/control-checkpoints`. `docker stats` after READY: Studio 187 MiB, notary 161 MiB, Caddy 12 MiB; during the backup command Studio sampled 297 MiB at 129% CPU.
- Backup in the earlier form (the bundle streamed from the running Studio with `exec`, the volumes archived after a stop), on a fresh TLS stack: the streamed `amc backup create` wrote a 247,641-byte bundle and left nothing in `/tmp` (Studio sampled up to 351 MiB at 107% CPU during it); `amc backup verify --pubkey artifact-seal.pub` on the host passed (trusted). The first attempt, `amc backup create` followed by `docker compose cp` from `/tmp`, failed because `docker cp` cannot read a tmpfs; that is why step 1 streams the bundle. The volume archive held both volumes; taken while Studio ran, tar exited 1 because a file changed during the read, hence the stop before it.
- Rollback restore in the earlier form (the volume archive extracted over the live volumes; no control had changed since the backup, so the run could not show the defect the current step 4 removes), same version, on that stack: Studio stopped, `amc backup restore` from stdin into `/data/amc/.restore` (exit 0; the only warning was the missing seal of the session open at backup time), the `.amc` swap, the volume archive restored, Studio healthy again after about 20 s, and a governed turn `verified-prefix`.
- Healthcheck: 3 min 20 s after that stack first started (Studio recreated at the pin and after the restore), `docker inspect` read `healthy` with a failing streak of 0; of the last five probes one failed, during the post-restore start period, and none exceeded its timeout.

Later on 2026-11-08, in the same VM and with the same image, on the HTTP stack, the Backup and Rollback steps documented on that date were run as written with flat checkpoints:

- Backup: a firewall control was published (revision 1); Studio was stopped; the bundle came from a one-off container (225,578 bytes) and the volume archive followed (37 entries, `tar` exit 0 with Studio stopped); Studio was started again; `amc backup verify --pubkey artifact-seal.pub` passed on the host.
- After the backup, a second firewall change (revision 2), a placeholder file in the kill-switch mirror and a file in the state volume were written: the case in which extracting the archive over the live volumes leaves the firewall failing closed.
- Rollback step 3: bundle restored into `/data/amc/.restore` (exit 0), the `.amc` swap, and step 4's restore with the volumes emptied first (exit 0); Studio healthy after about 10 s and `/readyz` 200. `amc firewall status --json`, run as step 5 writes it, read `integrity: trusted`, revision 1, mode `observe`. The revision-2 checkpoint was gone, the kill-switch placeholder was kept, and the state file written after the backup was removed.
- The rehearsal refused that existing project (exit 1, no receipt; the project kept running with its volumes), then passed on a new project, A = B: three phases, each governed turn `verified-prefix` and anchored to the pin, which Compose now passes only when it is set; `--cleanup` removed only the run's three volumes.

On 2026-11-09, in the same colima VM (Docker 29.5.2, `docker compose` v5.1.4 run inside the VM), on the TLS stack, the Install, Backup, Upgrade and Rollback steps documented on that date were run as written with flat checkpoints and two images: N-1, the 2026-11-08 build (`amc-studio:live-deploy`, `sha256:6ea064c8...`), and N, a build of the follow-up branch that also fixed the stack (`docker build --target studio`, 119 s with cached layers, `sha256:e807d72d...`):

- The first `up -d` left Caddy stopped: `failed to set up container networking: Address already in use`. Studio joins `amc_edge` before Caddy and had been given Caddy's fixed address `172.16.250.2`, so the stack as shipped served no HTTPS. `docker-compose.tls.yml` now gives Studio an address from `ip_range: 172.16.250.8/29`; everything below ran with that fix, on a fresh set of volumes.
- Install (N-1): Studio healthy 12 s after `up`; the CA exported; `/readyz` through Caddy answered READY; the monitor pin set and the stack recreated; `artifact-seal.pub` recorded; `amc firewall enable --mode observe` published revision 1 (`integrity: trusted`).
- Backup, steps 1 to 5: Studio stopped; the bundle from a one-off container (231,496 bytes); the volume archive (37 entries, `tar` exit 0); Studio started and healthy; `amc backup verify --pubkey artifact-seal.pub` on the host: ok, trusted.
- Upgrade to N, steps 1 and 3 to 6: healthy 13 s after `up`; `/readyz` 200 through Caddy; `amc doctor --strict --json` exit 0; `amc verify all --json --expect-monitor <pin>` exit 0, with `ledger-hash-chain` and `ledger-trust-root` PASS. Both commands also passed with no `AMC_VAULT_PASSPHRASE` in the environment: N read the Compose secret itself (`/run/secrets/amc_vault_passphrase`, uid 10001, mode 0644, a read-only bind in a root-owned 0755 directory). The governed-turn probe was not run in this pass.
- After the backup: firewall revision 2 (`warn`), a placeholder file in the kill-switch mirror, and a file in the state volume.
- Rollback, steps 1 to 3: N-1 set in `.env` and healthy 12 s after `up` (no downgrade guard: the two builds share the ledger schema); Studio stopped; the bundle restored from stdin into `/data/amc/.restore` (exit 0); the `.amc` swap; the volumes emptied and restored (exit 0); healthy 6 s after `up`; `/readyz` 200; `amc doctor --strict` exit 0. `amc firewall status --json`, as step 5 writes it, read `integrity: trusted`, revision 1, mode `observe`: the revision-2 checkpoint was gone, the kill-switch placeholder kept, the post-backup state file removed. `amc verify all` on N-1 exited 1: that older build's ledger check fails on the running gateway's own open session (`only a prefix verified`), which N passes (above).
- `docker stats` after the rollback: Studio 161 MiB, notary 165 MiB, Caddy 46 MiB. The run removed only the containers, networks and volumes it had created.

The Helm stdin backup, checkpoint archive and restore ran on a throwaway kind cluster the same day: [BACKUP_RESTORE.md](BACKUP_RESTORE.md#what-was-run).

Not run: the governed-turn probe and the source stack in the 2026-11-09 pass, the upgrade from 1.1.1, TLS for a public hostname, a downgrade across a ledger migration (no older build with an older schema was available), and any amd64 host.
