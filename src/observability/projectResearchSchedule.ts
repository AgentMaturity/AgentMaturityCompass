import { projectStateCheckpoint } from "./protectedProjectState.js";
import { z } from "zod";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { verifyPublishedTraceExample } from "../casebooks/traceCaseReview.js";
import { readDatasetRevision } from "../eval/datasetRevisions.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir, readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { hasProjectTraceGrant } from "../watch/projectTraceGrants.js";
import { projectionFilters } from "../watch/traceProjection.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { researchProjectCosts } from "./projectCostResearch.js";
import { metricScope } from "./projectTraceMetrics.js";
import { runProjectTraceResearch } from "./projectTraceResearch.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.number().int().safe().nonnegative();
const definition = metricScope
  .extend({
    job: z.enum(["triage", "dataset-coverage", "evaluator-health", "cost-anomaly"]),
    firstWindowStartMs: time,
    windowMs: z
      .number()
      .int()
      .min(1000)
      .max(7 * 86400000),
    maxWindows: z.number().int().min(1).max(32),
    maxReceipts: z.number().int().min(0).max(256),
    traffic: z.enum(["synthetic_example", "unclassified", "all-recorded"]),
    expectedKinds: z.array(projectionFilters.shape.kind.unwrap()).min(1).max(12).optional(),
    dataset: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)
      .optional(),
    revision: digest.optional(),
    onlineJobId: digest.optional(),
    increasePercent: z.number().int().min(1).max(10000).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    const coverage = s.job === "dataset-coverage",
      cost = s.job === "cost-anomaly";
    if (
      coverage !== Boolean(s.dataset) ||
      coverage !== Boolean(s.revision) ||
      coverage !== Boolean(s.expectedKinds) ||
      (s.job === "evaluator-health") !== Boolean(s.onlineJobId) ||
      (!cost && s.increasePercent !== undefined) ||
      cost !== (s.traffic === "all-recorded") ||
      (cost && s.firstWindowStartMs < s.windowMs) ||
      !Number.isSafeInteger(s.firstWindowStartMs + s.windowMs * s.maxWindows)
    )
      ctx.addIssue({
        code: "custom",
        message: "Use the scope, time range and options for this research job.",
      });
  });
type Spec = z.infer<typeof definition>;
type Credential = { workspace: string; session: string };
type Observation = {
  toMs: number;
  at: number;
  actor: string;
  tool: string;
  state: string;
  examined: number;
  reportSha256: string;
  findings: unknown[];
  proposalId: string | null;
  decision: { outcome: "accepted" | "dismissed"; actor: string; at: number; reason: string } | null;
};
type State = {
  schema: "amc.project-research-schedule/v1";
  id: string;
  workspaceId: string;
  creator: string;
  spec: Spec;
  cancelled: { at: number; actor: string } | null;
  observations: Observation[];
};
const base = ".amc/project-research/schedules",
  kind = "observability-lane";
const hash = (v: unknown) => sha256Hex(canonicalize(v));
const identity = (s: Pick<State, "schema" | "workspaceId" | "creator" | "spec">) =>
  hash([s.schema, s.workspaceId, s.creator, s.spec]);
const path = (id: string) => base + "/" + digest.parse(id) + ".json";
const maxFileBytes = 4 * 1024 * 1024;

function access(ctx: Credential, spec: Spec, creator?: string, ownerOnly = false) {
  const actor = localObservabilityPrincipal(ctx.workspace, ctx.session);
  const owner = actor.roles.includes("OWNER");
  if (
    !owner &&
    (ownerOnly ||
      spec.job === "cost-anomaly" ||
      spec.job === "dataset-coverage" ||
      !actor.roles.includes("OPERATOR") ||
      (creator && creator !== actor.userId) ||
      !hasProjectTraceGrant(ctx.workspace, {
        subjectUserId: actor.userId,
        agentId: spec.agentId,
        projectId: spec.projectId,
      }))
  )
    throw Error("Research schedule unavailable to this operator.");
  return actor.userId;
}
function load(ctx: Credential, id: string, recover = false): State | null {
  const control = projectStateCheckpoint(ctx.workspace, "research", id);
  const head = control.read(recover).payload;
  if (head) control.verify(path(id), path(id) + ".pending", head.sha256, maxFileBytes, recover);
  const bytes = readContainedOrNull(ctx.workspace, path(id), maxFileBytes);
  if (!bytes) return null;
  if (!head) throw Error("Historical research snapshot lacks a protected checkpoint. Create a schedule with a new first window.");
  const { state, signature } = parseCanonicalJson(bytes) as { state: State; signature: ArtifactSignature };
  if (
    state.schema !== "amc.project-research-schedule/v1" ||
    state.workspaceId !== workspaceIdFromDirectory(ctx.workspace) ||
    state.id !== id ||
    identity(state) !== id ||
    !verifyArtifactBytesSignature({
      workspace: ctx.workspace,
      artifactKind: kind,
      bytes: Buffer.from(canonicalize(state)),
      signature,
    })
  )
    throw Error("Research schedule failed verification.");
  access(ctx, state.spec, state.creator);
  return state;
}
function requireState(ctx: Credential, id: string) {
  const state = load(ctx, id);
  if (!state) throw Error("Research schedule unavailable to this operator.");
  return state;
}
function locked<T>(ctx: Credential, id: string, operation: () => Promise<T>) {
  return withControlFileLockAsync({
    root: ensureContainedDir(ctx.workspace, base),
    name: digest.parse(id),
    operation: async () => { load(ctx, id, true); return operation(); },
  });
}
async function save(ctx: Credential, state: State, check: () => void) {
  const bytes = Buffer.from(canonicalize(state));
  const signature = await signArtifactBytesAsync({ workspace: ctx.workspace, artifactKind: kind, bytes });
  check();
  const output = Buffer.from(canonicalize({ state, signature }));
  if (output.length > maxFileBytes) throw Error("Research history exceeds its byte limit.");
  const control = projectStateCheckpoint(ctx.workspace, "research", state.id), previous = control.read();
  await control.publish({ previous, sequence: previous.revision + 1, target: path(state.id),
    staged: path(state.id) + ".pending", maxBytes: maxFileBytes, bytes: output,
    check: () => { check(); load(ctx, state.id); } });
}
const nextEnd = (state: State) =>
  state.spec.firstWindowStartMs + (state.observations.length + 1) * state.spec.windowMs;
function status(state: State) {
  const remaining = state.spec.maxWindows - state.observations.length;
  return {
    ...state,
    remaining,
    externalCostUsd: 0,
    nextWindowEndMs: !state.cancelled && remaining ? nextEnd(state) : null,
  };
}
export const researchScheduleStatus = (ctx: Credential, id: string) => status(requireState(ctx, id));
export async function createResearchSchedule(ctx: Credential, raw: unknown) {
  const spec = definition.parse(raw),
    creator = access(ctx, spec);
  const seed = {
    schema: "amc.project-research-schedule/v1" as const,
    workspaceId: workspaceIdFromDirectory(ctx.workspace),
    creator,
    spec,
  };
  const id = identity(seed);
  return locked(ctx, id, async () => {
    const old = load(ctx, id);
    if (old) return status(old);
    const state: State = { ...seed, id, cancelled: null, observations: [] };
    await save(ctx, state, () => {
      if (access(ctx, spec) !== creator) throw Error("Research identity changed.");
    });
    return status(state);
  });
}

const evidenceSource = z.object({
  workspaceId: z.string(),
  projectId: z.string(),
  agentId: z.string(),
  leaseId: z.string(),
  eventId: z.string(),
  eventHash: digest,
});
const citation = evidenceSource
  .omit({ workspaceId: true })
  .extend({ traceId: z.string(), spanId: z.string() });
const coverageRow = z.object({ kind: z.string(), count: z.number(), citations: z.array(citation) });
function uncoveredCases(ctx: Credential, spec: Spec, findings: unknown[]) {
  const snapshot = readDatasetRevision(ctx.workspace, spec.dataset!, spec.revision!, {
    maxFiles: 128,
    maxBytes: 8 * 1024 * 1024,
  });
  const selected = findings.map((x) => coverageRow.parse(x));
  const wanted = new Set(selected.flatMap((x) => x.citations.map((c) => c.eventId)));
  const reviewed = new Set<string>();
  for (const example of snapshot.dataset.cases) {
    const meta = z.object({ source: evidenceSource }).safeParse(example.evidence);
    if (!meta.success) continue;
    const source = meta.data.source;
    if (
      !wanted.has(source.eventId) ||
      source.workspaceId !== workspaceIdFromDirectory(ctx.workspace) ||
      source.projectId !== spec.projectId ||
      source.agentId !== spec.agentId
    )
      continue;
    verifyPublishedTraceExample(ctx.workspace, ctx.session, spec.dataset!, example);
    reviewed.add(hash([source.leaseId, source.eventId, source.eventHash]));
  }
  return selected.flatMap((row) => {
    const missing = row.citations.filter((c) => !reviewed.has(hash([c.leaseId, c.eventId, c.eventHash])));
    return missing.length
      ? [
          {
            kind: row.kind,
            observed: row.count,
            sampled: row.citations.length,
            missingReviewedExamples: missing.length,
            datasetRevision: snapshot.revision,
            citations: missing,
          },
        ]
      : [];
  });
}
async function observe(ctx: Credential, spec: Spec, toMs: number, signal?: AbortSignal) {
  const query = {
    agentId: spec.agentId,
    projectId: spec.projectId,
    fromMs: toMs - spec.windowMs,
    untilMs: toMs,
    maxReceipts: spec.maxReceipts,
  };
  if (spec.job === "cost-anomaly") {
    const report = await researchProjectCosts(
      ctx.workspace,
      { ...query, traffic: "all-recorded", increasePercent: spec.increasePercent },
      ctx.session,
      signal
    );
    return {
      tool: report.tool,
      state: report.state,
      examined: "examined" in report ? report.examined ?? 0 : 0,
      reportSha256: hash(report),
      findings: report.findings as unknown[],
    };
  }
  if (spec.traffic === "all-recorded") throw Error("Select the eligible trace traffic class.");
  const report = await runProjectTraceResearch(
    ctx.workspace,
    {
      ...query,
      traffic: spec.traffic,
      job: spec.job === "dataset-coverage" ? "coverage" : spec.job,
      expectedKinds: spec.expectedKinds,
      onlineJobId: spec.onlineJobId,
    },
    { signal, sessionTokenFile: ctx.session, boundLedgerVerification: true }
  );
  let findings: unknown[] = [];
  if (report.state === "complete") {
    if (spec.job === "dataset-coverage") findings = uncoveredCases(ctx, spec, report.findings);
    else if (spec.job === "evaluator-health")
      findings = report.findings.filter(
        (x) => "otherOutcomes" in x && x.otherOutcomes > 0 && x.citations.length
      );
    else findings = report.findings;
  }
  return {
    tool: report.tool,
    state: report.state,
    examined: report.examined,
    reportSha256: hash(report),
    findings,
  };
}
export async function tickResearchSchedule(ctx: Credential, id: string, toMs: number, signal?: AbortSignal) {
  time.parse(toMs);
  const initial = await locked(ctx, id, async () => requireState(ctx, id));
  const previous = initial.observations.find((r) => r.toMs === toMs);
  if (previous) return previous;
  if (initial.cancelled || !status(initial).remaining || nextEnd(initial) !== toMs || toMs > Date.now())
    throw Error("Select the next completed window of an active research schedule.");
  const by = access(ctx, initial.spec, initial.creator);
  if (by !== initial.creator) throw Error("Run using the schedule creator’s session.");
  const report = await observe(ctx, initial.spec, toMs, signal);
  return locked(ctx, id, async () => {
    const current = requireState(ctx, id);
    const completed = current.observations.find((r) => r.toMs === toMs);
    if (completed) return completed;
    if (current.cancelled || signal?.aborted || report.state === "cancelled")
      throw Error("Research run cancelled.");
    const check = () => {
      if (signal?.aborted || access(ctx, current.spec, current.creator) !== by)
        throw Error("Research run cancelled or identity changed.");
    };
    const proposalId = report.findings.length ? hash([id, toMs, report.reportSha256, report.findings]) : null;
    const observation: Observation = {
      ...report,
      actor: by,
      toMs,
      at: Date.now(),
      proposalId,
      decision: null,
    };
    current.observations.push(observation);
    await save(ctx, current, check);
    return observation;
  });
}
export async function cancelResearchSchedule(ctx: Credential, id: string) {
  return locked(ctx, id, async () => {
    const state = requireState(ctx, id),
      by = access(ctx, state.spec, state.creator);
    if (!state.cancelled) {
      state.cancelled = { at: Date.now(), actor: by };
      await save(ctx, state, () => {
        if (access(ctx, state.spec, state.creator) !== by) throw Error("Research identity changed.");
      });
    }
    return status(state);
  });
}
export async function decideResearchProposal(
  ctx: Credential,
  id: string,
  proposalId: string,
  outcome: "accepted" | "dismissed",
  reason: string
) {
  digest.parse(proposalId);
  z.enum(["accepted", "dismissed"]).parse(outcome);
  reason = z.string().trim().min(1).max(256).parse(reason);
  return locked(ctx, id, async () => {
    const state = requireState(ctx, id),
      by = access(ctx, state.spec, state.creator, true);
    const row = state.observations.find((r) => r.proposalId === proposalId);
    if (!row) throw Error("Select a proposal from this schedule.");
    if (row.decision) {
      if (row.decision.outcome !== outcome || row.decision.reason !== reason || row.decision.actor !== by)
        throw Error("Proposal already has a disposition.");
      return row;
    }
    row.decision = { outcome, actor: by, reason, at: Date.now() };
    await save(ctx, state, () => {
      if (access(ctx, state.spec, state.creator, true) !== by) throw Error("Research identity changed.");
    });
    return row;
  });
}
