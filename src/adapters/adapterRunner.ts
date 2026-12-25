import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { openLedger, hashBinaryOrPath } from "../ledger/ledger.js";
import { loadGatewayConfig } from "../gateway/config.js";
import { loadAMCConfig } from "../workspace.js";
import { resolveAgentId } from "../fleet/paths.js";
import { loadBudgetsConfig } from "../budgets/budgets.js";
import { runSandboxCommand } from "../sandbox/sandbox.js";
import { captureLeaseTokenIssuance } from "../leases/leaseSigner.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { ensureDir } from "../utils/fs.js";
import { studioStatus } from "../studio/studioSupervisor.js";
import { runningStudioBridgeBase } from "../studio/studioBridge.js";
import { getAdapterDefinition } from "./catalog.js";
import { detectAdapter } from "./adapterDetection.js";
import { adapterOutput } from "./adapterOutput.js";
import { frameworkProgram } from "./frameworkProgram.js";
import { loadAdaptersConfig, verifyAdaptersConfigSignature } from "./adapterConfigStore.js";
import { assembleAdapterEnv, redactSecretsInText } from "./envAssembler.js";
import { processOutputRedactor, recordedArgv } from "../bridge/bridgeRedaction.js";
import { requireAdapterMode, type AdapterRunMode } from "./adapterTypes.js";
import { nodeFetchSnippet } from "./snippets/nodeFetch.js";
import { pythonRequestsSnippet } from "./snippets/pythonRequests.js";
import { isAiKeyName } from "../utils/providerKeys.js";
import { deepseekHarnessCoverage, detectDeepseekHarnessLaunch, prepareDeepseekHarnessLaunch, verifyDeepseekHarnessLaunch } from "./deepseekHarnessLaunch.js";

import { captureOrgFiles, captureOrgPairs, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import { canonicalize } from "../utils/json.js";

function redactWithGatewayRules(text: string, lease: string, regexes: string[]): string {
  let out = redactSecretsInText(text, [lease]);
  for (const pattern of regexes) {
    try {
      const re = new RegExp(pattern.replace(/^\(\?i\)/, ""), "gi");
      out = out.replace(re, "<AMC_REDACTED>");
    } catch {
      // ignore invalid regex patterns
    }
  }
  return out;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface AdapterRunInput {
  workspace: string;
  agentId?: string;
  adapterId?: string;
  workOrderId?: string;
  mode?: AdapterRunMode;
  command: string[];
  cliProgram?: boolean;
}

export interface AdapterRunResult {
  sessionId: string;
  adapterId: string;
  mode: AdapterRunMode;
  command: string;
  args: string[];
  routeUrl: string;
  model: string;
  leaseExpiresTs: number;
  forcedSimulate: boolean;
  dashboardUrl: string | null;
  exitCode: number;
  captureCoverage?: ReturnType<typeof deepseekHarnessCoverage> & { stdoutBytes: number; stdoutOmitted: boolean; stderrBytes: number; spawnObserved: boolean; requestedSignal: "SIGINT" | "SIGTERM" | null; childExitCode: number | null; childSignal: NodeJS.Signals | null };
}

function resolveBudgetLimits(workspace: string, agentId: string): {
  rpm: number;
  tpm: number;
  maxCost: number | null;
} {
  try {
    const cfg = loadBudgetsConfig(workspace);
    const budget = cfg.budgets.perAgent[agentId] ?? cfg.budgets.perAgent.default;
    if (!budget) {
      return {
        rpm: 60,
        tpm: 200_000,
        maxCost: null
      };
    }
    return {
      rpm: budget.perMinute.maxLlmRequests,
      tpm: budget.perMinute.maxLlmTokens,
      maxCost: budget.daily.maxCostUsd
    };
  } catch {
    return {
      rpm: 60,
      tpm: 200_000,
      maxCost: null
    };
  }
}

/** Fixed original adapter inputs. These are finite path observations, never a permission proof. */
function captureAdapterLeaseInputs(input: AdapterRunInput): () => void {
  const workspace = input.workspace, root = resolve(workspace), cwd = process.cwd(), path = process.env.PATH;
  const implicitAgent = !input.agentId || input.agentId.trim().length === 0;
  const agentEnv = implicitAgent ? process.env.AMC_AGENT_ID : undefined;
  const usesCurrentAgent = implicitAgent && (!agentEnv || agentEnv.trim().length === 0);
  const pairs = captureOrgPairs(["adapters.yaml", "budgets.yaml", "gateway.yaml", "amc.config.yaml"]
    .map(name => join(workspace, ".amc", name)));
  const files = captureOrgFiles([join(workspace, ".amc", "studio", "state.json"),
    ...(usesCurrentAgent ? [join(workspace, ".amc", "current-agent")] : [])]);
  return () => {
    if (resolve(workspace) !== root || process.cwd() !== cwd || process.env.PATH !== path
      || (implicitAgent && process.env.AMC_AGENT_ID !== agentEnv)) throw new Error("original adapter workspace, CWD, PATH or agent selection changed");
    assertOrgPairsCurrent(pairs); assertOrgPairsCurrent(files);
  };
}

export async function runAdapterCommand(input: AdapterRunInput): Promise<AdapterRunResult> {
  let leaseAttempt: ReturnType<typeof captureLeaseTokenIssuance> | undefined;
  try {
  input = { ...input, command: [...(input.command ?? [])] };
  const workspace = input.workspace;
  const originalInputs = captureAdapterLeaseInputs(input);
  const status = studioStatus(workspace);
  if (!status.running || !status.state) {
    throw new Error("AMC Studio is not running. Start it first with: amc up");
  }

  const agentId = resolveAgentId(workspace, input.agentId);
  const adaptersSig = verifyAdaptersConfigSignature(workspace);
  if (!adaptersSig.valid) throw new Error("Cannot verify the signed adapter profile. Check the workspace and reconfigure the agent before launching.");
  const adaptersCfg = loadAdaptersConfig(workspace);
  const profile = adaptersCfg.adapters.perAgent[agentId];
  const adapterId = input.adapterId ?? profile?.preferredAdapter ?? "generic-cli";
  const adapter = getAdapterDefinition(workspace, adapterId);
  const mode = requireAdapterMode(input.mode === undefined ? profile?.runMode ?? adapter.defaultRunMode : input.mode);
  if (profile?.runMode === "SANDBOX" && mode !== "SANDBOX") {
    throw new Error("This signed adapter profile requires SANDBOX. Reconfigure it explicitly to change isolation.");
  }
  const runtime = frameworkProgram(input);
  const isDsh = adapter.id === "deepseek-harness";
  // DSH execution probes only the explicitly approved artifact, never a different PATH candidate.
  const detection = isDsh
    ? { installed: false, command: null as string | null, version: null as string | null }
    : detectAdapter(runtime ? { ...adapter, detection: { ...adapter.detection, commandCandidates: [runtime], versionArgs: ["--version"] } } : adapter);
  const runtimeConfig = loadAMCConfig(workspace);
  const gatewayConfig = loadGatewayConfig(workspace);
  // The local state file can move between machines. It must never steer
  // a child holding a lease to an arbitrary origin.
  const host = status.state.host;
  if (!["localhost", "127.0.0.1", "::1", "0.0.0.0", "::"].includes(host)
      || !Number.isInteger(status.state.gatewayPort) || status.state.gatewayPort < 1 || status.state.gatewayPort > 65535
      || !Number.isInteger(status.state.proxyPort) || status.state.proxyPort < 0 || status.state.proxyPort > 65535) {
    throw Error("Use a running local AMC Studio for this adapter.");
  }
  const localHost = host === "::1" ? "[::1]" : "127.0.0.1";
  const activeGatewayBase = `http://${localHost}:${status.state.gatewayPort}`;
  const activeProxyBase = `http://${localHost}:${status.state.proxyPort}`;
  const routePrefix = profile?.preferredProviderRoute ?? "/openai";
  const route = gatewayConfig.routes.find((row) => row.prefix === routePrefix);
  if (!route) {
    throw new Error(`Configured adapter route not found in gateway config: ${routePrefix}`);
  }
  const routeUrl = `${activeGatewayBase}${routePrefix}`;
  const model = profile?.preferredModel ?? adaptersCfg.adapters.defaults.modelDefault;
  const forcedSimulate = false; // Kept in the public result for compatibility. Unverified configurations cannot launch.
  if (isDsh) {
    if (profile?.preferredAdapter !== adapter.id || !profile.deepseekHarnessLaunch) {
      throw new Error("DSH requires a valid signed profile selecting deepseek-harness and an approved --launch-config.");
    }
    if (mode !== "SUPERVISE") throw new Error("DSH capture supports SUPERVISE only; AMC does not claim its internal tools are sandboxed by this wrapper.");
    if (!route.openaiCompatible) throw new Error("DSH requires an explicitly OpenAI-compatible gateway route for chat completions.");
    detection.version = detectDeepseekHarnessLaunch(profile.deepseekHarnessLaunch);
    detection.command = profile.deepseekHarnessLaunch.executable.path;
    detection.installed = true;
  }

  const userCommand = input.command ?? [];
  let executable = "";
  let args: string[] = [];
  if (runtime) {
    if (!detection.installed || detection.command !== runtime) throw new Error(`Could not start ${runtime}. Check that it is on PATH.`);
    executable = runtime;
    args = userCommand.slice(1);
  } else if (adapter.id === "generic-cli") {
    if (userCommand.length === 0) {
      throw new Error("generic-cli requires a command after `--`.");
    }
    executable = userCommand[0]!;
    args = userCommand.slice(1);
  } else {
    executable = detection.installed && detection.command ? detection.command : adapter.commandTemplate.executable;
    args = [...adapter.commandTemplate.args, ...userCommand];
    if (!executable) {
      throw new Error(`Adapter '${adapter.id}' requires an executable command. Provide one after '--'.`);
    }
    if (!detection.installed && adapter.kind === "CLI") {
      throw new Error(
        `${adapter.displayName} not detected on PATH (${adapter.detection.commandCandidates.join(", ")}). Install the CLI or use: amc adapters run --adapter generic-cli -- <command>`
      );
    }
  }

  const budget = resolveBudgetLimits(workspace, agentId);
  // The selected descriptor has private nested arrays/objects before the provider can yield.
  Object.assign(adapter, structuredClone(adapter));
  const definition = canonicalize(adapter), originalState = canonicalize(status.state);
  const assertInputs = (): void => {
    originalInputs();
    const current = studioStatus(workspace);
    if (!current.running || current.state === null || canonicalize(current.state) !== originalState
      || resolveAgentId(workspace, input.agentId) !== agentId
      || verifyAdaptersConfigSignature(workspace).valid !== adaptersSig.valid
      || canonicalize(getAdapterDefinition(workspace, adapterId)) !== definition) throw new Error("original adapter launch inputs or eligibility changed");
    if (isDsh) verifyDeepseekHarnessLaunch(profile!.deepseekHarnessLaunch!);
    originalInputs();
  };
  assertInputs();
  leaseAttempt = captureLeaseTokenIssuance({
    workspace,
    workspaceId: workspaceIdFromDirectory(workspace),
    agentId,
    ttlMs: adaptersCfg.adapters.defaults.leaseTtlMinutes * 60_000,
    scopes: profile?.leaseScopes ?? ["gateway:llm", "toolhub:intent", "toolhub:execute"],
    routeAllowlist: profile?.routeAllowlist ?? [routePrefix],
    modelAllowlist: profile?.modelAllowlist ?? ["*"],
    maxRequestsPerMinute: budget.rpm,
    maxTokensPerMinute: budget.tpm,
    maxCostUsdPerDay: budget.maxCost,
    workOrderId: input.workOrderId ?? null
  }, { beforeSign: assertInputs });
  const lease = await leaseAttempt.issue();
  const assertLaunch = leaseAttempt.assertCurrent;
  assertLaunch();

  const env = assembleAdapterEnv({
    adapter,
    lease: lease.token,
    agentId,
    gatewayBase: activeGatewayBase,
    proxyBase: activeProxyBase,
    providerRoute: routePrefix,
    model,
    workOrderId: input.workOrderId ?? null,
    includeProxyEnv: runtimeConfig.supervise.includeProxyEnv,
    inheritHostEnv: mode !== "SANDBOX"
  });
  // Configured upstreams may name keys that are outside the default list.
  // Secret values needed for output redaction stay in the supervising parent.
  const upstreamKeys = new Set(Object.values(gatewayConfig.upstreams)
    .flatMap(upstream => upstream.auth.type === "none" ? [] : [upstream.auth.env]));
  for (const key of Object.keys(env)) {
    const configured = process.platform === "win32"
      ? [...upstreamKeys].some(name => name.toUpperCase() === key.toUpperCase()) : upstreamKeys.has(key);
    if (configured && (isDsh || env[key] === process.env[key])) delete env[key];
  }
  delete env.AMC_TOKEN;
  delete env.AMC_BRIDGE_URL;
  if (!isDsh && mode !== "SANDBOX") {
    const bridge = runningStudioBridgeBase(workspace);
    if (bridge) {
      env.AMC_BRIDGE_URL = bridge.replace("://localhost:", "://127.0.0.1:");
      env.AMC_TOKEN = lease.token;
    }
  }
  env.AMC_REQUESTED_MODE = "EXECUTE";
  env.AMC_ADAPTER_ROUTE = routePrefix;
  env.AMC_ADAPTER_MODE = mode;
  const dshSecrets = [lease.token];
  if (isDsh) {
    for (const key of upstreamKeys) if (process.env[key]) dshSecrets.push(process.env[key]!);
    for (const [key, value] of Object.entries(process.env)) if (value && isAiKeyName(key)) dshSecrets.push(value);
    env.DEEPSEEK_API_KEY = lease.token;
    env.DEEPSEEK_BASE_URL = routeUrl;
  }

  if (mode === "SANDBOX") {
    // Only the adapter's variables (the lease among them) reach the container, by name (`docker run -e NAME`, the value
    // from docker's own environment), never in argv, which the sandbox attestation and the process_start row record.
    const cmd = [shellQuote(executable), ...args.map((arg) => shellQuote(arg))].join(" ");
      assertLaunch();
      const sandbox = await runSandboxCommand({
        workspace,
        agentId,
        command: "sh",
        args: ["-lc", `exec ${cmd}`],
        env: Object.fromEntries(Object.entries(env).filter((row): row is [string, string] => typeof row[1] === "string")),
        scrubValues: [lease.token],
        leaseId: lease.payload.leaseId,
        gatewayRoute: routeUrl,
        gatewayProxyUrl: activeProxyBase
      }, assertLaunch);
    return {
      sessionId: sandbox.sessionId,
      adapterId: adapter.id,
      mode,
      command: executable,
      args,
      routeUrl,
      model,
      leaseExpiresTs: lease.payload.expiresTs,
      forcedSimulate,
      dashboardUrl: status.state ? `http://${status.state.host}:${status.state.dashboardPort}` : null,
      // docker run's status is the container's (AXR-05); a run that never reported one is already 1, never 0.
      exitCode: sandbox.exitCode
    };
  }

  assertLaunch();
  const ledger = openLedger(workspace);
  // Where the workspace opted in (P2-02), the stored stdout and stderr rows get what `amc wrap`'s telemetry gets; elsewhere
  // they hold what the terminal shows, the lease- and denylist-redacted text (`processOutputRedactor`).
  const evidence = processOutputRedactor(workspace);
  const sessionId = randomUUID();
  let exitCode = 1;
  let dshLaunch: ReturnType<typeof prepareDeepseekHarnessLaunch> | undefined;
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let stdoutOmitted = false;
  let spawnObserved = false;
  let recordingFailure: Error | undefined;
  let processFailure: Error | undefined;
  let requestedSignal: "SIGINT" | "SIGTERM" | null = null;
  let childExitCode: number | null = null;
  let childSignal: NodeJS.Signals | null = null;
  try {
    assertLaunch();
    if (isDsh) {
      dshLaunch = prepareDeepseekHarnessLaunch({ launch: profile!.deepseekHarnessLaunch!, task: userCommand, routeUrl, model });
      executable = dshLaunch.executable;
      args = dshLaunch.args;
    }
    ledger.startSession({
      sessionId,
      runtime: "any",
      binaryPath: executable,
      binarySha256: hashBinaryOrPath(executable, detection.version ?? "unknown")
    });
    const recordStarted = () => ledger.appendEvidence({
      sessionId,
      runtime: "any",
      eventType: "agent_process_started",
      payload: JSON.stringify({
        adapterId: adapter.id,
        // Stored like the run's output (P2-02); DSH's task is omitted outright.
        ...(isDsh ? { command: executable, args: ["--profile", "headless", "--patch", "<private per-launch overlay>", "<task omitted>"] }
          : recordedArgv(workspace, executable, args, [lease.token])),
        ...(isDsh ? {
          taskSha256: createHash("sha256").update(userCommand[0]!).digest("hex"),
          approvedLaunch: profile!.deepseekHarnessLaunch,
          captureCoverage: deepseekHarnessCoverage()
        } : {}),
        mode,
        routeUrl,
        model,
        leaseExpiresTs: lease.payload.expiresTs,
        forcedSimulate,
        workOrderId: input.workOrderId ?? null
      }),
      payloadExt: "json",
      inline: true,
      meta: {
        adapterId: adapter.id,
        mode,
        route: routePrefix,
        model,
        leaseExpiresTs: lease.payload.expiresTs,
        forcedSimulate,
        agentId,
        workOrderId: input.workOrderId ?? null,
        source: "adapters", trustTier: "OBSERVED"
      }
    });

    function recordRefusal(reason: "adapter_launch_failed" | "dsh_launch_changed"): void {
      const refusal = { auditType: "ADAPTER_LAUNCH_REFUSED", exitCode: null, spawnObserved: false, refused: reason };
      ledger.appendEvidence({ sessionId, runtime: "any", eventType: "audit", payload: JSON.stringify(refusal),
        payloadExt: "json", inline: true, meta: { adapterId: adapter.id, agentId, ...refusal, source: "adapters", trustTier: "OBSERVED" } });
      ledger.sealSession(sessionId);
    }
    // Re-hash the approved files at the last point before exec; exec-by-path remains.
    // A refusal is recorded and sealed so the ledger still verifies, then rethrown.
    if (isDsh) {
      try {
        verifyDeepseekHarnessLaunch(profile!.deepseekHarnessLaunch!);
      } catch (error) {
        recordRefusal("dsh_launch_changed");
        throw error;
      }
    }
    await new Promise<void>((resolvePromise, rejectPromise) => {
      assertLaunch();
      const child = spawn(executable, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env,
        ...(isDsh ? { cwd: workspace } : {})
      });
      let stopTimer: ReturnType<typeof setTimeout> | undefined;
      const forwardSignal = (signal: "SIGINT" | "SIGTERM") => {
        requestedSignal ??= signal;
        child.kill(signal);
        if (!stopTimer) stopTimer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      };
      const onInterrupt = () => forwardSignal("SIGINT");
      const onTerminate = () => forwardSignal("SIGTERM");
      if (isDsh) {
        process.on("SIGINT", onInterrupt);
        process.on("SIGTERM", onTerminate);
        child.stdin.end();
      }
      // A stream callback runs outside the promise executor. Fail the run and
      // stop the child if a record cannot be written. Wait for close before
      // sealing so no stream callbacks can write into a closed ledger.
      const record = (write: () => void) => {
        if (recordingFailure) return;
        try { write(); } catch (error) {
          recordingFailure = error instanceof Error ? error : Error("The adapter recorder failed.");
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }
      };
      child.once("spawn", () => {
        spawnObserved = true;
        record(recordStarted);
      });
      const capture = (stream: "stdout" | "stderr") => adapterOutput(lease.token, line => {
        const text = redactWithGatewayRules(line, lease.token, gatewayConfig.redaction.textRegexDenylist);
        process[stream].write(text);
        ledger.appendEvidence({
          sessionId,
          runtime: "any",
          eventType: stream === "stdout" ? "agent_stdout" : "agent_stderr",
          payload: evidence(text),
          payloadExt: "txt",
          inline: true,
          meta: { adapterId: adapter.id, agentId, source: "adapters", trustTier: "OBSERVED" }
        });
      });
      const stdout = capture("stdout"), stderr = capture("stderr");
      const stdoutChunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => {
        if (!isDsh) return record(() => stdout.push(chunk));
        stdoutBytes += chunk.length;
        if (stdoutBytes > 1_048_576) { stdoutOmitted = true; stdoutChunks.length = 0; }
        if (!stdoutOmitted) stdoutChunks.push(Buffer.from(chunk));
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (!isDsh) return record(() => stderr.push(chunk));
        stderrBytes += chunk.length;
      });
      child.on("error", (error) => {
        // Wait for close so a failed launch cannot print or append output.
        processFailure = isDsh ? Error("Could not launch or supervise the approved runtime.") : error;
      });
      child.on("close", (code, signal) => {
        if (isDsh) {
          process.off("SIGINT", onInterrupt);
          process.off("SIGTERM", onTerminate);
          if (stopTimer) clearTimeout(stopTimer);
        }
        if (!spawnObserved) {
          rejectPromise(processFailure ?? Error("The adapter did not launch."));
          return;
        }
        record(() => {
          if (!isDsh) {
            stdout.end();
            stderr.end();
            return;
          }
          const text = stdoutOmitted ? "<DSH stdout omitted: exceeded 1 MiB>" : redactWithGatewayRules(redactSecretsInText(Buffer.concat(stdoutChunks).toString("utf8"), dshSecrets), lease.token, gatewayConfig.redaction.textRegexDenylist);
          process.stdout.write(text);
          for (const [eventType, payload] of [
            ["agent_stdout", evidence(text)],
            ["agent_stderr", JSON.stringify({ bytes: stderrBytes, content: "omitted: may contain private reasoning or credentials" })]
          ] as const) ledger.appendEvidence({ sessionId, runtime: "any", eventType, payload, payloadExt: "txt", inline: true, meta: { adapterId: adapter.id, agentId, source: "adapters", trustTier: "OBSERVED", evidenceBoundary: "process_only", signal, requestedSignal, spawnObserved } });
        });
        childExitCode = code;
        childSignal = signal;
        // A runtime may handle SIGINT/SIGTERM by exiting zero; the wrapper was still interrupted.
        exitCode = isDsh && requestedSignal ? (requestedSignal === "SIGINT" ? 130 : 143) : (code ?? 1);
        resolvePromise();
      });
    }).catch(error => {
      if (!spawnObserved) recordRefusal("adapter_launch_failed");
      throw error;
    });

    const termination = {
      exitCode,
      ...(isDsh ? { requestedSignal, childExitCode, childSignal } : {}),
      ...(recordingFailure ? { spawnObserved, recordingFailed: true } : {}),
      ...(processFailure ? { processError: true } : {})
    };
    ledger.appendEvidence({
      sessionId,
      runtime: "any",
      eventType: "agent_process_exited",
      payload: JSON.stringify(termination),
      payloadExt: "json",
      inline: true,
      meta: {
        adapterId: adapter.id,
        agentId,
        ...termination,
        source: "adapters", trustTier: "OBSERVED"
      }
    });
    ledger.sealSession(sessionId);
    if (recordingFailure) throw recordingFailure;
    if (processFailure) throw processFailure;
  } finally {
    try { ledger.close(); } finally { dshLaunch?.dispose(); }
  }

  return {
    sessionId,
    adapterId: adapter.id,
    mode,
    command: executable,
    args: isDsh ? ["--profile", "headless", "--patch", "<private per-launch overlay>", "<task omitted>"] : args,
    routeUrl,
    model,
    leaseExpiresTs: lease.payload.expiresTs,
    forcedSimulate,
    dashboardUrl: status.state ? `http://${status.state.host}:${status.state.dashboardPort}` : null,
    exitCode,
    ...(isDsh ? { captureCoverage: { ...deepseekHarnessCoverage(), stdoutBytes, stdoutOmitted, stderrBytes, spawnObserved, requestedSignal, childExitCode, childSignal } } : {})
  };
  } catch (escaped) {
    if (leaseAttempt === undefined) throw escaped;
    return leaseAttempt.rethrow(escaped);
  }
}

function nodeSampleScript(sampleName: string, routeUrl: string, agentId: string, importName: string): string {
  return [
    `// ${sampleName} sample generated by AMC`,
    `try { await import(${JSON.stringify(importName)}); } catch (_) {}`,
    nodeFetchSnippet({ routeUrl, agentId })
  ].join("\n\n");
}

function pythonSampleScript(sampleName: string, routeUrl: string, agentId: string, importName: string): string {
  return [
    `# ${sampleName} sample generated by AMC`,
    `try:\n    __import__(${JSON.stringify(importName)})\nexcept Exception:\n    pass`,
    pythonRequestsSnippet({ routeUrl, agentId })
  ].join("\n\n");
}

export function initAdapterProjectSample(params: {
  workspace: string;
  adapterId: string;
  agentId?: string;
  providerRoute?: string;
}): { dir: string; entry: string } {
  const adapter = getAdapterDefinition(params.workspace, params.adapterId);
  const agentId = resolveAgentId(params.workspace, params.agentId);
  const config = loadAdaptersConfig(params.workspace);
  const route = params.providerRoute ?? config.adapters.perAgent[agentId]?.preferredProviderRoute ?? "/openai";
  const routeUrl = `${config.adapters.defaults.gatewayBase}${route}`;
  const dir = join(params.workspace, ".amc", "adapters-samples", adapter.id);
  ensureDir(dir);
  const importMap: Record<string, string> = {
    "langchain-node": "langchain",
    "langchain-python": "langchain",
    "langgraph-python": "langgraph",
    "llamaindex-python": "llama_index",
    "semantic-kernel": "@microsoft/semantic-kernel",
    "openai-agents-sdk": "openai"
  };
  const importName = importMap[adapter.id] ?? "langchain";

  if (adapter.kind === "LIBRARY_NODE") {
    const entry = join(dir, "run.mjs");
    writeFileSync(entry, nodeSampleScript(adapter.displayName, routeUrl, agentId, importName), "utf8");
    return { dir, entry };
  }
  if (adapter.kind === "LIBRARY_PYTHON") {
    const entry = join(dir, "run.py");
    writeFileSync(entry, pythonSampleScript(adapter.displayName, routeUrl, agentId, importName), "utf8");
    return { dir, entry };
  }
  throw new Error(`Adapter ${adapter.id} is not a library adapter`);
}
