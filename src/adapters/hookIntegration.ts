import { hookPublication, checkBinding } from "./hookProviders/watchBinding.js";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { observedAepActionEventSchema, type ObservedAepActionEvent } from "../bridge/hookIngress.js";
import { CONTROL_HOOK_ROUTE } from "../bridge/hookControl.js";
import type { HookProvider } from "../bridge/hookProviders.js";
import { installPiHook, piHookStatus, removePiHook } from "./hookProviders/pi.js";
import { dshHookStatus, installDshHook, removeDshHook } from "./hookProviders/dsh.js";
import { codexHookStatus, installCodexHook, removeCodexHook } from "./hookProviders/codex.js";
import { CLAUDE_NOT_GOVERNED_NOTE, claudeCodeGovernance, type ClaudeCodeGovernance } from "../bridge/claudeCodeSessionRegistry.js";
import { redactBridgeText } from "../bridge/bridgeRedaction.js";
import {
  CLAUDE_OBSERVE_SESSION_HOOKS_MISSING, claudeActionId, claudeObserveWithoutSessionHooks, measureClaudeCode,
  type ClaudeCodeBinding,
} from "./hookProviders/claudeCode.js";
import { cachedFileSha256, clearPiDigestCache } from "./pi/piInstall.js";
import { approvalPolicyPath, approvalPolicySigPath, createFirstApprovalPolicySync } from "../approvals/approvalPolicyEngine.js";
import { signFileWithAuditor } from "../org/orgSigner.js";
import { revokeLeaseForCli } from "../leases/leaseCli.js";
import { verifyManagedLease } from "./managedHookLease.js";
import { readOnlyCapabilityGovernance, readOnlyCapabilityLeaseStatus } from "./hookCapabilityInspection.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { writeFileAtomic } from "../utils/fs.js";
import { unqualifiedReleaseIssue } from "./hookProviders/releaseQualification.js";
import { limitations } from "./hookLimitations.js";
import { isSafeProviderActionId, resolveProviderHookRequestIdentity, type HookActionIdentitySource } from "../bridge/hookActionIdentity.js";
import {
  addManagedIgnoreBlock, assertAllPathsSafe, controlApprovalPolicy, managedLeaseStatus, obtainHookLease,
  parseInstallOptions, fileChange, HOOK_TOKEN_MODE, HookIntegrationError, hasManagedIgnoreBlock, ignoreBlockHash,
  integrationId, leaseScopes, parseMode, relativePortable, removeDirIfEmpty, removeManagedIgnoreBlock, restore, snapshot,
  validateAgentId, withInstallLock,
} from "./hookProviders/installFiles.js";
import {
  type ConfigHookProvider, type HookIntegrationProvider, manifestSchema, type HookManifest, type NativeHookEventName,
  type LifecyclePhase, type JsonObject, type HookMutationResult, type HookIntegrationStatus,
  type InstallHookIntegrationOptions, type RemoveHookIntegrationOptions, type ManagedPaths, type LocatedHandler,
  type ProviderHookSpec, providerHookSpecs, providerObservedEventTypes, providerSource, parseProvider,
  providerControlOutcomes, managedPaths, parseUnambiguousJson, isJsonObject, loadConfig, amcCliScriptPath, expectedHandler,
  handlerHash, eventGroups, locateOwnedHandlers, addOwnedHandler, removeOwnedHandlers, handlerBindings, manifestBindings,
  bindingsEqual, serializeConfig, loadSignedManifest, validateManifestPaths,
} from "./hookConfig.js";
export { HOOK_CONTROL_INTEGRATION_ID, HOOK_INTEGRATION_ID, HookIntegrationError, type HookFileChange, type HookMode } from "./hookProviders/installFiles.js";

export { CLAUDE_CODE_HOOK_SOURCE } from "./hookProviders/claudeCode.js";
export type { HookProvider } from "../bridge/hookProviders.js";
export {
  GEMINI_CLI_HOOK_SOURCE, MAX_PROVIDER_HOOK_INPUT_BYTES, amcCliScriptPath, authorizeForwardInvocation,
  expectedClaudeControlHandler, parseProvider as parseConfigHookProvider,
  type ConfigHookProvider, type HookIntegrationProvider, type HookIntegrationStatus, type HookMutationResult,
  type InstallHookIntegrationOptions, type RemoveHookIntegrationOptions,
} from "./hookConfig.js";

function unchangedInstallResult(input: {
  workspace: string;
  provider: ConfigHookProvider;
  paths: ManagedPaths;
  manifest: HookManifest;
  dryRun: boolean;
  hooks?: Record<string, unknown>;
}): HookMutationResult {
  return {
    operation: "install",
    provider: input.provider,
    mode: input.manifest.mode,
    source: providerSource(input.provider),
    dryRun: input.dryRun,
    applied: false,
    changed: false,
    files: [
      { path: input.paths.config, action: "unchanged", sensitive: false },
      { path: input.paths.ignore, action: "unchanged", sensitive: false },
      { path: input.paths.token, action: "unchanged", sensitive: true },
      { path: input.paths.manifest, action: "unchanged", sensitive: false },
      { path: input.paths.signature, action: "unchanged", sensitive: false },
      ...(input.manifest.mode === "control" ? [
        { path: approvalPolicyPath(input.workspace), action: "unchanged" as const, sensitive: false },
        { path: approvalPolicySigPath(input.workspace), action: "unchanged" as const, sensitive: false },
      ] : [])
    ],
    lease: {
      scope: "hook:observe",
      scopes: leaseScopes(input.manifest.mode),
      route: "/hooks",
      leaseId: input.manifest.leaseId,
      expiresTs: input.manifest.leaseExpiresTs
    },
    limitations: limitations(input.provider, input.manifest.mode),
    ...(input.hooks ? { hooks: input.hooks } : {}),
  };
}

/**
 * What a Claude Code control installation binds: AMC's forwarder entry (the handler's script) and the Claude Code
 * binary sessions must run, measured now. Without a binary the installation binds none, and no session can register.
 */
function claudeCodeBinding(options: InstallHookIntegrationOptions, forwarderPath: string): ClaudeCodeBinding {
  clearPiDigestCache();
  const sha256 = cachedFileSha256(forwarderPath);
  if (!sha256) throw new HookIntegrationError("HOOK_PATH_UNSAFE", `AMC's hook forwarder is missing or not a regular file: ${forwarderPath}; build or reinstall AMC`);
  const install = options.claudeCodeInstall ?? (options.claudeCodeBinary ? measureClaudeCode(options.claudeCodeBinary) : null);
  if (options.claudeCodeBinary && !install) throw new HookIntegrationError("HOOK_PATH_UNSAFE", `not a Claude Code binary: ${options.claudeCodeBinary}`);
  return { forwarder: { path: forwarderPath, sha256 }, install };
}

/** Claude Code control: drift of the bound forwarder and Claude Code (an issue each), and the sessions' governance. */
function claudeControlStatus(workspace: string, manifest: HookManifest, issues: string[], readonly = false): { drifted: boolean; governance: ClaudeCodeGovernance } {
  const binding = manifest.v !== 1 ? manifest.claudeCode : undefined;
  const drift = [
    !binding ? "the control installation binds no AMC hook forwarder; reinstall" : null,
    binding && cachedFileSha256(binding.forwarder.path) !== binding.forwarder.sha256 ? "AMC's hook forwarder changed after installation; reinstall to bind it" : null,
    binding?.install && cachedFileSha256(binding.install.binaryPath) !== binding.install.sha256
      ? "Claude Code on disk changed after installation (upgrade, edit or removal); reinstall to bind it" : null,
  ].filter((issue): issue is string => issue !== null);
  if (binding && !binding.install) issues.push("the control installation binds no Claude Code (none was given or on PATH at install); sessions cannot register and are not governed");
  const release = binding?.install ? unqualifiedReleaseIssue("claude-code", binding.install.version) : null; if (release) issues.push(release);
  issues.push(...drift);
  let governance: ClaudeCodeGovernance;
  try {
    governance = readonly ? readOnlyCapabilityGovernance(workspace, manifest.agentId) : claudeCodeGovernance(workspace, manifest.agentId);
  } catch {
    governance = { claim: "not_evaluated", registeredSessions: 0, qualifiedSessions: 0, invalidRegistrations: 0, latestRegistrationAt: null, note: CLAUDE_NOT_GOVERNED_NOTE };
  }
  if (governance.invalidRegistrations > 0) issues.push(`${governance.invalidRegistrations} Claude Code session registration(s) failed verification`);
  return { drifted: drift.length > 0, governance };
}

export function installHookIntegration(options: InstallHookIntegrationOptions): HookMutationResult {
  if (options.provider === "pi") return installPiHook(options, join(dirname(amcCliScriptPath(parseMode(options.mode))), "adapters", "pi", "amcPiExtension.js"));
  if (options.provider === "dsh" || options.provider === "codex") return (options.provider === "dsh" ? installDshHook : installCodexHook)(options, amcCliScriptPath(parseMode(options.mode)));
  const provider = parseProvider(options.provider);
  const { mode, workspace, agentId, bridgeBase, ttl, rpm } = parseInstallOptions(options);
  const paths = managedPaths(workspace, provider);
  const program = options.review?.binding.programDir ?? workspace;
  if (options.review) {
    checkBinding(workspace, options.review.binding);
    if (provider !== "claude-code" || (mode === "control" && program !== workspace)) throw new Error("Unsupported hook mode.");
    paths.config = join(program, ".claude", "settings.local.json");
  }
  assertAllPathsSafe(program, [paths.config]);
  assertAllPathsSafe(workspace, Object.values(paths).filter(path => path !== paths.config));

  const execute = (): HookMutationResult => {
    const config = loadConfig(paths.config);
    const ignoreBefore = snapshot(paths.ignore);
    const ignoreRaw = ignoreBefore.existed ? (ignoreBefore.bytes ?? Buffer.alloc(0)).toString("utf8") : null;
    const desiredIgnoreText = addManagedIgnoreBlock(ignoreRaw);
    const desiredIgnoreBytes = Buffer.from(desiredIgnoreText, "utf8");
    const existingManifest = loadSignedManifest(workspace, paths);
    if (existingManifest?.v === 3 && (!options.review || existingManifest.binding.programDir !== program))
      throw new Error("Use Connections to change this installation.");
    if (existingManifest) validateManifestPaths(workspace, provider, paths, existingManifest);
    const owned = locateOwnedHandlers(config.value, provider);
    if (!existingManifest && owned.length > 0) {
      throw new HookIntegrationError("HOOK_OWNERSHIP_CONFLICT", "provider config contains an AMC-marked hook without a signed installation manifest");
    }
    if (existingManifest && !bindingsEqual(handlerBindings(owned), manifestBindings(existingManifest))) {
      throw new HookIntegrationError("HOOK_OWNERSHIP_CONFLICT", "managed hook handler set differs from the signed installation manifest");
    }

    const { path: approvalPath, sigPath: approvalSigPath, before: approvalBefore, sigBefore: approvalSigBefore } =
      controlApprovalPolicy(workspace, mode);

    // Claude Code: one handler per event, each naming its event, so a payload of another event is refused.
    const handlerFor = (eventName: NativeHookEventName) => expectedHandler({ workspace, provider, mode, agentId, bridgeBase, tokenPath: paths.token,
      ...(provider === "claude-code" ? { eventName, separate: program !== workspace } : {}) });
    const claudeCode = provider === "claude-code" && mode === "control" ? claudeCodeBinding(options, String((handlerFor("PreToolUse").args as string[])[0])) : undefined;
    const desiredHandlers = providerHookSpecs(provider, mode).map((spec) => {
      const handler = handlerFor(spec.eventName);
      return { ...spec, handler, handlerSha256: handlerHash(handler) };
    });
    const hooks = provider === "claude-code" ? Object.fromEntries(desiredHandlers.map((row) => [row.eventName, [{ matcher: "*", hooks: [row.handler] }]])) : undefined;
    const desiredBindings = desiredHandlers.map((row) => ({
      eventName: row.eventName,
      handlerSha256: row.handlerSha256,
    }));
    const existingLease = verifyManagedLease({ workspace, tokenPath: paths.token, expectedAgentId: agentId, mode });
    const currentConfigSha = config.raw === null ? null : sha256Hex(Buffer.from(config.raw, "utf8"));
    if (
      existingManifest &&
      !options.review && existingManifest.v === 2 &&
      existingManifest.mode === mode &&
      existingManifest.agentId === agentId &&
      existingManifest.bridgeBase === bridgeBase &&
      bindingsEqual(handlerBindings(owned), desiredBindings) &&
      bindingsEqual(manifestBindings(existingManifest), desiredBindings) &&
      existingManifest.configSha256 === currentConfigSha &&
      canonicalize(existingManifest.claudeCode ?? null) === canonicalize(claudeCode ?? null) &&
      hasManagedIgnoreBlock(ignoreRaw) &&
      existingLease.valid &&
      existingLease.payload?.leaseId === existingManifest.leaseId
    ) {
      return unchangedInstallResult({
        workspace,
        provider,
        paths,
        manifest: existingManifest,
        dryRun: options.dryRun === true,
        hooks,
      });
    }

    removeOwnedHandlers(config.value, owned);
    for (const row of desiredHandlers) {
      addOwnedHandler(config.value, provider, row.eventName, row.handler);
    }
    const configText = serializeConfig(config.value);
    const configBytes = Buffer.from(configText, "utf8");
    options.previewFiles?.(configBytes, desiredIgnoreBytes);

    if (options.dryRun) {
      const files = [
        fileChange(paths.config, false, snapshot(paths.config), configBytes, true),
        fileChange(paths.ignore, false, ignoreBefore, desiredIgnoreBytes, true),
        fileChange(paths.token, true, snapshot(paths.token), Buffer.from("planned dedicated lease\n"), true),
        fileChange(paths.manifest, false, snapshot(paths.manifest), Buffer.from("planned signed manifest\n"), true),
        fileChange(paths.signature, false, snapshot(paths.signature), Buffer.from("planned signature\n"), true),
      ];
      if (mode === "control") {
        files.push(
          fileChange(
            approvalPath,
            false,
            approvalBefore,
            approvalBefore.bytes ?? Buffer.from("planned signed approval policy\n"),
            true,
          ),
          fileChange(
            approvalSigPath,
            false,
            approvalSigBefore,
            approvalSigBefore.bytes ?? Buffer.from("planned approval policy signature\n"),
            true,
          ),
        );
      }
      return {
        operation: "install",
        provider,
        mode,
        source: providerSource(provider),
        dryRun: true,
        applied: false,
        changed: true,
        files,
        lease: { scope: "hook:observe", scopes: leaseScopes(mode), route: "/hooks", leaseId: null, expiresTs: null },
        limitations: limitations(provider, mode),
        ...(hooks ? { hooks } : {}),
      };
    }

    options.review?.beforeWrite(configBytes, desiredIgnoreBytes);
    const { token, payload: leasePayload, issued: issuedNewLease } = obtainHookLease({
      workspace, agentId, mode, ttl, rpm, tokenPath: paths.token, existing: options.review?.rotate ? { ...existingLease, valid: false } : existingLease,
    });

    const now = Date.now();
    const manifest = manifestSchema.parse({
      ...(options.review ? { v: 3, binding: options.review.binding } : { v: 2 }),
      installationId: integrationId(mode),
      mode,
      provider,
      source: providerSource(provider),
      configPath: relativePortable(program, paths.config),
      ignorePath: relativePortable(workspace, paths.ignore),
      tokenPath: relativePortable(workspace, paths.token),
      agentId,
      bridgeBase,
      leaseId: leasePayload.leaseId,
      leaseIssuedTs: leasePayload.issuedTs,
      leaseExpiresTs: leasePayload.expiresTs,
      configExistedBefore: existingManifest?.configExistedBefore ?? config.existed,
      configDirCreated: existingManifest ? existingManifest.configDirCreated ?? false : !existsSync(dirname(paths.config)),
      ignoreExistedBefore: existingManifest?.ignoreExistedBefore ?? ignoreBefore.existed,
      ignoreBlockSha256: ignoreBlockHash(),
      configSha256: sha256Hex(configBytes),
      handlers: desiredHandlers.map((row) => ({
        eventName: row.eventName,
        phase: row.phase,
        handlerSha256: row.handlerSha256,
      })),
      installedTs: existingManifest?.installedTs ?? now,
      updatedTs: now,
      ...(claudeCode ? { claudeCode } : {}),
      observation: {
        eventTypes: providerObservedEventTypes(provider),
        controlDecision: mode === "control",
        rawProviderInputForwarded: false,
        correlation: provider === "claude-code" ? "provider-call-id" : "derived-request-id-with-terminal-resolution"
      },
      control: mode === "control" ? {
        endpoint: CONTROL_HOOK_ROUTE,
        localOnly: true,
        rawInputTransport: "loopback-memory-only",
        leaseScope: "hook:control",
        providerOutcomes: providerControlOutcomes(provider)
      } : null
    });
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const before = {
      config: snapshot(paths.config),
      token: snapshot(paths.token),
      manifest: snapshot(paths.manifest),
      signature: snapshot(paths.signature),
    };
    let savedPolicy = false;
    const publication = hookPublication(options.review);
    try {
      if (mode === "control" && !approvalBefore.existed) {
        createFirstApprovalPolicySync(workspace);
        savedPolicy = true;
      }
      publication.write(paths.ignore, () => writeFileAtomic(paths.ignore, desiredIgnoreBytes, ignoreBefore.existed ? ignoreBefore.mode : 0o644));
      publication.write(paths.token, () => writeFileAtomic(paths.token, `${token}\n`, HOOK_TOKEN_MODE));
      publication.write(paths.config, () => writeFileAtomic(paths.config, configBytes, config.existed ? config.mode : provider === "claude-code" ? 0o600 : 0o644));
      publication.write(paths.manifest, () => writeFileAtomic(paths.manifest, manifestBytes, 0o644));
      publication.write(paths.signature, () => { signFileWithAuditor(workspace, paths.manifest, manifestBytes); });
      if (issuedNewLease && existingManifest && existingManifest.leaseId !== leasePayload.leaseId) {
        revokeLeaseForCli({
          workspace,
          leaseId: existingManifest.leaseId,
          reason: "AMC provider hook integration lease rotated"
        });
      }
    } catch (error) {
      publication.undo(paths.config, before.config);
      publication.undo(paths.ignore, ignoreBefore);
      publication.undo(paths.token, before.token);
      publication.undo(paths.manifest, before.manifest);
      publication.undo(paths.signature, before.signature);
      // Signed workspace rules have a permanent log entry. They survive a failed hook installation.
      if (issuedNewLease) {
        try { revokeLeaseForCli({ workspace, leaseId: leasePayload.leaseId, reason: "AMC hook installation rolled back" }); } catch { /* preserve original error */ }
      }
      if (savedPolicy) throw new Error("Approval rules were saved. Retry the hook installation. " +
        (error instanceof Error ? error.message : "The installation failed."), { cause: error });
      throw error;
    }
    const files = [
      fileChange(paths.config, false, before.config, configBytes, false),
      fileChange(paths.ignore, false, ignoreBefore, desiredIgnoreBytes, false),
      fileChange(paths.token, true, before.token, Buffer.from(`${token}\n`), false),
      fileChange(paths.manifest, false, before.manifest, manifestBytes, false),
      { path: paths.signature, action: before.signature.existed ? "update" as const : "create" as const, sensitive: false },
    ];
    if (mode === "control") {
      files.push(
        fileChange(approvalPath, false, approvalBefore, snapshot(approvalPath).bytes, false),
        fileChange(approvalSigPath, false, approvalSigBefore, snapshot(approvalSigPath).bytes, false),
      );
    }
    return {
      operation: "install",
      provider,
      mode,
      source: providerSource(provider),
      dryRun: false,
      applied: true,
      changed: true,
      files,
      lease: {
        scope: "hook:observe",
        scopes: leaseScopes(mode),
        route: "/hooks",
        leaseId: leasePayload.leaseId,
        expiresTs: leasePayload.expiresTs
      },
      limitations: limitations(provider, mode),
      ...(hooks ? { hooks } : {}),
    };
  };

  return options.dryRun ? execute() : withInstallLock(workspace, paths.lock, execute);
}

export function getHookIntegrationStatus(input: { workspace: string; provider: HookIntegrationProvider; readonly?: boolean }): HookIntegrationStatus {
  if (input.provider === "pi") return piHookStatus(input.workspace);
  if (input.provider === "dsh" || input.provider === "codex") return input.provider === "dsh" ? dshHookStatus(input.workspace) : codexHookStatus(input.workspace);
  const provider = parseProvider(input.provider);
  const workspace = resolve(input.workspace);
  const paths = managedPaths(workspace, provider);
  const files = {
    config: paths.config,
    ignore: paths.ignore,
    token: paths.token,
    manifest: paths.manifest,
    signature: paths.signature
  };
  assertAllPathsSafe(workspace, Object.values(paths).filter(path => path !== paths.config));
  const issues: string[] = [];
  const anyArtifact = [paths.token, paths.manifest, paths.signature].some((path) => existsSync(path));
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(paths.config);
  } catch (error) {
    return {
      provider,
      agentId: null,
      mode: null,
      state: "invalid",
      source: providerSource(provider),
      configOwned: false,
      manifestValid: false,
      leaseValid: false,
      leaseId: null,
      expiresTs: null,
      issues: [error instanceof Error ? error.message : String(error)],
      files
    };
  }
  let owned: LocatedHandler[] = [];
  try {
    owned = locateOwnedHandlers(config.value, provider);
  } catch (error) {
    issues.push(error instanceof Error ? error.message : String(error));
  }
  if (!anyArtifact && owned.length === 0) {
    return {
      provider,
      agentId: null,
      mode: null,
      state: "not-installed",
      source: providerSource(provider),
      configOwned: false,
      manifestValid: false,
      leaseValid: false,
      leaseId: null,
      expiresTs: null,
      issues: [],
      files
    };
  }

  let manifest: HookManifest | null = null;
  let manifestValid = false;
  try {
    manifest = loadSignedManifest(workspace, paths);
    if (!manifest) throw new HookIntegrationError("HOOK_MANIFEST_INVALID", "hook installation manifest is missing");
    validateManifestPaths(workspace, provider, paths, manifest);
    manifestValid = true;
  } catch (error) {
    issues.push(error instanceof Error ? error.message : String(error));
  }
  let configOwned = manifest ? bindingsEqual(handlerBindings(owned), manifestBindings(manifest)) : false;
  if (manifest && owned.length === 0) issues.push("managed hook handler is missing from provider config");
  // AMC installs every Claude Code hook with the `*` matcher; a narrower one lets some tools skip AMC, so nothing reads enforced.
  const narrowed = provider === "claude-code" && owned.some((row) => (eventGroups(config.value, row.eventName, false)?.[row.groupIndex] as JsonObject).matcher !== "*");
  if (narrowed) issues.push("AMC's Claude Code hooks do not match every tool (a matcher other than *)");
  if (manifest && owned.length > 0 && !configOwned) {
    issues.push("managed hook handler set differs from the signed installation manifest");
    configOwned = false;
  }
  if (manifest?.v === 1) issues.push("legacy single-handler manifest requires reinstall for terminal lifecycle coverage");
  if (manifestValid && provider === "claude-code" && manifest?.v === 2 && claudeObserveWithoutSessionHooks(manifest)) issues.push(CLAUDE_OBSERVE_SESSION_HOOKS_MISSING);
  if (manifest && config.raw !== null && sha256Hex(Buffer.from(config.raw, "utf8")) !== manifest.configSha256) {
    issues.push("provider config changed after installation");
  }
  const ignoreRaw = existsSync(paths.ignore) ? readFileSync(paths.ignore, "utf8") : null;
  const ignoreProtected = hasManagedIgnoreBlock(ignoreRaw);
  if (manifest && !ignoreProtected) issues.push(".amc/hooks/ is not protected by .gitignore");

  const lease = input.readonly ? readOnlyCapabilityLeaseStatus(workspace, paths.token, manifest, issues) : managedLeaseStatus(workspace, paths.token, manifest, issues);
  const claude = provider === "claude-code" && manifest?.mode === "control" ? claudeControlStatus(workspace, manifest, issues, input.readonly) : null;

  let state: HookIntegrationStatus["state"] = "installed";
  if (!manifestValid || !lease.valid && !lease.expired || !ignoreProtected
    || issues.some((issue) => issue.includes("signature") || issue.includes("permissions") || issue.includes("lease ID") || issue.includes("failed verification"))) {
    state = "invalid";
  } else if (lease.expired) {
    state = "expired";
  } else if (!configOwned || manifest?.v === 1 || claude?.drifted || narrowed || (manifest && config.raw !== null && sha256Hex(Buffer.from(config.raw, "utf8")) !== manifest.configSha256)) {
    state = "drifted";
  }
  // Only an intact installation keeps an enforced claim; a drifted, expired or invalid one is not governed.
  const governance = claude && claude.governance.claim === "enforced_at_claude_code_pretooluse" && state !== "installed"
    ? { ...claude.governance, claim: "not_governed" as const } : claude?.governance;
  return {
    provider,
    agentId: manifest?.agentId ?? null,
    mode: manifest?.mode ?? null,
    state,
    source: providerSource(provider),
    configOwned,
    manifestValid,
    leaseValid: lease.valid,
    leaseId: lease.payload?.leaseId ?? manifest?.leaseId ?? null,
    expiresTs: lease.payload?.expiresTs ?? manifest?.leaseExpiresTs ?? null,
    issues,
    files,
    ...(governance ? { governance } : {}),
  };
}

export function removeHookIntegration(options: RemoveHookIntegrationOptions): HookMutationResult {
  if (options.provider === "pi") return removePiHook(options);
  if (options.provider === "dsh" || options.provider === "codex") return options.provider === "dsh" ? removeDshHook(options) : removeCodexHook(options);
  const provider = parseProvider(options.provider);
  const workspace = resolve(options.workspace);
  const paths = managedPaths(workspace, provider);
  assertAllPathsSafe(workspace, Object.values(paths).filter(path => path !== paths.config));
  const execute = (): HookMutationResult => {
    const manifest = loadSignedManifest(workspace, paths);
    if (!manifest) {
      const config = loadConfig(paths.config);
      if (locateOwnedHandlers(config.value, provider).length > 0) {
        throw new HookIntegrationError("HOOK_MANIFEST_INVALID", "refusing to remove an AMC-marked hook without a signed manifest");
      }
      return {
        operation: "remove",
        provider,
        mode: "observe",
        source: providerSource(provider),
        dryRun: options.dryRun === true,
        applied: false,
        changed: false,
        files: [
          { path: paths.config, action: "unchanged", sensitive: false },
          { path: paths.ignore, action: "unchanged", sensitive: false },
          { path: paths.token, action: "unchanged", sensitive: true },
          { path: paths.manifest, action: "unchanged", sensitive: false },
          { path: paths.signature, action: "unchanged", sensitive: false }
        ],
        lease: { scope: "hook:observe", scopes: leaseScopes("observe"), route: "/hooks", leaseId: null, expiresTs: null },
        limitations: limitations(provider, "observe")
      };
    }
    if (manifest.v === 3) throw new Error("Use Connections or --workspace to remove this installation.");
    validateManifestPaths(workspace, provider, paths, manifest);
    const config = loadConfig(paths.config);
    const ignoreBefore = snapshot(paths.ignore);
    const ignoreRaw = ignoreBefore.existed ? (ignoreBefore.bytes ?? Buffer.alloc(0)).toString("utf8") : "";
    const owned = locateOwnedHandlers(config.value, provider);
    if (!bindingsEqual(handlerBindings(owned), manifestBindings(manifest))) {
      throw new HookIntegrationError("HOOK_OWNERSHIP_CONFLICT", "managed hook handler set differs from the signed installation manifest");
    }
    removeOwnedHandlers(config.value, owned);
    const shouldDeleteConfig = !manifest.configExistedBefore && Object.keys(config.value).length === 0;
    const nextConfig = shouldDeleteConfig ? null : Buffer.from(serializeConfig(config.value), "utf8");
    const nextIgnoreText = removeManagedIgnoreBlock(ignoreRaw);
    const nextIgnore = !manifest.ignoreExistedBefore && nextIgnoreText.trim().length === 0
      ? null
      : Buffer.from(nextIgnoreText, "utf8");
    const before = {
      config: snapshot(paths.config),
      token: snapshot(paths.token),
      manifest: snapshot(paths.manifest),
      signature: snapshot(paths.signature)
    };
    const files = [
      fileChange(paths.config, false, before.config, nextConfig, options.dryRun === true),
      fileChange(paths.ignore, false, ignoreBefore, nextIgnore, options.dryRun === true),
      fileChange(paths.token, true, before.token, null, options.dryRun === true),
      fileChange(paths.manifest, false, before.manifest, null, options.dryRun === true),
      fileChange(paths.signature, false, before.signature, null, options.dryRun === true)
    ];
    if (options.dryRun) {
      return {
        operation: "remove",
        provider,
        mode: manifest.mode,
        source: providerSource(provider),
        dryRun: true,
        applied: false,
        changed: files.some((row) => row.action !== "unchanged"),
        files,
        lease: { scope: "hook:observe", scopes: leaseScopes(manifest.mode), route: "/hooks", leaseId: manifest.leaseId, expiresTs: manifest.leaseExpiresTs },
        limitations: limitations(provider, manifest.mode)
      };
    }
    if (nextConfig === null) unlinkSync(paths.config);
    else writeFileAtomic(paths.config, nextConfig, config.mode);
    if (nextIgnore === null) {
      if (existsSync(paths.ignore)) unlinkSync(paths.ignore);
    } else {
      writeFileAtomic(paths.ignore, nextIgnore, ignoreBefore.mode);
    }
    try {
      revokeLeaseForCli({ workspace, leaseId: manifest.leaseId, reason: "AMC provider hook integration removed" });
    } catch (error) {
      restore(paths.config, before.config);
      restore(paths.ignore, ignoreBefore);
      throw error;
    }
    for (const path of [paths.token, paths.manifest, paths.signature]) if (existsSync(path)) unlinkSync(path);
    if (manifest.configDirCreated === true) removeDirIfEmpty(dirname(paths.config));
    return {
      operation: "remove", provider, mode: manifest.mode, source: providerSource(provider), dryRun: false, applied: true, changed: true, files,
      lease: { scope: "hook:observe", scopes: leaseScopes(manifest.mode), route: "/hooks", leaseId: manifest.leaseId, expiresTs: manifest.leaseExpiresTs },
      limitations: limitations(provider, manifest.mode)
    };
  };
  return options.dryRun ? execute() : withInstallLock(workspace, paths.lock, execute);
}

const baseProviderInputSchema = z.object({
  session_id: z.string().min(1).max(4096).optional(),
  hook_event_name: z.string().min(1).max(128),
  tool_name: z.string().min(1).max(4096),
  tool_input: z.unknown().optional(),
  tool_response: z.unknown().optional(),
  error: z.unknown().optional(),
  timestamp: z.string().datetime({ offset: true }).optional(),
  tool_use_id: z.string().min(1).max(4096).optional(),
  tool_call_id: z.string().min(1).max(4096).optional(),
}).passthrough();

type ParsedProviderHookInput = z.infer<typeof baseProviderInputSchema>;
type ProviderCorrelationSource = HookActionIdentitySource | "bridge-unmatched-request";

export interface ProviderHookEventInspection {
  eventName: NativeHookEventName;
  eventType: "action.requested" | "action.completed" | "action.failed" | null;
  phase: LifecyclePhase;
  correlationSha256: string;
}

function stablePrivateId(prefix: string, provider: ConfigHookProvider, value: string): string {
  return `${prefix}_${sha256Hex(`${provider}:${value}`).slice(0, 32)}`;
}

function safeToolName(raw: string): string {
  const redacted = redactBridgeText(raw).trim().slice(0, 512);
  return redacted || "unknown-tool";
}

function parseProviderHookInput(rawInput: string): ParsedProviderHookInput {
  const parsed = parseUnambiguousJson(rawInput, "input");
  const result = baseProviderInputSchema.safeParse(parsed);
  if (!result.success) {
    throw new HookIntegrationError("HOOK_INPUT_INVALID", "provider hook input does not contain the required tool event fields");
  }
  return result.data;
}

function hasProviderError(value: unknown): boolean {
  if (!isJsonObject(value) || !("error" in value)) return false;
  const error = value.error;
  return error !== undefined && error !== null && error !== false && error !== "";
}

function hookEventSpec(provider: ConfigHookProvider, parsed: ParsedProviderHookInput): ProviderHookSpec {
  const spec = providerHookSpecs(provider).find((row) => row.eventName === parsed.hook_event_name);
  if (!spec) {
    throw new HookIntegrationError(
      "HOOK_INPUT_UNSUPPORTED",
      `${provider} hook forwarder does not support ${parsed.hook_event_name}`,
    );
  }
  if (provider === "gemini-cli" && spec.eventName === "AfterTool" && hasProviderError(parsed.tool_response)) {
    return { ...spec, eventType: "action.failed" };
  }
  return spec;
}

function hookCorrelationSha256(provider: ConfigHookProvider, parsed: ParsedProviderHookInput, rawInputSha256: string): {
  actionId: string;
  correlationSha256: string;
  source: HookActionIdentitySource;
} {
  return resolveProviderHookRequestIdentity({
    provider,
    // AMC derives a Claude Code action id from the session and tool_use_id, as control does (claudeActionId).
    providerActionId: provider === "claude-code" && parsed.session_id && isSafeProviderActionId(parsed.tool_use_id)
      ? claudeActionId(parsed.session_id, parsed.tool_use_id) : parsed.tool_use_id ?? parsed.tool_call_id,
    sessionId: parsed.session_id,
    timestamp: parsed.timestamp,
    toolName: parsed.tool_name,
    toolInput: parsed.tool_input,
    rawInputSha256,
  });
}

export function inspectProviderHookEvent(input: {
  provider: HookProvider;
  rawInput: string;
}): ProviderHookEventInspection {
  const provider = parseProvider(input.provider);
  const parsed = parseProviderHookInput(input.rawInput);
  const spec = hookEventSpec(provider, parsed);
  const rawInputSha256 = sha256Hex(Buffer.from(input.rawInput, "utf8"));
  return {
    eventName: spec.eventName,
    eventType: spec.eventType,
    phase: spec.phase,
    correlationSha256: hookCorrelationSha256(provider, parsed, rawInputSha256).correlationSha256,
  };
}

export function mapProviderHookEvent(input: {
  provider: HookProvider;
  agentId: string;
  rawInput: string;
  observedAt?: number;
  resolvedActionId?: string;
}): ObservedAepActionEvent {
  const provider = parseProvider(input.provider);
  const agentId = validateAgentId(input.agentId);
  const parsed = parseProviderHookInput(input.rawInput);
  const spec = hookEventSpec(provider, parsed);
  if (spec.eventType === null) {
    throw new HookIntegrationError("HOOK_INPUT_UNSUPPORTED", `${spec.eventName} is recorded by AMC's control route, not as an observed action`);
  }
  const observedAt = input.observedAt ?? Date.now();
  if (!Number.isFinite(observedAt)) {
    throw new HookIntegrationError("HOOK_INPUT_INVALID", "observed timestamp must be finite");
  }
  const rawHash = sha256Hex(Buffer.from(input.rawInput, "utf8"));
  const eventId = `evt_${sha256Hex(`${provider}:${observedAt}:${rawHash}`).slice(0, 32)}`;
  const requestIdentity = hookCorrelationSha256(provider, parsed, rawHash);
  let actionId = requestIdentity.actionId;
  let correlationSource: ProviderCorrelationSource = requestIdentity.source;
  if (spec.phase !== "requested") {
    if (provider === "claude-code" && requestIdentity.source === "provider-call-id") {
      actionId = requestIdentity.actionId;
      correlationSource = "provider-call-id";
    } else if (provider === "gemini-cli" && isSafeProviderActionId(input.resolvedActionId)) {
      actionId = input.resolvedActionId;
      correlationSource = "bridge-unmatched-request";
    } else {
      throw new HookIntegrationError(
        "HOOK_CORRELATION_REQUIRED",
        `${provider} terminal hook requires a verified request correlation before it can be observed`,
      );
    }
  }
  const toolName = safeToolName(parsed.tool_name);
  const isMcp = provider === "claude-code" ? toolName.startsWith("mcp__") : toolName.startsWith("mcp_");
  const action = {
    type: "tool_call" as const,
    id: actionId,
    ...(spec.eventType === "action.completed" ? { status: "success" as const } : {}),
    ...(spec.eventType === "action.failed" ? {
      status: "failure" as const,
      error: { code: "PROVIDER_TOOL_FAILURE" },
    } : {}),
  };
  const event = {
    aep_version: "0.1",
    id: eventId,
    type: spec.eventType,
    time: new Date(observedAt).toISOString(),
    hook: spec.eventName,
    agent: {
      slug: agentId,
      surface: provider
    },
    ...(parsed.session_id ? {
      session: { id: stablePrivateId("session", provider, parsed.session_id) }
    } : {}),
    action,
    tool: {
      type: isMcp ? "mcp" : "native",
      name: toolName,
      original_name: toolName
    },
    ...(isMcp ? {
      server: { name: "provider-declared-mcp" }
    } : {}),
    extensions: {
      "x-amc-correlation": {
        v: 1,
        provider,
        sha256: requestIdentity.correlationSha256,
        source: correlationSource,
        rawStored: false,
      },
    },
  } as const;
  const validated = observedAepActionEventSchema.safeParse(event);
  if (!validated.success) {
    throw new HookIntegrationError("HOOK_INPUT_INVALID", "mapped provider hook input is not a valid observed action event");
  }
  return validated.data;
}
