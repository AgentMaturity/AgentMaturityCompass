import { hookPublication, boundConfig, checkBinding, verifyInstalledFile, watchBinding, type WatchReview } from "./hookProviders/watchBinding.js";
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { z } from "zod";
import { observedAepActionEventSchema, type ObservedAepActionEvent } from "../bridge/hookIngress.js";
import { CONTROL_HOOK_ROUTE } from "../bridge/hookControl.js";
import type { HookControlDecision, HookProvider } from "../bridge/hookProviders.js";
import { installPiHook, piHookStatus, PI_HOOK_SOURCE, removePiHook } from "./hookProviders/pi.js";
import { DSH_HOOK_SOURCE, dshHookStatus, installDshHook, removeDshHook } from "./hookProviders/dsh.js";
import { CODEX_HOOK_SOURCE, codexHookStatus, installCodexHook, removeCodexHook } from "./hookProviders/codex.js";
import type { PiGovernance } from "../bridge/piSessionRegistry.js";
import { CLAUDE_NOT_GOVERNED_NOTE, claudeCodeGovernance, type ClaudeCodeGovernance } from "../bridge/claudeCodeSessionRegistry.js";
import { redactBridgeText } from "../bridge/bridgeRedaction.js";
import { CLAUDE_HOOK_TIMEOUT_SECONDS } from "./hookDeadline.js";
import {
  CLAUDE_CODE_HOOK_SOURCE, CLAUDE_CONTROL_STATUS_MESSAGE, CLAUDE_OBSERVE_SESSION_HOOKS, CLAUDE_OBSERVE_SESSION_HOOKS_MISSING, CLAUDE_STATUS_MESSAGE, claudeActionId,
  claudeCodeBindingSchema, claudeObserveWithoutSessionHooks, measureClaudeCode, type ClaudeCodeBinding, type ClaudeCodeInstall,
} from "./hookProviders/claudeCode.js";
import { cachedFileSha256, clearPiDigestCache } from "./pi/piInstall.js";
import { approvalPolicyPath, approvalPolicySigPath, createFirstApprovalPolicySync } from "../approvals/approvalPolicyEngine.js";
import { signFileWithAuditor, verifySignedFileWithAuditor } from "../org/orgSigner.js";
import { revokeLeaseForCli } from "../leases/leaseCli.js";
import { verifyManagedLease } from "./managedHookLease.js";
import { readOnlyCapabilityGovernance, readOnlyCapabilityLeaseStatus } from "./hookCapabilityInspection.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { writeFileAtomic } from "../utils/fs.js";
import { stableNodePath } from "./hookProviders/nodePath.js";
import { unqualifiedReleaseIssue } from "./hookProviders/releaseQualification.js";
import { limitations } from "./hookLimitations.js";
import { isSafeProviderActionId, resolveProviderHookRequestIdentity, type HookActionIdentitySource } from "../bridge/hookActionIdentity.js";
import {
  addManagedIgnoreBlock, assertAllPathsSafe, assertControlBridgeLocal, assertManagedPathSafe, controlApprovalPolicy, managedLeaseStatus,
  leaseManifestFields, obtainHookLease, parseInstallOptions, fileChange, HOOK_CONTROL_INTEGRATION_ID, HOOK_INTEGRATION_ID, HOOK_TOKEN_MODE, HookIntegrationError,
  hasManagedIgnoreBlock, hookModeSchema, ignoreBlockHash, integrationId, leaseScopes, normalizeBridgeBase, parseMode, relativePortable,
  removeDirIfEmpty, removeManagedIgnoreBlock, restore, snapshot, validateAgentId, withInstallLock, type HookFileChange, type HookMode,
} from "./hookProviders/installFiles.js";
export { HOOK_CONTROL_INTEGRATION_ID, HOOK_INTEGRATION_ID, HookIntegrationError, type HookFileChange, type HookMode } from "./hookProviders/installFiles.js";

export { CLAUDE_CODE_HOOK_SOURCE } from "./hookProviders/claudeCode.js";
export const GEMINI_CLI_HOOK_SOURCE = {
  provider: "gemini-cli",
  contract: "Gemini CLI project tool lifecycle command hooks",
  url: "https://github.com/google-gemini/gemini-cli/blob/f354eebaf43b25bacb176007e449bb9a638fd101/docs/hooks/reference.md",
  reference: "f354eebaf43b25bacb176007e449bb9a638fd101"
} as const;

const LEGACY_HOOK_SOURCES = {
  "claude-code": {
    provider: "claude-code",
    contract: "Claude Code project-local PreToolUse command hook",
    url: CLAUDE_CODE_HOOK_SOURCE.url,
    reference: CLAUDE_CODE_HOOK_SOURCE.reference,
  },
  "gemini-cli": {
    provider: "gemini-cli",
    contract: "Gemini CLI project BeforeTool command hook",
    url: GEMINI_CLI_HOOK_SOURCE.url,
    reference: GEMINI_CLI_HOOK_SOURCE.reference,
  },
} as const;

export const MAX_PROVIDER_HOOK_INPUT_BYTES = 262_144;

const MAX_PROVIDER_CONFIG_BYTES = 4 * 1024 * 1024;
/** The providers configured through a JSON hooks file; Pi installs through src/adapters/hookProviders/pi.ts. */
type ConfigHookProvider = Exclude<HookProvider, "pi" | "acs" | "dsh">;
export type { HookProvider };
export type HookIntegrationProvider = HookProvider | "codex"; // what `amc connect hooks` installs: Codex observes only (P2-17)
const hookProviderSchema = z.enum(["claude-code", "gemini-cli"]);
const nativeHookEventNameSchema = z.enum(["AfterTool", "BeforeTool", "PostToolUse", "PostToolUseFailure", "PreToolUse", ...CLAUDE_OBSERVE_SESSION_HOOKS]);
const lifecyclePhaseSchema = z.enum(["requested", "completed", "failed", "completed-or-failed", "session-start", "turn-end", "prompt-submit", "session-event"]);
const sourceSchema = z.object({
  provider: hookProviderSchema,
  contract: z.string().min(1),
  url: z.string().url(),
  reference: z.string().min(1)
}).strict();

const manifestCommonSchema = z.object({
  installationId: z.enum([HOOK_INTEGRATION_ID, HOOK_CONTROL_INTEGRATION_ID]),
  mode: hookModeSchema.default("observe"),
  provider: hookProviderSchema,
  source: sourceSchema,
  configPath: z.string().min(1),
  ignorePath: z.string().min(1),
  tokenPath: z.string().min(1),
  ...leaseManifestFields,
  configExistedBefore: z.boolean(),
  /** True when the install created the provider's config folder (.claude, .gemini); `remove` then deletes it if it is empty. Absent on older installs: the folder is kept. */
  configDirCreated: z.boolean().optional(),
  ignoreExistedBefore: z.boolean(),
  ignoreBlockSha256: z.string().regex(/^[a-f0-9]{64}$/),
  configSha256: z.string().regex(/^[a-f0-9]{64}$/),
  installedTs: z.number().int(),
  updatedTs: z.number().int(),
  control: z.object({
    endpoint: z.literal(CONTROL_HOOK_ROUTE),
    localOnly: z.literal(true),
    rawInputTransport: z.literal("loopback-memory-only"),
    leaseScope: z.literal("hook:control"),
    providerOutcomes: z.array(z.enum(["allow", "deny", "ask"])).min(2)
  }).strict().nullable().default(null)
}).strict();

const manifestV1Schema = manifestCommonSchema.extend({
  v: z.literal(1),
  handlerSha256: z.string().regex(/^[a-f0-9]{64}$/),
  observation: z.object({
    eventType: z.literal("action.requested"),
    controlDecision: z.boolean(),
    rawProviderInputForwarded: z.literal(false),
    correlation: z.enum(["provider-call-id", "derived-event-id"])
  }).strict(),
}).strict();

const manifestV2Schema = manifestCommonSchema.extend({
  v: z.literal(2),
  /** Claude Code control: AMC's forwarder entry and the Claude Code install sessions must run (claudeCode.ts). */
  claudeCode: claudeCodeBindingSchema.optional(),
  handlers: z.array(z.object({
    eventName: nativeHookEventNameSchema,
    phase: lifecyclePhaseSchema,
    handlerSha256: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict()).min(2),
  observation: z.object({
    eventTypes: z.array(z.enum(["action.requested", "action.completed", "action.failed"])).min(2),
    controlDecision: z.boolean(),
    rawProviderInputForwarded: z.literal(false),
    correlation: z.enum(["provider-call-id", "derived-request-id-with-terminal-resolution"])
  }).strict(),
}).strict();

const manifestSchema = z.discriminatedUnion("v", [manifestV1Schema, manifestV2Schema,
  manifestV2Schema.extend({ v: z.literal(3), binding: watchBinding })]);

type HookManifest = z.infer<typeof manifestSchema>;
type NativeHookEventName = z.infer<typeof nativeHookEventNameSchema>;
type LifecyclePhase = z.infer<typeof lifecyclePhaseSchema>;
type JsonObject = Record<string, unknown>;

export interface HookMutationResult {
  operation: "install" | "remove";
  provider: HookIntegrationProvider;
  mode: HookMode;
  source: typeof CLAUDE_CODE_HOOK_SOURCE | typeof GEMINI_CLI_HOOK_SOURCE | typeof PI_HOOK_SOURCE | typeof DSH_HOOK_SOURCE | typeof CODEX_HOOK_SOURCE;
  dryRun: boolean;
  applied: boolean;
  changed: boolean;
  files: HookFileChange[];
  lease: {
    scope: "hook:observe";
    scopes: Array<"hook:observe" | "hook:control">;
    route: "/hooks";
    leaseId: string | null;
    expiresTs: number | null;
  };
  limitations: string[];
  /** Claude Code: the exact `hooks` block AMC writes (or would write), to copy into managed settings unchanged. */
  hooks?: Record<string, unknown>;
}

export interface HookIntegrationStatus {
  provider: HookIntegrationProvider;
  agentId: string | null;
  mode: HookMode | null;
  state: "not-installed" | "installed" | "drifted" | "expired" | "invalid";
  source: typeof CLAUDE_CODE_HOOK_SOURCE | typeof GEMINI_CLI_HOOK_SOURCE | typeof PI_HOOK_SOURCE | typeof DSH_HOOK_SOURCE | typeof CODEX_HOOK_SOURCE;
  configOwned: boolean;
  manifestValid: boolean;
  leaseValid: boolean;
  leaseId: string | null;
  expiresTs: number | null;
  issues: string[];
  files: { config: string; ignore: string; token: string; manifest: string; signature: string };
  /** Pi and Claude Code control: what AMC may claim for the agent's sessions, from verified session registrations. */
  governance?: PiGovernance | ClaudeCodeGovernance;
  /** Codex: reports the hook could not hand to AMC, from its own unsigned local note; a lower bound (a hook that never ran writes nothing). */
  lostObservations?: { count: number; lastTs: number; lastReason: string };
}

export interface InstallHookIntegrationOptions {
  workspace: string;
  provider: HookIntegrationProvider;
  agentId: string;
  mode?: HookMode;
  bridgeBase?: string;
  ttl?: string;
  rpm?: number;
  dryRun?: boolean;
  /** Pi or DSH control mode: the installed Pi (@earendil-works/pi-coding-agent) or DSH (@deepseek-ai/dsh) package sessions must run (found on PATH). */
  piPackageDir?: string; dshPackageDir?: string;
  /** Claude Code control mode: the `claude` binary sessions must run (the CLI finds it on PATH), or its measurement. */
  claudeCodeBinary?: string;
  claudeCodeInstall?: ClaudeCodeInstall;
  review?: WatchReview;
  previewFiles?: (config: Buffer, ignore: Buffer) => void;
}

export interface RemoveHookIntegrationOptions {
  workspace: string;
  provider: HookIntegrationProvider;
  dryRun?: boolean;
}

interface ManagedPaths {
  config: string;
  ignore: string;
  token: string;
  manifest: string;
  signature: string;
  lock: string;
}

interface LocatedHandler {
  eventName: NativeHookEventName;
  groupIndex: number;
  handlerIndex: number;
  handler: JsonObject;
}

interface ProviderHookSpec {
  eventName: NativeHookEventName;
  phase: LifecyclePhase;
  /** The observed AEP event a tool hook maps to; Claude Code's session hooks map to none (the control route records them). */
  eventType: "action.requested" | "action.completed" | "action.failed" | null;
}

/** The hooks an installation in `mode` writes. Claude Code control adds SessionStart, Stop and UserPromptSubmit; observe adds every session hook. */
function providerHookSpecs(provider: ConfigHookProvider, mode: HookMode = "control"): ProviderHookSpec[] {
  return provider === "claude-code"
    ? ([
        { eventName: "PostToolUse", phase: "completed", eventType: "action.completed" },
        { eventName: "PostToolUseFailure", phase: "failed", eventType: "action.failed" },
        { eventName: "PreToolUse", phase: "requested", eventType: "action.requested" },
        ...(mode === "control" ? [
          { eventName: "SessionStart", phase: "session-start", eventType: null },
          { eventName: "Stop", phase: "turn-end", eventType: null },
          { eventName: "UserPromptSubmit", phase: "prompt-submit", eventType: null },
        ] as const : CLAUDE_OBSERVE_SESSION_HOOKS.map((eventName) => ({ eventName, phase: "session-event" as const, eventType: null }))),
      ] satisfies ProviderHookSpec[]).sort((left, right) => left.eventName.localeCompare(right.eventName)) // bindings compare in event-name order
    : [
        { eventName: "AfterTool", phase: "completed-or-failed", eventType: "action.completed" },
        { eventName: "BeforeTool", phase: "requested", eventType: "action.requested" },
      ];
}

function providerObservedEventTypes(provider: ConfigHookProvider): Array<"action.requested" | "action.completed" | "action.failed"> {
  return provider === "claude-code"
    ? ["action.requested", "action.completed", "action.failed"]
    : ["action.requested", "action.completed", "action.failed"];
}

function providerSource(provider: ConfigHookProvider): typeof CLAUDE_CODE_HOOK_SOURCE | typeof GEMINI_CLI_HOOK_SOURCE {
  return provider === "claude-code" ? CLAUDE_CODE_HOOK_SOURCE : GEMINI_CLI_HOOK_SOURCE;
}

export type { ConfigHookProvider };
export { parseProvider as parseConfigHookProvider };
function parseProvider(provider: unknown): ConfigHookProvider {
  const parsed = hookProviderSchema.safeParse(provider);
  if (!parsed.success) {
    throw new HookIntegrationError(
      "HOOK_PROVIDER_UNSUPPORTED",
      `unsupported hook provider: ${String(provider)}; supported providers: claude-code, gemini-cli, pi, dsh, codex (codex: observe mode only)`
    );
  }
  return parsed.data;
}

/** What control answers: allow or deny. Every ask is denied (a provider-local ask is not AMC approval). */
function providerControlOutcomes(_provider: ConfigHookProvider): HookControlDecision[] {
  return ["allow", "deny"];
}

function managedPaths(workspaceInput: string, provider: ConfigHookProvider): ManagedPaths {
  const workspace = resolve(workspaceInput);
  const config = provider === "claude-code"
    ? boundConfig(workspace, provider, ".claude/settings.local.json")
    : boundConfig(workspace, provider, ".gemini/settings.json");
  const base = join(workspace, ".amc", "hooks", provider);
  return {
    config,
    ignore: join(workspace, ".gitignore"),
    token: `${base}.lease`,
    manifest: `${base}.json`,
    signature: `${base}.json.sig`,
    lock: `${base}.lock`
  };
}

function parseUnambiguousJson(text: string, kind: "config" | "input"): unknown {
  const bytes = Buffer.byteLength(text, "utf8");
  if (kind === "input" && bytes > MAX_PROVIDER_HOOK_INPUT_BYTES) {
    throw new HookIntegrationError("HOOK_INPUT_TOO_LARGE", "provider hook input exceeds 256 KiB");
  }
  if (kind === "config" && bytes > MAX_PROVIDER_CONFIG_BYTES) {
    throw new HookIntegrationError("HOOK_CONFIG_INVALID", "provider config exceeds 4 MiB");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new HookIntegrationError(
      kind === "config" ? "HOOK_CONFIG_INVALID" : "HOOK_INPUT_INVALID",
      `${kind === "config" ? "provider config" : "provider hook input"} must be valid JSON`
    );
  }
  const document = YAML.parseDocument(text, { uniqueKeys: true });
  const duplicate = document.errors.find((error) => /unique|duplicate/i.test(error.message));
  if (duplicate) {
    throw new HookIntegrationError(
      kind === "config" ? "HOOK_CONFIG_AMBIGUOUS" : "HOOK_INPUT_AMBIGUOUS",
      `${kind === "config" ? "provider config" : "provider hook input"} contains duplicate JSON keys`
    );
  }
  return parsed;
}

const isJsonObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

function loadConfig(path: string): { value: JsonObject; existed: boolean; raw: string | null; mode: number } {
  if (!existsSync(path)) return { value: {}, existed: false, raw: null, mode: 0o600 };
  const raw = readFileSync(path, "utf8");
  const parsed = parseUnambiguousJson(raw, "config");
  if (!isJsonObject(parsed)) {
    throw new HookIntegrationError("HOOK_CONFIG_INVALID", "provider config root must be a JSON object");
  }
  return { value: parsed, existed: true, raw, mode: statSync(path).mode & 0o777 };
}

function forwardArgs(input: {
  workspace: string;
  provider: ConfigHookProvider;
  mode: HookMode;
  agentId: string;
  bridgeBase: string;
  tokenPath: string;
  separate?: boolean;
}): string[] {
  return [
    "connect",
    "hooks",
    "forward",
    ...(input.separate ? ["--workspace", input.workspace] : []),
    "--provider",
    input.provider,
    "--mode",
    input.mode,
    "--agent",
    input.agentId,
    "--bridge-url",
    input.bridgeBase,
    "--token-file",
    relativePortable(input.workspace, input.tokenPath)
  ];
}

/** AMC's own dist/cli.js (or its hook forwarder entry), resolved from this installed package and never from the caller's cwd. */
export function amcCliScriptPath(mode: HookMode, moduleUrl = import.meta.url, entry: "cli" | "forwarder" = "cli"): string {
  const cliPath = resolve(dirname(fileURLToPath(moduleUrl)), "..", "..", "dist", ...(entry === "cli" ? ["cli.js"] : ["adapters", "hookForwarder.js"]));
  if (mode === "control" && cliPath.split(sep).includes("_npx")) {
    throw new HookIntegrationError("HOOK_PATH_UNSAFE", "control hooks cannot run AMC from the purgeable npx cache; install AMC with npm, then re-run the install");
  }
  return cliPath;
}

function expectedHandler(input: {
  workspace: string;
  provider: ConfigHookProvider;
  mode: HookMode;
  agentId: string;
  bridgeBase: string;
  tokenPath: string;
  separate?: boolean;
  /** Claude Code: the event this handler is installed for; the forwarder refuses a payload naming another. */
  eventName?: NativeHookEventName;
}): JsonObject {
  const args = forwardArgs(input);
  if (input.provider === "claude-code") {
    // AMC's forwarder entry (no CLI bootstrap). In control mode a hook that cannot start, crashes, times out or prints
    // an invalid answer blocks the action (`onFailure: "block"`, Claude Code 2.1.295 and later).
    return {
      type: "command",
      // Observe names a Node that survives `brew upgrade`; control keeps the exact binary (nodePath.ts says why).
      command: input.mode === "control" ? process.execPath : stableNodePath(),
      args: [amcCliScriptPath(input.mode, import.meta.url, "forwarder"), ...args.slice(3), ...(input.eventName ? ["--event", input.eventName] : [])],
      timeout: CLAUDE_HOOK_TIMEOUT_SECONDS,
      statusMessage: input.mode === "control" ? CLAUDE_CONTROL_STATUS_MESSAGE : CLAUDE_STATUS_MESSAGE,
      ...(input.mode === "control" ? { onFailure: "block" } : {}),
    };
  }
  return {
    name: integrationId(input.mode),
    type: "command",
    command: ["amc", ...args].join(" "),
    timeout: 10_000,
    description: input.mode === "control"
      ? "Evaluate provider tool requests with signed AMC controls"
      : "Send privacy-minimal tool observations to AMC Watch"
  };
}

/**
 * The Claude Code control handler this AMC would install for the workspace's signed manifest,
 * built from the same inputs install validates. Throws when there is no valid control manifest.
 */
export function expectedClaudeControlHandler(workspaceInput: string): JsonObject {
  const workspace = resolve(workspaceInput);
  const paths = managedPaths(workspace, "claude-code");
  const manifest = loadSignedManifest(workspace, paths);
  if (manifest?.mode !== "control") {
    throw new HookIntegrationError("HOOK_MANIFEST_INVALID", "no signed Claude Code control installation manifest");
  }
  validateManifestPaths(workspace, "claude-code", paths, manifest);
  const bridgeBase = normalizeBridgeBase(manifest.bridgeBase);
  assertControlBridgeLocal("control", bridgeBase);
  const agentId = validateAgentId(manifest.agentId);
  return expectedHandler({ workspace, provider: "claude-code", mode: "control", agentId, bridgeBase, tokenPath: paths.token, eventName: "PreToolUse" });
}

function handlerHash(handler: JsonObject): string {
  return sha256Hex(canonicalize(handler));
}

function hooksObject(config: JsonObject, create: boolean): JsonObject | null {
  const current = config.hooks;
  if (current === undefined) {
    if (!create) return null;
    const next: JsonObject = {};
    config.hooks = next;
    return next;
  }
  if (!isJsonObject(current)) {
    throw new HookIntegrationError("HOOK_CONFIG_INVALID", "provider config hooks field must be a JSON object");
  }
  return current;
}

function eventGroups(config: JsonObject, eventName: string, create: boolean): unknown[] | null {
  const hooks = hooksObject(config, create);
  if (!hooks) return null;
  const current = hooks[eventName];
  if (current === undefined) {
    if (!create) return null;
    const next: unknown[] = [];
    hooks[eventName] = next;
    return next;
  }
  if (!Array.isArray(current)) {
    throw new HookIntegrationError("HOOK_CONFIG_INVALID", `provider hook event ${eventName} must be an array`);
  }
  return current;
}

function isOwnedHandler(provider: ConfigHookProvider, handler: unknown): handler is JsonObject {
  if (!isJsonObject(handler)) return false;
  if (provider === "gemini-cli") {
    return handler.name === HOOK_INTEGRATION_ID || handler.name === HOOK_CONTROL_INTEGRATION_ID;
  }
  return handler.statusMessage === CLAUDE_STATUS_MESSAGE || handler.statusMessage === CLAUDE_CONTROL_STATUS_MESSAGE;
}

function locateOwnedHandlers(config: JsonObject, provider: ConfigHookProvider): LocatedHandler[] {
  const found: LocatedHandler[] = [];
  for (const eventName of new Set([...providerHookSpecs(provider), ...providerHookSpecs(provider, "observe")].map((spec) => spec.eventName))) {
    const groups = eventGroups(config, eventName, false) ?? [];
    groups.forEach((group, groupIndex) => {
      if (!isJsonObject(group)) {
        throw new HookIntegrationError("HOOK_CONFIG_INVALID", `${eventName} hook groups must be JSON objects`);
      }
      if (!Array.isArray(group.hooks)) {
        throw new HookIntegrationError("HOOK_CONFIG_INVALID", `${eventName} hook group hooks must be an array`);
      }
      group.hooks.forEach((handler, handlerIndex) => {
        if (isOwnedHandler(provider, handler)) {
          found.push({ eventName, groupIndex, handlerIndex, handler });
        }
      });
    });
  }
  return found;
}

function addOwnedHandler(
  config: JsonObject,
  provider: ConfigHookProvider,
  eventName: NativeHookEventName,
  handler: JsonObject,
): void {
  const groups = eventGroups(config, eventName, true)!;
  groups.push({
    matcher: provider === "claude-code" ? "*" : ".*",
    ...(provider === "gemini-cli" ? { sequential: false } : {}),
    hooks: [handler]
  });
}

function removeOwnedHandlers(config: JsonObject, located: LocatedHandler[]): void {
  const ordered = [...located].sort((left, right) => {
    if (left.eventName !== right.eventName) return left.eventName.localeCompare(right.eventName);
    if (left.groupIndex !== right.groupIndex) return right.groupIndex - left.groupIndex;
    return right.handlerIndex - left.handlerIndex;
  });
  for (const handler of ordered) removeOwnedHandler(config, handler);
}

function handlerBindings(located: LocatedHandler[]): Array<{
  eventName: NativeHookEventName;
  handlerSha256: string;
}> {
  return located
    .map((row) => ({ eventName: row.eventName, handlerSha256: handlerHash(row.handler) }))
    .sort((left, right) => left.eventName.localeCompare(right.eventName));
}

function manifestBindings(manifest: HookManifest): Array<{
  eventName: NativeHookEventName;
  handlerSha256: string;
}> {
  if (manifest.v === 1) {
    return [{
      eventName: manifest.provider === "claude-code" ? "PreToolUse" : "BeforeTool",
      handlerSha256: manifest.handlerSha256,
    }];
  }
  return manifest.handlers
    .map((row) => ({ eventName: row.eventName, handlerSha256: row.handlerSha256 }))
    .sort((left, right) => left.eventName.localeCompare(right.eventName));
}

function bindingsEqual(
  left: Array<{ eventName: NativeHookEventName; handlerSha256: string }>,
  right: Array<{ eventName: NativeHookEventName; handlerSha256: string }>,
): boolean {
  return canonicalize(left) === canonicalize(right);
}

function removeOwnedHandler(config: JsonObject, located: LocatedHandler): void {
  const hooks = hooksObject(config, false);
  if (!hooks) return;
  const groups = eventGroups(config, located.eventName, false);
  if (!groups) return;
  const group = groups[located.groupIndex];
  if (!isJsonObject(group) || !Array.isArray(group.hooks)) return;
  group.hooks.splice(located.handlerIndex, 1);
  if (group.hooks.length === 0) groups.splice(located.groupIndex, 1);
  if (groups.length === 0) delete hooks[located.eventName];
  if (Object.keys(hooks).length === 0) delete config.hooks;
}

function serializeConfig(config: JsonObject): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

function loadSignedManifest(workspace: string, paths: ManagedPaths): HookManifest | null {
  const hasManifest = existsSync(paths.manifest);
  const hasSignature = existsSync(paths.signature);
  if (!hasManifest && !hasSignature) return null;
  if (!hasManifest || !hasSignature) {
    throw new HookIntegrationError("HOOK_MANIFEST_INVALID", "hook installation manifest or signature is missing");
  }
  const bytes = readFileSync(paths.manifest), verification = verifySignedFileWithAuditor(workspace, paths.manifest, bytes);
  if (!verification.valid) {
    throw new HookIntegrationError(
      "HOOK_MANIFEST_INVALID",
      `hook installation manifest signature is invalid: ${verification.reason ?? "verification failed"}`
    );
  }
  try {
    return manifestSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  } catch {
    throw new HookIntegrationError("HOOK_MANIFEST_INVALID", "hook installation manifest does not match schema");
  }
}

function validateManifestPaths(workspace: string, provider: ConfigHookProvider, paths: ManagedPaths, manifest: HookManifest): void {
  if (manifest.v === 3) {
    checkBinding(workspace, manifest.binding);
    if (manifest.mode === "control" && workspace !== manifest.binding.programDir) throw new Error("Control requires one folder.");
  }
  const expectedSource = manifest.v === 1 ? LEGACY_HOOK_SOURCES[provider] : providerSource(provider);
  const expectedControl = manifest.mode === "control";
  const lifecycleBindingValid = manifest.v === 1
    ? manifest.observation.eventType === "action.requested"
      && manifest.observation.correlation === (provider === "claude-code" ? "provider-call-id" : "derived-event-id")
    : (canonicalize(manifest.handlers.map(({ eventName, phase }) => ({ eventName, phase }))) === canonicalize(
        providerHookSpecs(provider, manifest.mode).map(({ eventName, phase }) => ({ eventName, phase })),
      ) || (provider === "claude-code" && claudeObserveWithoutSessionHooks(manifest)))
      && canonicalize(manifest.observation.eventTypes) === canonicalize(providerObservedEventTypes(provider))
      && manifest.observation.correlation === (
        provider === "claude-code" ? "provider-call-id" : "derived-request-id-with-terminal-resolution"
      );
  if (
    manifest.installationId !== integrationId(manifest.mode) ||
    manifest.provider !== provider ||
    canonicalize(manifest.source) !== canonicalize(expectedSource) ||
    manifest.configPath !== relativePortable(manifest.v === 3 ? manifest.binding.programDir : workspace, paths.config) ||
    manifest.ignorePath !== relativePortable(workspace, paths.ignore) ||
    manifest.tokenPath !== relativePortable(workspace, paths.token) ||
    manifest.ignoreBlockSha256 !== ignoreBlockHash() ||
    manifest.observation.controlDecision !== expectedControl ||
    !lifecycleBindingValid ||
    (expectedControl
      ? manifest.control?.endpoint !== CONTROL_HOOK_ROUTE
        || manifest.control.leaseScope !== "hook:control"
        || canonicalize(manifest.control.providerOutcomes) !== canonicalize(providerControlOutcomes(provider))
      : manifest.control !== null)
  ) {
    throw new HookIntegrationError("HOOK_MANIFEST_INVALID", "hook installation manifest source, path, or provider binding is invalid");
  }
}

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

function resolveTokenPath(workspace: string, tokenFile: string): string {
  const path = isAbsolute(tokenFile) ? resolve(tokenFile) : resolve(workspace, tokenFile);
  assertManagedPathSafe(workspace, path);
  return path;
}

export function authorizeForwardInvocation(input: {
  workspace: string;
  provider: ConfigHookProvider;
  mode: HookMode;
  agentId: string;
  bridgeBase: string;
  tokenFile: string;
}): { bridgeBase: string; tokenPath: string; token: string; claudeCodeVersion: string | null } {
  const paths = managedPaths(input.workspace, input.provider);
  assertAllPathsSafe(input.workspace, Object.values(paths).filter(path => path !== paths.config));
  const tokenPath = resolveTokenPath(input.workspace, input.tokenFile);
  if (tokenPath !== resolve(paths.token)) {
    throw new HookIntegrationError("HOOK_TOKEN_INVALID", "hook forwarder accepts only the signed installation lease path");
  }

  const manifest = loadSignedManifest(input.workspace, paths);
  if (!manifest) {
    throw new HookIntegrationError("HOOK_MANIFEST_INVALID", "signed hook installation manifest is required before forwarding");
  }
  validateManifestPaths(input.workspace, input.provider, paths, manifest);
  if (manifest.v === 3) {
    checkBinding(input.workspace, manifest.binding, true);
    verifyInstalledFile(paths.config, manifest.configSha256);
  }
  if (manifest.mode !== input.mode || manifest.agentId !== input.agentId || manifest.bridgeBase !== input.bridgeBase) {
    throw new HookIntegrationError("HOOK_MANIFEST_INVALID", "hook forwarder agent or Bridge origin differs from the signed installation manifest");
  }
  if (!hasManagedIgnoreBlock(existsSync(paths.ignore) ? readFileSync(paths.ignore, "utf8") : null)) {
    throw new HookIntegrationError("HOOK_TOKEN_INVALID", ".amc/hooks/ must remain protected by the managed .gitignore block");
  }

  const config = loadConfig(paths.config);
  const owned = locateOwnedHandlers(config.value, input.provider);
  if (!bindingsEqual(handlerBindings(owned), manifestBindings(manifest))) {
    throw new HookIntegrationError("HOOK_OWNERSHIP_CONFLICT", "managed hook handler set differs from the signed installation manifest");
  }

  const lease = verifyManagedLease({
    workspace: input.workspace,
    tokenPath,
    expectedAgentId: input.agentId,
    mode: input.mode
  });
  if (!lease.valid || !lease.payload || lease.payload.leaseId !== manifest.leaseId) {
    throw new HookIntegrationError("HOOK_TOKEN_INVALID", `hook lease is invalid: ${lease.error ?? "lease binding mismatch"}`);
  }
  return {
    bridgeBase: manifest.bridgeBase,
    tokenPath,
    token: readFileSync(tokenPath, "utf8").trim(),
    // The Claude Code release this installation bound: its payload schemas are the only ones the forwarder accepts.
    claudeCodeVersion: manifest.v !== 1 ? manifest.claudeCode?.install?.version ?? null : null,
  };
}
