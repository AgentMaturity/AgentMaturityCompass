import { defaultAgentArtifactBodies, defaultAgentContextGraph as defaultContextGraph, scaffoldAgentForAddAsync } from "./agentScaffoldPublication.js";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import inquirer, { type DistinctQuestion } from "inquirer";
import YAML from "yaml";
import { z } from "zod";
import { captureRawConfigPair, captureRawConfigPairForAsync, verifyRawConfigSignature, type ConfigSignaturePairOptions } from "../config/configSignaturePair.js";
import { assertOrgPairsCurrent, captureOrgFiles, captureOrgPairs, orgPairBytes, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { assertOwnerMode } from "../mode/mode.js";
import { createSignedTargetProfile, defaultTargetMapping, saveTargetProfile } from "../targets/targetProfile.js";
import type { RiskTier, TrustTier } from "../types.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { assertStartingFile } from "../utils/startingFile.js";
import { readWholeFile } from "../utils/readWholeFile.js";
import { changeSettings, openSettings, settingsText } from "../utils/yamlSettings.js";
import { getProviderTemplateById, providerTemplateChoices } from "../providers/providerTemplates.js";
import {
  agentExists,
  agentRoot,
  currentAgentPath,
  fleetAgentsDir,
  fleetConfigPath,
  fleetConfigSigPath,
  fleetRoot,
  getAgentPaths,
  getCurrentAgent,
  normalizeAgentId,
  resolveAgentId,
  setCurrentAgent
} from "./paths.js";

export { scaffoldAgentAsync } from "./agentScaffoldPublication.js";

const authSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bearer_env"), env: z.string().min(1) }),
  z.object({ type: z.literal("header_env"), header: z.string().min(1), env: z.string().min(1) }),
  z.object({ type: z.literal("query_env"), param: z.string().min(1), env: z.string().min(1) }),
  z.object({ type: z.literal("none") })
]);

const fleetSchema = z.object({
  orgName: z.string().min(1),
  globalPolicies: z.object({
    privacy: z.string().min(1),
    retention: z.string().min(1),
    redaction: z.string().min(1)
  }),
  defaultRiskTier: z.enum(["low", "med", "high", "critical"]),
  allowedUpstreams: z.array(z.string()).default([]),
  mandatoryTrustTierForLevel5: z.enum(["OBSERVED", "ATTESTED", "SELF_REPORTED"]).default("OBSERVED")
});

export type FleetConfig = z.infer<typeof fleetSchema>;

export const fleetEnvironmentSchema = z.enum(["development", "staging", "production"]);
export type FleetEnvironment = z.infer<typeof fleetEnvironmentSchema>;

export const agentConfigSchema = z.object({
  id: z.string().min(1),
  agentName: z.string().min(1),
  role: z.string().min(1),
  domain: z.string().min(1),
  primaryTasks: z.array(z.string()).min(1),
  stakeholders: z.array(z.string()).min(1),
  /** The named person or team answerable for this agent. Optional: an agent without one counts as "without an owner". */
  owner: z.string().min(1).max(200).optional(),
  riskTier: z.enum(["low", "med", "high", "critical"]),
  provider: z.object({
    templateId: z.string().min(1),
    routePrefix: z.string().startsWith("/"),
    upstreamId: z.string().min(1),
    baseUrl: z.string().min(1),
    openaiCompatible: z.boolean(),
    auth: authSchema
  }),
  environment: fleetEnvironmentSchema.default("development"),
  /** After how many days a new note of this agent ends, and after how many a person looks at it again (agentDetails.ts). */
  notesEndDays: z.number().int().min(1).max(3650).optional(),
  notesReviewDays: z.number().int().min(1).max(3650).optional(),
  createdTs: z.number(),
  updatedTs: z.number()
});

export type AgentConfig = z.infer<typeof agentConfigSchema>;

const signatureSchema = z.object({
  digestSha256: z.string().length(64),
  signature: z.string().min(1),
  signedTs: z.number(),
  signer: z.literal("auditor")
});

function verifySignedFile(workspace: string, filePath: string): {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  sigPath: string;
} {
  const sigPath = `${filePath}.sig`;
  if (!pathExists(filePath)) {
    return { valid: false, signatureExists: false, reason: "file missing", sigPath };
  }
  if (!pathExists(sigPath)) {
    return { valid: false, signatureExists: false, reason: "signature missing", sigPath };
  }
  try {
    const pair = captureOrgPairs([filePath]), body = orgPairBytes(pair, filePath), sidecar = orgPairBytes(pair, sigPath);
    if (body === null || sidecar === null) throw new Error("config pair changed while reading");
    const value: unknown = JSON.parse(sidecar.toString("utf8"));
    if (value !== null && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "envelope")) throw new Error("raw config signature does not carry an envelope");
    const sig = signatureSchema.parse(value), digest = sha256Hex(body);
    if (digest !== sig.digestSha256) {
      return { valid: false, signatureExists: true, reason: "digest mismatch", sigPath };
    }
    const ok = verifyRawConfigSignature(workspace, digest, sig.signature);
    return { valid: ok, signatureExists: true, reason: ok ? null : "signature verify failed", sigPath };
  } catch (error) {
    return {
      valid: false,
      signatureExists: true,
      reason: `invalid signature payload: ${String(error)}`,
      sigPath
    };
  }
}

export function defaultFleetConfig(orgName = "AMC Fleet"): FleetConfig {
  return {
    orgName,
    globalPolicies: {
      privacy: "minimum data necessary; redact secrets by default",
      retention: "retain verified evidence for at least 90 days",
      redaction: "redact auth headers, key-like tokens, and sensitive payload fields"
    },
    defaultRiskTier: "med",
    allowedUpstreams: [],
    mandatoryTrustTierForLevel5: "OBSERVED"
  };
}

/** The fleet file as it is now. AMC writes one itself when it makes a workspace; with other words in it, it is the owner's and stays. */
function fleetFileToReplace(workspace: string, next: string): OrgPairsSnapshot {
  const file = fleetConfigPath(workspace), previous = captureOrgPairs([file]);
  assertStartingFile(workspace, file, next, "amc fix-signatures", [YAML.stringify(defaultFleetConfig())]);
  return previous;
}

export function initFleet(workspace: string, config?: Partial<FleetConfig>): {
  fleetPath: string;
  signaturePath: string;
  fleet: FleetConfig;
} {
  assertOwnerMode(workspace, "fleet init");
  const base = defaultFleetConfig();
  const merged = fleetSchema.parse({
    ...base,
    ...(config ?? {}),
    globalPolicies: {
      ...base.globalPolicies,
      ...(config?.globalPolicies ?? {})
    }
  });
  const fleetPath = fleetConfigPath(workspace), next = YAML.stringify(merged);
  const prepared = captureRawConfigPair(workspace, fleetPath, Buffer.from(next),
    { previous: fleetFileToReplace(workspace, next), beforePublish() { assertOwnerMode(workspace, "fleet init"); } });
  const signed = prepared.prepareSync(); signed.assertCurrent();
  ensureDir(fleetAgentsDir(workspace));
  const signaturePath = signed.publish().sigPath;
  return { fleetPath, signaturePath, fleet: merged };
}

export async function initFleetAsync(workspace: string, config?: Partial<FleetConfig>): Promise<{ fleetPath: string; signaturePath: string; fleet: FleetConfig }> {
  assertOwnerMode(workspace, "fleet init");
  const base = defaultFleetConfig(), copied = structuredClone(config ?? {});
  const fleet = fleetSchema.parse({ ...base, ...copied, globalPolicies: { ...base.globalPolicies, ...copied.globalPolicies } }), next = YAML.stringify(fleet);
  const prepared = await prepareFleetConfigPair(workspace, Buffer.from(next),
    { previous: fleetFileToReplace(workspace, next), beforePublish() { assertOwnerMode(workspace, "fleet init"); } });
  prepared.assertCurrent(); ensureDir(fleetAgentsDir(workspace));
  const result = prepared.publish();
  return { fleetPath: result.path, signaturePath: result.sigPath, fleet };
}

export function loadFleetConfig(workspace: string): FleetConfig {
  const file = fleetConfigPath(workspace);
  if (!pathExists(file)) {
    throw new Error(`Fleet config not found: ${file}`);
  }
  const raw = YAML.parse(readFileSync(file, "utf8")) as unknown;
  return fleetSchema.parse(raw);
}

export function verifyFleetConfigSignature(workspace: string): {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  path: string;
  sigPath: string;
} {
  const path = fleetConfigPath(workspace);
  const result = verifySignedFile(workspace, path);
  return {
    ...result,
    path,
    sigPath: result.sigPath
  };
}

export function signFleetConfig(workspace: string): { path: string; sigPath: string } {
  const path = fleetConfigPath(workspace);
  if (!pathExists(path)) throw new Error(`Fleet config not found: ${path}`);
  const previous = captureOrgPairs([path]), raw = orgPairBytes(previous, path);
  if (raw === null) throw new Error(`Fleet config not found: ${path}`);
  return captureRawConfigPair(workspace, path, Buffer.from(raw.toString("utf8")), { previous }).publishSync();
}
/** Retains the fleet writer's original body replacement and four-field raw sidecar. */
export function prepareFleetConfigPair(workspace: string, replacement?: Uint8Array, options: ConfigSignaturePairOptions = {}) {
  const file = fleetConfigPath(workspace), previous = options.previous ?? captureOrgPairs([file]);
  const bytes = replacement === undefined ? orgPairBytes(previous, file) : Buffer.from(replacement);
  if (bytes === null) throw new Error(`Fleet config not found: ${file}`);
  return captureRawConfigPairForAsync(workspace, file, Buffer.from(bytes.toString("utf8")), { ...options, previous }).prepare();
}
export async function signFleetConfigAsync(workspace: string): Promise<{ path: string; sigPath: string }> {
  return (await prepareFleetConfigPair(workspace)).publish();
}

function defaultAgentArtifacts(paths: ReturnType<typeof getAgentPaths>): void {
  for (const row of defaultAgentArtifactBodies(paths)) if (!pathExists(row.path)) writeFileAtomic(row.path, row.bytes, 0o644);
}

export function buildAgentConfig(params: {
  agentId: string;
  agentName: string;
  role: string;
  domain: string;
  primaryTasks: string[];
  stakeholders: string[];
  riskTier: RiskTier;
  environment?: FleetEnvironment;
  templateId: string;
  baseUrl: string;
  routePrefix: string;
  auth:
    | { type: "bearer_env"; env: string }
    | { type: "header_env"; header: string; env: string }
    | { type: "query_env"; param: string; env: string }
    | { type: "none" };
}): AgentConfig {
  const template = getProviderTemplateById(params.templateId);
  const now = Date.now();
  return agentConfigSchema.parse({
    id: normalizeAgentId(params.agentId),
    agentName: params.agentName,
    role: params.role,
    domain: params.domain,
    primaryTasks: params.primaryTasks,
    stakeholders: params.stakeholders,
    riskTier: params.riskTier,
    provider: {
      templateId: template.id,
      routePrefix: params.routePrefix || template.routePrefix,
      upstreamId: template.id,
      baseUrl: params.baseUrl,
      openaiCompatible: template.openaiCompatible,
      auth: params.auth
    },
    environment: params.environment ?? "development",
    createdTs: now,
    updatedTs: now
  });
}

/** The settings of an agent as they go into its file. Comments, and fields that AMC does not know, stay as their owner wrote them. */
export function agentConfigText(workspace: string, path: string, config: AgentConfig): string {
  const before = readWholeFile(workspace, path, agentConfigSchema);
  if (before === null) return YAML.stringify(config);
  const document = openSettings(workspace, path, agentConfigSchema);
  changeSettings(document, agentConfigSchema.parse(before), config);
  return settingsText(document);
}

export function saveAgentConfig(workspace: string, config: AgentConfig): {
  configPath: string;
  sigPath: string;
} {
  const paths = getAgentPaths(workspace, config.id);
  ensureDir(paths.rootDir);
  const previous = captureOrgPairs([paths.agentConfig]);
  const payload = Buffer.from(agentConfigText(workspace, paths.agentConfig, config), "utf8");
  const { sigPath } = captureRawConfigPair(workspace, paths.agentConfig, payload, { previous }).publishSync();
  return {
    configPath: paths.agentConfig,
    sigPath
  };
}

export function updateAgentProvider(
  workspace: string,
  agentId: string,
  provider: AgentConfig["provider"]
): {
  configPath: string;
  sigPath: string;
  config: AgentConfig;
} {
  const existing = loadAgentConfig(workspace, agentId);
  const next = agentConfigSchema.parse({
    ...existing,
    provider,
    updatedTs: Date.now()
  });
  const saved = saveAgentConfig(workspace, next);
  return {
    ...saved,
    config: next
  };
}

export function loadAgentConfig(workspace: string, agentId?: string): AgentConfig {
  const paths = getAgentPaths(workspace, agentId);
  if (!pathExists(paths.agentConfig)) {
    throw new Error(`Agent config not found: ${paths.agentConfig}`);
  }
  const parsed = YAML.parse(readFileSync(paths.agentConfig, "utf8")) as unknown;
  return agentConfigSchema.parse(parsed);
}

export function verifyAgentConfigSignature(workspace: string, agentId?: string): {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  configPath: string;
  sigPath: string;
} {
  const paths = getAgentPaths(workspace, agentId);
  const result = verifySignedFile(workspace, paths.agentConfig);
  return {
    ...result,
    configPath: paths.agentConfig,
    sigPath: result.sigPath
  };
}

export function signAgentConfig(workspace: string, agentId?: string): { configPath: string; sigPath: string } {
  const paths = getAgentPaths(workspace, agentId), previous = captureOrgPairs([paths.agentConfig]), raw = orgPairBytes(previous, paths.agentConfig);
  if (raw === null) throw new Error(`Agent config not found: ${paths.agentConfig}`);
  const sigPath = captureRawConfigPair(workspace, paths.agentConfig, Buffer.from(raw.toString("utf8")), { previous,
    beforePublish() { if (getAgentPaths(workspace, agentId).agentConfig !== paths.agentConfig) throw new Error("agent config selection changed while signing"); }
  }).publishSync().sigPath;
  return { configPath: paths.agentConfig, sigPath };
}
export function prepareAgentConfigPair(workspace: string, agentId?: string, options: ConfigSignaturePairOptions = {}) {
  const paths = getAgentPaths(workspace, agentId), previous = options.previous ?? captureOrgPairs([paths.agentConfig]), raw = orgPairBytes(previous, paths.agentConfig);
  if (raw === null) throw new Error(`Agent config not found: ${paths.agentConfig}`);
  const caller = options.beforePublish;
  return captureRawConfigPairForAsync(workspace, paths.agentConfig, Buffer.from(raw.toString("utf8")), { previous, beforePublish() {
    caller?.();
    if (getAgentPaths(workspace, agentId).agentConfig !== paths.agentConfig) throw new Error("agent config selection changed while signing");
  } }).prepare();
}
export async function signAgentConfigAsync(workspace: string, agentId?: string): Promise<{ configPath: string; sigPath: string }> {
  const result = (await prepareAgentConfigPair(workspace, agentId)).publish();
  return { configPath: result.path, sigPath: result.sigPath };
}

export function scaffoldAgent(workspace: string, config: AgentConfig): {
  agentId: string;
  rootDir: string;
  targetPath: string;
  configPath: string;
  configSigPath: string;
} {
  const paths = getAgentPaths(workspace, config.id);
  ensureDir(paths.rootDir);
  ensureDir(paths.targetsDir);
  ensureDir(paths.runsDir);
  ensureDir(paths.reportsDir);
  ensureDir(paths.bundlesDir);

  if (!pathExists(paths.contextGraph)) {
    const graph = defaultContextGraph({
      agentName: config.agentName,
      role: config.role,
      domain: config.domain,
      primaryTasks: config.primaryTasks,
      stakeholders: config.stakeholders,
      riskTier: config.riskTier
    });
    writeFileAtomic(paths.contextGraph, JSON.stringify(graph, null, 2), 0o644);
  }

  defaultAgentArtifacts(paths);

  const contextHash = sha256Hex(canonicalize(JSON.parse(readFileSync(paths.contextGraph, "utf8")) as unknown));
  const target = createSignedTargetProfile({
    workspace,
    name: "default",
    contextGraphHash: contextHash,
    mapping: defaultTargetMapping(3)
  });
  const targetPath = saveTargetProfile(workspace, target, config.id);

  const saved = saveAgentConfig(workspace, config);
  return {
    agentId: config.id,
    rootDir: paths.rootDir,
    targetPath,
    configPath: saved.configPath,
    configSigPath: saved.sigPath
  };
}

const holdsAgentName = (folder: string): boolean => /[a-z0-9_]/i.test(folder);
const agentFolders = (root: string): string[] => !pathExists(root) ? [] : readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort((a, b) => a.localeCompare(b));

/** Folders beside those of the agents whose name cannot be the name of an agent. No list of agents holds them. */
export const foldersWithoutAgentName = (workspace: string): string[] => agentFolders(fleetAgentsDir(workspace)).filter((name) => !holdsAgentName(name));

export function listAgents(workspace: string): Array<{
  id: string;
  hasConfig: boolean;
  configSigned: boolean;
}> {
  return agentFolders(fleetAgentsDir(workspace)).filter(holdsAgentName).map((id) => {
    try {
      const paths = getAgentPaths(workspace, id);
      const hasConfig = pathExists(paths.agentConfig);
      const signed = hasConfig ? verifyAgentConfigSignature(workspace, id).valid : false;
      return {
        id,
        hasConfig,
        configSigned: signed
      };
    } catch {
      // Skip agents with corrupt configs
      return {
        id,
        hasConfig: false,
        configSigned: false
      };
    }
  });
}

export function removeAgent(workspace: string, agentId: string): void {
  const id = normalizeAgentId(agentId);
  const root = agentRoot(workspace, id);
  if (!pathExists(root)) {
    throw new Error(`Agent not found: ${id}`);
  }
  rmSync(root, { recursive: true, force: true });
  const current = pathExists(currentAgentPath(workspace)) ? readFileSync(currentAgentPath(workspace), "utf8").trim() : "";
  if (current === id) {
    writeFileAtomic(currentAgentPath(workspace), "default\n", 0o644);
  }
}

export function useAgent(workspace: string, agentId: string): void {
  const id = normalizeAgentId(agentId);
  // This folder's own agent keeps its files in .amc itself, so it needs no folder of its own to be chosen.
  if (!pathExists(id === "default" ? fleetRoot(workspace) : agentRoot(workspace, id))) {
    throw new Error(`Agent not found: ${id}`);
  }
  setCurrentAgent(workspace, id, true);
}

function parseCsvList(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** An AI whose address AMC knows, so nobody has to type it. */
interface PlacedAi { readonly label: string; readonly templateId: string; readonly baseUrl: string }
/** What a person said in the command itself, and what AMC knows for them. An answer that stands here is not asked for. */
export interface NewAgentGiven {
  readonly name?: string;
  readonly job?: string;
  /** The id of a template (`amc provider list`). */
  readonly ai?: string;
  readonly address?: string;
  readonly id?: string;
  /** Ask for everything that AMC otherwise fills in, too. */
  readonly details?: boolean;
  /** The AI that new chats of this person begin with. It stands first in the list. */
  readonly usual?: PlacedAi;
  /** The programs on this computer, each at its own address. In the list they stand where the one template for all of them would. */
  readonly programs?: ReadonlyArray<PlacedAi & { readonly id: string }>;
  /** Where the AI of a template answers. Null: only the person knows the address. */
  readonly addressOf?: (templateId: string) => string | null;
}
/** `now`: the AI that the agent has already, where it gets another one. */
type AiGiven = NewAgentGiven & { readonly now?: AgentConfig["provider"] };
interface AiAnswers {
  templateId?: string; baseUrl?: string; routePrefix?: string; authType?: keyof typeof KEY_WAYS; authEnv?: string; authHeader?: string; authParam?: string;
}

/** How a key travels, in words. The ids stand in the file of the agent. */
const KEY_WAYS = {
  bearer_env: "In the usual place, as most AIs want it", header_env: "In a header with a name of its own", query_env: "In the web address", none: "This AI needs no key"
} as const;

type Said = true | string;
/** The limits of the page "Make an agent". */
const oneLine = (most: number, empty: string) => (text: string): Said => text.trim() === "" ? empty
  : text.trim().length > most ? `Use at most ${most} characters.` : !/[\u0000-\u001f\u007f-\u009f]/.test(text.trim()) || "Write it on one line.";
const isName = oneLine(80, "Give it a name."), isJob = oneLine(2000, "Say what it does, in one sentence.");
const isAddress = (text: string): Said => {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null;
  if (url === null || !/^https?:$/.test(url.protocol)) return "Write the whole address, for example https://ai.example.com";
  return (url.username === "" && url.password === "") || "Leave the name and the password out of the address.";
};
const isKnownAi = (id: string): Said => providerTemplateChoices().some(({ value }) => value === id)
  || `Choose one of these: ${providerTemplateChoices().map(({ value }) => value).join(", ")}`;
const isFreeId = (workspace: string) => (id: string): Said => !holdsAgentName(id) ? "An id needs a letter or a digit."
  : !pathExists(getAgentPaths(workspace, id).agentConfig) || `There is an agent ${normalizeAgentId(id)} here already. Choose another id.`;
/** The name of the agent as an id that nobody has: Price watcher is price-watcher, and the next one price-watcher-2. */
function idFrom(workspace: string, name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "agent";
  let id = base;
  for (let next = 2; agentExists(workspace, id); next += 1) id = `${base}-${next}`;
  return id;
}

/** The questions about the AI of an agent, the same in every command that asks for it, and what the answers write into its file. */
function aboutAi({ ai, address, details = false, usual, programs = [], addressOf, now }: AiGiven): {
  readonly questions: ReadonlyArray<DistinctQuestion<AiAnswers>>; readonly providerOf: (answer: AiAnswers) => AgentConfig["provider"];
} {
  const USUAL = "usual", NOW = "now", kept = (answer: AiAnswers) => (answer.templateId === NOW ? now : undefined);
  const nameOf = (id: string) => providerTemplateChoices().find(({ value }) => value === id)?.name ?? id;
  const placed = (answer: AiAnswers): Pick<PlacedAi, "templateId" | "baseUrl"> | undefined => kept(answer) ?? (answer.templateId === USUAL ? usual : programs.find(({ id }) => id === answer.templateId));
  const templateOf = (answer: AiAnswers) => getProviderTemplateById(placed(answer)?.templateId ?? answer.templateId ?? ai ?? "openai");
  const placeOf = (answer: AiAnswers): string | null => {
    const template = templateOf(answer);
    return placed(answer)?.baseUrl ?? addressOf?.(template.id) ?? (template.defaultBaseUrl || null);
  };
  const offered = providerTemplateChoices().flatMap((choice) => {
    const here = programs.filter(({ templateId }) => templateId === choice.value);
    return here.length > 0 ? here.map(({ id, label }) => ({ name: label, value: id })) : [choice];
  });
  const keyOf = (answer: AiAnswers) => {
    const { defaultAuthStrategy: type, defaultAuthEnv: env, defaultHeader: header = "x-api-key", defaultQueryParam: param = "key" } = templateOf(answer);
    return { type, env, header, param, ...kept(answer)?.auth };
  };
  const pathOf = (answer: AiAnswers): string => kept(answer)?.routePrefix ?? templateOf(answer).routePrefix;
  return {
    questions: [
      { type: "select", name: "templateId", message: "Which AI does it use?", default: now ? NOW : usual ? USUAL : "openai", when: ai === undefined,
        choices: [...(now ? [{ name: `The one it has now: ${nameOf(now.templateId)}, at ${now.baseUrl}`, value: NOW }] : []), ...(usual ? [{ name: `Your usual AI: ${usual.label}`, value: USUAL }] : []), ...offered] },
      { type: "input", name: "baseUrl", message: "The web address of this AI:", validate: isAddress,
        default: (answer: AiAnswers) => placeOf(answer) ?? undefined, when: (answer: AiAnswers) => address === undefined && (details || kept(answer) !== undefined || placeOf(answer) === null) },
      { type: "input", name: "routePrefix", message: "Its path on the AMC gateway:", default: pathOf, when: details },
      { type: "select", name: "authType", message: "How does the key travel?", when: details, default: (answer: AiAnswers) => keyOf(answer).type,
        choices: (answer: AiAnswers) => templateOf(answer).authStrategies.map((value) => ({ name: KEY_WAYS[value], value })) },
      { type: "input", name: "authEnv", message: "The name of the key (never the key itself):", default: (answer: AiAnswers) => keyOf(answer).env, when: (answer: AiAnswers) => details && answer.authType !== "none" },
      { type: "input", name: "authHeader", message: "The header that carries the key:", default: (answer: AiAnswers) => keyOf(answer).header, when: (answer: AiAnswers) => answer.authType === "header_env" },
      { type: "input", name: "authParam", message: "The part of the address that carries the key:", default: (answer: AiAnswers) => keyOf(answer).param, when: (answer: AiAnswers) => answer.authType === "query_env" }
    ],
    providerOf: (answer) => {
      const template = templateOf(answer), key = keyOf(answer), type = answer.authType ?? key.type, env = answer.authEnv || key.env || "API_KEY";
      return {
        templateId: template.id, upstreamId: template.id, openaiCompatible: template.openaiCompatible, routePrefix: answer.routePrefix || pathOf(answer),
        baseUrl: (answer.baseUrl ?? address ?? placeOf(answer) ?? "").trim(),
        auth: type === "bearer_env" ? { type, env } : type === "header_env" ? { type, header: answer.authHeader || key.header, env }
          : type === "query_env" ? { type, param: answer.authParam || key.param, env } : { type: "none" }
      };
    }
  };
}

/** Asks which AI an agent uses from now on. Changes nothing itself. */
export async function askForAi(given: AiGiven): Promise<AgentConfig["provider"]> {
  const { questions, providerOf } = aboutAi(given);
  return providerOf(await inquirer.prompt<AiAnswers>([...questions]));
}

/** Asks what an agent is for, its name and its AI, and makes it. Everything else has an answer already (`details` asks for it). */
export async function addAgentInteractive(workspace: string, given: NewAgentGiven = {}): Promise<{
  agentId: string;
  configPath: string;
  configSigPath: string;
  targetPath: string;
  config: AgentConfig;
}> {
  assertOwnerMode(workspace, "agent add");
  for (const [flag, value, check] of [["--name", given.name, isName], ["--job", given.job, isJob], ["--ai", given.ai, isKnownAi], ["--address", given.address, isAddress], ["--id", given.id, isFreeId(workspace)]] as const) {
    const said = value === undefined || check(value);
    if (said !== true) throw new Error(`${flag}: ${said}`);
  }
  const fleetFile = fleetConfigPath(workspace), fleetBefore = captureOrgFiles([fleetFile]);
  const selectionBefore = captureOrgFiles([currentAgentPath(workspace)]);
  const fleetBytes = orgPairBytes(fleetBefore, fleetFile);
  const fleet = fleetBytes === null ? defaultFleetConfig() : fleetSchema.parse(YAML.parse(fleetBytes.toString("utf8")));
  const assertStableInputs = () => { assertOwnerMode(workspace, "agent add"); assertOrgPairsCurrent(fleetBefore); };
  const assertOriginalInputs = () => { assertStableInputs(); assertOrgPairsCurrent(selectionBefore); };
  assertOriginalInputs();
  const details = () => given.details === true, ai = aboutAi(given);
  const answer = await inquirer.prompt<AiAnswers & {
    primaryTasks?: string;
    agentName?: string;
    agentId?: string;
    role?: string;
    domain?: string;
    stakeholders?: string;
    riskTier?: RiskTier;
  }>([
    { type: "input", name: "primaryTasks", message: "What should it do? One sentence is enough:", validate: isJob, when: given.job === undefined },
    { type: "input", name: "agentName", message: "Its name:", validate: isName, when: given.name === undefined },
    ...ai.questions,
    { type: "input", name: "agentId", message: "Its id, for commands and files:", validate: isFreeId(workspace), when: () => details() && given.id === undefined,
      default: (answers: { agentName?: string }) => idFrom(workspace, answers.agentName ?? given.name ?? "") },
    { type: "input", name: "role", message: "Its role:", default: "assistant", when: details },
    { type: "input", name: "domain", message: "Its field:", default: "general", when: details },
    { type: "input", name: "stakeholders", message: "Who it works for (a comma between them):", default: "owner,users", when: details },
    { type: "select", name: "riskTier", message: "How much risk does its work carry?", choices: ["low", "med", "high", "critical"], default: fleet.defaultRiskTier, when: details }
  ]);

  assertOriginalInputs();
  const agentName = (answer.agentName ?? given.name ?? "").trim();
  const config = buildAgentConfig({
    agentId: answer.agentId ?? given.id ?? idFrom(workspace, agentName),
    agentName,
    role: answer.role || "assistant",
    domain: answer.domain || "general",
    primaryTasks: [(answer.primaryTasks ?? given.job ?? "").trim()],
    stakeholders: parseCsvList(answer.stakeholders || "owner,users"),
    riskTier: answer.riskTier ?? fleet.defaultRiskTier,
    ...ai.providerOf(answer)
  });

  const scaffolding = await scaffoldAgentForAddAsync(workspace, config, assertStableInputs, selectionBefore);
  return {
    agentId: scaffolding.agentId,
    configPath: scaffolding.configPath,
    configSigPath: scaffolding.configSigPath,
    targetPath: scaffolding.targetPath,
    config
  };
}

export function ensureDefaultFleetAgent(workspace: string): void {
  if (!pathExists(fleetConfigPath(workspace))) {
    initFleet(workspace);
  }
  if (!pathExists(agentRoot(workspace, "default"))) {
    const config = buildAgentConfig({
      agentId: "default",
      agentName: "Default Agent",
      role: "assistant",
      domain: "general",
      primaryTasks: ["support"],
      stakeholders: ["owner", "users"],
      riskTier: "med",
      templateId: "openai",
      baseUrl: "https://api.openai.com",
      routePrefix: "/openai",
      auth: { type: "bearer_env", env: "OPENAI_API_KEY" }
    });
    scaffoldAgent(workspace, config);
  }
  if (!getCurrentAgent(workspace)) {
    setCurrentAgent(workspace, "default");
  }
}

function mandatoryTrustTierForLevel5(workspace: string): TrustTier {
  try {
    return loadFleetConfig(workspace).mandatoryTrustTierForLevel5;
  } catch {
    return "OBSERVED";
  }
}
