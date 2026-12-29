# LAUNCH RUNBOOK (CODE-VALIDATED)

This runbook is aligned to the current CLI surfaces in `src/cli.ts` and deployment assets under `deploy/`.

## Scope and Preconditions

- Node.js `>=20` (the CI test suite runs on `22.x` and `24.x`; `22.x` recommended for production parity)
- Build/test gate is green:

```bash
pnpm install --frozen-lockfile
npm test
npm run build
```

## 1) Local Go-Live (single workspace)

```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
amc setup --demo
amc up
amc doctor --strict --json
amc verify all --json
```

Health checks:

```bash
curl -fsS http://127.0.0.1:3212/healthz
curl -fsS http://127.0.0.1:3212/readyz
```

Notes:
- Default API port `3212` is defined in runtime/env config.
- `amc up` readiness preflight fails closed when required trust checks fail.

## 2) Docker Compose Deployment

```bash
cd deploy/compose
cp .env.example .env
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3212/readyz
```

TLS variant:

```bash
docker compose -f docker-compose.tls.yml up -d --build
```

Reference: `deploy/compose/README.md`.

## 3) Helm Deployment

```bash
helm lint deploy/helm/amc
helm template amc deploy/helm/amc > /tmp/amc-rendered.yaml
helm upgrade --install amc deploy/helm/amc
```

Post-deploy checks:
- service/ingress health (`/healthz`, `/readyz`)
- PVC binding
- securityContext + NetworkPolicy rendering as expected

## 4) Notary Trust Boundary (recommended for production)

```bash
amc notary init
amc notary start
export AMC_NOTARY_AUTH_SECRET_FILE=/path/to/secret  # the secret that the notary has
amc trust enable-notary --base-url http://127.0.0.1:4343 --pin /path/to/notary.pub --require SOFTWARE
amc trust status
```

Notary server exposes `/healthz` and `/readyz`.

## 5) Identity + SCIM

```bash
amc identity init --host-dir /path/to/host
amc identity provider add oidc --host-dir /path/to/host --id okta --issuer <issuer> --client-id <id> --client-secret-file <file> --redirect-uri <uri>
amc identity mapping add --host-dir /path/to/host --group amc-ws-default-owner --workspace default --roles OWNER,AUDITOR
amc scim token create --host-dir /path/to/host --name idp-scim --out /secure/scim-token.txt
```

## 6) Backup / Restore Drill (required before prod cutover)

If the workspace's key records carry a named workspace id, as they do for a workspace created at a path that ends in `workspaces/<id>`, a restore into a plain folder such as `/tmp/amc-restore` is refused before anything is written there, and the message names the id. Restore into a path that ends in `workspaces/<id>` instead, for example `/tmp/amc-restore/workspaces/<id>`, and use that path in place of `/tmp/amc-restore` in the commands below. See `docs/BACKUPS.md`, Restore Behavior.

```bash
amc backup create --out .amc/backups/drill.amcbackup
amc backup verify .amc/backups/drill.amcbackup --pubkey <recorded-auditor.pub>
amc backup restore .amc/backups/drill.amcbackup --workspace <operator-workspace> --to /tmp/amc-restore --force --pubkey <recorded-auditor.pub>
AMC_WORKSPACE_DIR=/tmp/amc-restore amc verify all --json
```

## 7) Retention + Maintenance Baseline

```bash
amc retention status
amc retention run --dry-run
amc retention run
amc retention verify

amc maintenance stats
amc maintenance vacuum
amc maintenance rotate-logs
amc maintenance prune-cache
```

## 8) Metrics + Runtime Observability

```bash
amc metrics status
curl -fsS http://127.0.0.1:9464/metrics
```

Minimum operational telemetry:
- request rate/latency
- lease issuance and auth failures
- retention/archive/blob/db size trends
- transparency root/merkle root progression

## Day 0 / Day 7 / Day 30 Cadence

### Day 0
- `setup` + `up`
- `doctor --json` and `verify all --json --expect-monitor <monitor sha256>` (the fingerprint of `.amc/keys/monitor_ed25519.pub`, recorded outside the workspace)
- From a built source checkout only: `node dist/cli.js e2e smoke --mode local --json` at the checkout root. It needs the checkout's `dist/` and lockfile, so it fails from an installed package, where the two checks above are the operator checks.
- Enable backup schedule + metrics scraping

### Day 7
- Scheduled `amc verify all --json --expect-monitor <monitor sha256>` running and alerting on a non-zero exit ([Scheduled verification](DEPLOYMENT_CHECKLIST.md#scheduled-verification))
- Retention/maintenance run
- Verify backup freshness + restore drill sample
- Review forecast/advisory deltas and outstanding risks

### Day 30
- Full verify-all gate and release verification
- Re-run deployment smoke path (compose/helm template)
- Rotate high-risk credentials (notary/identity/scim) per policy

## Evidence Pointers (source of truth)

- CLI command registration: `src/cli.ts`
- Studio readiness/health endpoints: `src/studio/studioServer.ts`
- Default Studio ports + metrics wiring: `src/studio/studioSupervisor.ts`, `src/config/envSchema.ts`
- Notary readiness endpoints/default port: `src/notary/notaryServer.ts`, `src/notary/notaryConfigSchema.ts`
- Deployment assets: `deploy/compose/`, `deploy/helm/amc/`
