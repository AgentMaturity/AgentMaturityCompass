/**
 * `amc usage` (SH-OBS-02): usage and cost across native sessions, from verified signed rows, with unknowns kept unknown.
 *
 * Folding is per request: each `request/header` is paired with its settlement and classified by the same projections
 * `amc session show` uses (`projectNativeRunUsage`, which carries `projectNativeCost`), on that pair alone. A request is
 * attributed to a bucket by its header timestamp, so a session that crosses midnight or switches model lands in the
 * right buckets. A bucket that holds an invalid request claims no token total and an invalid cost projection.
 */
import type { NativeRunUsage, NativeUsageMetric } from "../agent/nativeRunUsage.js";
import { projectNativeRunUsage } from "../agent/nativeRunUsage.js";
import { budgetMeta, budgetSessionOwners, localDayStart } from "../budgets/nativeBudgetUsage.js";
import { foldNativeRequestCosts, type NativeCostProjection } from "../budgets/nativeCostProjection.js";
import { readDisplayEvents } from "../budgets/displayEvents.js";
import { nearestRank } from "../experiments/stats.js";
import { IN_ITS_CLOUD, UNPAID_PROVIDERS } from "../llm/studioProviders.js";
import { verifyMonitorTrustRoot } from "../persistence/sessionStoreVerification.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { projectsOfChats, type ProjectsOfChats } from "../session/chatProjects.js";
import type { EvidenceEvent } from "../types.js";

type UsageBucketKey = "day" | "session" | "model" | "provider" | "agent" | "project";
const TOKEN_FIELDS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "reasoningTokens"] as const;
type TokenField = typeof TOKEN_FIELDS[number];

interface UsageReportOptions {
  readonly workspace: string;
  readonly since: number;
  readonly until: number;
  readonly by: UsageBucketKey;
  readonly agentId?: string;
  /** Day buckets in UTC instead of the local calendar day budgets use. */
  readonly utc?: boolean;
  readonly expectedMonitorFingerprint?: string;
  /** Count requests from case-execution sessions too (left out by default). */
  readonly includeEval?: boolean;
  /** For `project`: the project of each record of the person's chats (src/session/chatProjects.ts). Other records are left out. */
  readonly projects?: ProjectsOfChats;
}

interface UsageBucket {
  readonly key: string;
  readonly requests: number;
  readonly syntheticRequests: number;
  readonly reportedRequests: number;
  readonly unreportedRequests: number;
  readonly failedRequests: number;
  readonly pendingRequests: number;
  readonly invalidRequests: number;
  /** Requests without a price that nobody pays by use: the AI runs on this computer, or a plan covers it. `cost` counts them as unknown. */
  readonly unpaidRequests: number;
  /** Null observed tokens mean "not reported", never zero. */
  readonly tokens: Readonly<Record<TokenField, NativeUsageMetric>>;
  readonly cost: NativeCostProjection;
  readonly latency: { readonly p50Ms: number | null; readonly p95Ms: number | null; readonly measuredRequests: number };
}

export interface UsageReport {
  readonly schema: "amc.usage-report/v2";
  readonly by: UsageBucketKey;
  readonly window: { readonly since: number; readonly until: number; readonly dayBasis: "local" | "utc" };
  readonly verification: "signed-rows (anchored)" | "signed-rows (unanchored)";
  readonly buckets: readonly UsageBucket[];
  readonly totals: UsageBucket;
  /** Requests in the window and agent filter that were left out; zero with `includeEval`. */
  readonly excluded: { readonly requests: number; readonly reason: "case-execution" };
  /** Only by project: what these numbers cover, and the requests of all other chats, which are not in them. */
  readonly ownChats?: { readonly notes: readonly string[]; readonly otherRequests: number };
}

/**
 * HL-17: a row written by a case execution (every row of a session opened through the experiments' trial runner carries
 * the `caseExecution` stamp). The one predicate `amc usage` and `amc trace query` leave such rows out by.
 */
export function carriesCaseExecution(row: EvidenceEvent): boolean {
  return budgetMeta(row).caseExecution !== undefined;
}

interface FoldedRequest {
  readonly key: string;
  readonly unpaid: boolean;
  readonly usage: NativeRunUsage;
  readonly durationMs: number | null;
}

function dayKey(ts: number, utc: boolean): string {
  if (utc) return new Date(ts).toISOString().slice(0, 10);
  const date = new Date(localDayStart(ts));
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function bucketOf(key: string, folded: readonly FoldedRequest[]): UsageBucket {
  const invalid = folded.some((request) => request.usage.status === "invalid");
  const tokens = Object.fromEntries(TOKEN_FIELDS.map((field) => [field, { observedTokens: null as number | null, reportedRequests: 0 }])) as Record<TokenField, { observedTokens: number | null; reportedRequests: number }>;
  let synthetic = 0, reported = 0, unreported = 0, failed = 0, pending = 0;
  const durations: number[] = [];
  for (const { usage, durationMs } of folded) {
    synthetic += usage.syntheticRequests; reported += usage.reportedRequests; unreported += usage.unreportedRequests; pending += usage.pendingRequests;
    if (usage.requestReports?.[0]?.outcome === "failed") failed += 1;
    if (durationMs !== null) durations.push(durationMs);
    if (invalid) continue;
    for (const field of TOKEN_FIELDS) {
      const metric = usage.totals[field];
      if (metric.observedTokens === null) continue;
      tokens[field].observedTokens = (tokens[field].observedTokens ?? 0) + metric.observedTokens;
      tokens[field].reportedRequests += metric.reportedRequests;
    }
  }
  return { key, requests: folded.length, syntheticRequests: synthetic, reportedRequests: reported, unreportedRequests: unreported, failedRequests: failed, pendingRequests: pending,
    invalidRequests: folded.filter((request) => request.usage.status === "invalid").length, unpaidRequests: folded.filter((request) => request.unpaid).length, tokens,
    cost: foldNativeRequestCosts(folded.flatMap((request) => request.usage.cost?.requests ?? []), invalid),
    latency: { p50Ms: durations.length ? nearestRank(durations, 0.5) : null, p95Ms: durations.length ? nearestRank(durations, 0.95) : null, measuredRequests: durations.length } };
}

/** What is known of a cost. Nothing to pay is 0. A missing price is null and never 0. */
export function knownCost({ cost, requests, unpaidRequests }: UsageBucket): { readonly usd: number | null; readonly unknownRequests: number } {
  return { usd: cost.attributedSubtotalUsd ?? (requests > 0 && unpaidRequests === requests ? 0 : null), unknownRequests: cost.unknownRequests - unpaidRequests + cost.partialRequests };
}

/** Pure fold over already-verified rows; `buildUsageReport` reads and verifies them first. */
export function foldUsageReport(rows: readonly EvidenceEvent[], options: Omit<UsageReportOptions, "workspace" | "expectedMonitorFingerprint">, verification: UsageReport["verification"]): UsageReport {
  const owners = budgetSessionOwners(rows);
  const headers = new Map<string, string>();
  for (const row of rows) {
    if (row.event_type !== "request/header") continue;
    if (!owners.has(row.session_id) || headers.has(row.id)) throw new Error("Could not identify a unique request and its agent.");
    headers.set(row.id, row.session_id);
  }
  const settlements = new Map<string, EvidenceEvent>();
  for (const row of rows) {
    if (row.event_type !== "request/response" && row.event_type !== "request/failure") continue;
    const headerId = budgetMeta(row).headerEventId;
    if (typeof headerId !== "string" || headers.get(headerId) !== row.session_id || settlements.has(headerId)) {
      throw new Error("Could not match the answer to a single request in this chat.");
    }
    settlements.set(headerId, row);
  }
  const folded: FoldedRequest[] = [];
  let excluded = 0, others = 0;
  for (const header of rows) {
    if (header.event_type !== "request/header" || header.ts < options.since || header.ts > options.until) continue;
    const agent = owners.get(header.session_id) ?? null;
    if (agent === null || (options.agentId !== undefined && agent !== options.agentId)) continue;
    if (options.includeEval !== true && carriesCaseExecution(header)) { excluded += 1; continue; }
    if (options.by === "project" && !options.projects?.bySession.has(header.session_id)) { others += 1; continue; }
    const settled = settlements.get(header.id);
    const usage = projectNativeRunUsage(settled ? [header, settled] : [header], header.session_id);
    const parsed = parseRequestHeaderMeta(header.meta_json);
    const settledMeta = settled ? budgetMeta(settled) : {};
    const durationMs = typeof settledMeta.durationMs === "number" && Number.isFinite(settledMeta.durationMs) && settledMeta.durationMs >= 0 ? settledMeta.durationMs : null;
    const key = options.by === "day" ? dayKey(header.ts, options.utc === true) : options.by === "session" ? header.session_id : options.by === "agent" ? agent : options.by === "project" ? options.projects!.bySession.get(header.session_id)!
      : options.by === "provider" ? parsed?.providerId ?? "(invalid header)" : parsed ? `${parsed.providerId}/${parsed.model}` : "(invalid header)";
    const unpaid = parsed !== null && UNPAID_PROVIDERS.has(parsed.providerId) && !IN_ITS_CLOUD.test(parsed.model) && usage.cost?.status === "unavailable";
    folded.push({ key, unpaid, usage, durationMs });
  }
  const groups = new Map<string, FoldedRequest[]>();
  for (const request of folded) {
    const group = groups.get(request.key);
    if (group) group.push(request);
    else groups.set(request.key, [request]);
  }
  const buckets = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, members]) => bucketOf(key, members));
  return { schema: "amc.usage-report/v2", by: options.by, window: { since: options.since, until: options.until, dayBasis: options.utc ? "utc" : "local" },
    verification, buckets, totals: bucketOf("total", folded), excluded: { requests: excluded, reason: "case-execution" },
    ...(options.by === "project" ? { ownChats: { notes: [...options.projects?.notes ?? [], ...PROJECT_NOTES], otherRequests: others } } : {}) };
}
const PROJECT_NOTES = ["Only the chats in your own list count here, not those of other people and not deleted ones.", "The project names are your own marks. The signed record does not hold them."];

/**
 * Read every native row through the verified budget reader (chain, signatures, envelopes, seals: fails closed with
 * `BudgetEvidenceIntegrityError`), pin the monitor key when a fingerprint is given, then fold.
 */
export function buildUsageReport(options: UsageReportOptions): UsageReport {
  const { rows, verification } = readVerifiedNativeRows(options.workspace, options.expectedMonitorFingerprint);
  if (options.by !== "project") return foldUsageReport(rows, options, verification);
  const agents = [...budgetSessionOwners(rows).values()].filter(agent => agent !== null);
  return foldUsageReport(rows, { ...options, projects: projectsOfChats(options.workspace, agents) }, verification);
}

/** The folder does not use the key that --expect-monitor names: it has another one, or none. */
export class OtherMonitorKeyError extends Error {}

/** The verified read `amc usage` and `amc trace query` share: every row checked by the budget reader, then the monitor pin. */
export function readVerifiedNativeRows(workspace: string, expectedMonitorFingerprint?: string): { rows: EvidenceEvent[]; verification: UsageReport["verification"] } {
  const rows = readDisplayEvents(workspace);
  const errors: string[] = [];
  const root = verifyMonitorTrustRoot(workspace, expectedMonitorFingerprint ?? null, errors);
  if (errors.length > 0) throw new OtherMonitorKeyError(`monitor key did not verify against the pin: ${errors.join("; ")}`);
  return { rows, verification: root.anchored ? "signed-rows (anchored)" : "signed-rows (unanchored)" };
}

const long = (count: number): string => count.toLocaleString("en-US");
const many = (count: number, word: string): string => `${long(count)} ${word}${count === 1 ? "" : "s"}`;
const usd = (value: number | null): string => value === null ? "nothing" : `$${value.toFixed(6)}`;
const tok = (metric: NativeUsageMetric): string => metric.observedTokens === null ? "not reported" : `${long(metric.observedTokens)} (${many(metric.reportedRequests, "request")})`;
const seconds = (ms: number): string => many(Number((ms / 1000).toFixed(3)), "second");

/** Two answers side by side say something about a model only after some of them. The page Connections keeps the same limit. */
const FEW_CHOICES = 5;

/** `taken`: how often people took the answer of a model when two answered; null when the record of it does not check out. */
export function renderUsageReport(report: UsageReport, taken?: ReadonlyMap<string, { readonly asked: number; readonly taken: number }> | null): string {
  const utc = report.window.dayBasis === "utc";
  const at = (ts: number): string => new Date(ts).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "medium", ...(utc ? { timeZone: "UTC" } : {}) });
  const lines = [
    `Use of AI by ${report.by}, from ${at(report.window.since)} to ${at(report.window.until)} (${utc ? "UTC" : "the clock of this computer"})`
  ];
  const render = ({ key, tokens, cost, latency: { p50Ms, p95Ms, measuredRequests }, ...counts }: UsageBucket): void => {
    lines.push(`  ${key === "(invalid header)" ? "(damaged record)" : key}`);
    lines.push(`    Requests: ${long(counts.requests)}. The AI reported its tokens for ${long(counts.reportedRequests)} and not for ${long(counts.unreportedRequests)}. To the practice AI of AMC: ${long(counts.syntheticRequests)}. Failed: ${long(counts.failedRequests)}. Without an answer on record: ${long(counts.pendingRequests)}.`);
    if (counts.invalidRequests > 0) lines.push(`    Tokens and cost: not shown, because the record of ${many(counts.invalidRequests, "request")} is damaged.`);
    else {
      lines.push(`    Tokens in: ${tok(tokens.inputTokens)}; out: ${tok(tokens.outputTokens)}; read from the cache: ${tok(tokens.cacheReadTokens)}; written to the cache: ${tok(tokens.cacheWriteTokens)}`);
      const unknown = cost.unknownRequests - counts.unpaidRequests, unpaid = counts.unpaidRequests > 0 ? ` ${many(counts.unpaidRequests, "request")} cost nothing.` : "";
      lines.push(counts.unpaidRequests === counts.requests ? "    Cost: none. The AI runs on this computer, or a plan covers it."
        : cost.status === "unavailable" ? `    Cost: not known.${unpaid}`
        : `    Cost: ${usd(cost.reportedSubtotalUsd)} reported by the AI company, ${usd(cost.estimatedSubtotalUsd)} by the price list of AMC. ${unknown + cost.partialRequests === 0 ? "This covers every request." : `This is not the whole cost. Requests with only a part of their cost: ${cost.partialRequests}. Requests without a known cost: ${unknown}.`}${unpaid}`);
    }
    lines.push(`    Time for an answer: ${p50Ms === null || p95Ms === null ? "not measured" : `half within ${seconds(p50Ms)}, 95 of 100 within ${seconds(p95Ms)} (measured for ${many(measuredRequests, "request")})`}`);
  };
  const choice = (key: string): string => {
    const { asked, taken: times } = taken?.get(key) ?? { asked: 0, taken: 0 };
    return taken === null ? "AMC cannot check the record of it" : asked < FEW_CHOICES ? "Too few to say" : `${times} of ${asked}`;
  };
  const none = report.buckets.length === 0;
  if (none) lines.push("  No request of AMC's own chats and tasks falls in this time.");
  for (const bucket of report.buckets) {
    render(bucket);
    if (taken !== undefined) lines.push(`    taken when two AIs answered: ${choice(bucket.key)}`);
  }
  if (!none) {
    lines.push("  ---");
    render(report.totals);
    if (taken !== undefined) lines.push("  Taken counts the choices of everybody in this workspace. It does not say which AI is better for others.");
  }
  if (report.excluded.requests > 0) lines.push(`  Left out ${many(report.excluded.requests, "request")} of test runs (eval suites, the AI that judges answers, the editor of amc evolve and trials of experiments). --include-eval counts them.`);
  if (report.ownChats && report.ownChats.otherRequests > 0) lines.push(`  Not in these numbers: ${many(report.ownChats.otherRequests, "request")} of other chats.`);
  for (const note of report.ownChats?.notes ?? []) lines.push(`  ${note}`);
  if (!none) lines.push("  Web searches and pictures that a company charges for are not in these numbers.", "  Not reported does not mean zero. The price list of AMC gives an estimate, and the bill of the AI company is what counts. A failed request keeps the tokens that the AI reported for it.");
  lines.push(`  AMC checked the signature of every record behind these numbers with the key ${report.verification === "signed-rows (anchored)" ? "that --expect-monitor names."
    : "in this folder. To compare that key with one that you wrote down elsewhere, use --expect-monitor."}`);
  return lines.join("\n");
}
