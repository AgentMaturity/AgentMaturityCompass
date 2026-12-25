# AMC Helm Chart

## Render

```bash
helm template amc ./deploy/helm/amc
```

## Lint

```bash
helm lint ./deploy/helm/amc
```

## Install

The reference deployment's topology, scope statement (documented; not qualified) and runbooks are in `docs/deploy/reference/TOPOLOGY.md`. Create the `amc-bootstrap` secret first (see `docs/KUBERNETES_HELM_DEPLOYMENT.md`). The chart references it and never renders a default. `bootstrap.createSecret=true` renders it from `bootstrap.values` instead; every value is then required and a `change-me` value is refused.

Registry publication is not yet verified (`website/publication-status.json`): do not pull `ghcr.io/agentmaturity/amc-studio` until it is, because an unpublished tag puts the pod in `ImagePullBackOff`. Build the image locally (`docker/README.md`) and deploy it by digest, from your own registry or, on kind, through `scripts/deploy/kind-image-digest.mjs` (`docs/KUBERNETES_HELM_DEPLOYMENT.md`, "Install With Helm"):

```bash
helm install amc ./deploy/helm/amc \
  --set image.repository=<registry>/amc-studio \
  --set image.digest=sha256:<64 hex> \
  --set image.requireDigest=true
```

`image.digest` wins over the tag; `image.requireDigest=true` refuses a render without it. Take the digest from `docker image inspect --format '{{index .RepoDigests 0}}'` after the push, never the local `.Id`. After install, `helm test amc --logs` runs one governed native turn and verifies its evidence. Later `helm upgrade` runs that set values keep the others with `--reuse-values`.

The release workflow is prepared to publish `ghcr.io/agentmaturity/amc-studio` as one multi-platform tag (linux/amd64 and linux/arm64) and to attach `image-digests.json` to the GitHub release; once publication is verified, use its `indexDigest`, or a per-platform `digest` to pin one architecture. The reference deployment's scope and status are in `docs/deploy/reference/TOPOLOGY.md`.

Production guide: `docs/KUBERNETES_HELM_DEPLOYMENT.md`.

## Example values

Render internal-only deployment:

```bash
helm template amc ./deploy/helm/amc -f ./deploy/helm/amc/examples/values-internal-only.yaml
```

Render ingress + TLS deployment:

```bash
# The ingress controller pods' addresses (kubectl -n ingress-nginx get pods -o wide); escape commas as \, for several.
INGRESS_POD_CIDRS=10.244.1.17/32
helm template amc ./deploy/helm/amc -f ./deploy/helm/amc/examples/values-ingress-tls.yaml \
  --set env.AMC_TRUSTED_PROXY_CIDRS="$INGRESS_POD_CIDRS"
```

Render persistent bootstrap deployment:

```bash
helm template amc ./deploy/helm/amc -f ./deploy/helm/amc/examples/values-persistent-bootstrap.yaml
```

## Features

- Non-root runtime (`runAsUser: 10001`)
- Read-only root filesystem
- Persistent workspace PVC (`/data/amc`)
- Bootstrap from an existing Kubernetes Secret (no Secret is rendered unless `bootstrap.createSecret=true`)
- Startup/liveness `/healthz` and readiness `/readyz` probes
- One replica with `strategy: Recreate` (single-writer workspace; other `replicaCount` values are refused)
- TLS ingress support
- NetworkPolicy with ingress-controller-only ingress and DNS/upstream egress controls
- PDB + ServiceAccount templates
- P2-08 KeyProvider credentials from a Secret (`keyProvider.*`) and P2-09 ledger field encryption (`ledgerEncryption.enabled`), both off by default; see `docs/KUBERNETES_HELM_DEPLOYMENT.md` "KeyProvider and ledger encryption"

## Changelog

- In 0.4.2, Studio stops when `amc bootstrap` fails. The launcher reads the workspace from `AMC_WORKSPACE_DIR` so a path with spaces stays intact. Check the failed pod’s logs, correct the configuration and restart it.

- 0.4.1: the ConfigMap sets `AMC_CONTROL_CHECKPOINT_DIR=<amcHomeState.mountPath>/control-checkpoints` (default `/home/amc/.config/amc/state/control-checkpoints`). On 0.4.0 the signed-control checkpoint root defaulted to `$HOME/.amc/control-checkpoints` on the read-only root filesystem. Upgrade notes: `docs/KUBERNETES_HELM_DEPLOYMENT.md`, "Upgrading to chart 0.4.1".

## Terraform

The example under `deploy/terraform/helm-release/` deploys this chart with Terraform's Helm provider while keeping bootstrap secrets outside Terraform state.

## Pulumi

The example under `deploy/pulumi/helm-release/` deploys this chart with Pulumi's Kubernetes Helm v3 Release resource while keeping bootstrap secrets outside Pulumi stack config/state.

## A4 Forge releases (preview)

A4 is on by default. An A4 project's Activate stage signs an agent package and records the release. The operator runs Helm and kubectl. A v1 deployment restarts the same hosted Studio that built the agent and holds its resources. A deployment receipt can be recorded against `target: helm` only for an agent built in this hosted Studio; an agent built elsewhere has no v1 deployment path (`DEPLOYMENT_NOT_SAME_HOST`), and installing a package into another workspace is P2-40.

The package's `deploy/` directory holds the prepared `values.a4-<releaseId>.yaml` and `deploy/plan.json` (steps, receipt form, gaps; signed `a4-deployment-plan`). The overlay sets `image.repository` and `image.tag`, and names secrets only; the chart's `change-me-*` defaults are never copied. The steps, with `-n <namespace>` when the release answered a valid namespace hint:

```bash
kubectl exec deploy/amc-amc -c amc-studio -- cat /data/amc/a4-releases/<projectId>/<releaseId>/deploy/values.a4-<releaseId>.yaml > values.a4-<releaseId>.yaml
kubectl create secret generic amc-a4-lease-<id> --from-file=token=./amc_a4_lease_<releaseId>.txt
kubectl exec deploy/amc-amc -c amc-studio -- amc doctor --strict --json
helm upgrade amc deploy/helm/amc --reuse-values -f values.a4-<releaseId>.yaml --atomic --wait
helm history amc
```

Check the release, namespace, chart version and saved values before upgrading. Earlier plans can omit `--reuse-values`, which risks losing values such as `env.AMC_EXPECTED_MONITOR_FINGERPRINT`. Earlier overlays can also replace your registry with the default image repository.

The current overlay sets only the tag. It keeps the configured image repository. A saved `image.digest` takes precedence over the tag. Verify the resulting image with the operator. A new revision can leave the existing pod running. Confirm a new Studio pod is running with the expected image, arranging an approved restart if needed. Use the observed restart time for `restartedAt` before recording success.

Known gaps, each a WAITING item or a note in the plan, never a blocker:

- The overlay pins the image by tag (`IMAGE_TAG_ONLY`): AMC's bootstrap report records no digest of the image the Studio runs, so the overlay leaves the chart's `image.digest` unset. Set it yourself to deploy by digest.
- The plan reads `TOPOLOGY_QUALIFIED_LOCALLY_ONLY`: decision D-03 keeps Helm documented, and the chart passed its qualification checks locally only (kind, 2026-10-11); its CI qualification is pending.
- Since chart 0.4.1 the ConfigMap sets `AMC_CONTROL_CHECKPOINT_DIR` to `<amcHomeState.mountPath>/control-checkpoints`, on the state claim and outside the workspace, so signed firewall, guardrail, legal-hold and compiled-control journals keep their checkpoints across restarts. The overlay does not change it.
- The overlay leaves A4 enablement to the operator (`A4_PREVIEW_NOT_SET_BY_CHART`). An explicit `AMC_A4_PREVIEW=0` disables A4 and the receipt route. Respect this choice when reviewing an older plan that suggests setting the flag to 1.
- The chart does not mount the lease secret; it is for the agent's gateway client.
- `networkPolicy.allowedEgressCidrs` stays as configured here.

Record the receipt with `POST /api/v1/a4/projects/<projectId>/releases/<releaseId>/deployments` (owner). Use `target: helm` and the revision `helm history` shows as `helmRevision`; `helm package deploy/helm/amc` gives the chart digest for your own records. AMC's check (`POST …/verify`) establishes reachability only; release identity at the destination is not evaluated until P2-40. To roll back, run `helm rollback amc <revision> --wait` with the revision that deployed the release running in production when this one was built (the preview names it), after an owner previews the rollback and project approvers other than the confirming owner decide it, then record the rollback row in the environment the rollback was approved for.
