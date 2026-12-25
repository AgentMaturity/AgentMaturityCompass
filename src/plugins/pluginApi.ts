import { randomUUID } from "node:crypto";
import { copyFileSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { withWorkspaceScope } from "../enforce/evidenceEmitter.js";
import { consumeApprovedExecution, createApprovalForIntent, verifyApprovalForExecution } from "../approvals/approvalEngine.js";
import { appendTransparencyEntry } from "../transparency/logChain.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { assertDistinctPath } from "../utils/pathSafety.js";
import {
  browseRegistry,
  cleanupResolvedPackage,
  registryTrust,
  resolveRegistryConfigForWorkspace,
  resolveRegistryPackage
} from "./pluginRegistryClient.js";
import { installedPluginTrust, verifyPluginPackage } from "./pluginPackage.js";
import { untrustedReasons } from "../trust/verifierReport.js";
import { pluginIdSchema, pluginVersionSchema } from "./pluginIdentifiers.js";
import {
  defaultInstalledPluginsLock,
  defaultPluginRegistriesConfig,
  ensurePluginsStore,
  loadInstalledPluginsLock,
  loadPluginRegistriesConfig,
  pendingActionPath,
  pendingPackagePath,
  pluginInstalledPackagePath,
  pluginsInstalledDir,
  pluginsInstalledLockPath,
  pluginsPendingDir,
  pluginsRegistriesPath,
  saveInstalledPluginsLock,
  verifyInstalledPluginsLock,
  verifyPluginOverrides,
  verifyPluginRegistriesConfig
} from "./pluginStore.js";
import { pluginRiskCategorySchema } from "./pluginTypes.js";
import { verifyInstalledPluginsIntegrity } from "./pluginVerifier.js";
import { initializePluginFiles, initializePluginFilesAsync } from "./pluginPublication.js";

const pendingPluginActionSchema = z.object({
  v: z.literal(1),
  action: z.enum(["install", "upgrade", "remove", "off", "on"]),
  requestId: z.string().min(1),
  approvalRequestId: z.string().min(1),
  intentId: z.string().min(1),
  agentId: z.string().min(1),
  registryId: z.string().min(1).nullable(),
  registryFingerprint: z.string().length(64).nullable(),
  pluginId: pluginIdSchema,
  version: pluginVersionSchema.nullable(),
  packageSha256: z.string().length(64).nullable(),
  publisherFingerprint: z.string().length(64).nullable(),
  riskCategory: pluginRiskCategorySchema.nullable(),
  createdTs: z.number().int()
});

export type PendingPluginAction = z.infer<typeof pendingPluginActionSchema>;

/** What people say yes to. Their yes holds for these words and for no others. */
type AskedFor = Omit<PendingPluginAction, "v" | "approvalRequestId" | "intentId" | "agentId" | "createdTs">;
const askedFor = ({ requestId, action, registryId, registryFingerprint, pluginId, version, packageSha256, publisherFingerprint, riskCategory }: AskedFor): Record<string, unknown> =>
  action === "install" || action === "upgrade"
    ? { requestId, action, registryId, registryFingerprint, pluginId, version, sha256: packageSha256, publisherFingerprint, riskCategory }
    : { requestId, action, pluginId, version };

/** Whether this very request may be carried out now. */
const approvalOf = (workspace: string, pending: PendingPluginAction): ReturnType<typeof verifyApprovalForExecution> => verifyApprovalForExecution({
  workspace,
  approvalId: pending.approvalRequestId,
  expectedAgentId: pending.agentId,
  expectedIntentId: pending.intentId,
  expectedIntentHash: sha256Hex(canonicalize(askedFor(pending))),
  expectedToolName: `plugin.${pending.action}`,
  expectedActionClass: "SECURITY"
});

export function initPluginWorkspace(params: {
  workspace: string;
  includeDefaultRegistry?: {
    id: string;
    type: "file" | "http";
    base: string;
    pinnedRegistryPubkeyFingerprint: string;
  };
}): {
  registriesPath: string;
  registriesSigPath: string;
  lockPath: string;
  lockSigPath: string;
} {
  const registries = defaultPluginRegistriesConfig();
  if (params.includeDefaultRegistry) {
    registries.pluginRegistries.registries = [
      {
        ...params.includeDefaultRegistry,
        allowPluginPublishers: [],
        allowRiskCategories: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
        autoUpdate: false
      }
    ];
  }
  return initializePluginFiles(params.workspace, registries, defaultInstalledPluginsLock(params.workspace));
}

/** Actual async initializer preserves authenticated existing files and fills only missing complete pairs. */
export async function initPluginWorkspaceAsync(params: Parameters<typeof initPluginWorkspace>[0]): Promise<ReturnType<typeof initPluginWorkspace>> {
  const registries = defaultPluginRegistriesConfig();
  if (params.includeDefaultRegistry) registries.pluginRegistries.registries = [{ ...params.includeDefaultRegistry,
    allowPluginPublishers: [], allowRiskCategories: ["LOW", "MEDIUM", "HIGH", "CRITICAL"], autoUpdate: false }];
  return initializePluginFilesAsync(params.workspace, registries, defaultInstalledPluginsLock(params.workspace));
}

export function verifyPluginWorkspace(params: {
  workspace: string;
  readonly?: boolean;
}): {
  ok: boolean;
  errors: string[];
  registries: ReturnType<typeof verifyPluginRegistriesConfig>;
  overrides: ReturnType<typeof verifyPluginOverrides>;
  lock: ReturnType<typeof verifyInstalledPluginsLock>;
  integrity: ReturnType<typeof verifyInstalledPluginsIntegrity>;
} {
  const registriesPath = pluginsRegistriesPath(params.workspace);
  const lockPath = pluginsInstalledLockPath(params.workspace);
  if (!pathExists(registriesPath) && !pathExists(lockPath)) {
    const valid = {
      valid: true,
      signatureExists: false,
      reason: null,
      path: registriesPath,
      sigPath: `${registriesPath}.sig`
    };
    const lockValid = {
      valid: true,
      signatureExists: false,
      reason: null,
      path: lockPath,
      sigPath: `${lockPath}.sig`
    };
    return {
      ok: true,
      errors: [],
      registries: valid,
      overrides: valid,
      lock: lockValid,
      integrity: {
        ok: true,
        errors: [],
        lockValid: true,
        installedCount: 0
      }
    };
  }
  const registries = verifyPluginRegistriesConfig(params.workspace);
  const overrides = verifyPluginOverrides(params.workspace);
  const lock = verifyInstalledPluginsLock(params.workspace);
  const integrity = verifyInstalledPluginsIntegrity(params.workspace, { readonly: params.readonly === true });
  const errors: string[] = [];
  if (!registries.valid) {
    errors.push(`registries signature invalid: ${registries.reason ?? "unknown"}`);
  }
  if (!overrides.valid) {
    errors.push(`overrides signature invalid: ${overrides.reason ?? "unknown"}`);
  }
  if (!lock.valid) {
    errors.push(`installed.lock signature invalid: ${lock.reason ?? "unknown"}`);
  }
  if (!integrity.ok) {
    errors.push(...integrity.errors);
  }
  return {
    ok: errors.length === 0,
    errors,
    registries,
    overrides,
    lock,
    integrity
  };
}

export function listInstalledPlugins(workspace: string): {
  lockPath: string;
  lockSignatureValid: boolean;
  items: Array<{
    id: string;
    version: string;
    sha256: string;
    publisherFingerprint: string;
    registryFingerprint: string;
    installedTs: number;
    off?: true;
    verification: { ok: boolean; errors: string[] };
  }>;
} {
  const lock = loadInstalledPluginsLock(workspace);
  const lockVerify = verifyInstalledPluginsLock(workspace);
  const items = lock.installed
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id) || a.version.localeCompare(b.version))
    .map((item) => {
      const pkg = pluginInstalledPackagePath(workspace, item.id, item.version);
      if (!pathExists(pkg)) {
        return {
          ...item,
          verification: { ok: false, errors: ["installed package missing"] }
        };
      }
      const verification = verifyPluginPackage({ file: pkg, trust: installedPluginTrust(workspace, item.publisherFingerprint) });
      return {
        ...item,
        verification: {
          ok: verification.ok,
          errors: verification.errors
        }
      };
    });
  return {
    lockPath: pluginsInstalledLockPath(workspace),
    lockSignatureValid: lockVerify.valid,
    items
  };
}

/** The registries config pins registry fingerprints, so it counts only with a valid auditor signature (P0-09). */
export function loadSignedPluginRegistriesConfig(workspace: string): ReturnType<typeof loadPluginRegistriesConfig> {
  if (!pathExists(pluginsRegistriesPath(workspace))) {
    return defaultPluginRegistriesConfig();
  }
  const signature = verifyPluginRegistriesConfig(workspace);
  if (!signature.valid) {
    throw new Error(`plugin registries signature invalid: ${signature.reason ?? "unknown"}`);
  }
  return loadPluginRegistriesConfig(workspace);
}

export async function browsePluginRegistryForWorkspace(params: {
  workspace: string;
  registryId: string;
  query?: string;
}): Promise<{
  registryId: string;
  registryFingerprint: string;
  plugins: Awaited<ReturnType<typeof browseRegistry>>["plugins"];
}> {
  const { workspace: explicitWorkspace, registryId, query } = params;
  const workspace = typeof explicitWorkspace === "string" && explicitWorkspace.trim() ? resolve(explicitWorkspace) : explicitWorkspace;
  const registries = loadSignedPluginRegistriesConfig(workspace);
  const entry = resolveRegistryConfigForWorkspace({
    workspace,
    registries,
    registryId
  });
  const browsed = await withWorkspaceScope(workspace, () => browseRegistry({
    registryBase: entry.base,
    query,
    trust: registryTrust(entry.pinnedRegistryPubkeyFingerprint)
  }));
  return {
    registryId: browsed.registryId,
    registryFingerprint: browsed.registryFingerprint,
    plugins: browsed.plugins
  };
}

function latestInstalledVersionFor(lock: ReturnType<typeof loadInstalledPluginsLock>, pluginId: string): string | null {
  const versions = lock.installed.filter((row) => row.id === pluginId).map((row) => row.version);
  if (versions.length === 0) {
    return null;
  }
  return versions.sort((a, b) => a.localeCompare(b)).at(-1) ?? null;
}

/** Whether an add-on that is here came from this place and this maker. A short name alone says neither. */
export function comesFromThere(here: { registryFingerprint: string; publisherFingerprint: string }, from: { registryFingerprint: string | null; publisherFingerprint: string | null }): boolean {
  return here.registryFingerprint === from.registryFingerprint && here.publisherFingerprint === from.publisherFingerprint;
}
/** Another version takes the place of the one that is here only when it comes from the same place and the same maker. */
function refuseAnotherOrigin(lock: ReturnType<typeof loadInstalledPluginsLock>, action: PendingPluginAction["action"], pluginId: string, from: Parameters<typeof comesFromThere>[1]): void {
  const here = lock.installed.find((row) => row.id === pluginId);
  if (here === undefined && action === "upgrade") throw new Error(`plugin is not installed: ${pluginId}`);
  if (here !== undefined && !comesFromThere(here, from)) {
    throw new Error(`The add-on ${pluginId} that is here comes from another place or another maker. Remove it first, then add this one.`);
  }
}

function loadPendingAction(workspace: string, requestId: string): PendingPluginAction {
  const file = pendingActionPath(workspace, requestId);
  if (!pathExists(file)) {
    throw new Error(`pending plugin action not found: ${requestId}`);
  }
  return pendingPluginActionSchema.parse(JSON.parse(readUtf8(file)) as unknown);
}

function savePendingAction(workspace: string, action: PendingPluginAction): string {
  ensurePluginsStore(workspace);
  const file = pendingActionPath(workspace, action.approvalRequestId);
  writeFileAtomic(file, JSON.stringify(pendingPluginActionSchema.parse(action), null, 2), 0o600);
  return file;
}

function removePending(workspace: string, requestIdOrApprovalId: string): void {
  for (const file of [pendingActionPath(workspace, requestIdOrApprovalId), pendingPackagePath(workspace, requestIdOrApprovalId)]) {
    if (pathExists(file)) {
      rmSync(file, { force: true });
    }
  }
}

function lockPolicySnapshot(workspace: string): ReturnType<typeof defaultInstalledPluginsLock>["policySnapshot"] {
  const hashOf = (relativePath: string, fallback: string): string => {
    const full = join(workspace, relativePath);
    if (!pathExists(full)) {
      return sha256Hex(fallback);
    }
    return sha256Hex(readFileSync(full));
  };
  return {
    actionPolicySha256: hashOf(".amc/action-policy.yaml", "missing-action-policy"),
    toolsSha256: hashOf(".amc/tools.yaml", "missing-tools"),
    budgetsSha256: hashOf(".amc/budgets.yaml", "missing-budgets"),
    approvalPolicySha256: hashOf(".amc/approval-policy.yaml", "missing-approval-policy"),
    opsPolicySha256: hashOf(".amc/ops-policy.yaml", "missing-ops-policy"),
    registriesSha256: hashOf(".amc/plugins/registries.yaml", "missing-plugin-registries")
  };
}

function writeInstalledPackage(params: {
  workspace: string;
  pluginId: string;
  version: string;
  packageFile: string;
}): string {
  const installPath = pluginInstalledPackagePath(params.workspace, params.pluginId, params.version);
  ensureDir(join(pluginsInstalledDir(params.workspace), params.pluginId, params.version));
  copyFileSync(params.packageFile, installPath);
  return installPath;
}

export async function requestPluginInstall(params: {
  workspace: string;
  agentId: string;
  /** Who raises the approval request (P1-78): the authenticated principal, or the CLI's self-reported OS user. */
  initiator: string;
  registryId: string;
  pluginRef: string;
  action?: "install" | "upgrade";
}): Promise<{
  requestId: string;
  approvalRequestId: string;
  intentId: string;
  pluginId: string;
  version: string;
  riskCategory: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
}> {
  const { workspace: explicitWorkspace, agentId, registryId, pluginRef, action: requestedAction } = params;
  const workspace = typeof explicitWorkspace === "string" && explicitWorkspace.trim() ? resolve(explicitWorkspace) : explicitWorkspace;
  const action = requestedAction ?? "install";
  const verify = verifyPluginWorkspace({ workspace });
  if (!verify.registries.valid) {
    throw new Error(`plugin registries signature invalid: ${verify.registries.reason ?? "unknown"}`);
  }
  const registries = loadPluginRegistriesConfig(workspace);
  const registry = resolveRegistryConfigForWorkspace({
    workspace,
    registries,
    registryId
  });
  const resolved = await withWorkspaceScope(workspace, () => resolveRegistryPackage({
    registryBase: registry.base,
    pluginRef,
    pinnedRegistryPubkeyFingerprint: registry.pinnedRegistryPubkeyFingerprint,
    allowPluginPublishers: registry.allowPluginPublishers,
    allowRiskCategories: registry.allowRiskCategories
  }));
  const requestId = `plreq_${randomUUID().replace(/-/g, "")}`;
  try {
    refuseAnotherOrigin(loadInstalledPluginsLock(workspace), action, resolved.pluginId, resolved);
    assertDistinctPath(pluginsInstalledDir(workspace), pluginInstalledPackagePath(workspace, resolved.pluginId, resolved.version));
    const intentId = `plugin-${action}-${requestId}`;
    const approval = createApprovalForIntent({
      workspace,
      initiator: params.initiator,
      agentId,
      intentId,
      toolName: `plugin.${action}`,
      actionClass: "SECURITY",
      workOrderId: undefined,
      requestedMode: "EXECUTE",
      effectiveMode: "EXECUTE",
      riskTier: resolved.riskCategory === "CRITICAL" ? "critical" : "high",
      intentPayload: askedFor({ ...resolved, requestId, action, registryId, packageSha256: resolved.sha256 }),
      leaseConstraints: {
        routeAllowlist: [],
        modelAllowlist: [],
        scopes: []
      }
    });
    const pending = pendingPluginActionSchema.parse({
      v: 1,
      action,
      requestId,
      approvalRequestId: approval.approval.approvalRequestId,
      intentId,
      agentId,
      registryId,
      registryFingerprint: resolved.registryFingerprint,
      pluginId: resolved.pluginId,
      version: resolved.version,
      packageSha256: resolved.sha256,
      publisherFingerprint: resolved.publisherFingerprint,
      riskCategory: resolved.riskCategory,
      createdTs: Date.now()
    });
    savePendingAction(workspace, pending);
    copyFileSync(resolved.packagePath, pendingPackagePath(workspace, approval.approval.approvalRequestId));
    return {
      requestId,
      approvalRequestId: approval.approval.approvalRequestId,
      intentId,
      pluginId: resolved.pluginId,
      version: resolved.version,
      riskCategory: resolved.riskCategory
    };
  } finally {
    cleanupResolvedPackage(resolved.packagePath);
  }
}

/** Removing, or switching off or on, when that needs the yes of the people who approve. */
export function requestPluginRemove(params: {
  action?: "remove" | "off" | "on";
  workspace: string;
  agentId: string;
  /** Who raises the approval request (P1-78): the authenticated principal, or the CLI's self-reported OS user. */
  initiator: string;
  pluginId: string;
}): {
  requestId: string;
  approvalRequestId: string;
  intentId: string;
  pluginId: string;
  version: string;
} {
  const lock = loadInstalledPluginsLock(params.workspace);
  const version = latestInstalledVersionFor(lock, params.pluginId);
  if (!version) {
    throw new Error(`plugin is not installed: ${params.pluginId}`);
  }
  const action = params.action ?? "remove";
  const requestId = `plreq_${randomUUID().replace(/-/g, "")}`;
  const intentId = `plugin-${action}-${requestId}`;
  const approval = createApprovalForIntent({
    workspace: params.workspace,
    initiator: params.initiator,
    agentId: params.agentId,
    intentId,
    toolName: `plugin.${action}`,
    actionClass: "SECURITY",
    workOrderId: undefined,
    requestedMode: "EXECUTE",
    effectiveMode: "EXECUTE",
    riskTier: "high",
    intentPayload: {
      requestId,
      action,
      pluginId: params.pluginId,
      version
    },
    leaseConstraints: {
      routeAllowlist: [],
      modelAllowlist: [],
      scopes: []
    }
  });
  const pending = pendingPluginActionSchema.parse({
    v: 1,
    action,
    requestId,
    approvalRequestId: approval.approval.approvalRequestId,
    intentId,
    agentId: params.agentId,
    registryId: null,
    registryFingerprint: null,
    pluginId: params.pluginId,
    version,
    packageSha256: null,
    publisherFingerprint: null,
    riskCategory: "HIGH",
    createdTs: Date.now()
  });
  savePendingAction(params.workspace, pending);
  return {
    requestId,
    approvalRequestId: approval.approval.approvalRequestId,
    intentId,
    pluginId: params.pluginId,
    version
  };
}

const CHANGED = { install: "PLUGIN_INSTALLED", upgrade: "PLUGIN_UPGRADED", remove: "PLUGIN_REMOVED", off: "PLUGIN_SWITCHED_OFF", on: "PLUGIN_SWITCHED_ON" } as const;
type InstalledLock = ReturnType<typeof loadInstalledPluginsLock>;

/** The list as AMC signed it. A list that somebody changed by hand is never changed further and signed again. */
function signedLock(workspace: string): InstalledLock {
  const signed = verifyInstalledPluginsLock(workspace);
  if (!signed.valid && pathExists(pluginsInstalledLockPath(workspace))) throw new Error(`installed.lock signature invalid: ${signed.reason ?? "unknown"}`);
  return loadInstalledPluginsLock(workspace);
}

/** Signs the changed list and writes down in the public log what changed. */
function saveChangedLock(workspace: string, lock: InstalledLock, { action, pluginId, version, sha256, agentId }: Pick<PendingPluginAction, "action" | "pluginId" | "version"> & { sha256: string; agentId: string }) {
  lock.updatedTs = Date.now();
  lock.policySnapshot = lockPolicySnapshot(workspace);
  const saved = saveInstalledPluginsLock(workspace, lock);
  const transparency = appendTransparencyEntry({ workspace, type: CHANGED[action], agentId, artifact: { kind: "plugin", sha256, id: `${pluginId}@${version ?? "removed"}` } });
  return { saved, transparency };
}

/** Changes the word in `lock`, for exactly this version, and gives back the fingerprint of its package. */
function switchInLock(lock: InstalledLock, pluginId: string, version: string | null, off: boolean): string {
  const one = lock.installed.find((row) => row.id === pluginId);
  if (one === undefined || one.version !== version) throw new Error(`plugin is not installed in this version: ${pluginId}@${version ?? "unknown"}`);
  const { off: _before, ...rest } = one;
  lock.installed = lock.installed.map((row) => row === one ? { ...rest, ...(off && { off }) } : row);
  return one.sha256;
}

/** Off by one person. src/plugins/nativeSwitch.ts decides when that is enough. */
export function switchPluginOff(workspace: string, pluginId: string, version: string, agentId: string): void {
  const lock = signedLock(workspace), sha256 = switchInLock(lock, pluginId, version, true);
  saveChangedLock(workspace, lock, { action: "off", pluginId, version, sha256, agentId });
}

export function executePluginRequest(params: {
  workspace: string;
  approvalRequestId: string;
}): {
  action: PendingPluginAction["action"];
  pluginId: string;
  version: string | null;
  installedLockPath: string;
  installedLockSigPath: string;
  transparencyHash: string;
  /** Disk publication only; this operation never reloads or stops a running plugin consumer. */
  outcome: "installed-not-loaded" | "restart-required";
} {
  const pending = loadPendingAction(params.workspace, params.approvalRequestId);
  const approvalCheck = approvalOf(params.workspace, pending);
  if (!approvalCheck.ok) {
    throw new Error(`plugin action approval not executable: ${approvalCheck.error ?? approvalCheck.status ?? "unknown"}`);
  }

  // DXA-19: the approval is consumed (single use) after every check and before any effect, so a replayed or concurrent
  // execution is refused before it writes, and an effect that fails leaves a spent approval, never a reusable one.
  const consumeApproval = (): void => {
    const consume = consumeApprovedExecution({
      workspace: params.workspace,
      approvalId: pending.approvalRequestId,
      expectedAgentId: pending.agentId,
      executionId: pending.requestId
    });
    if (consume.replay) {
      throw new Error("approval already consumed");
    }
  };
  const lock = signedLock(params.workspace);
  let artifactSha = sha256Hex(Buffer.from(JSON.stringify(pending), "utf8"));
  if (pending.action === "install" || pending.action === "upgrade") {
    const pendingPkg = pendingPackagePath(params.workspace, pending.approvalRequestId);
    if (!pathExists(pendingPkg)) {
      throw new Error("pending plugin package missing");
    }
    // The publisher the pinned registry named in the approved request; a request without one admits nothing.
    const verified = verifyPluginPackage({ file: pendingPkg, trust: installedPluginTrust(params.workspace, pending.publisherFingerprint ?? "") });
    if (verified.report.integrity.status !== "pass" || !verified.manifest) {
      throw new Error(`pending plugin package verification failed: ${verified.errors.join("; ")}`);
    }
    if (verified.manifest.plugin.id !== pending.pluginId || verified.manifest.plugin.version !== pending.version) {
      throw new Error("pending plugin package does not match approved request");
    }
    if (pending.publisherFingerprint && verified.publisherFingerprint && pending.publisherFingerprint !== verified.publisherFingerprint) {
      throw new Error("pending plugin package publisher fingerprint mismatch");
    }
    if (pending.riskCategory && pending.riskCategory !== verified.manifest.plugin.risk.category) {
      throw new Error("pending plugin package risk category mismatch");
    }
    if (pending.packageSha256 && pending.packageSha256 !== sha256Hex(readFileSync(pendingPkg))) {
      throw new Error("pending plugin package sha mismatch");
    }
    if (!verified.ok) {
      throw new Error(`pending plugin package publisher not admitted: ${untrustedReasons(verified.report).join("; ")}`);
    }
    refuseAnotherOrigin(lock, pending.action, pending.pluginId, pending); // the list may have changed since people were asked
    assertDistinctPath(pluginsInstalledDir(params.workspace), pluginInstalledPackagePath(params.workspace, pending.pluginId, pending.version!));
    consumeApproval();
    const installPath = writeInstalledPackage({
      workspace: params.workspace,
      pluginId: pending.pluginId,
      version: pending.version!,
      packageFile: pendingPkg
    });
    artifactSha = sha256Hex(readFileSync(installPath));
    const retained = lock.installed.filter((row) => row.id !== pending.pluginId);
    const off = lock.installed.some((row) => row.id === pending.pluginId && row.off); // another version does not switch it on
    retained.push({
      id: pending.pluginId,
      version: pending.version!,
      sha256: artifactSha,
      registryFingerprint: pending.registryFingerprint ?? "0".repeat(64),
      publisherFingerprint: verified.publisherFingerprint ?? pending.publisherFingerprint ?? "0".repeat(64),
      installedTs: Date.now(),
      ...(off && { off })
    });
    lock.installed = retained.sort((a, b) => a.id.localeCompare(b.id) || a.version.localeCompare(b.version));
  } else if (pending.action === "off" || pending.action === "on") {
    artifactSha = switchInLock(lock, pending.pluginId, pending.version, pending.action === "off");
    consumeApproval();
  } else {
    consumeApproval();
    lock.installed = lock.installed.filter((row) => row.id !== pending.pluginId);
    const pluginDir = join(pluginsInstalledDir(params.workspace), pending.pluginId);
    if (pathExists(pluginDir)) {
      rmSync(pluginDir, { recursive: true, force: true });
    }
  }
  const { saved, transparency } = saveChangedLock(params.workspace, lock, { ...pending, sha256: artifactSha });
  removePending(params.workspace, pending.approvalRequestId);
  return {
    action: pending.action,
    pluginId: pending.pluginId,
    version: pending.version,
    installedLockPath: saved.path,
    installedLockSigPath: saved.sigPath,
    transparencyHash: transparency.hash,
    // Existing consumers may retain a previous snapshot after an upgrade/removal.
    // No process-wide live-host registry exists, so never claim that runtime changed.
    outcome: pending.action === "install" ? "installed-not-loaded" : "restart-required"
  };
}

export function pendingPluginRequest(params: {
  workspace: string;
  approvalRequestId: string;
}): PendingPluginAction | null {
  try {
    return loadPendingAction(params.workspace, params.approvalRequestId);
  } catch {
    return null;
  }
}

export interface PluginRequest {
  readonly pending: PendingPluginAction;
  /** `ready`: enough people said yes. `late`: nobody decided in time. `broken`: its records do not fit together. */
  readonly state: "waiting" | "ready" | "no" | "late" | "broken";
  readonly said: number;
  readonly needed: number;
}

/** The requests that nobody has finished, newest first. */
export function listPluginRequests(workspace: string): PluginRequest[] {
  const dir = pluginsPendingDir(workspace);
  if (!pathExists(dir)) return [];
  return readdirSync(dir).filter(file => file.endsWith(".json")).flatMap((file): PluginRequest[] => {
    const id = file.slice(0, -".json".length), pending = pendingPluginRequest({ workspace, approvalRequestId: id });
    if (pending === null || pending.approvalRequestId !== id) return [];
    const { ok, status, quorum } = approvalOf(workspace, pending);
    if (status === "CONSUMED" || status === "CANCELLED") return [];
    const state = ok ? "ready" : status === "PENDING" ? "waiting" : status === "DENIED" ? "no" : status === "EXPIRED" ? "late" : "broken";
    return [{ pending, state, said: quorum?.received ?? 0, needed: quorum?.required ?? 0 }];
  }).sort((a, b) => b.pending.createdTs - a.pending.createdTs);
}
