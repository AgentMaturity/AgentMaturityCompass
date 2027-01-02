# AMC Kubernetes Manifests

These manifests provide a baseline deployment for AMC Studio.

## Apply

```bash
kubectl apply -k deploy/k8s
```

## Notes

- `kustomization.yaml` does not apply any Secret. Create `amc-bootstrap` first: copy `secret.example.yaml` to the gitignored `secret.yaml`, replace every `REPLACE_WITH_` value and `kubectl apply -f deploy/k8s/secret.yaml`, or use the `kubectl create secret generic amc-bootstrap` command in `docs/KUBERNETES_HELM_DEPLOYMENT.md`. The Helm chart uses the same secret name and keys.
- The Deployment uses `strategy: Recreate` with one replica: the workspace has a single writer, so an update stops the old pod before starting the new one.
- `pvc.yaml` also claims `amc-home-state`, mounted at `/home/amc/.config/amc/state` (`<AMC home>/state`): it keeps this machine's anti-rollback marks and key-set recovery copies across restarts, as the Helm chart's `amcHomeState` does (P1-08, `docs/KEY_LIFECYCLE.md`).
- `configmap.yaml` sets `AMC_TRUSTED_PROXY_HOPS: "1"` for the Ingress and leaves `AMC_TRUSTED_PROXY_CIDRS` empty, so Studio refuses to start until you set it to the ingress controller pods' addresses (`kubectl -n ingress-nginx get pods -o wide`). Never name a whole private range: any pod inside it could name its own client address in `X-Forwarded-For` (SR-10).
- `networkpolicy.yaml` admits only the ingress controller's pods, and only on the Studio port (3212). The peer is pods labelled `app.kubernetes.io/name: ingress-nginx` in the namespace labelled `kubernetes.io/metadata.name: ingress-nginx`; edit those two selectors if your controller differs. The policy holds only where the cluster's network plug-in enforces NetworkPolicy, and it does not filter outbound traffic. See "Network reach of each pack" in `docs/DEPLOYMENT.md` for the rule that admits other pods.
- `hpa.yaml` defaults to `minReplicas=1` and `maxReplicas=1` because AMC uses local workspace state (SQLite/filesystem).
- If you need horizontal scaling, externalize shared state first and then raise `maxReplicas`.
