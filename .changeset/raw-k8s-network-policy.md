---
"agent-maturity-compass": minor
---

The raw Kubernetes manifests (`kubectl apply -k deploy/k8s`) now apply a NetworkPolicy, `deploy/k8s/networkpolicy.yaml`. It admits only ingress-nginx pods in the ingress-nginx namespace, and only on the Studio port (3212). It has effect only on a cluster whose network plug-in enforces NetworkPolicy; on any other cluster it changes nothing. Before this change the directory had no NetworkPolicy, so any pod in the cluster could connect to the Studio, gateway and proxy ports through the Service.

Breaking change: on a cluster whose network plug-in enforces NetworkPolicy, pods that called the Studio, gateway or proxy port through the Service directly are refused after the new files are applied. Add an ingress rule for them to your copy of the policy, as "Network reach of each pack" in `docs/DEPLOYMENT.md` shows. If your ingress controller is not ingress-nginx pods in the ingress-nginx namespace, requests through the Ingress are refused too until you edit the two selectors in the policy. A controller on the host network is usually not matched by any selector and needs an `ipBlock` rule. The policy does not filter outbound traffic.

The deployment pack check (`node scripts/deploy/deploy-pack-check.mjs`) now fails when that policy is missing from the kustomization or admits more than the ingress controller on the Studio port, and when the Helm chart's default policy names another ingress controller. It also refuses a kustomization that transforms the listed files (patches, a namespace, label or image transformers), any applied kind it does not know, more or fewer than one Deployment among the applied files, a YAML merge key, a policy in another namespace than the Deployment, and a Studio pod on the host network or with a host port, because each would make the checked files differ from what the cluster enforces.

`docs/DEPLOYMENT.md` now states, for each deployment pack, the bind address, the publish address and what protects it, who can reach the CLI bridge in a deployed pack, and who can read the mounted bootstrap secrets.
