import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import * as YAML from "yaml";
import { loadStudioRuntimeConfig } from "../src/config/loadConfig.js";
import { vaultPassphraseFromEnv } from "../src/vault/passphraseFile.js";
import { interpolate, serviceEnv } from "./helpers/composeInterpolate.js";
import { dockerfileStudioHealthcheck } from "./helpers/deployPackFixtures.js";
import { ipAllowedByCidrs } from "../src/studio/clientAddress.js";
import { PROXY_TRUST_REFUSAL, assertProxyTrustNamed, resolveListenPolicy } from "../src/studio/listenPolicy.js";

const workspace = fileURLToPath(new URL("../", import.meta.url));

function read(path: string): string {
  return readFileSync(resolve(workspace, path), "utf8");
}

const COMPOSE_FILES = ["deploy/compose/docker-compose.yml", "deploy/compose/docker-compose.tls.yml",
  "deploy/compose/docker-compose.studio-api.yml", "docker/docker-compose.yml"] as const;
/** The Studio services by name: a check keyed on build.target would also catch the notary (studio target, not Studio). */
const STUDIO_SERVICES = [["deploy/compose/docker-compose.yml", "studio"], ["deploy/compose/docker-compose.tls.yml", "amc-studio"],
  ["docker/docker-compose.yml", "amc-studio"]] as const;
const HTTP_STACKS = ["deploy/compose/docker-compose.yml", "docker/docker-compose.yml"] as const;
type ComposeService = { image?: string; build?: { target?: string }; secrets?: string[];
  deploy?: { resources?: { limits?: { cpus?: string; memory?: string }; reservations?: { memory?: string } } }; tmpfs?: string | string[]; volumes?: (string | { target?: string })[]; ports?: string[];
  environment?: string[] | Record<string, unknown>; stop_grace_period?: string; restart?: string;
  healthcheck?: { test: string[]; interval?: string; timeout?: string; retries?: number; start_period?: string } };
const composeServices = (path: string): Record<string, ComposeService> => YAML.parse(read(path)).services;
/** Container path of a volume entry: `src:dst[:opts]` or the long form's `target`. */
const volumeTarget = (entry: string | { target?: string }) => typeof entry === "string" ? entry.split(":")[1] ?? entry : entry.target;
/** Compose/Docker duration (`30s`, `2m`, `1m30s`) in seconds. */
const seconds = (duration = "") => [...duration.matchAll(/(\d+)(h|m|s)/g)].reduce((total, [, n, unit]) => total + Number(n) * ({ h: 3600, m: 60, s: 1 } as Record<string, number>)[unit!]!, 0);

describe("compose runtime layout (LIVE-DEPLOY-01)", () => {
  it("mounts no volume beneath a tmpfs path (docker-helm 2026-11-07)", () => {
    // Docker creates the mount point of a volume nested in a tmpfs as root:root 0755, which assertOwnerOnly refuses.
    const nested: string[] = [];
    for (const file of COMPOSE_FILES) {
      for (const [name, service] of Object.entries(composeServices(file))) {
        const tmpfs = [service.tmpfs ?? []].flat().map((entry) => entry.split(":")[0]!);
        for (const target of (service.volumes ?? []).map(volumeTarget)) {
          for (const path of tmpfs) if (target === path || target?.startsWith(`${path}/`)) nested.push(`${file} ${name}: ${target} under tmpfs ${path}`);
        }
      }
    }
    expect(nested).toEqual([]);
  });

  it("persists the signed-control checkpoint root outside /data/amc", () => {
    for (const [file, name] of STUDIO_SERVICES) {
      const service = composeServices(file)[name]!;
      expect(serviceEnv(service).AMC_CONTROL_CHECKPOINT_DIR, `${file} ${name}`).toBe("/workspace/control-checkpoints");
      expect((service.volumes ?? []).map(volumeTarget), `${file} ${name}`).toContain("/workspace");
    }
    const dockerRun = /```bash\ndocker run --rm \\\n[\s\S]*?```/.exec(read("docker/README.md"))?.[0] ?? "";
    expect(dockerRun).toContain("-e AMC_CONTROL_CHECKPOINT_DIR=/workspace/control-checkpoints");
    expect(dockerRun).toContain("-v amc_control_checkpoints:/workspace");
    expect(dockerRun).toContain("-v amc_state:/home/amc/.config/amc/state");
    expect(dockerRun).not.toContain("--tmpfs /home/amc");
  });

  it("passes the operator's monitor-key pin to Studio only when it is set: unset by default, never empty (skeptic 2026-11-08)", () => {
    // Native-task verdicts count only when anchored to a pinned monitor key (P0-51). An empty value is not "unpinned":
    // loadSessionEventHistory refuses it as an invalid fingerprint, so Studio would show no task history and archive nothing.
    for (const [file, name] of STUDIO_SERVICES) {
      // A bare key (list) or a null value (mapping): Compose takes the value from .env or the shell and drops the variable when unset.
      const env = composeServices(file)[name]!.environment!;
      if (Array.isArray(env)) expect(env.filter((entry) => entry.startsWith("AMC_EXPECTED_MONITOR_FINGERPRINT")), `${file} ${name}`).toEqual(["AMC_EXPECTED_MONITOR_FINGERPRINT"]);
      else expect(env, `${file} ${name}`).toHaveProperty("AMC_EXPECTED_MONITOR_FINGERPRINT", null);
    }
    const example = read("deploy/compose/.env.example");
    expect(example).not.toMatch(/^AMC_EXPECTED_MONITOR_FINGERPRINT=/m);
    expect(example).toMatch(/^# AMC_EXPECTED_MONITOR_FINGERPRINT=<sha256/m);
  });

  it("gives Studio a stop grace period and a restart policy", () => {
    // Studio drains up to 10 s before it seals its session; Docker's 10 s default can kill it first.
    for (const [file, name] of [...STUDIO_SERVICES, ["deploy/compose/docker-compose.studio-api.yml", "amc-api"]] as const) {
      expect(composeServices(file)[name]!.stop_grace_period, `${file} ${name}`).toBe("40s");
    }
    expect(composeServices("deploy/compose/docker-compose.yml").studio!.restart).toBe("unless-stopped");
  });

  it("publishes HTTP ports on loopback unless AMC_PUBLISH_ADDRESS says otherwise", () => {
    for (const file of HTTP_STACKS) {
      for (const [name, service] of Object.entries(composeServices(file))) {
        for (const port of service.ports ?? []) expect(port, `${file} ${name}`).toMatch(/^\$\{AMC_PUBLISH_ADDRESS:-127\.0\.0\.1\}:/);
      }
    }
    const studioPort = (env: Record<string, string>) => composeServices("deploy/compose/docker-compose.yml").studio!.ports!
      .map((port) => interpolate(port, env)).find((port) => port.endsWith(":3212"));
    expect(studioPort({})).toBe("127.0.0.1:3212:3212");
    expect(studioPort({ AMC_STUDIO_PORT: "47123" })).toBe("127.0.0.1:47123:3212");
    expect(studioPort({ AMC_PUBLISH_ADDRESS: "0.0.0.0" })).toBe("0.0.0.0:3212:3212");
    expect(read("deploy/compose/.env.example")).toMatch(/^AMC_PUBLISH_ADDRESS=127\.0\.0\.1$/m);
  });
});

describe("compose image pins, limits and the backup secret (LIVE-DEPLOY-08)", () => {
  it("names every studio-target and api-target image through a pin variable", () => {
    // `up -d --build` keeps working for a first install; an upgrade or rollback changes the pin in .env, never by rebuild.
    let studioTargets = 0;
    for (const file of COMPOSE_FILES) {
      for (const [name, service] of Object.entries(composeServices(file))) {
        const target = service.build?.target ?? (name === "amc-verify" ? "studio" : undefined);
        if (target === "studio") { studioTargets += 1; expect(service.image, `${file} ${name}`).toMatch(/^\$\{AMC_STUDIO_IMAGE:-amc-studio:local\}$/); }
        if (target === "api") expect(service.image, `${file} ${name}`).toMatch(/^\$\{AMC_API_IMAGE:-amc-api:local\}$/);
      }
    }
    expect(studioTargets).toBe(5);
    expect(read("deploy/compose/.env.example")).toMatch(/^AMC_STUDIO_IMAGE=amc-studio:local$/m);
    expect(read("deploy/compose/.env.example")).toMatch(/^AMC_API_IMAGE=amc-api:local$/m);
  });

  it("pins every other TLS-stack image by digest", () => {
    // caddy:2.8 was pulled once, anonymously, on 2026-11-08; the manifest-list digest resolves on amd64 and arm64.
    for (const [name, service] of Object.entries(composeServices("deploy/compose/docker-compose.tls.yml"))) {
      if (service.image?.startsWith("${")) continue;
      expect(service.image, name).toMatch(/@sha256:[a-f0-9]{64}$/);
    }
  });

  it("limits the deploy/compose Studio services and hands them the backup passphrase secret", () => {
    for (const [file, name] of STUDIO_SERVICES.filter(([path]) => path.startsWith("deploy/compose/"))) {
      const service = composeServices(file)[name]!;
      expect(service.deploy?.resources, `${file} ${name}`).toEqual({ limits: { cpus: "${AMC_STUDIO_CPUS:-2}", memory: "2g" }, reservations: { memory: "512m" } });
      // Docker refuses a CPU limit above the host's CPU count, so a 1-vCPU host lowers it from .env (skeptic 2026-11-08).
      expect(interpolate(service.deploy!.resources!.limits!.cpus!, {}), `${file} ${name}`).toBe("2");
      expect(interpolate(service.deploy!.resources!.limits!.cpus!, { AMC_STUDIO_CPUS: "1" }), `${file} ${name}`).toBe("1");
      expect(service.secrets, `${file} ${name}`).toContain("amc_backup_passphrase");
      expect(serviceEnv(service).AMC_BACKUP_PASSPHRASE_FILE, `${file} ${name}`).toBe("/run/secrets/amc_backup_passphrase");
      expect(YAML.parse(read(file)).secrets.amc_backup_passphrase).toEqual({ file: "./secrets/amc_backup_passphrase.txt" });
    }
    expect(read("deploy/compose/.env.example")).toMatch(/^AMC_STUDIO_CPUS=2$/m);
    expect(existsSync(resolve(workspace, "deploy/compose/secrets/amc_backup_passphrase.txt.example"))).toBe(true);
    expect(read("deploy/compose/README.md")).toContain("`amc_backup_passphrase.txt`");
  });
});

describe("Caddy upstream keep-alive (coordinator P2)", () => {
  it("closes idle upstream connections before the Node server behind them does", () => {
    // Node's default keep-alive is 5 s (65 s only once the runtime lane sets it), and Caddy's default 2 min would reuse a
    // connection the server already closed (a 502), so every upstream closes first (skeptic 2026-11-08).
    for (const file of ["deploy/compose/Caddyfile", "deploy/compose/Caddyfile.studio-api"]) {
      const text = read(file);
      const proxies = [...text.matchAll(/reverse_proxy ([\w-]+:\d+)(?: \{[^{}]*?transport http \{\s*keepalive (\d+)s\s*\}\s*\})?/g)];
      expect(proxies.length, file).toBe((text.match(/reverse_proxy /g) ?? []).length);
      for (const [, upstream, seconds] of proxies) expect(Number(seconds ?? Infinity), `${file} ${upstream}`).toBeLessThan(5);
    }
  });
});

describe("Helm chart 0.4.2 signed-control checkpoint root (LIVE-DEPLOY-15)", () => {
  it("roots signed-control checkpoints on the state claim, outside the workspace, in the chart and the raw manifests", () => {
    // Firewall, guardrail, legal-hold and compiled-control journals checkpoint under AMC_CONTROL_CHECKPOINT_DIR; its default
    // ($HOME/.amc/control-checkpoints) is on the read-only root filesystem, and the root must be outside the workspace.
    expect(read("deploy/helm/amc/templates/configmap.yaml")).toContain(
      "AMC_CONTROL_CHECKPOINT_DIR: {{ printf \"%s/control-checkpoints\" .Values.amcHomeState.mountPath | quote }}");
    expect(YAML.parse(read("deploy/helm/amc/Chart.yaml")).version).toBe("0.4.2");
    const values = YAML.parse(read("deploy/helm/amc/values.yaml"));
    const rendered = `${values.amcHomeState.mountPath}/control-checkpoints`;
    expect(rendered.startsWith(`${values.workspace.mountPath}/`)).toBe(false);
    const studio = YAML.parse(read("deploy/k8s/deployment.yaml")).spec.template.spec.containers[0];
    expect(studio.env).toContainEqual({ name: "AMC_CONTROL_CHECKPOINT_DIR", value: rendered });
    expect(studio.volumeMounts).toContainEqual({ name: "amc-home-state", mountPath: values.amcHomeState.mountPath });
  });
});

describe("container healthcheck (LIVE-DEPLOY-03, L-HC)", () => {
  it("probes Studio over HTTP with a bounded timeout in the image and every compose Studio service", () => {
    // The CLI probe loaded the whole CLI for two GETs: 42 s under load against a 10 s timeout while /readyz was READY.
    const dockerfile = read("Dockerfile");
    const { options, cmd } = dockerfileStudioHealthcheck(dockerfile);
    expect(cmd?.slice(0, 2)).toEqual(["node", "-e"]);
    const probe = cmd![2]!;
    for (const part of ["/healthz", "/readyz", "AbortSignal.timeout("]) expect(probe).toContain(part);
    expect(dockerfile).not.toContain("\"studio\", \"healthcheck\"");
    expect(options).toBe("--interval=30s --timeout=10s --start-period=120s --retries=5");
    for (const [file, name] of STUDIO_SERVICES) {
      const healthcheck = composeServices(file)[name]!.healthcheck;
      expect(healthcheck?.test.slice(0, 3), `${file} ${name}`).toEqual(["CMD", "node", "-e"]);
      expect(healthcheck?.test[3], `${file} ${name}`).toBe(probe);
      expect(seconds(healthcheck?.timeout), `${file} ${name}`).toBeLessThanOrEqual(10);
      expect(seconds(healthcheck?.start_period), `${file} ${name}`).toBeGreaterThanOrEqual(60);
    }
    // The notary is built from the studio target but runs `amc notary start`; it keeps its own probe.
    expect(composeServices("deploy/compose/docker-compose.tls.yml")["amc-notary"]!.healthcheck?.test[3]).toContain("http://127.0.0.1:4343/readyz");
  });
});

describe("deployment pack assets", () => {
  it("includes docker runtime assets", () => {
    expect(existsSync(resolve(workspace, "Dockerfile"))).toBe(true);
    expect(existsSync(resolve(workspace, "docker/entrypoint.sh"))).toBe(true);
    expect(existsSync(resolve(workspace, "docker/.dockerignore"))).toBe(true);

    const dockerfile = read("Dockerfile");
    expect(dockerfile).toMatch(/FROM (\$\{NODE_IMAGE\}|node:20)/);
    expect(dockerfile).toContain("USER 10001:10001");
    expect(dockerfile).toContain("HEALTHCHECK");
  });

  it("sends every file the image copies into the build context", () => {
    const rules = read(".dockerignore").split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#")).map(line => {
      const glob = line.replace(/^!/, "").replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*\/|\*\*|\*/g, star => star === "**/" ? "(?:.*/)?" : star === "**" ? ".*" : "[^/]*");
      return { kept: line.startsWith("!"), matches: new RegExp(`^${glob}(?:/|$)`) };
    });
    const left = (path: string): boolean => rules.reduce((out, rule) => rule.matches.test(path) ? !rule.kept : out, false);
    const copied = read("Dockerfile").split("\n").filter(line => line.startsWith("COPY ") && !line.includes("--from="))
      .flatMap(line => line.split(/\s+/).slice(1, -1).filter(part => !part.startsWith("--")));

    expect(left("website/index.html")).toBe(true);
    expect(left("sdk/python/tests/test_bridge_redaction.py")).toBe(true);
    // The generated Python package carries this one test.
    expect(left("sdk/python/tests/test_amc_client.py")).toBe(false);
    expect(copied.length).toBeGreaterThan(20);
    expect(copied.filter(path => left(path) || !existsSync(resolve(workspace, path)))).toEqual([]);
  });

  it("does not advertise unverified GHCR quickstart images as published", () => {
    const readme = read("README.md") + read("docs/COMMANDS_BY_JOB.md");
    const publishing = read("docs/PUBLISHING.md");
    const audit = read("docs/archive/AUDIT_50_AGENTS_BATCH5.md");

    expect(readme).not.toContain("ghcr.io/agentmaturity/amc-quickstart");
    expect(readme).toContain("docker build -t amc-quickstart");
    expect(readme).toContain("Use the local build command unless a GHCR package has been verified public.");
    expect(publishing).toContain("GHCR visibility must be verified before publishing copy-paste `docker run ghcr.io/...` commands.");
    expect(audit).toContain("GHCR quickstart image claim — ✅ Resolved 2026-06-16");
    expect(audit).not.toContain("Status unknown (image may not be published)");
    expect(audit).not.toContain("not verified as actually published");
  });

  it("includes compose deployment assets", () => {
    const compose = read("deploy/compose/docker-compose.yml");
    expect(compose).toContain("amc_data:/data/amc");
    expect(compose).toContain("AMC_VAULT_PASSPHRASE_FILE");
    expect(compose).toContain("AMC_BOOTSTRAP_OWNER_PASSWORD_FILE");
    expect(compose).toContain("read_only: true");
    expect(compose).toContain("cap_drop:");
    expect(compose).toContain("ALL");

    const tls = read("deploy/compose/docker-compose.tls.yml");
    expect(tls).toContain("caddy");
    expect(tls).toContain("AMC_TRUSTED_PROXY_HOPS");
  });

  // SR-10: the shipped configs trusted every private range as a proxy, so any container or pod could forge X-Forwarded-For.
  const startWarnings = (env: Record<string, string>): string[] => {
    const lines: string[] = [];
    assertProxyTrustNamed(Number(env.AMC_TRUSTED_PROXY_HOPS ?? 0), resolveListenPolicy({ env, hostMode: false }), (line) => lines.push(line));
    return lines;
  };

  it("the TLS stack trusts only Caddy's fixed address, on a network declared in the file that only Caddy and Studio join", () => {
    const compose = YAML.parse(read("deploy/compose/docker-compose.tls.yml"));
    const studio = compose.services["amc-studio"];
    const caddy = compose.services.caddy;
    const fallback = (value: string): string => /^\$\{[A-Z_]+:-(.*)\}$/.exec(value)?.[1] ?? "";
    const proxyIp: string = caddy.networks.amc_edge.ipv4_address;
    expect(fallback(studio.environment.AMC_TRUSTED_PROXY_CIDRS)).toBe(`${proxyIp}/32`);
    expect(Object.keys(caddy.networks)).toEqual(["amc_edge"]);
    expect(ipAllowedByCidrs(proxyIp, [compose.networks.amc_edge.ipam.config[0].subnet])).toBe(true);
    // Follow-up 13 (TLS qualification run): Studio joins amc_edge before Caddy and took .2 dynamically, so Caddy failed
    // with "Address already in use". Dynamic addresses come from ip_range, inside the subnet and clear of Caddy's address.
    const { subnet, ip_range: dynamic } = compose.networks.amc_edge.ipam.config[0] as { subnet: string; ip_range?: string };
    expect(dynamic, "amc_edge needs an ip_range that leaves Caddy's fixed address free").toBeDefined();
    expect(ipAllowedByCidrs(proxyIp, [dynamic!])).toBe(false);
    expect(ipAllowedByCidrs(dynamic!.split("/")[0]!, [subnet])).toBe(true);
    const onEdge = Object.entries(compose.services as Record<string, { networks?: unknown }>)
      .filter(([, service]) => JSON.stringify(service.networks ?? []).includes("amc_edge")).map(([name]) => name);
    expect(onEdge.sort()).toEqual(["amc-studio", "caddy"]);
    expect(startWarnings({ AMC_TRUSTED_PROXY_HOPS: String(studio.environment.AMC_TRUSTED_PROXY_HOPS),
      AMC_TRUSTED_PROXY_CIDRS: fallback(studio.environment.AMC_TRUSTED_PROXY_CIDRS), AMC_ALLOWED_CIDRS: fallback(studio.environment.AMC_ALLOWED_CIDRS) })).toEqual([]);
  });

  it("the Helm chart trusts no proxy by default; the raw manifests refuse to start until one is named; the docs say so", () => {
    const values = YAML.parse(read("deploy/helm/amc/values.yaml"));
    expect([values.env.AMC_TRUSTED_PROXY_HOPS, values.env.AMC_TRUSTED_PROXY_CIDRS]).toEqual(["0", ""]);
    const example = YAML.parse(read("deploy/helm/amc/examples/values-ingress-tls.yaml"));
    expect(example.env.AMC_TRUSTED_PROXY_CIDRS, "the ingress example leaves the proxy for the operator to name").toBe("");
    expect(() => startWarnings({ ...values.env, ...example.env })).toThrow(PROXY_TRUST_REFUSAL);
    expect(startWarnings({ ...values.env, ...example.env, AMC_TRUSTED_PROXY_CIDRS: "10.244.1.17/32" }), "a real ingress pod address").toEqual([]);
    const k8s = YAML.parse(read("deploy/k8s/configmap.yaml")).data;
    expect(k8s.AMC_TRUSTED_PROXY_CIDRS).toBe("");
    expect(() => startWarnings(k8s)).toThrow(PROXY_TRUST_REFUSAL);
    expect(read("docs/KUBERNETES_HELM_DEPLOYMENT.md")).toContain('--set env.AMC_TRUSTED_PROXY_CIDRS="$INGRESS_POD_CIDRS"');
    expect(read("docs/SECURITY_DEPLOYMENT.md")).not.toContain("name the private ranges");
    expect(read("deploy/compose/README.md")).toContain("`amc_edge` network");
  });

  it("helm refuses an Ingress or proxy hops without named proxies, when the helm binary is available", () => {
    if (spawnSync("helm", ["version"], { encoding: "utf8" }).status !== 0) return;
    const chart = join(workspace, "deploy/helm/amc");
    const render = (...args: string[]) => spawnSync("helm", ["template", "amc", chart, ...args], { encoding: "utf8" });
    for (const args of [["--set", "ingress.enabled=true"], ["--set", "env.AMC_TRUSTED_PROXY_HOPS=1"],
      ["--set", "ingress.enabled=true", "--set", "env.AMC_TRUSTED_PROXY_CIDRS=10.244.1.0/24"]]) {
      const refused = render(...args);
      expect(refused.status, args.join(" ")).toBe(1);
      expect(refused.stderr).toContain("env.AMC_TRUSTED_PROXY_CIDRS set to the ingress controller pods' addresses");
    }
    const named = render("--set", "ingress.enabled=true", "--set", "env.AMC_TRUSTED_PROXY_HOPS=1", "--set", "env.AMC_TRUSTED_PROXY_CIDRS=10.244.1.0/24");
    expect(named.status, named.stderr).toBe(0);
    expect(named.stdout).toContain('AMC_TRUSTED_PROXY_CIDRS: "10.244.1.0/24"');
    // The ingress example renders only once the operator names a real proxy; documentation ranges are refused.
    const example = join(chart, "examples/values-ingress-tls.yaml");
    const asShipped = render("-f", example);
    expect(asShipped.status).toBe(1);
    expect(asShipped.stderr).toContain("env.AMC_TRUSTED_PROXY_CIDRS set to the ingress controller pods' addresses");
    expect(render("-f", example, "--set", "env.AMC_TRUSTED_PROXY_CIDRS=10.244.1.17/32").status).toBe(0);
    for (const cidr of ["198.51.100.0/24", "192.0.2.7/32", "203.0.113.0/24", "2001:db8::/32", "10.244.1.17/32\\,198.51.100.9/32"]) {
      const placeholder = render("-f", example, "--set", `env.AMC_TRUSTED_PROXY_CIDRS=${cidr}`);
      expect(placeholder.status, cidr).toBe(1);
      expect(placeholder.stderr, cidr).toContain("is a documentation range (RFC 5737/3849)");
    }
  });

  it("persists <AMC home>/state, where anti-rollback marks live, in compose and the Helm chart (P1-08 review M4)", () => {
    const statePath = "/home/amc/.config/amc/state";
    for (const file of ["docker/docker-compose.yml", "deploy/compose/docker-compose.yml", "deploy/compose/docker-compose.tls.yml", "deploy/compose/docker-compose.studio-api.yml"]) {
      expect(read(file), file).toMatch(new RegExp(`- [a-z_-]+:${statePath.replace(/\//g, "\\/")}`));
    }
    expect(read("Dockerfile")).toContain(statePath);
    const values = read("deploy/helm/amc/values.yaml");
    expect(values).toContain(`mountPath: ${statePath}`);
    expect(values).toMatch(/amcHomeState:\n  mountPath: [^\n]+\n  persistence:\n    enabled: true/);
    expect(read("deploy/helm/amc/templates/pvc-state.yaml")).toContain("name: {{ include \"amc.fullname\" . }}-state");
    const deployment = read("deploy/helm/amc/templates/deployment.yaml");
    expect(deployment).toContain("- name: amc-home-state\n              mountPath: {{ .Values.amcHomeState.mountPath }}");
    expect(deployment).toContain("claimName: {{ include \"amc.fullname\" . }}-state");
    // The raw manifests match chart 0.3.0.
    expect(read("deploy/k8s/pvc.yaml")).toContain("name: amc-home-state");
    expect(read("deploy/k8s/deployment.yaml")).toContain("- name: amc-home-state\n              mountPath: /home/amc/.config/amc/state");
    expect(read("deploy/k8s/deployment.yaml")).toContain("claimName: amc-home-state");
  });

  it("includes helm chart templates", () => {
    const required = [
      "deploy/helm/amc/Chart.yaml",
      "deploy/helm/amc/values.yaml",
      "deploy/helm/amc/templates/deployment.yaml",
      "deploy/helm/amc/templates/service.yaml",
      "deploy/helm/amc/templates/ingress.yaml",
      "deploy/helm/amc/templates/configmap.yaml",
      "deploy/helm/amc/templates/secret.yaml",
      "deploy/helm/amc/templates/pvc.yaml",
      "deploy/helm/amc/templates/serviceaccount.yaml",
      "deploy/helm/amc/templates/networkpolicy.yaml",
      "deploy/helm/amc/templates/poddisruptionbudget.yaml",
      "deploy/helm/amc/templates/_helpers.tpl"
    ];
    for (const path of required) {
      expect(existsSync(resolve(workspace, path))).toBe(true);
    }
    expect(existsSync(resolve(workspace, "deploy/helm/amc/examples/values-internal-only.yaml"))).toBe(true);
    expect(existsSync(resolve(workspace, "deploy/helm/amc/examples/values-ingress-tls.yaml"))).toBe(true);
    expect(existsSync(resolve(workspace, "deploy/helm/amc/examples/values-persistent-bootstrap.yaml"))).toBe(true);
    const values = read("deploy/helm/amc/values.yaml");
    expect(values).toContain("ingressNamespaceSelector:");
    expect(values).toContain("dnsNamespaceSelector:");
    expect(values).toContain("allowedEgressCidrs: []");
  });

  it("documents Kubernetes, Helm, and Terraform deployment paths", () => {
    const guide = read("docs/KUBERNETES_HELM_DEPLOYMENT.md");
    expect(guide).toContain("helm upgrade --install amc deploy/helm/amc");
    expect(guide).toContain("kubectl -n amc-system create secret generic amc-bootstrap");
    expect(guide).toContain("GET /healthz");
    expect(guide).toContain("GET /readyz");
    expect(guide).toContain("deploy/terraform/helm-release/");
    expect(guide).toContain("Terraform state is not the right place for those values");
    expect(guide).toContain("Helm `install` docs");
    expect(guide).toContain("Kubernetes probe docs");

    const terraformMain = read("deploy/terraform/helm-release/main.tf");
    const terraformVersions = read("deploy/terraform/helm-release/versions.tf");
    const terraformVars = read("deploy/terraform/helm-release/variables.tf");
    const terraformReadme = read("deploy/terraform/helm-release/README.md");
    expect(terraformVersions).toContain('source  = "hashicorp/helm"');
    expect(terraformMain).toContain('resource "helm_release" "amc"');
    expect(terraformMain).toContain("create_namespace = true");
    expect(terraformMain).toContain("atomic           = true");
    expect(terraformMain).toContain("cleanup_on_fail  = true");
    expect(terraformMain).toContain("lint             = true");
    expect(terraformMain).toContain("wait             = true");
    expect(terraformVars).not.toContain("passphrase");
    expect(terraformVars).not.toContain("password");
    expect(terraformReadme).toContain("Do not put vault passphrases or owner passwords in `terraform.tfvars`");

    const audit = read("docs/archive/AUDIT_50_AGENTS_BATCH5.md");
    expect(audit).toContain("Kubernetes/Helm deployment guide** — ✅ Resolved 2026-06-16");
    expect(audit).toContain("Terraform Helm-release example exists at `deploy/terraform/helm-release/`");
    expect(audit).not.toContain("No Kubernetes Helm chart or k8s manifests.");
    expect(audit).not.toContain("No Terraform or Pulumi modules.");
    expect(audit).not.toContain("cloud native story is still pre-Kubernetes");
  });

  it("parses deployment env config including *_FILE secret loaders", () => {
    const config = loadStudioRuntimeConfig({
      AMC_WORKSPACE_DIR: "/tmp/amc",
      AMC_BIND: "0.0.0.0",
      AMC_STUDIO_PORT: "3322",
      AMC_GATEWAY_PORT: "3310",
      AMC_PROXY_PORT: "3311",
      AMC_TOOLHUB_PORT: "3313",
      AMC_ALLOWED_CIDRS: "127.0.0.1/32,10.0.0.0/8",
      AMC_CORS_ALLOWED_ORIGINS: "https://example.test",
      AMC_LAN_MODE: "true",
      AMC_ALLOW_PUBLIC_BIND: "true",
      AMC_QUERY_LEASE_CARRIER_ENABLED: "false",
      AMC_TRUSTED_PROXY_HOPS: "1",
      AMC_DATA_RETENTION_DAYS: "15",
      AMC_MAX_REQUEST_BYTES: "2000000"
    });
    expect(config.workspaceDir).toBe("/tmp/amc");
    expect(config.bind).toBe("0.0.0.0");
    expect(config.studioPort).toBe(3322);
    expect(config.gatewayPort).toBe(3310);
    expect(config.proxyPort).toBe(3311);
    expect(config.toolhubPort).toBe(3313);
    expect(config.allowedCidrs).toEqual(["127.0.0.1/32", "10.0.0.0/8"]);
    expect(config.corsAllowedOrigins).toEqual(["https://example.test"]);
    expect(config.lanMode).toBe(true);
  });

  // Follow-up 1 to B1: one reader, in which AMC_VAULT_PASSPHRASE always wins (this case used to assert that the file won
  // at studio start while every other command let the variable win). The runtime config no longer carries the value.
  it("lets AMC_VAULT_PASSPHRASE win over the passphrase file, as every command does", () => {
    const tmp = mkdtempSync(join(tmpdir(), "amc-deploy-test-"));
    try {
      const passphraseFile = join(tmp, "vault.txt");
      writeFileSync(passphraseFile, "file-passphrase-123", { encoding: "utf8", mode: 0o600 });
      expect(vaultPassphraseFromEnv({ AMC_VAULT_PASSPHRASE: "explicit-variable", AMC_VAULT_PASSPHRASE_FILE: passphraseFile })).toBe("explicit-variable");
      expect(vaultPassphraseFromEnv({ AMC_VAULT_PASSPHRASE_FILE: passphraseFile })).toBe("file-passphrase-123");
      expect(loadStudioRuntimeConfig({ AMC_WORKSPACE_DIR: "/tmp/amc", AMC_VAULT_PASSPHRASE_FILE: passphraseFile })).not.toHaveProperty("vaultPassphrase");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reads the dashboard port from AMC_DASHBOARD_PORT and refuses one another service uses", () => {
    expect(loadStudioRuntimeConfig({ AMC_WORKSPACE_DIR: "/tmp/amc" }).dashboardPort).toBe(4173);
    expect(loadStudioRuntimeConfig({ AMC_WORKSPACE_DIR: "/tmp/amc", AMC_DASHBOARD_PORT: "45173" }).dashboardPort).toBe(45173);
    expect(() => loadStudioRuntimeConfig({ AMC_WORKSPACE_DIR: "/tmp/amc", AMC_DASHBOARD_PORT: "3212" }))
      .toThrow(/port 3212 is assigned to multiple services \(AMC_STUDIO_PORT, AMC_DASHBOARD_PORT\)/);
    // Unset, the dashboard keeps falling back to a free port, so a service already on 4173 stays valid.
    expect(loadStudioRuntimeConfig({ AMC_WORKSPACE_DIR: "/tmp/amc", AMC_METRICS_PORT: "4173" }).metricsPort).toBe(4173);
  });

  it("rejects duplicate runtime port assignments", () => {
    expect(() =>
      loadStudioRuntimeConfig({
        AMC_WORKSPACE_DIR: "/tmp/amc",
        AMC_STUDIO_PORT: "3212",
        AMC_GATEWAY_PORT: "3212"
      })
    ).toThrow(/assigned to multiple services/i);
  });

  it("rejects invalid boolean env values", () => {
    expect(() =>
      loadStudioRuntimeConfig({
        AMC_WORKSPACE_DIR: "/tmp/amc",
        AMC_LAN_MODE: "maybe"
      })
    ).toThrow(/invalid boolean/i);
  });

  it("requires passphrase file when bootstrap mode is enabled", () => {
    expect(() =>
      loadStudioRuntimeConfig({
        AMC_WORKSPACE_DIR: "/tmp/amc",
        AMC_BOOTSTRAP: "true"
      })
    ).toThrow(/AMC_VAULT_PASSPHRASE_FILE/i);
  });

  it("helm template renders when helm binary is available", () => {
    const helmVersion = spawnSync("helm", ["version"], { encoding: "utf8" });
    if (helmVersion.status !== 0) {
      expect(true).toBe(true);
      return;
    }
    const rendered = spawnSync("helm", ["template", "amc", join(workspace, "deploy/helm/amc")], {
      encoding: "utf8"
    });
    expect(rendered.status).toBe(0);
    expect(`${rendered.stdout}${rendered.stderr}`).toContain("kind: Deployment");
  });
});

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CHART = fileURLToPath(new URL("../deploy/helm/amc/", import.meta.url));
const KEYS = ["vaultPassphrase", "ownerUsername", "ownerPassword", "notaryPassphrase", "notaryAuthSecret"] as const;
type BootstrapValues = Record<(typeof KEYS)[number], string>;
const VALID_VALUES: BootstrapValues = {
  vaultPassphrase: "p014-public-fixture-vault",
  ownerUsername: "p014-public-fixture-owner",
  ownerPassword: "p014-public-fixture-password",
  notaryPassphrase: "p014-public-fixture-notary",
  notaryAuthSecret: "p014-public-fixture-notary-auth"
};
const PLACEHOLDERS = [
  ["change-me-public-fixture", "vaultPassphrase"],
  ["CHANGE-ME-public-fixture", "vaultPassphrase"],
  ["change-me-public-fixture", "ownerUsername"],
  ["CHANGE-ME-public-fixture", "ownerUsername"],
  ["change-me-public-fixture", "ownerPassword"],
  ["CHANGE-ME-public-fixture", "ownerPassword"],
  ["change-me-public-fixture", "notaryPassphrase"],
  ["CHANGE-ME-public-fixture", "notaryPassphrase"],
  ["change-me-public-fixture", "notaryAuthSecret"],
  ["CHANGE-ME-public-fixture", "notaryAuthSecret"]
] as const;

interface Manifest {
  kind?: string;
  metadata?: { name?: string; annotations?: Record<string, string> };
  type?: string;
  stringData?: Record<string, string>;
}

function render(values?: Partial<BootstrapValues>) {
  const temp = mkdtempSync(join(tmpdir(), "amc-helm-secrets-"));
  try {
    const args = ["template", "amc", CHART];
    if (values !== undefined) {
      const valuesPath = join(temp, "values.json");
      writeFileSync(valuesPath, JSON.stringify({ bootstrap: { createSecret: true, values } }), { encoding: "utf8", mode: 0o600 });
      args.push("--values", valuesPath);
    }
    // Helm must be installed; spawn errors, signals and timeouts are failures, never refusals.
    const result = spawnSync("helm", args, { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    const details = JSON.stringify({ status: result.status, signal: result.signal, error: result.error?.message, stdout: result.stdout, stderr: result.stderr });
    expect(result.error, details).toBeUndefined();
    expect(result.signal, details).toBeNull();
    expect(typeof result.status, details).toBe("number");
    return { ...result, details };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function successfulManifests(result: ReturnType<typeof render>): Manifest[] {
  expect(result.status, result.details).toBe(0);
  const documents = YAML.parseAllDocuments(result.stdout, { uniqueKeys: true });
  expect(documents.flatMap((document) => document.errors.map((error) => error.message)), result.details).toEqual([]);
  return documents.map((document) => document.toJS() as Manifest | null | undefined)
    .filter((document): document is Manifest => document !== null && document !== undefined);
}

function expectRefusal(values: Partial<BootstrapValues>, diagnostic: string) {
  const result = render(values);
  expect(result.status, result.details).toBe(1);
  expect(result.stderr, result.details).toContain(diagnostic);
}

describe("Helm bootstrap Secret defaults and explicit values", () => {
  it("default chart renders no bootstrap Secret", () => {
    const documents = successfulManifests(render());
    expect(documents.filter((document) => document.kind === "Deployment").length).toBeGreaterThan(0);
    expect(documents.filter((document) => document.kind === "Secret")).toEqual([]);
  });

  it("explicit five-key bootstrap opt-in renders exactly the supplied Secret", () => {
    const documents = successfulManifests(render(VALID_VALUES));
    expect(documents.filter((document) => document.kind === "Deployment").length).toBeGreaterThan(0);
    const secrets = documents.filter((document) => document.kind === "Secret");
    expect(secrets).toHaveLength(1);
    const secret = secrets[0]!;
    expect(secret.metadata?.name).toBe("amc-bootstrap");
    expect(secret.type).toBe("Opaque");
    expect(secret.metadata?.annotations).toEqual({ "helm.sh/resource-policy": "keep" });
    expect(secret.stringData).toEqual(VALID_VALUES);
  });

  it.each(KEYS)("refuses missing bootstrap.values.%s", (key) => {
    const values: Partial<BootstrapValues> = { ...VALID_VALUES };
    delete values[key];
    expectRefusal(values, `bootstrap.values.${key} is required when bootstrap.createSecret=true`);
  });

  it.each(PLACEHOLDERS)("refuses %s for bootstrap.values.%s", (placeholder, key) => {
    // The chart's values.schema.json refuses a change-me value before the template's own check can run.
    expectRefusal({ ...VALID_VALUES, [key]: placeholder }, `at '/bootstrap/values/${key}': 'not' failed`);
  });
});
