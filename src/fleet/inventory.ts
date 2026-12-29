/**
 * Fleet inventory: one row per agent with the facts an operator asks for first: who owns it, what it runs on, when
 * AMC last saw it, whether hooks are in place, its daily budget, whether it is frozen and what it cost. Everything is
 * read from records AMC already keeps (agent configs, hook installs and session registrations, the ledger, the budgets
 * file, freeze incidents); nothing is written. Agents AMC has seen in the ledger or in a hook install but that nobody
 * registered are listed apart: an observed name is outside text and never becomes a registered agent on its own.
 */
import { quietStatus, type QuietStatus } from "./quiet.js";
import { agentActivity, NOT_AGENTS } from "../evidence/recordWords.js";
import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { watchedRunId } from "../evidence/workMarks.js";
import { storeKey } from "../evidence/sessionAudit.js";
import { openLedger } from "../ledger/ledger.js";
import { limitSnapshot } from "./limitSnapshot.js";
import { activeFreezeStatus } from "../drift/freezeEngine.js";
import { qualifiedReleases, UNQUALIFIED_RELEASE_MARK } from "../adapters/hookProviders/releaseQualification.js";
import { budgetForAgent, loadBudgetsConfig, type NearestLimit } from "../budgets/budgets.js";
import { readDisplayEvents } from "../budgets/displayEvents.js";
import { foldUsageReport, knownCost } from "../observability/usageReport.js";
import { endOfModel } from "../llm/companyModels.js";
import { readReportedModel } from "../session/reportedModel.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import type { EvidenceEvent } from "../types.js";
import { FREEZE_SCOPE_NOTE } from "./fleetActions.js";
import { pathExists } from "../utils/fs.js";
import { getAgentPaths } from "./paths.js";
import { listAgents, loadAgentConfig, type AgentConfig } from "./registry.js";

const HOOK_PROVIDERS = ["claude-code", "codex", "gemini-cli", "pi", "dsh"] as const;
/** Registration fields that carry the version a runtime reported when its session registered with AMC. */
const VERSION_KEYS: Readonly<Record<string, string>> = { claudeCodeVersion: "claude-code", piVersion: "pi", dshVersion: "dsh" };
/** An observed id longer than this is shown cut short; it is outside text. */
const OBSERVED_ID_MAX = 128;
const COST_NOTE = "Cost is an estimate from the token counts AMC recorded and the model price list (or the cost the provider reported). "
  + "Calls to a model with no price are not known, never counted as zero. Only calls that went through AMC are counted. "
  + "Calls from case-execution sessions (eval suite attempts, judge sessions, the evolve editor and experiment trials) are included.";

interface SetupAi { provider: string; model: string }
interface FleetInventoryRuntime { runtime: string; version: string | null; qualified: boolean | null }
interface FleetInventoryHook { piNotice?: string; provider: string; mode: string | null; state: string; controlVerified: boolean; releaseWarning: string | null }
export interface FleetInventoryCost {
  /** Estimated dollars for the priced calls; null when no call in the window could be priced. */
  estimatedUsd: number | null;
  calls: number;
  /** Calls whose cost is not known (no price for the model, or no usage reported). */
  unknownCalls: number;
}
export interface FleetInventoryRow extends QuietStatus {
  agentId: string;
  agentName: string | null;
  role: string | null;
  domain: string | null;
  primaryTask: string | null;
  lastModel: string | null;
  /** Who was asked for `lastModel`, the name that it gave with its answer (null: none), and the end it announced for that
   *  model when AMC last read its list. Absent where the record or the list does not say. */
  lastProvider?: string;
  lastAnswered?: string | null;
  lastModelEnds?: string | true;
  watchedRuns: number | null;
  limit: { ok: boolean; reasons: string[]; nearest?: NearestLimit } | null;
  registered: boolean;
  /** true while an agent project for it has put nothing to work yet; null when AMC could not read the projects. */
  making: boolean | null;
  /** The AI that the finished Setup of its plan names. Absent without one, and for made-up answers: those are always a person's choice. */
  setupAi?: SetupAi;
  owner: string | null;
  environment: string | null;
  riskTier: string | null;
  runtimes: FleetInventoryRuntime[];
  hooks: FleetInventoryHook[];
  lastSeenTs: number | null;
  /** null when no daily budget applies. `inherited` means it comes from the shared "default" entry. */
  budget: { maxCostUsdPerDay: number | null; maxLlmTokensPerDay: number; inherited: boolean } | null;
  /** null for agents that are not registered (AMC keeps freeze records only for registered agents) or when unreadable. */
  freeze: { active: boolean; incidentIds: string[]; incidents?: ReturnType<typeof activeFreezeStatus>["incidents"] } | null;
  /** null when AMC's records could not be read. */
  cost: FleetInventoryCost | null;
  /** The fleet minimum this agent does not meet yet: an owner, a budget, verified control, a qualified runtime. */
  missing: string[];
}
export interface FleetInventory {
  generatedTs: number;
  costWindow: { since: number; until: number };
  summary: { registered: number; withoutOwner: number; unregistered: number; frozen: number; belowMinimum: number };
  agents: FleetInventoryRow[];
  /** Seen in the ledger or in a hook install, but not registered. */
  unregistered: FleetInventoryRow[];
  /** `cost` is null when any of the owner's agents has a cost AMC could not read: the total is then not known. */
  costByOwner: Array<{ owner: string | null; agents: number; cost: FleetInventoryCost | null }>;
  /** false when AMC's records could not be read: "last seen" is then not known rather than "never". */
  lastSeenKnown: boolean;
  costNote: string;
  /** Why cost could not be read, when it could not. */
  costProblem: string | null;
  freezeScope: string;
}

type RegisteredFacts = Pick<AgentConfig, "id"> & Partial<Pick<AgentConfig, "agentName" | "owner" | "environment" | "riskTier" | "role" | "domain" | "primaryTasks">>;
export interface InventoryFacts {
  now: number;
  costWindow: { since: number; until: number };
  registered: RegisteredFacts[];
  /** null when AMC's records could not be read. */
  events: ReadonlyArray<InventoryEvent> | null;
  hooks: ReadonlyArray<FleetInventoryHook & { agentId: string | null }>;
  quietFor?: (agentId: string, last: number | null) => QuietStatus;
  seen?: Map<string, Seen>;
  /** Agents that somebody still makes; null or absent when the projects could not be read. */
  making?: ReadonlySet<string> | null;
  setupAis?: ReadonlyMap<string, SetupAi>;
  limitFor?: (agentId: string) => FleetInventoryRow["limit"];
  budgetFor: (agentId: string) => FleetInventoryRow["budget"];
  freezeFor: (agentId: string) => FleetInventoryRow["freeze"];
  /** null when cost could not be read at all. */
  costs: Map<string, FleetInventoryCost> | null;
  costProblem?: string | null;
}

/** Outside text on one line for a terminal or a spreadsheet: controls and bidi marks shown, never run; capped. */
export const oneLine = (value: string): string => escapeTerminalControls(value).replace(/[\n\t]/g, " ");
export function plainId(value: string): string {
  const text = oneLine(value);
  return text.length > OBSERVED_ID_MAX ? `${text.slice(0, OBSERVED_ID_MAX)}...` : text;
}

const releaseQualified = (runtime: string, version: string): boolean | null =>
  runtime === "claude-code" || runtime === "pi" ? qualifiedReleases(runtime).includes(version) : null;

type InventoryEvent = Pick<EvidenceEvent, "ts" | "runtime" | "meta_json"> & Partial<Pick<EvidenceEvent, "event_type" | "session_id">>;
type Seen = { model?: { name: string; ts: number; provider?: string; session?: string; answered?: string | null }; watched: Set<string>; lastSeenTs: number; runtimes: Set<string>; versions: Map<string, { version: string; ts: number }> };
function observed(events: Iterable<InventoryEvent>): Map<string, Seen> {
  const seen = new Map<string, Seen>();
  const owners = new Map<string, string>();
  const trials = new Set<string>();
  for (const event of events) {
    let meta: Record<string, unknown>;
    try { meta = JSON.parse(event.meta_json) as Record<string, unknown>; } catch { continue; }
    if (meta === null || typeof meta !== "object") continue;
    const agentId = (event.session_id && owners.get(event.session_id)) ?? meta.agentId;
    if (typeof agentId !== "string" || !agentId.trim() || NOT_AGENTS.has(agentId)) continue;
    if (event.session_id && trials.has(event.session_id)) continue;
    if (event.event_type && excludeFromLiveTraffic({ runtime: event.runtime, event_type: event.event_type }, meta)) {
      if (event.event_type === "session/open" && event.session_id) trials.add(event.session_id);
      continue;
    }
    if (event.event_type === "session/open" && event.session_id) owners.set(event.session_id, agentId);
    if (event.event_type && !agentActivity(event.event_type, meta)) continue;
    const row: Seen = seen.get(agentId) ?? { watched: new Set<string>(), lastSeenTs: 0, runtimes: new Set<string>(), versions: new Map() };
    row.lastSeenTs = Math.max(row.lastSeenTs, event.ts);
    if (event.runtime !== "unknown" && event.runtime !== "any") row.runtimes.add(event.runtime);
    const registration = meta.registration !== null && typeof meta.registration === "object" ? meta.registration as Record<string, unknown> : {};
    for (const [key, runtime] of Object.entries(VERSION_KEYS)) {
      const version = registration[key];
      if (typeof version === "string" && version !== "" && (row.versions.get(runtime)?.ts ?? -1) <= event.ts) row.versions.set(runtime, { version, ts: event.ts });
    }
    const watched = watchedRunId(meta, event.session_id);
    if (typeof watched === "string" && watched) row.watched.add(watched);
    if ((event.event_type === "request/header" || event.event_type === "llm_request" || event.event_type === "llm_response" || meta.codexObservationSchemaVersion !== undefined)
      && typeof meta.model === "string" && (row.model?.ts ?? -1) <= event.ts) row.model = { name: meta.model, ts: event.ts,
        ...(typeof meta.providerId === "string" ? { provider: meta.providerId } : {}), ...(event.session_id ? { session: event.session_id } : {}) };
    const answered = event.event_type === "request/response" ? readReportedModel(meta.reportedModel) : undefined;
    if (answered !== undefined && row.model?.provider === meta.providerId && row.model?.session === event.session_id) row.model = { ...row.model!, answered };
    seen.set(agentId, row);
  }
  return seen;
}

function missingFor(row: Omit<FleetInventoryRow, "missing">): string[] {
  if (!row.registered) return [];
  return [
    row.owner === null ? "an owner" : null,
    row.budget === null ? "a budget" : null,
    // Only in Claude Code and Pi can AMC check that its control holds, so only an agent connected there can lack it.
    row.hooks.some((hook) => hook.provider === "claude-code" || hook.provider === "pi") && !row.hooks.some((hook) => hook.controlVerified) ? "verified control" : null,
    row.runtimes.some((entry) => entry.qualified === false) || row.hooks.some((hook) => hook.releaseWarning !== null) ? "a qualified runtime release" : null
  ].filter((item): item is string => item !== null);
}

function modelWords(model: Seen["model"]): Pick<FleetInventoryRow, "lastProvider" | "lastAnswered" | "lastModelEnds"> {
  if (model?.provider === undefined) return {};
  const ends = endOfModel(model.provider, model.name) ?? (model.answered ? endOfModel(model.provider, model.answered) : null);
  return { lastProvider: model.provider, ...(model.answered === undefined ? {} : { lastAnswered: model.answered }), ...(ends === null ? {} : { lastModelEnds: ends }) };
}

/** Pure assembly of the inventory from facts already read; the caller decides where the facts come from. */
export function assembleFleetInventory(facts: InventoryFacts): FleetInventory {
  const seen = facts.seen ?? observed(facts.events ?? []);
  const registeredIds = new Set(facts.registered.map((agent) => agent.id));
  const row = (agentId: string, config: RegisteredFacts | null): FleetInventoryRow => {
    const found = seen.get(agentId);
    const hooks = facts.hooks.filter((hook) => hook.agentId === agentId).map(({ agentId: _id, ...hook }) => hook);
    const runtimes: FleetInventoryRuntime[] = [];
    const add = (runtime: string, version: string | null): void => {
      if (runtimes.some((entry) => entry.runtime === runtime)) return;
      runtimes.push({ runtime, version, qualified: version === null ? null : releaseQualified(runtime, version) });
    };
    for (const hook of hooks) add(hook.provider, found?.versions.get(hook.provider)?.version ?? null);
    for (const [runtime, value] of found?.versions ?? []) add(runtime, value.version);
    for (const runtime of found?.runtimes ?? []) add(runtime, null);
    const setupAi = facts.setupAis?.get(agentId);
    const base = {
      agentId, agentName: config?.agentName ?? null, registered: config !== null, making: facts.making?.has(agentId) ?? null, ...(setupAi && { setupAi }),
      owner: config?.owner?.trim() ? config.owner.trim() : null,
      environment: config?.environment ?? null, riskTier: config?.riskTier ?? null, runtimes, hooks,
      role: config?.role ?? null, domain: config?.domain ?? null, primaryTask: config?.primaryTasks?.[0] ?? null,
      lastModel: found?.model?.name ?? null, ...modelWords(found?.model), watchedRuns: facts.events === null ? null : found?.watched.size ?? 0,
      limit: facts.limitFor?.(agentId) ?? null,
      ...(facts.quietFor?.(agentId, found?.lastSeenTs ?? null) ?? { quiet: null, quietKnown: true }),
      lastSeenTs: found ? found.lastSeenTs : null,
      budget: config ? facts.budgetFor(agentId) : null,
      freeze: config ? facts.freezeFor(agentId) : null,
      cost: facts.costs === null ? null : facts.costs.get(agentId) ?? { estimatedUsd: null, calls: 0, unknownCalls: 0 }
    };
    return { ...base, missing: missingFor(base) };
  };
  const agents = facts.registered.map((config) => row(config.id, config));
  const unregisteredIds = new Set<string>([...seen.keys()].filter((id) => !registeredIds.has(id)));
  for (const hook of facts.hooks) if (hook.agentId && !registeredIds.has(hook.agentId)) unregisteredIds.add(hook.agentId);
  const unregistered = [...unregisteredIds].sort((a, b) => a.localeCompare(b)).map((id) => row(id, null));
  const byOwner = new Map<string | null, FleetInventory["costByOwner"][number]>();
  for (const agent of agents) {
    const previous = byOwner.get(agent.owner) ?? { owner: agent.owner, agents: 0, cost: { estimatedUsd: null, calls: 0, unknownCalls: 0 } };
    const sum = previous.cost, add = agent.cost;
    byOwner.set(agent.owner, { owner: agent.owner, agents: previous.agents + 1, cost: sum === null || add === null ? null : {
      calls: sum.calls + add.calls, unknownCalls: sum.unknownCalls + add.unknownCalls,
      estimatedUsd: add.estimatedUsd === null ? sum.estimatedUsd : (sum.estimatedUsd ?? 0) + add.estimatedUsd } });
  }
  return {
    generatedTs: facts.now, costWindow: facts.costWindow,
    summary: { registered: agents.length, withoutOwner: agents.filter((agent) => agent.owner === null).length, unregistered: unregistered.length,
      frozen: agents.filter((agent) => agent.freeze?.active === true).length, belowMinimum: agents.filter((agent) => agent.missing.length > 0).length },
    agents, unregistered, lastSeenKnown: facts.events !== null,
    costByOwner: [...byOwner.values()].sort((a, b) => (a.owner === null ? 1 : b.owner === null ? -1 : a.owner.localeCompare(b.owner))),
    costNote: COST_NOTE, costProblem: facts.costProblem ?? null, freezeScope: FREEZE_SCOPE_NOTE
  };
}

/** Per-agent cost from verified native rows: the fold `amc usage --by agent --include-eval` uses (spend, like budgets, counts case executions). */
function costsByAgent(rows: EvidenceEvent[], since: number, until: number): Map<string, FleetInventoryCost> {
  const report = foldUsageReport(rows, { since, until, by: "agent", includeEval: true }, "signed-rows (unanchored)");
  return new Map(report.buckets.map((bucket) => {
    const { usd, unknownRequests } = knownCost(bucket);
    return [bucket.key, { estimatedUsd: usd, calls: bucket.requests, unknownCalls: unknownRequests }];
  }));
}

/** What the record says about one Setup, in its order: it was carried out (with its answers), or its sign-off was given, refused or sent back with changes to make. */
type SetupEvent = { kind: "STEP" | "GATE_CONSUMED" | "GATE_DECIDED" | "CHANGES_REQUESTED"; setup: string | null };
/** The answers of the last Setup that was carried out after its plan got a yes, and that nobody refused or sent back at its sign-off. */
function finishedSetup(events: readonly SetupEvent[]): string | null {
  let before: string | null = null, last: string | null = null, refused = false;
  for (const { kind, setup } of events) {
    if (kind === "STEP") [before, last, refused] = [refused ? before : last, setup, false];
    else refused = kind !== "GATE_CONSUMED";
  }
  return refused ? before : last;
}

/**
 * Who is still being made, which AI its finished Setup names, and nothing else about the plan: only its members, owners and auditors may read that.
 * The answers of a draft stay in the plan: until a newer Setup is finished, the last finished one counts. Whoever may chat with the agent has to
 * know which AI answers, so the list names it.
 */
async function fromPlans(workspace: string): Promise<Pick<InventoryFacts, "making" | "setupAis">> {
  try {
    const { parseProvider } = await import("../a4/spec/providerAnswer.js");
    const ledger = openLedger(workspace, { readonly: true, existingOnly: true });
    try {
      const rows = ledger.db.prepare("SELECT project_id, agent_id, deployed_release_id FROM a4_projects WHERE stage <> 'retired'")
        .all() as Array<{ project_id: string; agent_id: string; deployed_release_id: string | null }>;
      const events = ledger.db.prepare(`SELECT t.kind, r.spec_json AS setup FROM a4_transitions t
        LEFT JOIN a4_revisions r ON t.kind = 'STEP' AND r.project_id = t.project_id AND r.revision_no = t.revision_no
        LEFT JOIN a4_gates g ON t.kind <> 'STEP' AND g.gate_id = json_extract(t.body_json, '$.gateId')
        WHERE t.project_id = ? AND t.stage = 'assemble' AND (t.kind = 'STEP' AND json_extract(t.body_json, '$.to') = 'built' OR g.gate = 'completion'
          AND (t.kind IN ('GATE_CONSUMED', 'CHANGES_REQUESTED') OR t.kind = 'GATE_DECIDED' AND json_extract(t.body_json, '$.decision') = 'DENY')) ORDER BY t.seq`);
      return { making: new Set(rows.filter((row) => row.deployed_release_id === null).map((row) => row.agent_id)),
        setupAis: new Map(rows.flatMap((row) => {
          try {
            const { answers = [] } = JSON.parse(finishedSetup(events.all(row.project_id) as SetupEvent[]) ?? "{}") as { answers?: Array<{ questionId: string; value: unknown }> };
            const ai = parseProvider(answers.find(({ questionId }) => questionId === "providers")?.value);
            return ai?.model ? [[row.agent_id, { provider: ai.provider, model: ai.model }] as const] : [];
          } catch { return []; } // one plan that AMC cannot read names no AI, and the others still do
        })) };
    } finally { ledger.close(); }
  } catch { return { making: null }; }
}

const observations = new Map<string, { stamp: string; seen: Map<string, Seen> }>();

/** Reads the facts from the workspace and assembles the inventory. Reads only; nothing is written. */
export async function buildFleetInventory(workspace: string, options: { light?: boolean; now?: number; costWindowMs?: number } = {}): Promise<FleetInventory> {
  const now = options.now ?? Date.now();
  const costWindow = { since: now - (options.costWindowMs ?? 30 * 86_400_000), until: now };
  const load = (id: string): RegisteredFacts => { try { return loadAgentConfig(workspace, id); } catch { return { id }; } };
  const registered: RegisteredFacts[] = listAgents(workspace).map((entry) => load(entry.id));
  // The workspace's own agent ("default", at the top of .amc) is listed when it has a config; when it only shows up in
  // AMC's records it is added below, never offered as an unregistered agent.
  if (!registered.some((agent) => agent.id === "default") && pathExists(getAgentPaths(workspace, "default").agentConfig)) registered.unshift(load("default"));
  const stamp = storeKey(workspace);
  const cached = observations.get(workspace);
  let seen = cached?.stamp === stamp ? cached.seen : undefined;
  let costs: Map<string, FleetInventoryCost> | null = null;
  let costProblem: string | null = null;
  let rows: EvidenceEvent[] | undefined;
  if (!seen || !options.light) {
    try {
      rows = readDisplayEvents(workspace);
      if (!seen) {
        seen = observed(rows);
        if (observations.size >= 16) observations.delete(observations.keys().next().value!);
        observations.set(workspace, { stamp, seen });
      }
      if (!options.light) costs = costsByAgent(rows, costWindow.since, costWindow.until);
    } catch {
      if (!rows) seen = undefined;
      costProblem = "AMC could not check its records. Cost is unknown.";
    }
  }
  const hooks: Array<FleetInventoryHook & { agentId: string | null }> = [];
  const { getHookIntegrationStatus } = await import("../adapters/hookIntegration.js");
  for (const provider of HOOK_PROVIDERS) {
    try {
      const status = getHookIntegrationStatus({ workspace, provider, readonly: true });
      if (status.state === "not-installed") continue;
      const claim = status.governance?.claim ?? null;
      hooks.push({ agentId: status.agentId, provider, mode: status.mode, state: status.state,
        ...(provider === "pi" && status.state === "installed" && status.mode === "control" && status.governance &&
          claim !== "enforced_at_pi_tool_call" ? { piNotice: status.governance.note } : {}),
        controlVerified: status.state === "installed" && (claim === "enforced_at_claude_code_pretooluse" || claim === "enforced_at_pi_tool_call"),
        releaseWarning: status.issues.find((issue) => issue.includes(UNQUALIFIED_RELEASE_MARK)) ?? null });
    } catch { /* an unreadable hook install is reported by `amc connect hooks status`; the inventory leaves it out */ }
  }
  let budgets: ReturnType<typeof loadBudgetsConfig> | null = null;
  try { budgets = loadBudgetsConfig(workspace); } catch { budgets = null; }
  if (!registered.some((agent) => agent.id === "default")
    && (hooks.some((hook) => hook.agentId === "default") || seen?.has("default"))) registered.unshift({ id: "default" });
  let limits: ReturnType<typeof limitSnapshot> | undefined;
  if (seen && storeKey(workspace) === stamp) {
    try { limits = limitSnapshot(workspace, registered.map(agent => agent.id), now, rows); } catch { /* Limits unavailable. */ }
  }
  return assembleFleetInventory({
    now, costWindow, registered, events: seen ? [] : null, seen, hooks, costs, costProblem, ...await fromPlans(workspace),
    quietFor: (id, last) => quietStatus(workspace, id, last, now),
    limitFor: id => {
      const status = limits?.statuses.get(id);
      return status ? { ok: status.ok, reasons: [...status.reasons], ...(status.nearest ? { nearest: status.nearest } : {}) } : null;
    },
    budgetFor: (agentId) => {
      const budget = budgets ? budgetForAgent(budgets, agentId) : null;
      return budget && budgets ? { maxCostUsdPerDay: budget.daily.maxCostUsd ?? null, maxLlmTokensPerDay: budget.daily.maxLlmTokens,
        inherited: !Object.hasOwn(budgets.budgets.perAgent, agentId) } : null;
    },
    freezeFor: (agentId) => {
      try {
        const status = activeFreezeStatus(workspace, agentId);
        return { active: status.active, incidentIds: status.incidentIds, incidents: status.incidents };
      } catch { return null; }
    }
  });
}
