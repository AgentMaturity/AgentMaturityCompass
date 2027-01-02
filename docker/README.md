# AMC source container images

Run build commands from the repository root. One Dockerfile builds two targets:

```bash
docker build --target studio -t amc-studio:local .
docker build --target runner -t amc-runner:local .
```

`studio` is also the default target. It starts Studio when no arguments are given; explicit arguments still run `amc <args>`. The `runner` target defaults to `amc --help` and includes Python, Git, curl and jq. The former `Dockerfile.runner` and `deploy/compose/Dockerfile` were replaced by these targets; update scripts that reference those removed files.

```bash
docker run --rm amc-studio:local --help
docker run --rm amc-runner:local --version
docker run --rm --entrypoint python amc-runner:local --version
```

A container starts with an empty home, so no workspace-trust record survives `amc init` there. An agent turn in a container names its consent on the command with `--trust-workspace` (for example `agent-loop run --provider stub --trust-workspace --json "say hello"` after `init`), as `docs/WORKSPACE_TRUST.md` describes for headless hosts and `scripts/container-smoke.mjs` runs.

The source build uses the package-manager version from `package.json` and `pnpm install --frozen-lockfile`, builds the kernel bundle, then packs the npm artifact. A separate stage installs that exact tarball with production dependencies. Final images contain the installed package and its bundled-runtime notices, without the source checkout, private workspace packages or build tools. The tarball checksum is `/opt/amc/artifact.sha256`; npm's installed lockfile is `/opt/amc/package-lock.json`.

The npm production install resolves external dependency ranges when the image is built. The frozen source lock and tarball checksum do not make the entire runtime dependency tree or operating-system image reproducible. Native dependencies are installed for the builder's target platform; qualify each published platform separately.

## Base image pins

Both Dockerfiles start from `node:22-bookworm-slim` pinned by its multi-platform index digest, and `Dockerfile` pins its BuildKit `# syntax=` frontend the same way. One index digest serves linux/amd64 and linux/arm64. The pin date is in the Dockerfile comment; refresh the digests at each release (`docker buildx imagetools inspect node:22-bookworm-slim`) until automated updates exist. `node scripts/check-image-pins.mjs` fails on any `FROM`, `ARG *_IMAGE` default or `# syntax=` line without `@sha256:<64 hex>`. To substitute another reviewed base, pass `--build-arg NODE_IMAGE=node:22-bookworm-slim@sha256:<reviewed-digest>`.

A pinned base does not make the images reproducible: `apt-get` packages are not version-pinned and the npm production install resolves ranges at build time. Each build is a new image; record and deploy its exact ID or registry digest.

Build and qualify each architecture natively, with an explicit platform when the builder can emulate the other:

```bash
docker build --platform linux/arm64 --target studio -t amc-studio:arm64 .
docker build --platform linux/amd64 --target studio -t amc-studio:amd64 .
```

A loaded image holds one platform. The release workflow is written to push each qualified per-architecture image and then join their digests into one multi-platform tag, writing every digest to `image-digests.json`; it has not run yet. Released images are `ghcr.io/agentmaturity/amc-studio` and `ghcr.io/agentmaturity/amc-runner`. Registry publication is still unverified (see `website/publication-status.json`); until it is, build locally. Deploy by digest, for example Helm `--set image.digest=sha256:<digest>`.

## Quickstart image

`docker/Dockerfile.quickstart` installs a published release tarball, not the source tree:

```bash
docker build -t amc-quickstart -f docker/Dockerfile.quickstart .
docker run -it --rm amc-quickstart            # interactive quickscore
docker run --rm amc-quickstart --version
```

It uses the same pinned Node 22 base and runs as UID/GID 10001 with `/workspace` as its working directory. `AMC_VERSION` selects the GitHub release and `AMC_TGZ_SHA256` is that tarball's SHA-256 from the release `SHA256SUMS` (for 1.1.1 also `website/install-channel.json`). The build stops when the hash is empty or does not match. Build another release only with its own hash:

```bash
docker build -f docker/Dockerfile.quickstart \
  --build-arg AMC_VERSION=<version> --build-arg AMC_TGZ_SHA256=<sha256 from SHA256SUMS> -t amc-quickstart .
```

## Studio with persistent state

Create three local secret files in `deploy/compose/secrets/` before starting: `amc_vault_passphrase.txt`, `amc_owner_username.txt`, and `amc_owner_password.txt`. Supply your own values; the `.example` files are templates. These local files are excluded from the Docker build context. Make mounted files readable to UID 10001 while protecting access on the host.

```bash
docker run --rm \
  -p 3210:3210 -p 3211:3211 -p 3212:3212 \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges --stop-timeout 40 \
  --tmpfs /tmp \
  -v amc_state:/home/amc/.config/amc/state \
  -v amc_control_checkpoints:/workspace \
  -e AMC_CONTROL_CHECKPOINT_DIR=/workspace/control-checkpoints \
  -e AMC_BOOTSTRAP=1 \
  -e AMC_BIND=0.0.0.0 \
  -e AMC_CORS_ALLOWED_ORIGINS=http://localhost:3212,http://127.0.0.1:3212 \
  -e AMC_ALLOWED_CIDRS=127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16 \
  -e AMC_VAULT_PASSPHRASE_FILE=/run/secrets/amc_vault_passphrase \
  -e AMC_BOOTSTRAP_OWNER_USERNAME_FILE=/run/secrets/amc_owner_username \
  -e AMC_BOOTSTRAP_OWNER_PASSWORD_FILE=/run/secrets/amc_owner_password \
  -v amc_data:/data/amc \
  -v "$(pwd)/deploy/compose/secrets/amc_vault_passphrase.txt:/run/secrets/amc_vault_passphrase:ro" \
  -v "$(pwd)/deploy/compose/secrets/amc_owner_username.txt:/run/secrets/amc_owner_username:ro" \
  -v "$(pwd)/deploy/compose/secrets/amc_owner_password.txt:/run/secrets/amc_owner_password:ro" \
  amc-studio:local
```

Studio defaults to bootstrap mode and stops if bootstrap fails. Keep the same data volume and vault secret across restarts. For an already initialized workspace, `AMC_BOOTSTRAP=0` skips bootstrap. Secret values are supplied only at runtime. The example allows private-network client addresses through Docker networking; narrow `AMC_ALLOWED_CIDRS` to your deployment. LAN pairing and authentication remain enabled; open `http://localhost:3212/console` and follow the pairing flow. Native and A4 routes admit only the bind host or the browser origins in `AMC_CORS_ALLOWED_ORIGINS` (`src/studio/nativeAdmission.ts`); under `--bind 0.0.0.0` the bind host is `http://0.0.0.0:3212`, so list every origin you open the console from, such as a LAN address (`scheme://host[:port]`, no path, no trailing slash), or native routes answer `403 NATIVE_HOST_DENIED`.

The image owns `/data/amc`, `/data/notary`, `/workspace`, and the 0700 home `/home/amc` as UID/GID 10001. Named volumes inherit the image directory ownership on first use. Host bind mounts must already be writable by that user. On the read-only root filesystem, the state volume (`/home/amc/.config/amc/state`: anti-rollback marks and key-set recovery copies) and the checkpoint volume (`/workspace`, with `AMC_CONTROL_CHECKPOINT_DIR=/workspace/control-checkpoints`: signed firewall, guardrail, legal-hold and compiled-control checkpoints) are the only writable paths besides `/data/amc` and `/tmp`. Keep all three volumes together across restarts, backups and rollbacks. Never mount a volume under a tmpfs at `/home/amc`: Docker creates the nested mount point as `root:root 0755`, and Studio refuses an AMC home that is not owner-only. An existing volume owned by a different UID needs an operator-managed ownership adjustment before startup; the entrypoint does not run as root or change host permissions. `--stop-timeout 40` gives Studio time to drain and seal its session on `docker stop`.

The image's HEALTHCHECK probes `/healthz` and `/readyz` over HTTP with a bounded in-process timeout (8 s per request; interval 30 s, timeout 10 s, start period 120 s, 5 retries). It covers the entrypoint's single-workspace `amc studio start`; a container running `amc host` (multi-workspace mode) is not probed by it. `amc studio healthcheck` is the CLI probe for operators. Explicit CLI mode, such as `amc-studio:local notary start ...`, bypasses Studio bootstrap; disable the Studio healthcheck for long-running non-Studio commands. TLS Compose does this for its notary service.

## Compose

The HTTP and TLS definitions both build the canonical `studio` target and mount runtime secrets:

```bash
docker compose -f deploy/compose/docker-compose.yml up -d --build
# TLS/notary setup also needs the additional secrets described in deploy/compose/README.md.
docker compose -f deploy/compose/docker-compose.tls.yml up -d --build
```

The TLS/notary stack has an additional pre-existing listen-address qualification gap documented in [the Compose guide](../deploy/compose/README.md); the shared Studio smoke disables notary and does not qualify that stack.

The convenience `docker/docker-compose.yml` also builds locally. Registry publication remains a separate verification; these commands do not require an unverified public image.

### Check a deployed task

For the optional `verify` profile, create a separate user with only `OPERATOR` in the running workspace. Use `amc user add --username <name> --role OPERATOR --password-file <private-file>`. Put that name and password in `deploy/compose/secrets/amc_probe_username.txt` and `amc_probe_password.txt`. Use `amc pair create --ttl 10m` inside Studio and save only the new digits in `amc_pairing_code.txt` in the same directory. Restrict access to these files to the operator and the container user. Pin the monitor key before testing. Run `docker compose -f docker/docker-compose.yml --profile verify run --rm amc-verify`. Each run needs a fresh code. Run `amc user revoke <name>` after the last check and retire the credentials.

## Qualification

After building both local targets on a Linux Docker engine:

```bash
node scripts/container-smoke.mjs \
  --studio-image amc-studio:local --runner-image amc-runner:local \
  --out tmp/container-smoke.json
```

The check creates and removes its own temporary containers, volumes and runtime secret files. It checks non-root execution, native SQLite, private-workspace absence, bundled-runtime notices, default Studio startup, anonymous refusal/authenticated access, persistent restart, and keyless tool runs with cold signed-ledger and request-reconstruction verdicts. Runner verification uses separate containers against a persistent workspace. It does not call real providers or publish images. Docker CI invokes this check before its publication steps.

Studio's gateway seals its session during orderly shutdown. The check therefore stops its disposable Studio container before invoking both cold verifiers from fresh containers with networking disabled and only the vault secret mounted. It repeats verification after restart, then confirms that an abrupt shutdown leaves an unsealed session which both verifiers reject. Live health and completed evidence verification are separate checks.

Requested image references are resolved to immutable image IDs before any runtime check. The receipt retains these IDs, verifier results and cleanup outcomes; failed cleanup fails the check while remaining cleanup is still attempted. Source tests and archive inspection do not replace Linux execution, and a result applies only to the tested images and architecture. Image packing uses `npm pack --ignore-scripts`; the independent prepack/release gate still has to pass before release.

Implementation references: [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/), [pnpm 10 Docker recipes](https://pnpm.io/10.x/docker), and [Compose build targets and contexts](https://docs.docker.com/reference/compose-file/build/).
