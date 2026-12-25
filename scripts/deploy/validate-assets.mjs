#!/usr/bin/env node
// Offline validation of the static deployment pack (Helm, raw Kubernetes, Docker
// quickstart, Terraform/Pulumi examples). Needs no cluster. Uses `helm template`
// only when a helm binary is already on PATH; otherwise it says so and runs the
// static checks alone. Exits non-zero on any drift.
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { verifyPublishedInstallerVersion } from "../lib/published-installer-version.mjs";

const SECRET_KEY = /(passphrase|password|secret|token|api[_-]?key)$/i;
const KNOWN_DEFAULTS = /change-?me|amc-test-passphrase/i;
// The only Secret the chart may render: wrapped whole in the createSecret switch (default false).
const SECRET_GUARD = /^\{\{-? if \.Values\.bootstrap\.createSecret \}\}\n[\s\S]*\n\{\{-? end \}\}\n?$/;
const REFUSAL_ACTION = /\{\{-?\s*if\s+hasPrefix\s+"[^"]*"[^}]*\}\}/g;
const HELM_DEPLOYMENT = "deploy/helm/amc/templates/deployment.yaml";
const K8S_DEPLOYMENT = "deploy/k8s/deployment.yaml";
// Container name -> server source that must handle every probe path it uses.
const PROBE_SERVERS = { "amc-studio": "src/studio/studioServer.ts", "amc-notary": "src/notary/notaryServer.ts" };

const read = (root, path) => readFileSync(resolve(root, path), "utf8");

/** Parse every YAML document in a file; duplicate keys and syntax errors throw. */
export function readYamlDocs(path) {
  const docs = YAML.parseAllDocuments(readFileSync(path, "utf8"), { uniqueKeys: true });
  const errors = docs.flatMap((doc) => doc.errors.map((error) => error.message.split("\n")[0]));
  if (errors.length > 0) throw new Error(`${path}: ${errors.join("; ")}`);
  return docs.map((doc) => doc.toJS()).filter((doc) => doc !== null && doc !== undefined);
}

export function checkVersions(root) {
  const errors = [];
  const packageVersion = JSON.parse(read(root, "package.json")).version;
  const chart = YAML.parse(read(root, "deploy/helm/amc/Chart.yaml"));
  if (String(chart.appVersion) !== packageVersion) {
    errors.push(`deploy/helm/amc/Chart.yaml appVersion ${chart.appVersion} != package.json ${packageVersion}`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(String(chart.version))) errors.push(`Chart.yaml version ${chart.version} is not semver`);
  // The quickstart installs a published GitHub release tarball, so it pins the same
  // observed published release as the hosted installers, not the unreleased source version.
  const quickstart = /^ARG AMC_VERSION=(\S+)$/m.exec(read(root, "docker/Dockerfile.quickstart"))?.[1];
  let published = null;
  try {
    published = verifyPublishedInstallerVersion(root).version;
  } catch (error) {
    errors.push(`published installer version: ${error.message}`);
  }
  if (published !== null && quickstart !== published) {
    errors.push(`docker/Dockerfile.quickstart AMC_VERSION ${quickstart} != published installer version ${published}`);
  }
  return { errors, packageVersion, chartVersion: String(chart.version), appVersion: String(chart.appVersion), quickstartVersion: quickstart };
}

/** Leaf values under secret-named keys are literals; refs ({name,key}) and *Name keys are not. */
export function findSecretLiteralsInValues(node, file, path = []) {
  if (Array.isArray(node)) return node.flatMap((item, index) => findSecretLiteralsInValues(item, file, [...path, String(index)]));
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([key, value]) => findSecretLiteralsInValues(value, file, [...path, key]));
  }
  const key = path.at(-1) ?? "";
  const literal = typeof node === "string" && node.trim().length > 0;
  if (literal && SECRET_KEY.test(key)) return [`${file}: ${path.join(".")} holds a literal secret value`];
  if (literal && KNOWN_DEFAULTS.test(node)) return [`${file}: ${path.join(".")} holds a known default secret`];
  return [];
}

function k8sSecretLiterals(doc, file) {
  if (doc.kind === "Secret") return [`${file}: Secret/${doc.metadata?.name} is committed with data`];
  const containers = doc.spec?.template?.spec?.containers ?? [];
  return containers.flatMap((container) =>
    (container.env ?? [])
      .filter((entry) => SECRET_KEY.test(entry.name) && typeof entry.value === "string" && entry.value.length > 0)
      .map((entry) => `${file}: ${container.name} env ${entry.name} carries a literal value`)
  );
}

export function findSecretLiterals(root) {
  const errors = [];
  const helmDir = "deploy/helm/amc";
  const valueFiles = [`${helmDir}/values.yaml`, ...readdirSync(resolve(root, helmDir, "examples")).map((f) => `${helmDir}/examples/${f}`)];
  for (const file of valueFiles) {
    try {
      for (const doc of readYamlDocs(resolve(root, file))) errors.push(...findSecretLiteralsInValues(doc, file));
    } catch (error) {
      errors.push(`${file}: does not parse: ${error.message.split(": ").slice(1).join(": ")}`);
    }
  }
  for (const name of readdirSync(resolve(root, helmDir, "templates"), { recursive: true })) {
    const file = `${helmDir}/templates/${name}`;
    if (!/\.(ya?ml|tpl|txt)$/.test(name)) continue;
    const text = read(root, file);
    if (/^kind:\s*Secret\s*$/m.test(text) && !SECRET_GUARD.test(text)) {
      errors.push(`${file}: renders a Secret without the {{- if .Values.bootstrap.createSecret }} guard`);
    }
    // A placeholder named inside a refusal (`if hasPrefix "change-me" ...`) is a guard, not a value.
    if (KNOWN_DEFAULTS.test(text.replace(REFUSAL_ACTION, ""))) errors.push(`${file}: contains a known default secret`);
  }
  for (const name of readdirSync(resolve(root, "deploy/k8s")).filter((f) => f.endsWith(".yaml") && !f.endsWith(".example.yaml"))) {
    const file = `deploy/k8s/${name}`;
    for (const doc of readYamlDocs(resolve(root, file))) errors.push(...k8sSecretLiterals(doc, file));
  }
  const [example] = readYamlDocs(resolve(root, "deploy/k8s/secret.example.yaml"));
  for (const [key, value] of Object.entries(example?.stringData ?? {})) {
    if (!String(value).startsWith("REPLACE_WITH_")) errors.push(`deploy/k8s/secret.example.yaml: ${key} is not a REPLACE_WITH_ placeholder`);
  }
  for (const doc of readYamlDocs(resolve(root, "docker/docker-compose.yml"))) {
    for (const [name, service] of Object.entries(doc.services ?? {})) {
      for (const entry of service.environment ?? []) {
        const [key, value = ""] = String(entry).split("=", 2);
        if (SECRET_KEY.test(key) && value.length > 0) errors.push(`docker/docker-compose.yml: ${name} env ${key} carries a literal value`);
      }
    }
  }
  if (/^(ENV|ARG)\s+\S*(PASSPHRASE|PASSWORD|SECRET|TOKEN)/im.test(read(root, "docker/Dockerfile.quickstart"))) {
    errors.push("docker/Dockerfile.quickstart: bakes a secret-named ENV/ARG");
  }
  return errors;
}

function probesFromK8s(root) {
  const [deployment] = readYamlDocs(resolve(root, K8S_DEPLOYMENT));
  return deployment.spec.template.spec.containers.flatMap((container) =>
    ["startupProbe", "readinessProbe", "livenessProbe"]
      .filter((kind) => container[kind])
      .map((kind) => ({ file: K8S_DEPLOYMENT, container: container.name, kind, path: container[kind].httpGet?.path ?? null }))
  );
}

function probesFromHelmTemplate(root) {
  // Go templates are not YAML, so read probes per container block textually.
  const parts = read(root, HELM_DEPLOYMENT).split(/^\s+- name: (amc-[a-z-]+)\s*$/m);
  const blocks = [];
  for (let i = 1; i < parts.length; i += 2) blocks.push([parts[i], parts[i + 1]]);
  return blocks.flatMap(([container, block]) => {
    return [...block.matchAll(/^\s+(startupProbe|readinessProbe|livenessProbe):\s*\n\s+httpGet:\s*\n\s+path:\s*(\S+)/gm)].map(
      ([, kind, path]) => ({ file: HELM_DEPLOYMENT, container, kind, path })
    );
  });
}

/** Line in the server source that handles `path`, or null. */
function handlerLine(root, file, path) {
  const lines = read(root, file).split("\n");
  const index = lines.findIndex((line) => line.includes(`pathname === "${path}"`));
  return index < 0 ? null : index + 1;
}

export function checkProbes(root) {
  const errors = [];
  const probes = [...probesFromHelmTemplate(root), ...probesFromK8s(root)];
  const endpoints = [];
  for (const probe of probes) {
    const server = PROBE_SERVERS[probe.container];
    if (!probe.path) {
      errors.push(`${probe.file}: ${probe.container} ${probe.kind} is not an httpGet probe`);
      continue;
    }
    const line = server ? handlerLine(root, server, probe.path) : null;
    if (!line) errors.push(`${probe.file}: ${probe.container} ${probe.kind} ${probe.path} has no handler in ${server ?? "a known server"}`);
    else endpoints.push(`${probe.container} ${probe.kind} ${probe.path} -> ${server}:${line}`);
  }
  for (const [file, list] of [[HELM_DEPLOYMENT, probes.filter((p) => p.file === HELM_DEPLOYMENT)], [K8S_DEPLOYMENT, probes.filter((p) => p.file === K8S_DEPLOYMENT)]]) {
    const studio = list.filter((p) => p.container === "amc-studio");
    // Liveness must not depend on governance readiness, or an untrusted policy restarts the pod in a loop.
    if (studio.some((p) => p.kind === "livenessProbe" && p.path !== "/healthz")) errors.push(`${file}: Studio liveness must use /healthz`);
    if (!studio.some((p) => p.kind === "readinessProbe" && p.path === "/readyz")) errors.push(`${file}: Studio readiness must use /readyz`);
    if (!studio.some((p) => p.kind === "startupProbe")) errors.push(`${file}: Studio has no startupProbe to cover bootstrap`);
  }
  return { errors, probes, endpoints: [...new Set(endpoints)] };
}

/** The workspace (SQLite ledger + files on an RWO volume) has one writer: one pod, no rollout overlap. */
export function checkSingleWriter(root) {
  const errors = [];
  const values = YAML.parse(read(root, "deploy/helm/amc/values.yaml"));
  if (values.replicaCount !== 1) errors.push(`deploy/helm/amc/values.yaml replicaCount ${values.replicaCount} != 1`);
  const helmDeployment = read(root, HELM_DEPLOYMENT);
  if (!/^\s+strategy:\s*\n\s+type:\s*Recreate\s*$/m.test(helmDeployment)) errors.push(`${HELM_DEPLOYMENT}: rollout strategy is not Recreate`);
  if (!/fail .*replicaCount/.test(helmDeployment)) errors.push(`${HELM_DEPLOYMENT}: no render-time refusal of replicaCount > 1`);
  const [deployment] = readYamlDocs(resolve(root, K8S_DEPLOYMENT));
  if (deployment.spec.replicas !== 1) errors.push(`${K8S_DEPLOYMENT} replicas ${deployment.spec.replicas} != 1`);
  if (deployment.spec.strategy?.type !== "Recreate") errors.push(`${K8S_DEPLOYMENT}: rollout strategy is not Recreate`);
  const [hpa] = readYamlDocs(resolve(root, "deploy/k8s/hpa.yaml"));
  if (hpa.spec.maxReplicas !== 1) errors.push(`deploy/k8s/hpa.yaml maxReplicas ${hpa.spec.maxReplicas} != 1`);
  const tfDefault = /variable "replica_count"[^}]*default\s*=\s*(\d+)/s.exec(read(root, "deploy/terraform/helm-release/variables.tf"))?.[1];
  if (tfDefault !== "1") errors.push(`deploy/terraform/helm-release/variables.tf replica_count default ${tfDefault} != 1`);
  const tfExample = /^replica_count\s*=\s*(\d+)/m.exec(read(root, "deploy/terraform/helm-release/terraform.tfvars.example"))?.[1];
  if (tfExample !== undefined && tfExample !== "1") errors.push(`terraform.tfvars.example replica_count ${tfExample} != 1`);
  const pulumi = YAML.parse(read(root, "deploy/pulumi/helm-release/Pulumi.yaml"));
  if (pulumi.config?.replicaCount?.default !== 1) errors.push("deploy/pulumi/helm-release/Pulumi.yaml replicaCount default != 1");
  if (!/getNumber\("replicaCount"\) \?\? 1\b/.test(read(root, "deploy/pulumi/helm-release/index.ts"))) errors.push("deploy/pulumi/helm-release/index.ts replicaCount fallback != 1");
  return errors;
}

const K8S_DIR = "deploy/k8s";
const K8S_NETWORK_POLICY = "networkpolicy.yaml";
/** The one peer both Kubernetes packs admit by default: ingress-nginx pods in the ingress-nginx namespace. */
const INGRESS_CONTROLLER_PEER = {
  namespaceLabels: { "kubernetes.io/metadata.name": "ingress-nginx" },
  podLabels: { "app.kubernetes.io/name": "ingress-nginx" }
};

/** The kinds the raw directory ships, each with the one apiVersion accepted for it. */
const K8S_APPLIED_KINDS = {
  ConfigMap: "v1",
  PersistentVolumeClaim: "v1",
  Service: "v1",
  Deployment: "apps/v1",
  Ingress: "networking.k8s.io/v1",
  NetworkPolicy: "networking.k8s.io/v1",
  HorizontalPodAutoscaler: "autoscaling/v2",
  PodDisruptionBudget: "policy/v1"
};

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** Whether any mapping in `value` has the key `<<`, which kubectl reads as a merge and this parser reads as an ordinary key. */
const hasMergeKey = (value) => Array.isArray(value) ? value.some(hasMergeKey) : isMap(value) && Object.entries(value).some(([key, inner]) => key === "<<" || hasMergeKey(inner));
const unknownKeys = (value, known) => Object.keys(value).filter((key) => !known.includes(key));
const sameLabels = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);

/** A selector the check accepts is `matchLabels` alone, with at least one label; `{}` selects everything. */
function labelsOf(selector, what, errors) {
  if (!isMap(selector) || !isMap(selector.matchLabels) || Object.keys(selector.matchLabels).length === 0) {
    errors.push(`${what} is absent or empty, which selects everything`);
    return null;
  }
  const extra = unknownKeys(selector, ["matchLabels"]);
  if (extra.length > 0) {
    errors.push(`${what} uses ${extra.join(", ")}; only matchLabels is accepted`);
    return null;
  }
  return selector.matchLabels;
}

/**
 * Why `policy` admits more than `peer` to the pod, one sentence per defect; [] when it admits exactly that peer on TCP
 * container ports. `pod` is { labels, ports }, where ports are the container ports the peer may reach; `peer` is { namespaceLabels, podLabels }. Anything not recognised is a defect.
 */
export function networkPolicyErrors(policy, pod, peer) {
  if (!isMap(policy) || policy.kind !== "NetworkPolicy") return [`kind is ${isMap(policy) ? policy.kind : typeof policy}, not NetworkPolicy`];
  if (!isMap(policy.spec)) return ["the policy has no spec"];
  const errors = [];
  const { spec } = policy;
  const extraSpec = unknownKeys(spec, ["podSelector", "policyTypes", "ingress"]);
  if (extraSpec.length > 0) errors.push(`spec has ${extraSpec.join(", ")}, which this check does not accept`);
  if (!Array.isArray(spec.policyTypes) || !spec.policyTypes.includes("Ingress")) errors.push("policyTypes does not include Ingress, so inbound traffic is not filtered");
  const selected = labelsOf(spec.podSelector, "the policy's podSelector", errors);
  if (selected && !Object.entries(selected).every(([key, value]) => pod.labels[key] === value)) {
    errors.push("the policy's podSelector does not match the Studio pod's labels, so the pod is not covered");
  }
  if (!Array.isArray(spec.ingress) || spec.ingress.length !== 1) {
    errors.push(`the policy has ${Array.isArray(spec.ingress) ? spec.ingress.length : "no"} ingress rules; exactly one is accepted`);
    return errors;
  }
  const [rule] = spec.ingress;
  if (!isMap(rule)) return [...errors, "the ingress rule is not a mapping"];
  const extraRule = unknownKeys(rule, ["from", "ports"]);
  if (extraRule.length > 0) errors.push(`the ingress rule has ${extraRule.join(", ")}, which this check does not accept`);
  if (!Array.isArray(rule.from) || rule.from.length === 0) {
    errors.push("the ingress rule has no from list, which admits every source");
  } else if (rule.from.length !== 1) {
    errors.push(`the ingress rule has ${rule.from.length} peers; exactly one is accepted, with both selectors in the same list item`);
  } else if (!isMap(rule.from[0])) {
    errors.push("the peer is not a mapping");
  } else {
    const [from] = rule.from;
    const extraPeer = unknownKeys(from, ["namespaceSelector", "podSelector"]);
    if (extraPeer.length > 0) errors.push(`the peer has ${extraPeer.join(", ")}; only namespaceSelector and podSelector are accepted`);
    const namespaces = labelsOf(from.namespaceSelector, "the peer's namespaceSelector", errors);
    if (namespaces && !sameLabels(namespaces, peer.namespaceLabels)) errors.push("the peer's namespaceSelector is not the ingress controller's namespace");
    const pods = labelsOf(from.podSelector, "the peer's podSelector", errors);
    if (pods && !sameLabels(pods, peer.podLabels)) errors.push("the peer's podSelector is not the ingress controller's pod labels");
  }
  if (!Array.isArray(rule.ports) || rule.ports.length === 0) {
    errors.push("the ingress rule has no ports list, which admits every port");
  } else {
    for (const port of rule.ports) {
      const ok = isMap(port) && unknownKeys(port, ["protocol", "port"]).length === 0 && port.protocol === "TCP" && Number.isInteger(port.port) && pod.ports.includes(port.port);
      if (!ok) errors.push(`port ${JSON.stringify(port)} is not one explicit TCP port that the peer may reach on the Studio pod`);
    }
  }
  return errors;
}

/** The raw manifests must apply one NetworkPolicy that admits only the ingress controller, and the chart must default to the same peer. */
export function checkRawNetworkPolicy(root) {
  const file = `${K8S_DIR}/${K8S_NETWORK_POLICY}`;
  try {
    const kustomization = YAML.parse(read(root, `${K8S_DIR}/kustomization.yaml`));
    const resources = kustomization?.resources;
    if (!Array.isArray(resources) || !resources.includes(K8S_NETWORK_POLICY)) {
      return [`${K8S_DIR}/kustomization.yaml does not apply ${K8S_NETWORK_POLICY}, so every pod in the cluster can connect to Studio`];
    }
    const errors = [];
    // Patches, namespace and label transformers rewrite what is applied, so the checked files would no longer be what the cluster gets.
    const transformers = unknownKeys(kustomization, ["apiVersion", "kind", "resources"]);
    if (transformers.length > 0) errors.push(`${K8S_DIR}/kustomization.yaml has ${transformers.join(", ")}; only resources is accepted, so the applied files are the checked files`);
    // Policies add up, including a network plug-in's own kinds: an applied document of any other kind could admit more than this one does.
    if (new Set(resources).size !== resources.length || !resources.every(name =>
      typeof name === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.ya?ml$/.test(name) && lstatSync(resolve(root, K8S_DIR, name)).isFile())) {
      return [...errors, `${K8S_DIR}/kustomization.yaml must list distinct local YAML files`];
    }
    const applied = resources.flatMap((name) => readYamlDocs(resolve(root, K8S_DIR, name)).map((doc) => ({ name, doc })));
    for (const { name, doc } of applied) {
      if (!Object.hasOwn(K8S_APPLIED_KINDS, String(doc?.kind)) || K8S_APPLIED_KINDS[doc.kind] !== doc.apiVersion) errors.push(`${K8S_DIR}/${name} applies ${doc?.apiVersion} ${doc?.kind}, which this check does not accept`);
      // kubectl expands a merge key and this parser does not, so the checked document would not be the applied one.
      if (hasMergeKey(doc)) errors.push(`${K8S_DIR}/${name} uses a YAML merge key (<<), which this check does not expand; write the keys out`);
    }
    // A NodePort or LoadBalancer Service, or one with external IPs, takes connections from outside the cluster, usually on a node that may rewrite their source to its own address. A NetworkPolicy always admits the pod's own node, so the policy may not filter them.
    for (const { name, doc } of applied.filter(({ doc }) => doc?.kind === "Service")) {
      const type = doc.spec?.type ?? "ClusterIP";
      if (type !== "ClusterIP" || doc.spec?.externalIPs !== undefined) errors.push(`${K8S_DIR}/${name}: Service ${doc.metadata?.name} is ${type}${doc.spec?.externalIPs ? " with externalIPs" : ""}; only a ClusterIP Service without externalIPs is accepted`);
    }
    const policies = applied.filter(({ doc }) => doc?.kind === "NetworkPolicy");
    if (policies.length !== 1 || policies[0].name !== K8S_NETWORK_POLICY) {
      errors.push(`${K8S_DIR} applies ${policies.length} NetworkPolicy documents (${policies.map(({ name }) => name).join(", ")}); exactly one, in ${K8S_NETWORK_POLICY}, is accepted`);
    }
    const docs = applied.filter(entry => entry.name === K8S_NETWORK_POLICY).map(entry => entry.doc);
    if (docs.length !== 1) errors.push(`${file} holds ${docs.length} documents; exactly one is accepted`);
    // Every applied Deployment makes pods: one more, with other labels or on the host network, would be outside the policy.
    const deployments = applied.filter(({ doc }) => doc?.kind === "Deployment");
    if (deployments.length !== 1 || `${K8S_DIR}/${deployments[0].name}` !== K8S_DEPLOYMENT) {
      errors.push(`${K8S_DIR} applies ${deployments.length} Deployment documents (${deployments.map(({ name }) => name).join(", ")}); exactly one, in ${K8S_DEPLOYMENT}, is accepted`);
    }
    const deployment = deployments[0]?.doc;
    // A policy in another namespace selects nothing where the Deployment lands.
    if (docs[0]?.metadata?.namespace !== deployment?.metadata?.namespace) {
      errors.push(`${file}: metadata.namespace is ${docs[0]?.metadata?.namespace ?? "unset"} but the Deployment's is ${deployment?.metadata?.namespace ?? "unset"}, so the policy does not cover the Studio pod`);
    }
    const template = deployment?.spec?.template;
    const containerPorts = (template?.spec?.containers ?? []).flatMap((container) => container?.ports ?? []);
    const initPorts = (template?.spec?.initContainers ?? []).flatMap((container) => container?.ports ?? []);
    // A NetworkPolicy does not cover a pod on the host network, and many network plug-ins do not enforce it on a host port.
    // Anything but an absent key or a plain false is refused: kubectl reads `yes` and `on` as true, and this parser reads them as text.
    const hostNetwork = template?.spec?.hostNetwork;
    if (hostNetwork !== undefined && hostNetwork !== false) errors.push(`${K8S_DEPLOYMENT}: hostNetwork is ${JSON.stringify(hostNetwork)}, so the NetworkPolicy does not cover the Studio pod`);
    for (const port of [...containerPorts, ...initPorts].filter((port) => port?.hostPort !== undefined)) {
      errors.push(`${K8S_DEPLOYMENT}: container port ${port.name ?? port.containerPort} sets hostPort, which publishes it on the node outside the NetworkPolicy`);
    }
    // The raw Ingress routes only to the port named studio, so that is the only port the controller needs.
    const pod = {
      labels: template?.metadata?.labels ?? {},
      ports: containerPorts.filter((port) => port?.name === "studio").map((port) => port.containerPort)
    };
    if (pod.ports.length !== 1) errors.push(`${K8S_DEPLOYMENT}: ${pod.ports.length} container ports are named studio; exactly one is accepted`);
    errors.push(...networkPolicyErrors(docs[0], pod, INGRESS_CONTROLLER_PEER).map((error) => `${file}: ${error}`));
    const chart = YAML.parse(read(root, "deploy/helm/amc/values.yaml"))?.networkPolicy;
    const chartPeer = { namespaceLabels: chart?.ingressNamespaceSelector?.matchLabels ?? {}, podLabels: chart?.ingressPodSelector?.matchLabels ?? {} };
    const samePeer = sameLabels(chartPeer.namespaceLabels, INGRESS_CONTROLLER_PEER.namespaceLabels) && sameLabels(chartPeer.podLabels, INGRESS_CONTROLLER_PEER.podLabels);
    if (chart?.enabled !== true) errors.push("deploy/helm/amc/values.yaml: networkPolicy.enabled is not true");
    if (!samePeer || unknownKeys(chart?.ingressNamespaceSelector ?? {}, ["matchLabels"]).length > 0 || unknownKeys(chart?.ingressPodSelector ?? {}, ["matchLabels"]).length > 0) {
      errors.push(`deploy/helm/amc/values.yaml: the default networkPolicy ingress selectors do not name the same ingress controller as ${file}`);
    }
    return errors;
  } catch (error) {
    return [`${file}: cannot be checked: ${error.message}`];
  }
}

export function helmAvailable() {
  return spawnSync("helm", ["version", "--short"], { encoding: "utf8" }).status === 0;
}

/** Render the chart with helm; returns parsed documents or throws with helm's stderr. */
export function helmRender(chartDir, args = []) {
  const run = spawnSync("helm", ["template", "amc", chartDir, ...args], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`helm template ${args.join(" ")} failed: ${run.stderr.trim()}`);
  const docs = YAML.parseAllDocuments(run.stdout, { uniqueKeys: true });
  const errors = docs.flatMap((doc) => doc.errors.map((error) => error.message.split("\n")[0]));
  if (errors.length > 0) throw new Error(`helm template ${args.join(" ")} output does not parse: ${errors.join("; ")}`);
  return docs.map((doc) => doc.toJS()).filter(Boolean);
}

function checkHelmRender(root) {
  if (!helmAvailable()) return { errors: [], note: "helm: not on PATH; chart template rendering NOT exercised (static checks only)" };
  const errors = [];
  const chartDir = resolve(root, "deploy/helm/amc");
  // The ingress example leaves AMC_TRUSTED_PROXY_CIDRS to the operator and the chart refuses it empty (SR-10): render it with one.
  const exampleArgs = { "values-ingress-tls.yaml": ["--set", "env.AMC_TRUSTED_PROXY_CIDRS=10.244.1.17/32"] };
  const variants = [[], ...readdirSync(join(chartDir, "examples")).map((f) => ["-f", join(chartDir, "examples", f), ...(exampleArgs[f] ?? [])])];
  for (const args of variants) {
    try {
      const docs = helmRender(chartDir, args);
      if (!docs.some((doc) => doc.kind === "Deployment")) errors.push(`helm template ${args.join(" ")}: no Deployment`);
      for (const doc of docs) errors.push(...k8sSecretLiterals(doc, `helm template ${args.join(" ") || "(defaults)"}`));
    } catch (error) {
      errors.push(error.message);
    }
  }
  const digest = `sha256:${"0".repeat(64)}`;
  const mustRefuse = [
    ["--set", "replicaCount=2"],
    ["--set", "bootstrap.createSecret=true"],
    ["--set", "bootstrap.createSecret=true", "--set", "bootstrap.values.vaultPassphrase=change-me-x"],
    ["--set", "image.requireDigest=true"],
    ["-f", join(chartDir, "examples", "values-ingress-tls.yaml")],
    ["-f", join(chartDir, "examples", "values-ingress-tls.yaml"), "--set", "env.AMC_TRUSTED_PROXY_CIDRS=198.51.100.0/24"]
  ];
  for (const args of mustRefuse) {
    if (spawnSync("helm", ["template", "amc", chartDir, ...args], { encoding: "utf8" }).status === 0) errors.push(`helm template ${args.join(" ")} rendered; it must refuse`);
  }
  try {
    const images = helmRender(chartDir, ["--set", `image.digest=${digest}`]).flatMap((doc) => doc.spec?.template?.spec?.containers ?? []).map((c) => c.image);
    if (!images.length || images.some((image) => image !== `amc-studio@${digest}`)) errors.push(`helm template --set image.digest: images ${images.join(",")} are not repository@digest`);
  } catch (error) {
    errors.push(error.message);
  }
  const lint = spawnSync("helm", ["lint", chartDir], { encoding: "utf8" });
  if (lint.status !== 0) errors.push(`helm lint failed: ${lint.stdout.trim()} ${lint.stderr.trim()}`);
  return { errors, note: `helm: rendered defaults + ${variants.length - 1} example values files` };
}

export function validateAssets(root) {
  const versions = checkVersions(root);
  const probes = checkProbes(root);
  const render = checkHelmRender(root);
  const errors = [...versions.errors, ...findSecretLiterals(root), ...probes.errors, ...checkSingleWriter(root), ...checkRawNetworkPolicy(root), ...render.errors];
  return { ok: errors.length === 0, errors, versions, endpoints: probes.endpoints, notes: [render.note] };
}

const invokedDirectly = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  let result;
  try {
    result = validateAssets(root);
  } catch (error) {
    console.error(`validate-assets: ${error.message}`);
    process.exit(2);
  }
  const { versions } = result;
  const relation = versions.appVersion === versions.packageVersion ? "==" : "!=";
  console.log(`chart amc ${versions.chartVersion} appVersion ${versions.appVersion} ${relation} package.json ${versions.packageVersion}`);
  console.log(`quickstart AMC_VERSION ${versions.quickstartVersion} (published GitHub release pin)`);
  for (const endpoint of result.endpoints) console.log(`probe ${endpoint}`);
  for (const note of result.notes) console.log(note);
  for (const error of result.errors) console.log(`FAIL ${error}`);
  console.log(result.ok ? "validate-assets: OK" : `validate-assets: ${result.errors.length} failure(s)`);
  process.exit(result.ok ? 0 : 1);
}
