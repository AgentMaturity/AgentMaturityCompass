import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkRawNetworkPolicy, networkPolicyErrors, readYamlDocs } from "../scripts/deploy/validate-assets.mjs";
import { composeEnvironment, read, readYaml, root } from "./helpers/deployPackFixtures.js";

type Json = Record<string, any>;

const POLICY = "deploy/k8s/networkpolicy.yaml";
const CONTROLLER_NAMESPACE = { "kubernetes.io/metadata.name": "ingress-nginx" };
const CONTROLLER_PODS = { "app.kubernetes.io/name": "ingress-nginx" };
const STUDIO_PORT = 3212;

const rawDeployment = (): Json => readYamlDocs(resolve(root, "deploy/k8s/deployment.yaml"))[0];
const rawPolicy = (): Json => readYamlDocs(resolve(root, POLICY))[0];

describe("raw Kubernetes manifests: who may connect to the Studio pod", () => {
  it("the raw kustomization applies a NetworkPolicy that selects the Studio pod", () => {
    expect(readYaml("deploy/k8s/kustomization.yaml").resources).toContain("networkpolicy.yaml");
    const docs = readYamlDocs(resolve(root, POLICY));
    expect(docs).toHaveLength(1);
    expect(docs[0].kind).toBe("NetworkPolicy");
    const selected: Record<string, string> = docs[0].spec.podSelector.matchLabels;
    expect(Object.keys(selected).length).toBeGreaterThan(0);
    expect(rawDeployment().spec.template.metadata.labels).toMatchObject(selected);
  });

  it("the raw NetworkPolicy admits one peer, the ingress controller's pods in the ingress controller's namespace, on the Studio port", () => {
    const { spec } = rawPolicy();
    expect(spec.policyTypes).toEqual(["Ingress"]);
    expect(spec.ingress).toHaveLength(1);
    const [rule] = spec.ingress;
    expect(rule.from).toHaveLength(1);
    // Both selectors in one list item: the peer is the intersection, never either one alone.
    expect(rule.from[0]).toEqual({ namespaceSelector: { matchLabels: CONTROLLER_NAMESPACE }, podSelector: { matchLabels: CONTROLLER_PODS } });
    expect(rule.from[0]).not.toHaveProperty("ipBlock");
    expect(rule.ports).toEqual([{ protocol: "TCP", port: STUDIO_PORT }]);
    const studio = rawDeployment().spec.template.spec.containers[0].ports.find((port: Json) => port.name === "studio");
    expect(studio.containerPort).toBe(STUDIO_PORT);
  });

  describe("the pack check reports a missing or wider policy", () => {
    const pod = { labels: { "app.kubernetes.io/name": "amc", "app.kubernetes.io/component": "control-plane" }, ports: [3212, 3210, 3211] };
    const peer = { namespaceLabels: CONTROLLER_NAMESPACE, podLabels: CONTROLLER_PODS };
    const controller = () => ({ namespaceSelector: { matchLabels: { ...CONTROLLER_NAMESPACE } }, podSelector: { matchLabels: { ...CONTROLLER_PODS } } });
    const good = (): Json => ({
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "amc-studio" },
      spec: {
        podSelector: { matchLabels: { ...pod.labels } },
        policyTypes: ["Ingress"],
        ingress: [{ from: [controller()], ports: [{ protocol: "TCP", port: STUDIO_PORT }] }]
      }
    });
    const errorsOf = (policy: unknown): string[] => networkPolicyErrors(policy, pod, peer);

    it("passes the repository's policy and the narrow policy the variants start from", () => {
      expect(checkRawNetworkPolicy(root)).toEqual([]);
      expect(errorsOf(good())).toEqual([]);
      expect(errorsOf(rawPolicy())).toEqual([]);
    });

    const variants: Array<[string, (policy: Json) => void]> = [
      ["the two selectors split into two list items", (p) => { p.spec.ingress[0].from = [{ namespaceSelector: controller().namespaceSelector }, { podSelector: controller().podSelector }]; }],
      ["an empty pod selector in the peer", (p) => { p.spec.ingress[0].from[0].podSelector = {}; }],
      ["an empty namespace selector in the peer", (p) => { p.spec.ingress[0].from[0].namespaceSelector = {}; }],
      ["a peer without a pod selector", (p) => { delete p.spec.ingress[0].from[0].podSelector; }],
      ["a peer without a namespace selector", (p) => { delete p.spec.ingress[0].from[0].namespaceSelector; }],
      ["a peer that selects pods by expression", (p) => { p.spec.ingress[0].from[0].podSelector.matchExpressions = [{ key: "app", operator: "Exists" }]; }],
      ["a peer with one more pod label than expected", (p) => { p.spec.ingress[0].from[0].podSelector.matchLabels.tier = "edge"; }],
      ["a peer in another namespace", (p) => { p.spec.ingress[0].from[0].namespaceSelector.matchLabels = { "kubernetes.io/metadata.name": "default" }; }],
      ["a rule without from", (p) => { delete p.spec.ingress[0].from; }],
      ["a rule with an empty from list", (p) => { p.spec.ingress[0].from = []; }],
      ["a second rule", (p) => { p.spec.ingress.push({ from: [controller()], ports: [{ protocol: "TCP", port: STUDIO_PORT }] }); }],
      ["a second peer", (p) => { p.spec.ingress[0].from.push(controller()); }],
      ["an ipBlock peer", (p) => { p.spec.ingress[0].from = [{ ipBlock: { cidr: "10.0.0.0/8" } }]; }],
      ["an ipBlock beside the selectors", (p) => { p.spec.ingress[0].from[0].ipBlock = { cidr: "10.0.0.0/8" }; }],
      ["policyTypes without Ingress", (p) => { p.spec.policyTypes = ["Egress"]; }],
      ["no policyTypes", (p) => { delete p.spec.policyTypes; }],
      ["no ingress list", (p) => { delete p.spec.ingress; }],
      ["an empty ingress list", (p) => { p.spec.ingress = []; }],
      ["a policy pod selector of {}", (p) => { p.spec.podSelector = {}; }],
      ["a policy pod selector that does not match the Deployment", (p) => { p.spec.podSelector = { matchLabels: { "app.kubernetes.io/name": "other" } }; }],
      ["a rule without ports", (p) => { delete p.spec.ingress[0].ports; }],
      ["a rule with an empty ports list", (p) => { p.spec.ingress[0].ports = []; }],
      ["port 22", (p) => { p.spec.ingress[0].ports = [{ protocol: "TCP", port: 22 }]; }],
      ["a UDP port", (p) => { p.spec.ingress[0].ports = [{ protocol: "UDP", port: STUDIO_PORT }]; }],
      ["a port without an explicit protocol", (p) => { p.spec.ingress[0].ports = [{ port: STUDIO_PORT }]; }],
      ["a port range", (p) => { p.spec.ingress[0].ports = [{ protocol: "TCP", port: STUDIO_PORT, endPort: 65535 }]; }],
      ["a named port", (p) => { p.spec.ingress[0].ports = [{ protocol: "TCP", port: "studio" }]; }],
      ["a kind other than NetworkPolicy", (p) => { p.kind = "Ingress"; }],
      ["a key the check does not know in the rule", (p) => { p.spec.ingress[0].fromAnywhere = true; }]
    ];
    it.each(variants)("refuses %s", (_name, widen) => {
      const policy = good();
      widen(policy);
      expect(errorsOf(policy).length).toBeGreaterThan(0);
    });

    it.each([["nothing", undefined], ["a list", []], ["a policy without a spec", { kind: "NetworkPolicy" }]])("refuses %s in place of a policy, without throwing", (_name, policy) => {
      expect(errorsOf(policy).length).toBeGreaterThan(0);
    });

    /** A copy of the raw manifests and the chart's values, so a variant can change what `kubectl apply -k` would apply. */
    const withTree = (change: (dir: string) => void): string[] => {
      const dir = mkdtempSync(join(tmpdir(), "amc-raw-policy-"));
      try {
        cpSync(resolve(root, "deploy/k8s"), join(dir, "deploy/k8s"), { recursive: true });
        mkdirSync(join(dir, "deploy/helm/amc"), { recursive: true });
        cpSync(resolve(root, "deploy/helm/amc/values.yaml"), join(dir, "deploy/helm/amc/values.yaml"));
        change(join(dir, "deploy/k8s"));
        return checkRawNetworkPolicy(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    /** Rewrites a file and fails when the rewrite changed nothing, so a variant cannot pass on an unchanged tree. */
    const edit = (file: string, rewrite: (text: string) => string) => {
      const before = readFileSync(file, "utf8"), after = rewrite(before);
      if (after === before) throw new Error(`the variant did not change ${file}`);
      writeFileSync(file, after);
    };

    it("passes an unchanged copy of the raw manifests", () => {
      expect(withTree(() => {})).toEqual([]);
    });

    const treeVariants: Array<[string, (k8s: string) => void, string?]> = [
      ["a second applied Deployment", (k8s) => {
        cpSync(join(k8s, "deployment.yaml"), join(k8s, "other.yaml"));
        edit(join(k8s, "kustomization.yaml"), text => text.replace("  - deployment.yaml", "  - deployment.yaml\n  - other.yaml"));
      }],
      ["an applied Deployment different from the checked one", (k8s) => {
        cpSync(join(k8s, "deployment.yaml"), join(k8s, "other.yaml"));
        edit(join(k8s, "other.yaml"), text => text.replace("      containers:", "      hostNetwork: true\n      containers:"));
        edit(join(k8s, "kustomization.yaml"), text => text.replace("  - deployment.yaml", "  - other.yaml"));
      }],
      ["a kustomization patch that removes the peer", (k8s) => appendFileSync(join(k8s, "kustomization.yaml"),
        "patches:\n  - target: {kind: NetworkPolicy, name: amc-studio}\n    patch: |-\n      - op: remove\n        path: /spec/ingress/0/from\n")],
      ["a kustomization namespace transformer", (k8s) => appendFileSync(join(k8s, "kustomization.yaml"), "namespace: elsewhere\n")],
      ["a policy pinned to another namespace than the Deployment", (k8s) => edit(join(k8s, "networkpolicy.yaml"), (text) => text.replace(/^metadata:\n/m, "metadata:\n  namespace: elsewhere\n"))],
      ["a network plug-in policy in another applied file", (k8s) => appendFileSync(join(k8s, "pdb.yaml"),
        "---\napiVersion: cilium.io/v2\nkind: CiliumNetworkPolicy\nmetadata:\n  name: open\nspec:\n  endpointSelector: {}\n  ingress:\n    - fromEntities: [all]\n")],
      ["a Calico policy that shares the NetworkPolicy kind", (k8s) => edit(join(k8s, "networkpolicy.yaml"), (text) => text.replace("networking.k8s.io/v1", "crd.projectcalico.org/v1"))],
      ["the gateway port added for the controller", (k8s) => edit(join(k8s, "networkpolicy.yaml"), (text) => `${text}        - protocol: TCP\n          port: 3210\n`)],
      ["the Studio pod on the host network", (k8s) => edit(join(k8s, "deployment.yaml"), (text) => text.replace("      automountServiceAccountToken: false\n", "      automountServiceAccountToken: false\n      hostNetwork: true\n"))],
      ["the Studio port published on the node", (k8s) => edit(join(k8s, "deployment.yaml"), (text) => text.replace("              containerPort: 3212\n", "              containerPort: 3212\n              hostPort: 3212\n"))],
      ["a second Deployment on the host network in another applied file", (k8s) => appendFileSync(join(k8s, "service.yaml"),
        "---\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: side-door\nspec:\n  selector:\n    matchLabels: {app: side-door}\n  template:\n    metadata:\n      labels: {app: side-door}\n    spec:\n      hostNetwork: true\n      containers:\n        - name: side-door\n          image: example.invalid/side-door:1\n"), "Deployment documents"],
      ["a kustomization that does not apply the Deployment", (k8s) => edit(join(k8s, "kustomization.yaml"), (text) => text.replace("  - deployment.yaml\n", "")), "Deployment documents"],
      ["the Studio pod on the host network, written as yes", (k8s) => edit(join(k8s, "deployment.yaml"), (text) => text.replace("      automountServiceAccountToken: false\n", "      automountServiceAccountToken: false\n      hostNetwork: yes\n")), "hostNetwork"],
      ["a merge key that puts the Studio pod on the host network", (k8s) => edit(join(k8s, "deployment.yaml"), (text) => text.replace("      automountServiceAccountToken: false\n", "      automountServiceAccountToken: false\n      <<: {hostNetwork: true}\n")), "merge key"],
      ["an applied document without a kind", (k8s) => appendFileSync(join(k8s, "pdb.yaml"), "---\nmetadata:\n  name: stray\n"), "does not accept"],
      ["a second container port named studio", (k8s) => edit(join(k8s, "deployment.yaml"), (text) => text.replace("            - name: gateway\n", "            - name: studio\n")), "named studio"],
      ["an init container that publishes a port on the node", (k8s) => edit(join(k8s, "deployment.yaml"), (text) => text.replace("      containers:\n",
        "      initContainers:\n        - name: early\n          image: example.invalid/early:1\n          ports:\n            - containerPort: 9\n              hostPort: 9\n      containers:\n")), "hostPort"],
      ["a Service that opens a port on every node", (k8s) => edit(join(k8s, "service.yaml"), (text) => text.replace("  type: ClusterIP\n", "  type: NodePort\n")), "is NodePort"],
      ["a Service with an external address", (k8s) => edit(join(k8s, "service.yaml"), (text) => text.replace("  type: ClusterIP\n", "  type: ClusterIP\n  externalIPs: [\"192.0.2.10\"]\n")), "is ClusterIP with externalIPs"]
    ];
    it.each(treeVariants)("refuses %s", (_name, change, reason) => {
      const errors = withTree(change);
      expect(errors.length).toBeGreaterThan(0);
      if (reason !== undefined) expect(errors.join("\n")).toContain(reason);
    });
  });

  it("the chart's default policy names the same ingress controller as the raw manifests", () => {
    const values = readYaml("deploy/helm/amc/values.yaml");
    expect(values.networkPolicy.enabled).toBe(true);
    expect(values.ingress.enabled).toBe(false);
    const [peer] = rawPolicy().spec.ingress[0].from;
    expect(values.networkPolicy.ingressNamespaceSelector).toEqual(peer.namespaceSelector);
    expect(values.networkPolicy.ingressPodSelector).toEqual(peer.podSelector);
    // The chart template keeps the two selectors in one list item, as the raw policy does.
    expect(read("deploy/helm/amc/templates/networkpolicy.yaml")).toMatch(
      /- from:\n\s+- namespaceSelector:\n\s+\{\{- toYaml \.Values\.networkPolicy\.ingressNamespaceSelector \| nindent 12 \}\}\n\s+podSelector:\n\s+\{\{- toYaml \.Values\.networkPolicy\.ingressPodSelector/
    );
  });
});

describe("every pack mounts the bootstrap secrets read-only", () => {
  it("the raw Deployment and the chart mount /run/secrets read-only", () => {
    const mounts = rawDeployment().spec.template.spec.containers.flatMap((container: Json) => container.volumeMounts ?? []);
    const secretMounts = mounts.filter((mount: Json) => mount.mountPath === "/run/secrets");
    expect(secretMounts.length).toBeGreaterThan(0);
    for (const mount of secretMounts) expect(mount.readOnly).toBe(true);
    const template = read("deploy/helm/amc/templates/deployment.yaml");
    const all = template.match(/^\s+mountPath: \/run\/secrets\s*$/gm) ?? [];
    const readOnly = template.match(/^\s+mountPath: \/run\/secrets\n\s+readOnly: true\s*$/gm) ?? [];
    expect(all.length).toBeGreaterThan(0);
    expect(readOnly).toHaveLength(all.length);
  });

  it.each(["deploy/compose/docker-compose.yml", "deploy/compose/docker-compose.tls.yml", "docker/docker-compose.yml"])("%s hands the vault passphrase through secrets, not through a volume", (file) => {
    const compose = readYaml(file);
    // Compose mounts a `secrets:` entry read-only at /run/secrets/<name>.
    const readers = Object.entries<Json>(compose.services).filter(([, service]) => composeEnvironment(service).includes("AMC_VAULT_PASSPHRASE_FILE=/run/secrets/amc_vault_passphrase"));
    expect(readers.length).toBeGreaterThan(0);
    for (const [name, service] of readers) {
      expect(service.secrets, name).toContain("amc_vault_passphrase");
      for (const volume of service.volumes ?? []) expect(String(volume), name).not.toMatch(/secrets|passphrase/i);
    }
    expect(compose.secrets.amc_vault_passphrase.file).toMatch(/secrets\/amc_vault_passphrase\.txt$/);
  });
});
