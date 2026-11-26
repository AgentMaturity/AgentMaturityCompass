/**
 * HP-22 phase 2: the organisation floor merged into values a decision already reads. Every function here returns its
 * input unchanged (the same reference) with no floor installed, can only make the value stricter with one, and treats a
 * refused floor as a refusal its caller turns into a denial or a throw, as the v1 bindings do.
 *
 * HONEST-WORKSPACE ONLY. The Action Policy, the approval quorum and retention are values the workspace signs with its own
 * key. A floor over them holds for a workspace whose files were not re-signed by whoever holds that key; someone who holds
 * it can, for example, delete the files the decision reads. Docs, schema and `amc managed show` say so.
 */
import { runIntegrityAtLeast, type ActionPolicy, type ActionPolicyRule } from "../governor/actionPolicySchema.js";
import type { RegimeRetentionRule } from "../ops/retention/regimeRetention.js";
import type { ResidencyRuleV1 } from "../residency/types.js";
import type { ActionClass } from "../types.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { MANAGED_MODEL_REFUSED_AUDIT, managedApprovalRequirement, managedDirectModelRefusal, managedLabel, refusedFloorWords } from "./managedFloor.js";
import { modelCallEndpoint, modelChoosingKey, normalHost, plainPath, providerHost, routerModel, underPrefix, unlistedHeader } from "./managedGatewayRules.js";
import { HONEST_WORKSPACE_ONLY, loadManagedState, type ManagedFloor, type ManagedState } from "./managedPolicy.js";

const TIER_ORDER = ["SELF_REPORTED", "ATTESTED", "OBSERVED", "OBSERVED_HARDENED"] as const;

type ActionFloor = NonNullable<ManagedFloor["actionPolicy"]>;

function mergeRecord<T>(workspace: Record<string, T>, floor: Record<string, T> | undefined, stricter: (a: T, b: T) => T): Record<string, T> {
  if (floor === undefined) return workspace;
  const merged = { ...workspace };
  for (const [key, value] of Object.entries(floor)) merged[key] = merged[key] === undefined ? value : stricter(merged[key]!, value);
  return merged;
}

function mergeRule(rule: ActionPolicyRule, floor: ActionFloor): ActionPolicyRule {
  const tier = floor.requireTrustTierAtLeast !== undefined && TIER_ORDER.indexOf(floor.requireTrustTierAtLeast) > TIER_ORDER.indexOf(rule.requireTrustTierAtLeast)
    ? floor.requireTrustTierAtLeast : rule.requireTrustTierAtLeast;
  const integrity = floor.requireRunIntegrityAtLeast !== undefined && floor.requireRunIntegrityAtLeast > runIntegrityAtLeast(rule)
    ? floor.requireRunIntegrityAtLeast : rule.requireRunIntegrityAtLeast;
  const gates = floor.minEffectiveQuestionLevels !== undefined || floor.requireAssurancePacks !== undefined;
  const { evidenceLogic, ...rest } = rule;
  return {
    ...rest,
    requireTrustTierAtLeast: tier,
    ...(integrity === undefined ? {} : { requireRunIntegrityAtLeast: integrity }),
    minEffectiveQuestionLevels: mergeRecord(rule.minEffectiveQuestionLevels, floor.minEffectiveQuestionLevels, Math.max),
    requireAssurancePacks: mergeRecord(rule.requireAssurancePacks, floor.requireAssurancePacks,
      (a, b) => ({ minScore: Math.max(a.minScore, b.minScore), maxSucceeded: Math.min(a.maxSucceeded, b.maxSucceeded) })),
    // Evidence logic is all/any over every gate; with floor gates added or raised, every gate must pass (the strictest form).
    ...(gates || evidenceLogic === undefined ? {} : { evidenceLogic })
  };
}

/**
 * The Action Policy with the floor's `actionPolicy` section merged into every rule, and the words a denial it causes
 * carries; null with no floor or no such section; `{ refusal }` for a refused floor.
 */
export function managedActionPolicy(state: ManagedState, policy: ActionPolicy): { readonly policy: ActionPolicy; readonly note: string } | { readonly refusal: string } | null {
  if (state.state === "none") return null;
  if (state.state === "refused") return { refusal: refusedFloorWords(state.reason) };
  const floor = state.policy.floor.actionPolicy;
  if (floor === undefined) return null;
  const set = Object.entries(floor).filter(([, value]) => value !== undefined).map(([key]) => `actionPolicy.${key}`).join(", ");
  return { policy: { ...policy, actions: policy.actions.map(rule => mergeRule(rule, floor)) },
    note: `managed-floor: ${set} (${HONEST_WORKSPACE_ONLY}) is stricter than this workspace's signed Action Policy (${managedLabel(state.policy)})` };
}

interface QuorumRule { readonly requiredApprovals: number; readonly requireDistinctUsers: boolean; readonly ttlMinutes: number }

/**
 * The approval rule a new request is created under, after the floor: at least one approver for a class the floor requires
 * approval for (v1), the quorum section's minimum approvals and distinct users (honest-workspace only), and its TTL cap
 * applied last. Throws for a refused floor: no approval request is created until it is repaired.
 */
export function managedApprovalRule<R extends QuorumRule>(state: ManagedState, rule: R, toolName: string, actionClass: ActionClass): R {
  if (state.state === "none") return rule;
  if (state.state === "refused") throw new Error(refusedFloorWords(state.reason));
  const quorum = state.policy.floor.approvalQuorum;
  const required = managedApprovalRequirement(state, toolName, null, actionClass) !== null ? 1 : 0;
  const atLeast = Math.max(required, quorum?.minApprovals?.[actionClass] ?? 0);
  const distinct = quorum?.requireDistinctUsersFor?.includes(actionClass) === true;
  const ttl = quorum?.maxTtlMinutes;
  if (rule.requiredApprovals >= atLeast && (rule.requireDistinctUsers || !distinct) && (ttl === undefined || rule.ttlMinutes <= ttl)) return rule;
  return { ...rule, requiredApprovals: Math.max(rule.requiredApprovals, atLeast), requireDistinctUsers: rule.requireDistinctUsers || distinct,
    ttlMinutes: ttl === undefined ? rule.ttlMinutes : Math.min(rule.ttlMinutes, ttl) };
}

/** The `managed-floor:` id a retention minimum from the floor carries, so a refusal names it. */
export const MANAGED_RETENTION_PREFIX = "managed-floor:";

/** The floor's retention minimums as regime rules (empty with none), or the refusal words for a refused floor. */
export function managedRetentionRules(state: ManagedState): RegimeRetentionRule[] | string {
  if (state.state === "none") return [];
  if (state.state === "refused") return refusedFloorWords(state.reason);
  const label = managedLabel(state.policy);
  return Object.entries(state.policy.floor.retention?.minimumDays ?? {}).map(([appliesTo, minimumDays]) => ({
    regimeId: `${MANAGED_RETENTION_PREFIX}${state.policy.policyId}#${state.policy.sequence}`, registerRef: null, minimumDays: minimumDays!,
    maximumDays: null, appliesTo: appliesTo as RegimeRetentionRule["appliesTo"], wormRequired: false, residency: null, verified: false,
    basis: `organisation floor ${label}, retention.minimumDays.${appliesTo} (${HONEST_WORKSPACE_ONLY})` }));
}

/**
 * The floor's residency rules, each id prefixed `managed-floor:` so a block names it (none with no floor or no section),
 * or "refused" for a refused floor. They are added to the workspace's rules, never in place of one.
 */
export function managedResidencyRules(state: ManagedState): readonly ResidencyRuleV1[] | "refused" {
  if (state.state === "none") return [];
  if (state.state === "refused") return "refused";
  return (state.policy.floor.residency?.rules ?? []).map(rule => ({ ...rule, ruleId: `managed-floor:${rule.ruleId}` }));
}

const FIREWALL_ORDER = ["observe", "warn", "block"] as const;
type FirewallMode = typeof FIREWALL_ORDER[number];

/** True when the floor turns the runtime firewall on: it has a firewall section, or it is refused (which blocks). */
export function managedFirewallOn(): boolean {
  const state = loadManagedState();
  return state.state === "refused" || (state.state === "active" && state.policy.floor.firewall !== undefined);
}

/**
 * The effective firewall policy under the floor: on, at the stricter of its own mode and the floor's. A missing policy
 * stays missing (the firewall already blocks without one), so nothing is made up here. A refused floor is a refusal.
 */
export function managedFirewallFloor<P extends { readonly enabled: boolean; readonly mode: FirewallMode }>(policy: P | null): { readonly policy: P | null } | { readonly refusal: string } {
  const state = loadManagedState();
  if (state.state === "refused") return { refusal: refusedFloorWords(state.reason) };
  const floor = state.state === "active" ? state.policy.floor.firewall?.mode : undefined;
  if (floor === undefined || policy === null) return { policy };
  const mode = FIREWALL_ORDER.indexOf(floor) > FIREWALL_ORDER.indexOf(policy.mode) ? floor : policy.mode;
  return policy.enabled && mode === policy.mode ? { policy } : { policy: { ...policy, enabled: true, mode } };
}

/** For a firewall block: the floor's mode when the floor sets one, so the denial says the organisation floor is in force. */
export function managedFirewallBlockNote(): string {
  const state = loadManagedState();
  const floor = state.state === "active" ? state.policy.floor.firewall?.mode : undefined;
  return floor === undefined || state.state !== "active" ? "" : `; managed-floor: firewall.mode is at least ${floor} (${managedLabel(state.policy)})`;
}

/** Path shapes where the upstream takes the model from the address: Gemini and Vertex, Bedrock, Azure deployments. */
// Global, ending in a lookahead, so every occurrence is found: `/models/a/models/b` names two models, not one.
const PATH_MODEL = [/\/(?:models|tunedModels|endpoints)\/([^/:]+)(?::[A-Za-z]+)?(?=\/|$)/gi, /\/model\/([^/]+)(?=\/)/gi, /\/deployments\/([^/]+)(?=\/|$)/gi];
/** A segment that makes the upstream pick the model from the address; each one must yield a model, or the request is refused. */
const PATH_MODEL_SEGMENT = /\/(?:models|tunedModels|endpoints|cachedContents|model|deployments)(?=\/|$)/gi;
/** A query parameter or header an upstream could read a model or deployment from; refused while `models.allow` is set. */
const QUERY_MODEL = /model|deployment/i;

/** Every model the request address names (decoded), or null when the address does not name its models clearly. */
function pathModels(url: string): string[] | null {
  let path: string;
  // Matched on the decoded address, so an escaped or differently cased segment name cannot hide a model; an escaped
  // slash, double encoding and `;` path parameters (which some servers strip before routing) are refused.
  try {
    const parsed = new URL(url), raw = parsed.pathname;
    if (/%2f|%5c|%25|;/i.test(raw) || [...parsed.searchParams.keys()].some(key => QUERY_MODEL.test(key))) return null;
    path = decodeURIComponent(raw);
  } catch { return null; }
  const found = new Set<string>();
  let hits = 0;
  for (const pattern of PATH_MODEL) for (const match of path.matchAll(pattern)) { found.add(match[1]!); hits += 1; }
  if (hits < [...path.matchAll(PATH_MODEL_SEGMENT)].length) return null;
  return [...found];
}

/** How the gateway sends a request: its method, and the upstream's own base path, after which endpoint shapes are read. */
interface GatewayRequestShape { readonly method?: string; readonly basePath?: string }

/**
 * The gateway's forwarded model request under the floor's `models.allow` (phase 2, review M4), on the model the upstream
 * will use: only the provider's model-call endpoints (POST), with only its listed request headers; the body must be JSON
 * with no repeated key and no other key that could choose a model or route; the model is the one the address names
 * (Gemini, Vertex, Bedrock, Azure shapes) or else the body's `model`, and may not be a router or alias. An address and
 * body that disagree, an address naming two models, a model in the query string or a header name, a `model` key in
 * another case, or no model at all is refused. A path under `models.nonModelPaths` is forwarded with the header check
 * only. Checked with the provider and the origin the gateway is about to send to. Returns the audit row and the refusal,
 * or null. A refused floor refuses every forwarded request.
 */
export function managedGatewayModelRefusal(providerId: string, url: string, body: Buffer, headerNames: readonly string[] = [],
  request: GatewayRequestShape = {}): { readonly reason: string; readonly row: Record<string, unknown> } | null {
  const state = loadManagedState();
  if (state.state === "none" || (state.state === "active" && state.policy.floor.models?.allow === undefined)) return null;
  const reason = state.state === "refused" ? refusedFloorWords(state.reason) : gatewayModelReason(state, providerId, url, body, headerNames, request);
  return reason === null ? null : { reason, row: { auditType: MANAGED_MODEL_REFUSED_AUDIT, severity: "HIGH", providerId, reason } };
}

/** True while an active floor sets `models.allow`: the gateway then forwards no hop-by-hop header. */
export function managedModelsAllowActive(): boolean {
  const state = loadManagedState();
  return state.state === "active" && state.policy.floor.models?.allow !== undefined;
}

/**
 * Review M4-3: the forward proxy (plain requests and CONNECT tunnels) while `models.allow` is set refuses model-provider
 * hosts and the hosts of the floor's own origins, or every host with `models.proxyTraffic: "refuse-all"`. A refused floor
 * refuses every proxied host. Null with no floor or no `models.allow`.
 */
export function managedProxyHostRefusal(host: string): { readonly reason: string; readonly row: Record<string, unknown> } | null {
  const state = loadManagedState();
  if (state.state === "none") return null;
  let reason: string | null;
  if (state.state === "refused") reason = refusedFloorWords(state.reason);
  else {
    const models = state.policy.floor.models;
    if (models?.allow === undefined) return null;
    const label = managedLabel(state.policy), name = normalHost(host);
    reason = models.proxyTraffic === "refuse-all"
      ? `managed-floor: models.allow is set (${label}) and models.proxyTraffic is refuse-all, so the gateway's proxy does not open ${name}`
      : providerHost(name, models.allow.flatMap(rule => rule.origins))
        ? `managed-floor: models.allow is set (${label}), and ${name} is a model provider's host, so the gateway's proxy does not open it; send model requests through the gateway's routes`
        : null;
  }
  return reason === null ? null : { reason, row: { auditType: MANAGED_MODEL_REFUSED_AUDIT, severity: "HIGH", host: normalHost(host), reason } };
}

/** The decoded path after the upstream's base path, or null when the address does not parse or is not in plain form. */
function endpointPath(url: string, basePath: string): string | null {
  try {
    const raw = new URL(url).pathname;
    if (!plainPath(raw)) return null;
    const path = decodeURIComponent(raw), base = basePath.replace(/\/+$/, "");
    return base !== "" && path.startsWith(`${base}/`) ? path.slice(base.length) : path;
  } catch { return null; }
}

function gatewayModelReason(state: Extract<ManagedState, { state: "active" }>, providerId: string, url: string, body: Buffer, headerNames: readonly string[],
  request: GatewayRequestShape): string | null {
  const label = managedLabel(state.policy), floor = `managed-floor: models.allow is set (${label})`;
  const path = endpointPath(url, request.basePath ?? "");
  // A forwarded header an upstream or proxy could pick a model or deployment by (`x-model`, `x-ms-deployment`) is outside the check.
  const header = headerNames.find(name => QUERY_MODEL.test(name));
  if (header !== undefined) return `${floor}, and this request carries a ${header.toLowerCase()} header that could choose the model, so it is not sent`;
  const unlisted = unlistedHeader(providerId, headerNames);
  if (unlisted !== null) return unlisted.router ? `${floor}, and this request carries a ${unlisted.name} header, which a routing gateway reads to choose the model, so it is not sent`
    : `${floor}, and this request carries a ${unlisted.name} header, which is not on the list of headers forwarded to ${providerId}, so it is not sent`;
  // Review: refused before any prefix or endpoint is matched, so an escaped slash or dot segment cannot reach a model endpoint.
  if (path === null) return `${floor}, and this request address does not name one model clearly, so it is not sent`;
  if (underPrefix(path, state.policy.floor.models?.nonModelPaths ?? [])) return null;
  let parsed: Record<string, unknown> | null;
  try {
    const text = body.toString("utf8");
    assertNoDuplicateJsonKeys(text);
    const value = JSON.parse(text) as unknown;
    parsed = value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return `${floor}, and this request body is not JSON with each key once, so it is not sent`;
  }
  const bodyModel = typeof parsed?.model === "string" ? parsed.model : null;
  const inPath = pathModels(url);
  // `Model` or `MODEL` beside (or instead of) `model`: an upstream that reads keys without regard to case could use it.
  if (parsed !== null && Object.keys(parsed).some(key => key !== "model" && key.toLowerCase() === "model")) {
    return `${floor}, and this request body names its model under a key spelt in another case, so it does not name one model clearly and is not sent`;
  }
  if (inPath === null || inPath.length > 1) return `${floor}, and this request address does not name one model clearly, so it is not sent`;
  const pathModel = inPath[0] ?? null;
  if (pathModel !== null && bodyModel !== null && pathModel !== bodyModel) {
    return `${floor}, and this request names ${pathModel} in its address but ${bodyModel} in its body, so it is not sent`;
  }
  if (!modelCallEndpoint(providerId, request.method ?? "POST", path)) return `${floor}, and this endpoint is not covered by the organisation's model list, so it is not sent`;
  const key = parsed === null ? null : modelChoosingKey(providerId, parsed);
  if (key !== null) return `${floor}, and this request body carries a ${key} key that could choose the model, so it is not sent`;
  const model = pathModel ?? bodyModel;
  if (model !== null && routerModel(model)) return `${floor}, and this request names ${model}, a router or alias that picks the model itself, so it is not sent`;
  return managedDirectModelRefusal(state, { providerId, model, url });
}
