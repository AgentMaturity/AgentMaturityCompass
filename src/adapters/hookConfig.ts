import { boundConfig, checkBinding, verifyInstalledFile, watchBinding, type WatchReview } from "./hookProviders/watchBinding.js";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { z } from "zod";
import { CONTROL_HOOK_ROUTE } from "../bridge/hookControl.js";
import type { HookControlDecision, HookProvider } from "../bridge/hookProviders.js";
import type { PI_HOOK_SOURCE } from "./hookProviders/pi.js";
import type { DSH_HOOK_SOURCE } from "./hookProviders/dsh.js";
import type { CODEX_HOOK_SOURCE } from "./hookProviders/codex.js";
import type { PiGovernance } from "../bridge/piSessionRegistry.js";
import type { ClaudeCodeGovernance } from "../bridge/claudeCodeSessionRegistry.js";
import { CLAUDE_HOOK_TIMEOUT_SECONDS } from "./hookDeadline.js";
import {
  CLAUDE_CODE_HOOK_SOURCE, CLAUDE_CONTROL_STATUS_MESSAGE, CLAUDE_OBSERVE_SESSION_HOOKS, CLAUDE_STATUS_MESSAGE,
  claudeCodeBindingSchema, claudeObserveWithoutSessionHooks, type ClaudeCodeInstall,
} from "./hookProviders/claudeCode.js";
import { verifySignedFileWithAuditor } from "../org/orgSigner.js";
import { verifyManagedLease } from "./managedHookLease.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { stableNodePath } from "./hookProviders/nodePath.js";
import {
  assertAllPathsSafe, assertControlBridgeLocal, assertManagedPathSafe, leaseManifestFields, HOOK_CONTROL_INTEGRATION_ID,
  HOOK_INTEGRATION_ID, HookIntegrationError, hasManagedIgnoreBlock, hookModeSchema, ignoreBlockHash, integrationId,
  normalizeBridgeBase, relativePortable, validateAgentId, type HookFileChange, type HookMode,
} from "./hookProviders/installFiles.js";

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
export type ConfigHookProvider = Exclude<HookProvider, "pi" | "acs" | "dsh">;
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

export const manifestSchema = z.discriminatedUnion("v", [manifestV1Schema, manifestV2Schema,
  manifestV2Schema.extend({ v: z.literal(3), binding: watchBinding })]);

export type HookManifest = z.infer<typeof manifestSchema>;
export type NativeHookEventName = z.infer<typeof nativeHookEventNameSchema>;
export type LifecyclePhase = z.infer<typeof lifecyclePhaseSchema>;
export type JsonObject = Record<string, unknown>;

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

export interface ManagedPaths {
  config: string;
  ignore: string;
  token: string;
  manifest: string;
  signature: string;
  lock: string;
}

export interface LocatedHandler {
  eventName: NativeHookEventName;
  groupIndex: number;
  handlerIndex: number;
  handler: JsonObject;
}

export interface ProviderHookSpec {
  eventName: NativeHookEventName;
  phase: LifecyclePhase;
  /** The observed AEP event a tool hook maps to; Claude Code's session hooks map to none (the control route records them). */
  eventType: "action.requested" | "action.completed" | "action.failed" | null;
}

/** The hooks an installation in `mode` writes. Claude Code control adds SessionStart, Stop and UserPromptSubmit; observe adds every session hook. */
export function providerHookSpecs(provider: ConfigHookProvider, mode: HookMode = "control"): ProviderHookSpec[] {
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

export function providerObservedEventTypes(provider: ConfigHookProvider): Array<"action.requested" | "action.completed" | "action.failed"> {
  return provider === "claude-code"
    ? ["action.requested", "action.completed", "action.failed"]
    : ["action.requested", "action.completed", "action.failed"];
}

export function providerSource(provider: ConfigHookProvider): typeof CLAUDE_CODE_HOOK_SOURCE | typeof GEMINI_CLI_HOOK_SOURCE {
  return provider === "claude-code" ? CLAUDE_CODE_HOOK_SOURCE : GEMINI_CLI_HOOK_SOURCE;
}

export function parseProvider(provider: unknown): ConfigHookProvider {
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
export function providerControlOutcomes(_provider: ConfigHookProvider): HookControlDecision[] {
  return ["allow", "deny"];
}

export function managedPaths(workspaceInput: string, provider: ConfigHookProvider): ManagedPaths {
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

export function parseUnambiguousJson(text: string, kind: "config" | "input"): unknown {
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

export const isJsonObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

export function loadConfig(path: string): { value: JsonObject; existed: boolean; raw: string | null; mode: number } {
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

export function expectedHandler(input: {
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

export function handlerHash(handler: JsonObject): string {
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

export function eventGroups(config: JsonObject, eventName: string, create: boolean): unknown[] | null {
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

export function locateOwnedHandlers(config: JsonObject, provider: ConfigHookProvider): LocatedHandler[] {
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

export function addOwnedHandler(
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

export function removeOwnedHandlers(config: JsonObject, located: LocatedHandler[]): void {
  const ordered = [...located].sort((left, right) => {
    if (left.eventName !== right.eventName) return left.eventName.localeCompare(right.eventName);
    if (left.groupIndex !== right.groupIndex) return right.groupIndex - left.groupIndex;
    return right.handlerIndex - left.handlerIndex;
  });
  for (const handler of ordered) removeOwnedHandler(config, handler);
}

export function handlerBindings(located: LocatedHandler[]): Array<{
  eventName: NativeHookEventName;
  handlerSha256: string;
}> {
  return located
    .map((row) => ({ eventName: row.eventName, handlerSha256: handlerHash(row.handler) }))
    .sort((left, right) => left.eventName.localeCompare(right.eventName));
}

export function manifestBindings(manifest: HookManifest): Array<{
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

export function bindingsEqual(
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

export function serializeConfig(config: JsonObject): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

export function loadSignedManifest(workspace: string, paths: ManagedPaths): HookManifest | null {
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

export function validateManifestPaths(workspace: string, provider: ConfigHookProvider, paths: ManagedPaths, manifest: HookManifest): void {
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
