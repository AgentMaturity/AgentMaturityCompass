import { beforeServiceUpdate, studioUpdateEnv } from "../setup/updateNotice.js";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { constants, existsSync, fstatSync, openSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadGatewayConfig } from "../gateway/config.js";
import { initActionPolicyAsync } from "../governor/actionPolicyEngine.js";
import { initToolsConfigAsync } from "../toolhub/toolhubValidators.js";
import { createFirstApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { getWorkspacePaths } from "../workspace.js";
import { initWorkspaceAsync } from "../workspaceInitializationAsync.js";
import { adaptersConfigPath, initAdaptersConfigAsync } from "../adapters/adapterConfigStore.js";
import { resolveAgentId } from "../fleet/paths.js";
import { ensureSigningKeys } from "../crypto/keys.js";
import { storeKeyForStudio } from "../credentials/credentialsVault.js";
import { STORE_KEY_ENV } from "../credentials/rememberedStoreKey.js";
import { vaultExists, unlockVault, vaultStatus } from "../vault/vault.js";
import { agentDashboardDir, buildDashboard } from "../dashboard/build.js";
import { serveDashboard } from "../dashboard/serve.js";
import { startGateway } from "../gateway/server.js";
import Database from "better-sqlite3";
import { assertRegularFileIfPresent, ensureContainedDir } from "../utils/containedFs.js";
import { ensureDir, writeFileAtomic } from "../utils/fs.js";
import { openLedger } from "../ledger/ledger.js";
import { sha256Hex } from "../utils/hash.js";
import { loadLanMode, verifyLanModeSignature } from "../pairing/lanMode.js";
import { initOpsPolicyAsync, opsPolicyPath } from "../ops/policy.js";
import { initForecastPolicyAsync } from "../forecast/forecastPublication.js";
import { forecastPolicyPath } from "../forecast/forecastStore.js";
import { loadValuePolicyAsync, valuePolicyPath } from "../value/valueStore.js";
import { initPluginWorkspaceAsync } from "../plugins/pluginApi.js";
import { checkNotaryTrust } from "../trust/trustConfig.js";
import { initMechanicWorkspaceForAuthority } from "../mechanic/mechanicSettingsPublication.js";
import { mechanicTargetsPath } from "../mechanic/targetsStore.js";
import { ensurePromptDirs, initPromptPolicy, loadPromptPolicyAttemptAsync, promptPolicyPath } from "../prompt/promptPolicyStore.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import {
  clearStudioState,
  ensureAdminToken,
  processRunning,
  readStudioState,
  studioLogsDir,
  writeStudioState,
  type StudioState
} from "./studioState.js";
import { firstOwnerChannel, type FirstOwnerChannel } from "./firstOwner.js";
import { assertDesktopSettings, DESKTOP_SESSION_PROTOCOL, DesktopSettingsError, studioSignatures } from "./studioSettings.js";
export { DESKTOP_SESSION_PROTOCOL, DesktopSettingsError };
import { catalogRecoveryHead } from "./catalogRecovery.js";
import { startStudioApiServer } from "./studioServer.js";
import { startMetricsServer } from "../ops/metrics/metricsServer.js";
import { ensureMetricsBaseline, setBlobMetrics, setDbSizeMetric, setRetentionSegmentsMetric } from "../ops/metrics/metricsMiddleware.js";
import { maintenanceStats } from "../ops/maintenance/stats.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { startWorkspaceRouter } from "../workspaces/workspaceRouter.js";
import { createWorkspaceRecord, getWorkspaceRecord, initHostDb } from "../workspaces/hostDb.js";
import { hostWorkspaceDir } from "../workspaces/workspacePaths.js";
import { assertStandaloneWorkspace } from "../workspaces/standaloneWorkspace.js";
import { isPublicBind } from "../config/loadConfig.js";
import { assertProxyTrustNamed, assertPublicBindAcknowledged, resolveListenPolicy } from "./listenPolicy.js";
import { assertPortFree, closeStartedThenThrow, listenOnPolicyPort } from "./studioLifecycle.js";
import { networkEnvironment } from "../net/companyNetwork.js";
import { withSavedNetwork } from "../net/networkFile.js";
import { previousStudioApiPort } from "./studioBridge.js";
import { VAULT_LOCKED_MESSAGE } from "../vault/vaultLockedError.js";

export interface StudioRuntime {
  stop: () => Promise<void>;
  state: StudioState;
}

export interface StartStudioDaemonOptions {
  hostDir?: string;
  defaultWorkspaceId?: string;
  allowLocalDemoWorkspace?: boolean;
  apiPort?: number;
  dashboardPort?: number;
  /** `amc up` without --no-remember: Studio opens a key store that another folder locked, and keeps the key of its own (src/credentials/rememberedStoreKey.ts). */
  remember?: boolean;
}

function ensureDemoVaultPassphrase(hostDir: string): string {
  const file = join(hostDir, "demo-vault-passphrase");
  ensureDir(hostDir);
  if (existsSync(file)) {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length > 0) {
      return existing;
    }
  }
  const generated = `amc-demo-${randomBytes(32).toString("base64url")}`;
  writeFileAtomic(file, `${generated}\n`, 0o600);
  return generated;
}

/** The folder of the logs in this workspace. A link in its place is refused, so nothing outside is written or tidied away. */
const ownLogsDir = (workspace: string): string => ensureContainedDir(workspace, ".amc/studio/logs");

function enforceStudioLogRetention(workspace: string, retentionDays: number): void {
  const days = Math.max(1, Math.trunc(retentionDays));
  const dir = ownLogsDir(workspace);
  const cutoffTs = Date.now() - days * 24 * 60 * 60 * 1000;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    const filePath = join(dir, entry.name);
    try {
      const st = statSync(filePath);
      if (st.mtimeMs < cutoffTs) {
        unlinkSync(filePath);
      }
    } catch {
      // best-effort retention cleanup; never block studio start
    }
  }
}

async function ensureWorkspace(workspace: string): Promise<void> {
  assertStandaloneWorkspace(workspace);
  if (!existsSync(join(workspace, ".amc"))) {
    await initWorkspaceAsync({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  }
  ensureSigningKeys(workspace);
  if (!existsSync(opsPolicyPath(workspace))) {
    if (!vaultStatus(workspace).unlocked) {
      const passphrase = process.env.AMC_VAULT_PASSPHRASE;
      if (!passphrase) throw new Error("Vault locked. Unlock the vault before initializing the missing ops policy.");
      unlockVault(workspace, passphrase);
    }
    await initOpsPolicyAsync(workspace, { onlyIfMissing: true });
  }
  if (!existsSync(adaptersConfigPath(workspace))) {
    if (!vaultStatus(workspace).unlocked) {
      const passphrase = process.env.AMC_VAULT_PASSPHRASE;
      if (!passphrase) throw new Error("Vault locked. Unlock the vault before initializing the missing adapters config.");
      unlockVault(workspace, passphrase);
    }
    await initAdaptersConfigAsync(workspace);
  }
  if (!existsSync(forecastPolicyPath(workspace))) {
    await initForecastPolicyAsync(workspace, { onlyIfMissing: true });
  }
  // Workspaces initialized before P2-06-D2 lack the value policy that read-only readiness requires.
  if (!existsSync(valuePolicyPath(workspace))) {
    await loadValuePolicyAsync(workspace);
  }
  if (!existsSync(mechanicTargetsPath(workspace))) {
    await initMechanicWorkspaceForAuthority({
      workspace,
      scopeType: "WORKSPACE",
      scopeId: "workspace"
    }, () => {}, true);
  }
  if (!existsSync(promptPolicyPath(workspace))) {
    if (process.env.AMC_NO_SIGN === "1") {
      initPromptPolicy(workspace);
    } else {
      const root = resolve(workspace), path = promptPolicyPath(root), before = captureOrgPairs([path]);
      if (orgPairBytes(before, path) !== null) throw new Error("missing prompt policy appeared before initialization; retry");
      const assertWorkspace = () => {
        if (resolve(workspace) !== root) throw new Error("original prompt-policy workspace changed before publication");
      };
      ensurePromptDirs(root);
      const attempt = await loadPromptPolicyAttemptAsync(root, { beforePublish: assertWorkspace }, before);
      attempt.assertCurrent();
    }
  }
}

function writeConfigSignatureAudit(workspace: string, agentId: string): void {
  const { trusted, policyReady, audit } = studioSignatures(workspace, agentId);
  if (trusted && policyReady) return;
  const ledger = openLedger(workspace);
  const sessionId = `studio-config-${Date.now()}`;
  const payload = JSON.stringify({
        auditType: "CONFIG_SIGNATURE_INVALID",
        severity: "HIGH",
        agentId,
        ...audit
  });
  try {
    ledger.startSession({
      sessionId,
      runtime: "unknown",
      binaryPath: "amc-studio",
      binarySha256: sha256Hex("amc-studio")
    });
    ledger.appendEvidenceWithReceipt({
      sessionId,
      runtime: "unknown",
      eventType: "audit",
      payload,
      inline: true,
      payloadExt: "json",
      meta: {
        auditType: "CONFIG_SIGNATURE_INVALID",
        severity: "HIGH",
        source: "studio",
        trustTier: "OBSERVED",
        agentId
      },
      receipt: {
        kind: "guard_check",
        agentId,
        providerId: "unknown",
        model: null,
        bodySha256: sha256Hex(Buffer.from(payload, "utf8"))
      }
    });
    ledger.sealSession(sessionId);
  } finally {
    ledger.close();
  }
}

function writeStudioLifecycleAudit(workspace: string, agentId: string, auditType: "STUDIO_RUNTIME_STARTED" | "STUDIO_RUNTIME_STOPPED"): void {
  const ledger = openLedger(workspace);
  const sessionId = `studio-lifecycle-${Date.now()}-${auditType.toLowerCase()}`;
  const payload = JSON.stringify({
    auditType,
    severity: "LOW",
    agentId,
    ts: Date.now()
  });
  try {
    ledger.startSession({
      sessionId,
      runtime: "unknown",
      binaryPath: "amc-studio",
      binarySha256: sha256Hex("amc-studio")
    });
    ledger.appendEvidenceWithReceipt({
      sessionId,
      runtime: "unknown",
      eventType: "audit",
      payload,
      inline: true,
      payloadExt: "json",
      meta: {
        auditType,
        severity: "LOW",
        source: "studio",
        trustTier: "OBSERVED",
        agentId
      },
      receipt: {
        kind: "guard_check",
        agentId,
        providerId: "unknown",
        model: null,
        bodySha256: sha256Hex(Buffer.from(payload, "utf8"))
      }
    });
    ledger.sealSession(sessionId);
  } finally {
    ledger.close();
  }
}

/** A verified catalog mismatch needs the local login page before any producer
 * tries to open a writable session. No dashboard, gateway or scheduler starts. */
async function startCatalogListener(params: Parameters<typeof runStudioForeground>[0], head: string): Promise<StudioRuntime> {
  const { workspace } = params;
  const lan = loadLanMode(workspace);
  const listen = resolveListenPolicy({ env: params.env ?? {}, hostMode: false, lan: { ...lan, valid: verifyLanModeSignature(workspace).valid },
    flags: { bind: params.apiHost, port: params.apiPort, metricsPort: params.metricsPort, allowedCidrs: params.allowedCidrs } });
  if (listen.publicBind || !["localhost", "127.0.0.1", "::1"].includes(listen.apiHost) || params.trustedProxyHops || listen.trustedProxyCidrs.length) {
    throw new Error("A catalog review can run only on this computer. Use a loopback address without a proxy.");
  }
  const notes: string[] = [];
  const api = await listenOnPolicyPort({ label: "Catalog review", port: listen.apiPort, source: listen.apiPortSource,
    preferredPort: previousStudioApiPort(workspace), log: line => notes.push(line),
    start: port => startStudioApiServer({ workspace, host: listen.apiHost, port, expectedCatalogRecoveryHead: head,
      token: randomBytes(32).toString("base64url"), allowedCidrs: listen.allowedCidrs, maxRequestBytes: params.maxRequestBytes }) });
  try {
    const state: StudioState = {
      pid: process.pid, startedTs: Date.now(), host: api.host, apiPort: api.port, catalogRecovery: true,
      ...(params.env?.AMC_STUDIO_DESKTOP === "1" ? { desktopProtocol: DESKTOP_SESSION_PROTOCOL } : {}),
      gatewayPort: 0, dashboardPort: 0, metricsPort: 0, proxyPort: 0, currentAgent: resolveAgentId(workspace),
      vaultUnlocked: vaultStatus(workspace).unlocked, untrustedConfig: true, logFile: join(studioLogsDir(workspace), "studio.log"),
      ...(notes.length ? { portNotes: notes } : {})
    };
    writeStudioState(workspace, state);
    return { state, stop: async () => { await api.close(); clearStudioState(workspace); } };
  } catch (error) {
    await api.close();
    throw error;
  }
}

export function catalogRecoveryMessage(state: Pick<StudioState, "host" | "apiPort">): string {
  const host = state.host === "::1" ? "[::1]" : state.host;
  return `Work is paused for a catalog review. Open http://${host}:${state.apiPort}/console/a4\nOnly local review is available. Normal configuration checks have not run. Restart Studio after applying the update.`;
}


export async function runStudioForeground(params: FirstOwnerChannel & {
  workspace: string;
  hostDir?: string;
  defaultWorkspaceId?: string;
  allowLocalDemoWorkspace?: boolean;
  apiPort?: number;
  dashboardPort?: number;
  apiHost?: string;
  gatewayPort?: number;
  gatewayHost?: string;
  proxyPort?: number;
  metricsHost?: string;
  metricsPort?: number;
  allowPublicBind?: boolean;
  allowedCidrs?: string[];
  trustedProxyHops?: number;
  maxRequestBytes?: number;
  /** The gateway's request body cap (AMC_GATEWAY_MAX_REQUEST_BYTES); the gateway's 8 MiB default when absent. */
  gatewayMaxRequestBytes?: number;
  corsAllowedOrigins?: string[];
  dataRetentionDays?: number;
  queryLeaseCarrierEnabled?: boolean;
  /** The raw environment for the listen policy (the CLI passes process.env); absent, only the options and LAN config count. */
  env?: NodeJS.ProcessEnv;
}): Promise<StudioRuntime> {
  const { workspace } = params;
  assertStandaloneWorkspace(workspace);
  const desktop = params.env?.AMC_STUDIO_DESKTOP === "1" || !!params.consumeFirstOwnerPermit;
  let recoveryHead: string | null = null;
  if (params.hostDir) {
    assertStandaloneWorkspace(params.hostDir);
    ensureDir(workspace);
  } else {
    beforeServiceUpdate(workspace);
    recoveryHead = catalogRecoveryHead(workspace, "127.0.0.1", false);
    if (!recoveryHead) {
      if (desktop) await assertDesktopSettings(workspace, params.consumeFirstOwnerPermit ? "setup" : "existing");
      else await ensureWorkspace(workspace);
    }
  }

  const release = holdFolder(workspace);
  // A failed start, including a synchronous file write, closes listeners newest first before yielding the folder.
  const started: Array<() => Promise<void>> = [];
  try {
    const runtime = recoveryHead ? await startCatalogListener(params, recoveryHead) : await startStudioServices(params, desktop, started);
    let stopping: Promise<void> | undefined;
    return { state: runtime.state, stop: () => stopping ??= runtime.stop().finally(release) };
  } catch (error) {
    return closeStartedThenThrow(started, error).finally(release);
  }
}

/** Node closes a database that nothing refers to, and `amc api serve` keeps no runtime. */
const heldFolders = new Set<Database.Database>();

/** All modes publish the same state file, so one Studio holds the folder until it stops. The system frees this lock with the process, also after a hard stop. */
function holdFolder(workspace: string): () => void {
  const path = join(ensureContainedDir(workspace, ".amc/studio"), ".runtime.lock");
  assertRegularFileIfPresent(path);
  const lock = new Database(path, { timeout: 0 });
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (cause) {
    lock.close();
    if ((cause as { code?: string }).code !== "SQLITE_BUSY") throw cause;
    throw new Error("Studio is already using this folder. Stop it before starting another server.", { cause });
  }
  heldFolders.add(lock);
  return () => { heldFolders.delete(lock); lock.close(); };
}

async function startStudioServices(params: Parameters<typeof runStudioForeground>[0], desktop: boolean, started: Array<() => Promise<void>>): Promise<StudioRuntime> {
  if (params.hostDir) {
    const hostDir = params.hostDir;
    // `amc up --demo` is this machine's own Studio: it reads AMC_STUDIO_PORT and AMC_BIND (not a host server's AMC_HOST_*),
    // and, like `amc up`, moves to a free port when the default one is taken (it used to fail on a busy 3212).
    const demo = params.allowLocalDemoWorkspace === true;
    const listen = resolveListenPolicy({ env: params.env ?? {}, hostMode: !demo, flags: { bind: params.apiHost, port: params.apiPort, allowedCidrs: params.allowedCidrs } });
    assertPublicBindAcknowledged(listen);
    assertProxyTrustNamed(params.trustedProxyHops, listen);
    if (demo) {
      process.env.AMC_VAULT_PASSPHRASE = ensureDemoVaultPassphrase(hostDir);
    }
    const defaultWorkspaceId = params.defaultWorkspaceId ?? "default";
    initHostDb(hostDir);
    const prepare = async () => {
      const existing = getWorkspaceRecord(hostDir, defaultWorkspaceId);
      if (existing && existing.status !== "ACTIVE") return;
      if (!existing) {
        createWorkspaceRecord({
          hostDir,
          workspaceId: defaultWorkspaceId,
          name: "Default Workspace"
        });
      }
      const defaultWorkspaceDir = hostWorkspaceDir(hostDir, defaultWorkspaceId);
      if (!existsSync(join(defaultWorkspaceDir, ".amc", "amc.config.yaml"))) {
        await initWorkspaceAsync({
          workspacePath: defaultWorkspaceDir,
          trustBoundaryMode: "isolated"
        });
      }
    };
    const instance = demo ? randomBytes(24).toString("hex") : undefined;
    const startRouter = (port: number) => startWorkspaceRouter({
      hostDir,
      host: listen.apiHost,
      port,
      defaultWorkspaceId,
      allowLocalDemoWorkspace: params.allowLocalDemoWorkspace,
      localDemoInstance: instance,
      allowedCidrs: listen.allowedCidrs,
      trustedProxyHops: params.trustedProxyHops,
      trustedProxyCidrs: listen.trustedProxyCidrs,
      maxRequestBytes: params.maxRequestBytes,
      corsAllowedOrigins: params.corsAllowedOrigins
    }, prepare);
    // A host server never moves off its port; the demo falls back from a busy default only.
    const router = demo ? await listenOnPolicyPort({ label: "Studio API", port: listen.apiPort, source: listen.apiPortSource, start: startRouter })
      : await startRouter(listen.apiPort);
    started.push(() => router.close());
    const state: StudioState = {
      pid: process.pid,
      startedTs: Date.now(),
      apiPort: router.port,
      ...(instance ? { localDemoDigest: demoDigest(instance, hostDir, defaultWorkspaceId, process.pid) } : {}),
      gatewayPort: 0,
      proxyPort: 0,
      dashboardPort: 0,
      metricsPort: listen.metricsPort,
      metricsHost: params.metricsHost ?? listen.metricsHost,
      host: router.host,
      lanEnabled: params.allowPublicBind === true,
      pairingRequired: false,
      currentAgent: "default",
      vaultUnlocked: true,
      untrustedConfig: false,
      logFile: join(hostDir, "logs", "host.log")
    };
    writeStudioState(params.workspace, state);
    return {
      state,
      stop: async () => {
        await router.close();
        clearStudioState(params.workspace);
      }
    };
  }

  const workspace = params.workspace;
  enforceStudioLogRetention(workspace, params.dataRetentionDays ?? 30);
  const agentId = resolveAgentId(workspace);

  if (!vaultExists(workspace)) {
    throw new Error("Vault not initialized. Run `amc vault init` first.");
  }
  const status = vaultStatus(workspace);
  if (!status.unlocked) {
    const passphrase = process.env.AMC_VAULT_PASSPHRASE;
    if (!passphrase) {
      throw new Error(VAULT_LOCKED_MESSAGE);
    }
    unlockVault(workspace, passphrase);
  }

  if (!desktop && (!existsSync(join(workspace, ".amc", "plugins", "registries.yaml")) || !existsSync(join(workspace, ".amc", "plugins", "installed.lock.json")))) {
    await initPluginWorkspaceAsync({ workspace });
  }

  const token = ensureAdminToken(workspace);
  if (!desktop && !existsSync(join(workspace, ".amc", "action-policy.yaml"))) {
    await initActionPolicyAsync(workspace, undefined, { onlyIfMissing: true });
  }
  if (!desktop && !existsSync(join(workspace, ".amc", "tools.yaml"))) {
    await initToolsConfigAsync(workspace, undefined, { onlyIfMissing: true });
  }
  if (!desktop && !existsSync(join(workspace, ".amc", "approval-policy.yaml"))) {
    await createFirstApprovalPolicy(workspace);
  }
  const lan = loadLanMode(workspace);
  const lanSig = verifyLanModeSignature(workspace);
  // LIVE-RUNTIME-03/-10: where to listen and whom to admit is decided, and refused, before anything listens or opens a session.
  const listen = resolveListenPolicy({ env: params.env ?? {}, hostMode: false, lan: { ...lan, valid: lanSig.valid },
    flags: { bind: params.apiHost, port: params.apiPort, metricsPort: params.metricsPort, allowedCidrs: params.allowedCidrs } });
  const metricsHost = params.metricsHost ?? listen.metricsHost;
  const metricsPublicBind = isPublicBind(metricsHost);
  if (desktop && (listen.publicBind || metricsPublicBind)) throw new DesktopSettingsError();
  assertPublicBindAcknowledged(listen);
  assertProxyTrustNamed(params.trustedProxyHops, listen);
  if (metricsPublicBind && !(lan.enabled && lanSig.valid)) {
    throw new Error("Refusing to bind metrics publicly without signed LAN mode.");
  }
  if (listen.publicBind && !params.allowPublicBind && !(lan.enabled && lanSig.valid)) {
    throw new Error("Refusing to bind Studio API publicly. Enable LAN mode or set explicit public bind allowance.");
  }
  await assertPortFree(listen.apiHost, listen.apiPort, listen.apiPortSource);
  await assertPortFree(metricsHost, listen.metricsPort, listen.metricsPortSource);
  // The gateway never falls back and opens its session before it listens, so its busy ports are refused first (skeptic D4).
  const gatewayHost = params.gatewayHost ?? listen.apiHost, gatewayConfig = loadGatewayConfig(workspace);
  await assertPortFree(gatewayHost, params.gatewayPort ?? gatewayConfig.listen.port, params.gatewayPort === undefined ? "the gateway config"
    : (params.env ?? {}).AMC_GATEWAY_PORT ? "AMC_GATEWAY_PORT" : "the default gateway port; set AMC_GATEWAY_PORT to change it");
  if (gatewayConfig.proxy.enabled) await assertPortFree(gatewayHost, params.proxyPort ?? gatewayConfig.proxy.port, params.proxyPort === undefined ? "the gateway config"
    : (params.env ?? {}).AMC_PROXY_PORT ? "AMC_PROXY_PORT" : "the default proxy port; set AMC_PROXY_PORT to change it");
  const gateway = await startGateway({
    workspace,
    workspaceId: workspaceIdFromDirectory(workspace),
    listenHost: gatewayHost,
    listenPort: params.gatewayPort,
    proxyPort: params.proxyPort,
    allowedCidrs: listen.allowedCidrs,
    maxRequestBytes: params.gatewayMaxRequestBytes,
    allowQueryCarrierOverride: params.queryLeaseCarrierEnabled
  });
  started.push(() => gateway.close());

  ensureMetricsBaseline();
  try {
    const stats = maintenanceStats(workspace);
    setRetentionSegmentsMetric(stats.archive.segmentCount);
    setBlobMetrics(stats.blobs.count, stats.blobs.bytes);
    setDbSizeMetric(stats.dbSizeBytes);
  } catch {
    // Metrics baselining must remain best-effort.
  }
  const metrics = await listenOnPolicyPort({ label: "Metrics", port: listen.metricsPort, source: listen.metricsPortSource,
    start: (port) => startMetricsServer({ workspace, host: metricsHost, port, allowRemote: metricsPublicBind, allowedCidrs: listen.allowedCidrs }) });
  started.push(() => metrics.close());

  const dashboardOut = agentDashboardDir(workspace, agentId);
  try {
    buildDashboard({
      workspace,
      agentId,
      outDir: dashboardOut
    });
  } catch (error) {
    // A fresh workspace has no run yet: serve a page naming why until `amc up`'s baseline or `amc dashboard build` replaces it.
    const reason = (error instanceof Error ? error.message : String(error)).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    ensureDir(dashboardOut);
    writeFileAtomic(
      join(dashboardOut, "index.html"),
      "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        + `<title>AMC Dashboard</title></head><body><h1>AMC Studio</h1><p>${reason}</p><p>Then run <code>amc dashboard build</code> to show it here.</p></body></html>`,
      0o644
    );
  }
  // The dashboard is loopback-only and always falls back to a free port (its port is a convenience, not a probe target).
  const dashboard = await listenOnPolicyPort({ label: "Dashboard", port: params.dashboardPort ?? 4173, source: null, log: () => undefined,
    start: (port) => serveDashboard({ workspace, agentId, port, outDir: dashboardOut }) });
  started.push(() => dashboard.close());

  const signatures = studioSignatures(workspace, agentId, desktop);
  const trustCheck = await checkNotaryTrust(workspace).catch(() => null);
  const untrustedConfig = !signatures.trusted || (trustCheck ? !trustCheck.ok : desktop);
  if (desktop && untrustedConfig) throw new DesktopSettingsError();

  const portNotes: string[] = []; // repeated by `amc up`, whose daemon's console is only the log
  const api = await listenOnPolicyPort({ label: "Studio API", port: listen.apiPort, source: listen.apiPortSource,
    preferredPort: previousStudioApiPort(workspace), log: (line) => { portNotes.push(line); console.log(line); },
    start: (port) => startStudioApiServer({ workspace, host: listen.apiHost, port, token, allowedCidrs: listen.allowedCidrs,
      ...firstOwnerChannel(params),
      gatewayListenerUrl: gateway.listenerUrl,
      trustedProxyHops: params.trustedProxyHops, trustedProxyCidrs: listen.trustedProxyCidrs, maxRequestBytes: params.maxRequestBytes, corsAllowedOrigins: params.corsAllowedOrigins }) });
  started.push(() => api.close());

  if (untrustedConfig) {
    writeConfigSignatureAudit(workspace, agentId);
  }

  const logFile = join(ownLogsDir(workspace), "studio.log");

  const state: StudioState = {
    pid: process.pid,
    startedTs: Date.now(),
    apiPort: api.port,
    gatewayPort: gateway.port,
    proxyPort: gateway.proxyPort ?? 0,
    dashboardPort: dashboard.port,
    metricsPort: metrics.port,
    metricsHost: metrics.host,
    host: api.host,
    ...(desktop ? { desktopProtocol: DESKTOP_SESSION_PROTOCOL } : {}),
    lanEnabled: lan.enabled && lanSig.valid,
    pairingRequired: lan.enabled && lanSig.valid && lan.requirePairing,
    currentAgent: agentId,
    vaultUnlocked: vaultStatus(workspace).unlocked,
    untrustedConfig,
    logFile,
    ...(portNotes.length > 0 ? { portNotes } : {})
  };
  writeStudioState(workspace, state);
  try {
    writeStudioLifecycleAudit(workspace, agentId, "STUDIO_RUNTIME_STARTED");
  } catch {
    // Lifecycle audit is best-effort and must not block startup.
  }

  return {
    state,
    stop: async () => {
      // The API refuses new work synchronously, then the stop is recorded before the bounded drain (up to 10 s of
      // sockets and in-flight requests): a deploy's SIGTERM grace period is 10 s, so recording it last lost it.
      const apiClosed = api.close();
      try {
        writeStudioLifecycleAudit(workspace, agentId, "STUDIO_RUNTIME_STOPPED");
      } catch {
        // Lifecycle audit is best-effort and must not block shutdown.
      }
      // LIVE-RUNTIME-02: every server closes at once, so the API's drain no longer holds the gateway's seal behind it.
      const closed = await Promise.allSettled([apiClosed, gateway.close(), dashboard.close(), metrics.close()]);
      clearStudioState(workspace);
      const failures = closed.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
      if (failures.length > 0) throw new AggregateError(failures, "Studio did not stop cleanly");
    }
  };
}

/** How long a live Studio daemon may take to write its state file. */
const STUDIO_DAEMON_START_MS = 60_000;

/** A matching pid cannot prove a desktop is still allowed to sign in. */
export async function assertDesktopReentry(workspace: string, state: StudioState): Promise<void> {
  if (state.desktopProtocol !== DESKTOP_SESSION_PROTOCOL || !["127.0.0.1", "::1", "localhost"].includes(state.host)) {
    throw new DesktopSettingsError();
  }
  if (state.catalogRecovery) {
    if (!catalogRecoveryHead(workspace, state.host, false)) throw new DesktopSettingsError();
    return;
  }
  if (state.untrustedConfig || catalogRecoveryHead(workspace, state.host, false)) throw new DesktopSettingsError();
  await assertDesktopSettings(workspace, "existing");
}

// The host label and workspace ID must match a live, loopback-only demo.
// The nonce distinguishes listeners. Never send credentials or follow a redirect.
function demoDigest(instance: string, hostDir: string, id: string, pid: number): string {
  return sha256Hex(JSON.stringify([instance, resolve(hostDir), id, pid]));
}

async function assertDemoListener(state: StudioState, options: StartStudioDaemonOptions): Promise<void> {
  const mismatch = new Error("A different Studio is running. Check its workspace before stopping it and opening the local demo.");
  if (!options.hostDir || !state.localDemoDigest || !["127.0.0.1", "localhost", "::1"].includes(state.host) ||
      state.lanEnabled || !Number.isInteger(state.apiPort) || state.apiPort < 1 || state.apiPort > 65535) throw mismatch;
  const host = state.host === "::1" ? "[::1]" : state.host;
  const reply = await fetch(`http://${host}:${state.apiPort}/healthz`, {
    method: "HEAD", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(2000)
  }).catch(() => null);
  const instance = reply?.headers.get("x-amc-local-demo");
  if (!reply?.ok || !instance || demoDigest(instance, options.hostDir, options.defaultWorkspaceId ?? "default", state.pid) !== state.localDemoDigest) {
    throw mismatch;
  }
}

export async function startStudioDaemon(workspace: string, options: StartStudioDaemonOptions = {}): Promise<StudioState> {
  assertStandaloneWorkspace(workspace);
  if (options.hostDir) assertStandaloneWorkspace(options.hostDir);
  else beforeServiceUpdate(workspace);
  const recovery = !options.hostDir && catalogRecoveryHead(workspace, "127.0.0.1", false);
  if (!options.hostDir && !recovery) {
    if (process.env.AMC_STUDIO_DESKTOP === "1") await assertDesktopSettings(workspace, "existing");
    else await ensureWorkspace(workspace);
  }
  if (!recovery) enforceStudioLogRetention(workspace, 30);
  const logFile = join(ownLogsDir(workspace), "studio.log");
  const existing = readStudioState(workspace);
  if (existing && processRunning(existing.pid)) {
    if (options.allowLocalDemoWorkspace) await assertDemoListener(existing, options);
    else if (existing.localDemoDigest) throw new Error("This workspace is running a local demo. Stop the demo before starting Studio.");
    else if (process.env.AMC_STUDIO_DESKTOP === "1") await assertDesktopReentry(workspace, existing);
    return existing;
  }

  const appendOnly = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;
  const outFd = openSync(logFile, appendOnly, 0o666);
  const errFd = openSync(logFile, appendOnly, 0o666);
  const logStart = fstatSync(outFd).size; // what this start appends begins here

  const args = [process.argv[1] ?? "", "_studio-daemon", "--workspace", workspace];
  if (options.hostDir) {
    args.push("--host-dir", options.hostDir);
  }
  if (options.defaultWorkspaceId) {
    args.push("--default-workspace-id", options.defaultWorkspaceId);
  }
  if (options.allowLocalDemoWorkspace) {
    args.push("--allow-local-demo-workspace");
  }
  if (typeof options.apiPort === "number") {
    args.push("--api-port", String(options.apiPort));
  }
  if (typeof options.dashboardPort === "number") {
    args.push("--dashboard-port", String(options.dashboardPort));
  }
  const keys = options.remember === true && !options.hostDir ? storeKeyForStudio(workspace) : {};
  if (keys.beside) args.push("--keys-beside", keys.beside);

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ["ignore", outFd, errFd],
    env: options.hostDir ? studioUpdateEnv(workspace)
      : { ...networkEnvironment(withSavedNetwork(studioUpdateEnv(workspace), workspace)), ...(keys.key === undefined ? {} : { [STORE_KEY_ENV]: keys.key }) }
  });
  // P0-62: a daemon that dies during startup is reported at once with its exit, and a live one is given
  // STUDIO_DAEMON_START_MS, not a fixed 6 s that a loaded host can outlast while the daemon is still booting.
  let exited: string | null = null;
  child.once("exit", (code, signal) => { exited = signal ? `signal ${signal}` : `exit code ${code}`; });
  child.unref();

  const started = Date.now();
  while (Date.now() - started < STUDIO_DAEMON_START_MS) {
    const state = readStudioState(workspace);
    if (state && state.pid > 0 && processRunning(state.pid)) {
      if (options.allowLocalDemoWorkspace) await assertDemoListener(state, options);
      return state;
    }
    if (exited !== null) {
      // Name the daemon's own reason (often its fix), not only the log path; earlier runs' lines are left out.
      const reason = readFileSync(logFile).subarray(logStart).toString("utf8").trim().slice(-600).replace(/\.+$/, "");
      throw new Error(`Studio daemon exited during startup (${exited})${reason ? `: ${reason}` : ""}. See ${logFile}.`);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }

  throw new Error(`Studio daemon did not start within ${STUDIO_DAEMON_START_MS / 1000} s. See ${logFile}.`);
}

/** The pid's command line, or null when it cannot be read: /proc on Linux, ps on other POSIX hosts, CIM on Windows. */
function processCommandLine(pid: number): string | null {
  try {
    if (process.platform === "win32") {
      const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`], { encoding: "utf8", timeout: 15_000, windowsHide: true });
      return out.status === 0 && out.stdout.trim() ? out.stdout.trim() : null;
    }
    if (existsSync(`/proc/${pid}/cmdline`)) return readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim() || null;
    const out = spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000 });
    return out.status === 0 && out.stdout.trim() ? out.stdout.trim() : null;
  } catch {
    return null;
  }
}

const NOT_RUNNING = "AMC is not running in this folder.";

export function stopStudioDaemon(workspace: string): { stopped: boolean; message: string } {
  const state = readStudioState(workspace);
  if (!state || !state.pid) {
    return { stopped: false, message: NOT_RUNNING };
  }
  // state.json is unsigned and outlives a crashed Studio, so its pid can be invalid or reused by another program:
  // only a pid whose command line carries the daemon entry (`amc up` spawns `cli.js _studio-daemon`) is signalled.
  if (!Number.isSafeInteger(state.pid) || state.pid < 1) {
    return { stopped: false, message: `Studio state names an invalid pid (${String(state.pid)}); nothing was signalled.` };
  }
  if (!processRunning(state.pid)) {
    return { stopped: false, message: NOT_RUNNING };
  }
  const commandLine = processCommandLine(state.pid);
  if (commandLine === null) {
    return { stopped: false, message: `Could not read the command line of pid ${state.pid}, so it is not confirmed as the AMC Studio daemon; nothing was signalled. If it is Studio, stop it yourself.` };
  }
  if (!commandLine.split(/[\s"']+/).includes("_studio-daemon")) {
    return {
      stopped: false,
      message: `pid ${state.pid} in .amc/studio/state.json is not the AMC Studio daemon; nothing was signalled. `
        + "A foreground Studio (amc studio start) stops with Ctrl+C; if Studio is not running, the state file is stale and can be removed."
    };
  }
  try {
    process.kill(state.pid, "SIGTERM");
    clearStudioState(workspace);
    return { stopped: true, message: "AMC closes now. To open it again, type: amc up" };
  } catch (error) {
    return { stopped: false, message: String(error) };
  }
}

export function studioStatus(workspace: string): {
  running: boolean;
  state: StudioState | null;
  vaultUnlocked: boolean;
} {
  const state = readStudioState(workspace);
  const running = !!state && processRunning(state.pid);
  return {
    running,
    state,
    vaultUnlocked: vaultStatus(workspace).unlocked
  };
}
