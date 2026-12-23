import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { isIPv6 } from "node:net";
import { URL } from "node:url";
import { hashBinaryOrPath, openLedger } from "../ledger/ledger.js";
import { wrapAnyOutcome } from "../ledger/monitor.js";
import { recordedArgv } from "../bridge/bridgeRedaction.js";
import { resolveAgentId } from "../fleet/paths.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

export interface SandboxRunOptions {
  workspace: string;
  agentId?: string;
  command: string;
  args: string[];
  gatewayRoute?: string;
  gatewayProxyUrl?: string;
  image?: string;
  networkName?: string;
  /**
   * Environment for the container. Only the names go into the docker argv (`-e NAME`); docker reads each value from its
   * own environment, so no value is in argv or in the evidence that records it.
   */
  env?: Readonly<Record<string, string>>;
  /** Values to scrub from the recorded argv and output (a lease in `env`). */
  scrubValues?: readonly string[];
  /** The id of a lease carried in `env`; the attestation records it and the `env` names, never a value. */
  leaseId?: string;
}

function dockerAvailable(): { ok: boolean; version: string } {
  const out = spawnSync("docker", ["--version"], { encoding: "utf8" });
  if (out.status !== 0) {
    return {
      ok: false,
      version: ""
    };
  }
  return {
    ok: true,
    version: `${out.stdout ?? ""}${out.stderr ?? ""}`.trim()
  };
}

function maybeContainerEndpoint(endpoint: string | undefined): string | undefined {
  if (!endpoint) {
    return undefined;
  }
  try {
    const parsed = new URL(endpoint);
    if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") {
      parsed.hostname = "host.docker.internal";
      return parsed.toString();
    }
    return endpoint;
  } catch {
    return endpoint;
  }
}

/**
 * docker reads a value in the image position as one of its own options when it starts with a dash, so only a plain
 * image reference may stand there: a letter, a digit or `[` (an IPv6 registry host) first, then the characters of
 * names, tags, hosts and digests.
 */
const DOCKER_IMAGE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/;
function permittedImageArgument(image: string): boolean {
  if (DOCKER_IMAGE_REFERENCE.test(image)) return true;
  const registry = /^\[([a-fA-F0-9:.]+)\](?::[0-9]+)?\/(.+)$/.exec(image);
  return !!registry && isIPv6(registry[1]!) && DOCKER_IMAGE_REFERENCE.test(registry[2]!);
}

/** Named so the API can answer 400 for it alone; the router loads this module lazily and matches the name. */
class SandboxArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxArgumentError";
  }
}

/**
 * The image to run: the default when none is given (left out or null), otherwise the caller's value once it is a
 * docker image reference.
 */
function sandboxImage(image: unknown): string {
  if (image === undefined || image === null) return "node:20-alpine";
  if (typeof image !== "string" || !permittedImageArgument(image)) throw new SandboxArgumentError("sandbox image must be a docker image reference");
  return image;
}

/** The network a caller names: a docker network name of its own, never the network of the host or of another container. */
const DOCKER_NETWORK_NAME = /^(?!host$)[A-Za-z0-9][A-Za-z0-9_.-]*$/;
function sandboxNetwork(name: unknown): string {
  if (typeof name !== "string" || !DOCKER_NETWORK_NAME.test(name)) {
    throw new SandboxArgumentError("sandbox network must be a docker network name, and not the host network");
  }
  return name;
}

export function buildSandboxDockerArgs(opts: SandboxRunOptions): string[] {
  const image = sandboxImage(opts.image);
  const agentId = resolveAgentId(opts.workspace, opts.agentId);
  const containerRoute = maybeContainerEndpoint(opts.gatewayRoute);
  const containerProxy = maybeContainerEndpoint(opts.gatewayProxyUrl);
  const useGatewayRoute = Boolean(containerRoute && containerRoute.length > 0);
  const useProxy = Boolean(containerProxy && containerProxy.length > 0);

  const args: string[] = ["run", "--rm"];
  if (opts.networkName) {
    args.push("--network", sandboxNetwork(opts.networkName));
  } else if (useGatewayRoute) {
    args.push("--add-host", "host.docker.internal:host-gateway");
    args.push("--network", "bridge");
  } else {
    args.push("--network", "none");
  }
  if (useGatewayRoute || useProxy) {
    args.push("--add-host", "host.docker.internal:host-gateway");
  }
  // First, so the container endpoints below win over a host-side value of the same name.
  for (const name of Object.keys(opts.env ?? {})) args.push("-e", name);

  args.push("-e", `AMC_AGENT_ID=${agentId}`);
  if (containerRoute) {
    args.push("-e", `OPENAI_BASE_URL=${containerRoute}`);
    args.push("-e", `OPENAI_API_BASE=${containerRoute}`);
    args.push("-e", `OPENAI_API_HOST=${containerRoute}`);
    args.push("-e", `AMC_LLM_BASE_URL=${containerRoute}`);
  }
  if (useProxy && containerProxy) {
    args.push("-e", `HTTP_PROXY=${containerProxy}`);
    args.push("-e", `HTTPS_PROXY=${containerProxy}`);
    args.push("-e", "NO_PROXY=localhost,127.0.0.1,::1");
  }

  args.push(image);
  args.push(opts.command);
  args.push(...opts.args);
  return args;
}

function recordSandboxAttestation(params: {
  workspace: string;
  agentId: string;
  image: string;
  command: string;
  args: string[];
  networkName?: string;
  gatewayRoute?: string;
  gatewayProxyUrl?: string;
  scrubValues?: readonly string[];
  envKeys: string[];
  leaseId: string | null;
}): void {
  // P0-55: under AMC_NO_SIGN=1 the attestation shares the unsigned store with the docker session wrapAny records.
  const ledger = openLedger(params.workspace, process.env.AMC_NO_SIGN === "1" ? { store: "unsigned" } : {});
  const sessionId = randomUUID();
  try {
    // Stored like the process_start row wrapAny writes (P2-02).
    const argv = recordedArgv(params.workspace, params.command, params.args, params.scrubValues);
    const version = spawnSync("docker", ["--version"], { encoding: "utf8" });
    const versionText = `${version.stdout ?? ""}${version.stderr ?? ""}`.trim() || "unknown";
    ledger.startSession({
      sessionId,
      runtime: "sandbox",
      binaryPath: "docker",
      binarySha256: hashBinaryOrPath("docker", versionText)
    });

    let imageHash = "unknown";
    try {
      const inspect = spawnSync("docker", ["image", "inspect", "--format", "{{.Id}}", params.image], { encoding: "utf8" });
      if (inspect.status === 0) {
        imageHash = `${inspect.stdout ?? ""}`.trim() || "unknown";
      }
    } catch {
      imageHash = "unknown";
    }

    const receipt = {
      agentId: params.agentId,
      image: params.image,
      imageHash,
      command: argv.command,
      args: argv.args,
      envKeys: params.envKeys,
      leaseId: params.leaseId,
      networkMode: params.networkName ? "internal_bridge" : "none",
      networkName: params.networkName ?? null,
      gatewayRoute: params.gatewayRoute ?? null,
      gatewayProxyUrl: params.gatewayProxyUrl ?? null
    };
    // The container run is the confinement: the row names its backend and the digest of what it was started with.
    const audit = { auditType: "SANDBOX_EXECUTION_ENABLED", severity: "LOW", ...receipt,
      sandboxBackend: "docker", confinementReceiptSha256: sha256Hex(canonicalize(receipt)) };
    ledger.appendEvidence({
      sessionId,
      runtime: "sandbox",
      eventType: "audit",
      payload: JSON.stringify(audit),
      payloadExt: "json",
      inline: true,
      meta: { ...audit, trustTier: "OBSERVED" }
    });
    ledger.sealSession(sessionId);
  } finally {
    ledger.close();
  }
}

export async function runSandboxCommand(opts: SandboxRunOptions, beforeLaunch?: () => void): Promise<{
  sessionId: string;
  /** docker run's exit status: the container's, or docker's own failure; 1 when none was observed. */
  exitCode: number;
  dockerArgs: string[];
  image: string;
  networkName: string;
}> {
  const image = sandboxImage(opts.image);
  const networkName = sandboxNetwork(opts.networkName ?? `amc-sandbox-${randomUUID().slice(0, 12)}`);
  beforeLaunch?.();
  const docker = dockerAvailable();
  if (!docker.ok) {
    throw new Error("Docker is required for sandbox mode. Install Docker Desktop or Docker Engine and retry.");
  }

  const agentId = resolveAgentId(opts.workspace, opts.agentId);
  beforeLaunch?.();
  const networkCreate = spawnSync("docker", ["network", "create", "--driver", "bridge", "--internal", networkName], {
    encoding: "utf8"
  });
  if (networkCreate.status !== 0) {
    const message = `${networkCreate.stdout ?? ""}${networkCreate.stderr ?? ""}`.trim() || "docker network create failed";
    throw new Error(`Sandbox network setup failed: ${message}`);
  }

  let sessionId = "";
  try {
  beforeLaunch?.();
  const dockerArgs = buildSandboxDockerArgs({
    ...opts,
    agentId,
    image,
    networkName
  });

  recordSandboxAttestation({
    workspace: opts.workspace,
    agentId,
    image,
    command: opts.command,
    args: opts.args,
    networkName,
    gatewayRoute: maybeContainerEndpoint(opts.gatewayRoute),
    gatewayProxyUrl: maybeContainerEndpoint(opts.gatewayProxyUrl),
    ...(opts.scrubValues ? { scrubValues: opts.scrubValues } : {}),
    envKeys: Object.keys(opts.env ?? {}).sort(),
    leaseId: opts.leaseId ?? null
  });

    beforeLaunch?.();
    const outcome = await wrapAnyOutcome("docker", dockerArgs, {
      workspace: opts.workspace,
      agentId,
      ...(opts.env ? { envExtras: { ...opts.env } } : {}),
      ...(opts.scrubValues ? { scrubValues: opts.scrubValues } : {}),
      ...(beforeLaunch ? { beforeLaunch } : {})
    });
    sessionId = outcome.sessionId;
    return {
      sessionId,
      exitCode: outcome.exitCode,
      dockerArgs,
      image,
      networkName
    };
  } finally {
    const cleanup = spawnSync("docker", ["network", "rm", networkName], { encoding: "utf8" });
    const ledger = openLedger(opts.workspace, process.env.AMC_NO_SIGN === "1" ? { store: "unsigned" } : {});
    const cleanupSession = randomUUID();
    try {
      ledger.startSession({
        sessionId: cleanupSession,
        runtime: "sandbox",
        binaryPath: "docker",
        binarySha256: hashBinaryOrPath("docker", docker.version || "unknown")
      });
      ledger.appendEvidence({
        sessionId: cleanupSession,
        runtime: "sandbox",
        eventType: "audit",
        payload: JSON.stringify({
          auditType: cleanup.status === 0 ? "SANDBOX_NETWORK_CLEANUP_OK" : "SANDBOX_NETWORK_CLEANUP_FAILED",
          severity: cleanup.status === 0 ? "LOW" : "MED",
          networkName,
          output: `${cleanup.stdout ?? ""}${cleanup.stderr ?? ""}`.trim(),
          relatedSessionId: sessionId || null
        }),
        payloadExt: "json",
        inline: true,
        meta: {
          auditType: cleanup.status === 0 ? "SANDBOX_NETWORK_CLEANUP_OK" : "SANDBOX_NETWORK_CLEANUP_FAILED",
          severity: cleanup.status === 0 ? "LOW" : "MED",
          networkName,
          relatedSessionId: sessionId || null,
          agentId,
          trustTier: "OBSERVED"
        }
      });
      ledger.sealSession(cleanupSession);
    } finally {
      ledger.close();
    }
  }
}
