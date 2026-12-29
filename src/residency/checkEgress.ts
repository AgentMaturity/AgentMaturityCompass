import { resolve } from "node:path";
import { ControlCheckpointRootInWorkspaceError, loadActiveCompiledPolicy,
  type ActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { emitGuardEvent, getWorkspaceScope } from "../enforce/evidenceEmitter.js";
import { trustFor } from "../net/certificates.js";
import { assertProxyUsable, wayOutFailure } from "../net/networkFailure.js";
import { assertEgressNotKilled, KillSwitchDenied } from "../runtime/killSwitch.js";
import { managedResidencyRules } from "../managed/managedFloorMerge.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { loadDestinationRegistrySnapshot, loadPinnedResidencyProfile } from "./destinationRegistry.js";
import type { DeploymentProfile } from "../catalog/compiler/types.js";
import { isReviewedDeviceTransport, ON_DEVICE_ORIGIN, ON_DEVICE_PATH } from "../llm/providers/onDevice.js";
import { aiRoute, declaredAiMatches, ownerAi } from "./allowedAis.js";
import { isDeviceDestination } from "./deviceDestination.js";
import { addressRefusal, AIS_BROKEN, AIS_UNTRUSTED, OTHER_ADDRESS, placeOf } from "../llm/workspaceAis.js";
import { onlyAisRefusal } from "./onlyAis.js";
import { stubProviderTransport, isBuiltInRehearsal, STUB_DISPATCH_URL, STUB_PROVIDER_ID } from "../agent/stubProvider.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { OFFLINE_REHEARSAL, EGRESS_CHANNELS, type CheckEgressInput, type DestinationRecordV1, type DestinationRegistryV1, type EgressChannel,
  type EgressDecision, type ResidencyControlResult, type ResidencyRuleV1 } from "./types.js";

type Blocked = Extract<EgressDecision, { verdict: "blocked" }>;
type Accepted = Exclude<EgressDecision, Blocked>;
export class EgressBlocked extends Error {
  readonly decision: Blocked;
  readonly controlResult: ResidencyControlResult;
  constructor(decision: Blocked, controlResult: ResidencyControlResult, cause?: string) {
    super(`Residency egress blocked: ${decision.reason}${decision.detail ? ` (${decision.detail})` : ""}; `
      + `destination=${decision.destinationId ?? "unregistered"}; rules=${decision.ruleIds.slice(0, 8).join(",") || "none"}${cause ? `. ${cause}` : ""}`);
    this.name = "EgressBlocked";
    this.decision = Object.freeze({ ...decision, ruleIds: Object.freeze([...decision.ruleIds]) });
    this.controlResult = Object.freeze({ ...controlResult, controlIds: Object.freeze([...controlResult.controlIds]) });
  }
}
/** A preflight refusal from checkEgress: a residency block or an active kill. Either means nothing was sent. */
export const isEgressRefusal = (error: unknown): error is EgressBlocked | KillSwitchDenied =>
  error instanceof EgressBlocked || error instanceof KillSwitchDenied;
// Local read-only checks neither request a session nor attempt a write.
// No externally supplied egress option can set this marker.
const heldComparison = Symbol("held catalog comparison");
let auditingBlock = false;
/**
 * `cause` is appended to the EgressBlocked message only. That message leaves the process: the gateway returns it in its
 * HTTP error body, LlmRuntime records it as the request failure, and tool and MCP refusals carry it. So `cause` is fixed
 * text with no host path. The decision, control result and guard event keep only the fixed `reason` and `detail` codes.
 */
function block(input: CheckEgressInput, reason: Blocked["reason"], detail: string, rules: readonly ResidencyRuleV1[] = [], destinationId?: string, cause?: string): never {
  const decision: Blocked = { verdict: "blocked", reason, detail, ruleIds: rules.map(rule => rule.ruleId), ...(destinationId ? { destinationId } : {}) };
  const controlResult: ResidencyControlResult = { status: "not_evaluated", controlIds: [...new Set(rules.map(rule => rule.controlId))], reason };
  if (heldComparison in input) throw new EgressBlocked(decision, controlResult, cause);
  let routeHash: string | null = null;
  try { const url = new URL(input.url); routeHash = sha256Hex(`${url.protocol}//${url.host}${url.pathname}`); } catch { /* no raw URL or error is emitted */ }
  // While a refusal's event is being written (the dual-write stage opens the ledger, and so runs storage admission), a
  // refusal raised inside that write is thrown without an event of its own (emitGuardEvent is synchronous).
  if (!auditingBlock) {
    auditingBlock = true;
    try {
      emitGuardEvent({ workspace: input.workspace, agentId: input.agentId ?? "system", moduleCode: "RESIDENCY", decision: "deny",
        severity: "high", reason: `RESIDENCY_ROUTE_BLOCKED:${reason}:${detail}`, meta: { auditType: "RESIDENCY_ROUTE_BLOCKED",
          channel: input.channel, destinationId: destinationId ?? null, routeHash, ruleIds: decision.ruleIds, controlResult,
          purposeDeclared: typeof input.purpose === "string" && input.purpose.length > 0 } });
    } catch { /* Audit storage failure never permits the egress or replaces its typed denial. */ } finally { auditingBlock = false; }
  }
  throw new EgressBlocked(decision, controlResult, cause);
}
interface Context {
  readonly active: Pick<ActiveCompiledPolicy, "profileSha256"> | null;
  readonly registry: DestinationRegistryV1 | null;
  readonly facts: { readonly dataClasses: readonly string[] | null; readonly jurisdictions: readonly string[] | null; readonly storageUrl: string } | null;
}
/**
 * The verified active plan, or null when none is active. A workspace that contains the control checkpoint root (HOME as
 * the workspace, P0-57) is refused by name (ControlCheckpointRootInWorkspaceError, fail closed: no plan there can be told
 * apart from a deleted one), never reported as active_policy_unverifiable.
 */
function activePolicy(input: CheckEgressInput): ActiveCompiledPolicy | null {
  try {
    return loadActiveCompiledPolicy(input.workspace);
  } catch (error) {
    return error instanceof ControlCheckpointRootInWorkspaceError
      ? block(input, "registry_unverifiable", "control_checkpoint_root_in_workspace", [], undefined, error.message)
      : block(input, "registry_unverifiable", "active_policy_unverifiable");
  }
}
function context(input: CheckEgressInput, cwdFallback: boolean,
  proposed?: { profileSha256: string; registry: ReturnType<typeof loadDestinationRegistrySnapshot>; draft?: DeploymentProfile }): Context {
  const snapshot = proposed?.registry ?? loadDestinationRegistrySnapshot(input.workspace);
  const active = proposed ?? activePolicy(input);
  if (cwdFallback && (active || snapshot.state !== "missing")) return block(input, "registry_unverifiable", "workspace_scope_required");
  if (snapshot.state === "invalid") return block(input, "registry_unverifiable", snapshot.reason);
  if (snapshot.state === "missing") {
    if (active) return block(input, "registry_unverifiable", "registry_missing");
    return withManagedRules(input, { active, registry: null, facts: null });
  }
  const registry = snapshot.registry;
  if (active && !registry.rules.length) return block(input, "registry_unverifiable", "rules_missing");
  let facts: Context["facts"] = null;
  if (proposed?.draft && registry.profile) {
    facts = { dataClasses: proposed.draft.dataClasses.value, jurisdictions: proposed.draft.jurisdictions.value, storageUrl: registry.profile.storageUrl };
  } else if (active) {
    try { facts = loadPinnedResidencyProfile(input.workspace, registry, active.profileSha256); }
    catch { return block(input, "registry_unverifiable", "profile_unverifiable", registry.rules); }
  }
  return withManagedRules(input, { active, registry, facts });
}
/**
 * HP-22 phase 2: the organisation floor's residency rules join the workspace's (conjunctive, so they only add refusals).
 * With no registry the floor's rules still apply, so an unregistered destination is blocked. A refused floor blocks every
 * egress; the cause is fixed text because this message leaves the process.
 */
function withManagedRules(input: CheckEgressInput, state: Context): Context {
  const rules = managedResidencyRules(loadManagedState());
  if (rules === "refused") return block(input, "registry_unverifiable", "managed_floor_refused", [], undefined,
    "managed-floor: the organisation floor installed on this machine cannot be used; amc managed show explains");
  if (rules.length === 0) return state;
  const registry = state.registry ?? { schemaVersion: "amc.residency-destinations/v1" as const, profile: null, destinations: [], rules: [] };
  return { ...state, registry: { ...registry, rules: [...registry.rules, ...rules] } };
}
function destinationUrl(input: CheckEgressInput): URL {
  try {
    const url = new URL(input.url), authority = /^https?:\/\/([^/?#]*)/i.exec(input.url)?.[1];
    if (input.url.length > 4096 || authority === undefined || !["http:", "https:"].includes(url.protocol)
      || url.username || url.password || authority.includes("@") || input.url.includes("#") || /\\/.test(input.url)
      || /%(?:2e|2f|5c)/i.test(url.pathname)) throw new Error();
    return url;
  } catch { return block(input, "destination_unregistered", "invalid_destination_url"); }
}
const pathMatches = (path: string, prefix: string): boolean => prefix === "/" || path === prefix
  || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
const hostMatches = (host: string, pattern: string): boolean => pattern.startsWith("*.")
  ? host !== pattern.slice(2) && host.endsWith(`.${pattern.slice(2)}`) : host === pattern;
const matches = (destination: DestinationRecordV1, channel: EgressChannel, url: URL): boolean => destination.channels.includes(channel)
  && destination.match.hosts.some(pattern => hostMatches(url.hostname.toLowerCase(), pattern))
  && (!destination.match.pathPrefixes || destination.match.pathPrefixes.some(prefix => pathMatches(url.pathname, prefix)));
function known(values: readonly string[] | null | undefined): readonly string[] | null {
  return Array.isArray(values) && values.length > 0 && values.length <= 128
    && values.every(value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value)) ? values : null;
}
function evaluate(input: CheckEgressInput, state: Context, transport?: HttpTransport): Accepted {
  assertEgressNotKilled(input); // P2-26: every residency-gated egress meets the kill switch, before any route decision.
  const url = destinationUrl(input);
  if (!EGRESS_CHANNELS.includes(input.channel)) return block(input, "registry_unverifiable", "invalid_channel");
  // An owner may give a company another address. A part of AMC that looked the address up by itself, or earlier, stops here.
  if (input.channel === "provider") {
    const other = addressRefusal(input.workspace, input.providerId ?? input.company, url);
    if (other !== null) return block(input, other === "ai_has_another_address" ? "destination_unregistered" : "registry_unverifiable", other, [], undefined,
      { ai_has_another_address: OTHER_ADDRESS, ai_addresses_untrusted: AIS_UNTRUSTED, ai_addresses_unverifiable: AIS_BROKEN }[other]);
  }
  // The installed CLI chooses its own network path. Its local routing label
  // can never satisfy an organisation or workspace destination restriction.
  if (input.channel === "provider" && input.providerId === "codex" && (state.registry || loadManagedState().state !== "none"))
    return block(input, "destination_unregistered", "codex_external_routing");
  if (!state.registry) return Object.freeze({ verdict: "no_rule", destinationId: null });
  // A resource can add protected classes, never narrow the pinned session declaration.
  const profileClasses = known(state.facts?.dataClasses), resourceClasses = known(input.dataClasses);
  const dataClasses = input.dataClasses === undefined ? profileClasses : profileClasses === null || resourceClasses === null
    ? null : [...new Set([...profileClasses, ...resourceClasses])];
  const jurisdictions = known(state.facts?.jurisdictions);
  const applicable = state.registry.rules.filter(rule => (dataClasses === null || rule.appliesTo.dataClasses.some(value => dataClasses.includes(value)))
    && (jurisdictions === null || rule.appliesTo.jurisdictions.some(value => jurisdictions.includes(value))));
  const destinations = state.registry.destinations.filter(destination => matches(destination, input.channel, url));
  if (destinations.length > 1) return block(input, "destination_unregistered", "destination_match_ambiguous", applicable);
  const destination = destinations[0];
  if (destination && ownerAi(destination) && !declaredAiMatches(destination, input.providerId, url))
    return block(input, "destination_unregistered", "destination_unregistered", applicable);
  if (destination && isDeviceDestination(destination) && (input.channel !== "provider" ||
    input.url !== ON_DEVICE_ORIGIN + ON_DEVICE_PATH || input.providerId !== "ondevice" || !isReviewedDeviceTransport(transport))) {
    return block(input, "destination_unregistered", "reviewed_device_required", applicable, destination.destinationId);
  }
  if (destination?.destinationId === OFFLINE_REHEARSAL && (input.channel !== "provider" || input.url !== STUB_DISPATCH_URL ||
    input.providerId !== STUB_PROVIDER_ID || !isBuiltInRehearsal(transport))) {
    return block(input, "destination_unregistered", "offline_transport_required", applicable, destination.destinationId);
  }
  if (!applicable.length) return Object.freeze({ verdict: "no_rule", destinationId: destination?.destinationId ?? null });
  if (!destination) return block(input, "destination_unregistered", "destination_unregistered", applicable);
  if (!destination.region) return block(input, "region_unknown", "region_unknown", applicable, destination.destinationId);
  if (applicable.some(rule => !rule.allowedJurisdictions.includes(destination.region!.jurisdiction)
    && !(rule.acceptsTransferBasis && destination.transferBasis !== null))) {
    return block(input, "region_not_allowed", "region_not_allowed", applicable, destination.destinationId);
  }
  return Object.freeze({ verdict: "allowed", destinationId: destination.destinationId, region: destination.region.code,
    ruleIds: Object.freeze(applicable.map(rule => rule.ruleId)) });
}
/** Rules are conjunctive; unknown facts never select a permissive subset. Decisions are local routing facts, not legal approval. */
export function checkEgress(input: CheckEgressInput, transport?: HttpTransport): Accepted {
  if (typeof input.workspace !== "string" || !input.workspace.trim()) return block(input, "registry_unverifiable", "workspace_scope_required");
  const call = { ...input, workspace: resolve(input.workspace) };
  const accepted = outside(call, evaluate(call, context(call, false), transport));
  trustFor(call.url);
  return accepted;
}
/** A call that every other rule lets out still stays in where an owner lets AMC reach only the AIs. */
function outside(input: CheckEgressInput, accepted: Accepted): Accepted {
  const refusal = onlyAisRefusal(input);
  return refusal === null ? accepted : block(input, "destination_unregistered", refusal.detail, [], undefined, refusal.cause);
}
/** Read-only comparison for the AI list. No transport runs and no guard event is created. */
export function compareProvider(workspace: string, providerId: string, chatUrl?: string): boolean {
  return !refusedProviders(workspace, [{ providerId, chatUrl }]).has(providerId);
}

/** Whether a page may not be opened, for "Would this run?". Read-only as well. */
export function networkToolRefused(workspace: string, url: string): boolean {
  const input: CheckEgressInput = { workspace: resolve(workspace), channel: "network-tool", url, ...{ [heldComparison]: true } };
  try { outside(input, evaluate(input, context(input, false))); return false; } catch { return true; }
}

/** Without the exact address of the chat: the one that counts here. `evaluate` refuses all of them while the file does not check out. */
function usualUrl(workspace: string, providerId: string): string {
  const fallback = aiRoute(providerId)?.origin ?? "https://unbound.invalid";
  try { return aiRoute(providerId) === null ? fallback : placeOf(workspace, providerId)?.baseUrl ?? fallback; } catch { return fallback; }
}

/** One verified context per answer. An actual send always opens its own current context. */
export function refusedProviders(workspace: string, routes: readonly { providerId: string; chatUrl?: string }[]): Set<string> {
  const refused = new Set<string>();
  let state: Context | undefined;
  for (const { providerId, chatUrl } of routes) {
    const url = providerId === "stub" ? STUB_DISPATCH_URL : providerId === "ondevice" ? ON_DEVICE_ORIGIN + ON_DEVICE_PATH
      : chatUrl ?? usualUrl(workspace, providerId);
    const input = { workspace: resolve(workspace), channel: "provider" as const, url, providerId, [heldComparison]: true };
    try {
      state ??= context(input, false);
      if (state.registry && (providerId === "chatgpt" || providerId === "codex")) refused.add(providerId);
      else evaluate(input, state, providerId === "stub" ? stubProviderTransport() : undefined);
    } catch (error) {
      if (!state) return new Set(routes.map(row => row.providerId));
      if (!(error instanceof KillSwitchDenied)) refused.add(providerId);
    }
  }
  return refused;
}

/** Shared preflight for transports; only unregulated workspaces with no registry permit an unscoped cwd fallback. */
export function checkScopedEgress(workspace: string | undefined, channel: EgressChannel, url: string,
  details: Pick<CheckEgressInput, "dataClasses" | "purpose" | "agentId" | "providerId" | "company"> = {}): Accepted {
  if (workspace !== undefined && (typeof workspace !== "string" || !workspace.trim())) return block({ workspace, channel, url }, "registry_unverifiable", "workspace_scope_required");
  const scoped = workspace ?? getWorkspaceScope();
  const input: CheckEgressInput = { ...details, workspace: resolve(scoped ?? process.cwd()), channel, url };
  const accepted = outside(input, evaluate(input, context(input, scoped === undefined)));
  assertProxyUsable(url);
  trustFor(url);
  return accepted;
}
/** Preflight only. A 3xx response is returned without following, never reported as an undispatched residency denial. */
export async function residencyFetch(workspace: string | undefined, channel: EgressChannel, url: string, init: RequestInit = {},
  details: Pick<CheckEgressInput, "providerId"> = {}): Promise<Response> {
  checkScopedEgress(workspace, channel, url, details);
  return fetch(url, { ...init, redirect: init.redirect === "error" ? "error" : "manual", signal: init.signal ?? AbortSignal.timeout(30_000) })
    .catch(wayOutFailure(url));
}
/**
 * Refuses regulated session admission unless the pinned profile's declared storage destination passes every applicable
 * rule. Opt-in: a workspace with no active plan and no destination registry returns no_rule. A workspace that contains
 * its control checkpoint root is refused by name instead (registry_unverifiable, control_checkpoint_root_in_workspace).
 */
export function assertStorageAdmission(workspace: string): Accepted {
  if (typeof workspace !== "string" || !workspace.trim()) return block({ workspace, channel: "storage", url: "" }, "registry_unverifiable", "workspace_scope_required");
  const input: CheckEgressInput = { workspace: resolve(workspace), channel: "storage", url: "" };
  return storageDecision(input, context(input, false));
}

/** A preview or copy of an earlier folder must not open its ledger to record a refusal. */
export function checkStorageForCopy(workspace: string): Accepted {
  if (typeof workspace !== "string" || !workspace.trim()) return assertStorageAdmission(workspace);
  const input = { workspace: resolve(workspace), channel: "storage" as const, url: "", [heldComparison]: true };
  return storageDecision(input, context(input, false));
}

/**
 * Check a candidate deployment without making its policy active. This returns
 * a fingerprint for review only. Real sessions always call assertStorageAdmission
 * against the active signed journal, never a caller-supplied profile.
 */
export function inspectPlanStorage(workspace: string, profileSha256: string, draft?: DeploymentProfile) {
  return candidateStorage(workspace, profileSha256, false, draft);
}

/** Restricted Studio can compare existing settings, but never append a synthetic storage attempt to a closed ledger. */
export function compareHeldStorage(workspace: string, profileSha256: string) {
  return candidateStorage(workspace, profileSha256, true);
}

function candidateStorage(workspace: string, profileSha256: string, held: boolean, draft?: DeploymentProfile) {
  if (!workspace.trim() || !/^[a-f0-9]{64}$/.test(profileSha256) || (draft && sha256Hex(canonicalize(draft)) !== profileSha256)) throw new Error("A verified deployment profile is required");
  const input: CheckEgressInput = { workspace: resolve(workspace), channel: "storage", url: "", ...(held ? { [heldComparison]: true } : {}) };
  const registry = loadDestinationRegistrySnapshot(input.workspace);
  const state = context(input, false, { profileSha256, registry, draft });
  const decision = storageDecision(input, state);
  if (registry.state !== "verified" || decision.verdict !== "allowed") return block(input, "registry_unverifiable", "rules_missing");
  return { registrySha256: registry.digestSha256, destinationId: decision.destinationId, region: decision.region };
}

/** Read only the declared destination for review. A declaration does not prove runtime admission or location. */
export function declaredStorageDestination(registry: DestinationRegistryV1) {
  if (!registry.profile) return null;
  const url = new URL(registry.profile.storageUrl);
  const found = registry.destinations.filter(row => matches(row, "storage", url));
  return found.length === 1 ? found[0]! : null;
}

function storageDecision(input: CheckEgressInput, state: Context): Accepted {
  if (!state.registry) return Object.freeze({ verdict: "no_rule", destinationId: null });
  const storageUrl = state.facts?.storageUrl ?? state.registry.profile?.storageUrl;
  if (!storageUrl) return block(input, "registry_unverifiable", "storage_destination_missing", state.registry.rules);
  return evaluate({ ...input, url: storageUrl }, state);
}
