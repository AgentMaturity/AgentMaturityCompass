import { openLedger } from "../ledger/ledger.js";
import type { EvidenceEvent } from "../types.js";
import { hasProjectTraceGrant } from "../watch/projectTraceGrants.js";
import { z } from "zod";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import {
  ensureContainedDir,
  readContainedOrNull,
  writeContained,
} from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import {
  listProjectedSpans,
  readProjectedSpanRow,
  withProjectionRead,
  projectionFilters,
  resolveProjectedSpan,
  TRACE_PROJECTION_POLICY_SHA256,
} from "../watch/traceProjection.js";
import {
  evaluatorDefinition,
  gradeObservation,
  projectionEvaluator,
  type ObservationGrade,
} from "./projectionEvaluator.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const ms = z.number().int().nonnegative().safe();
const folder = ".amc/eval/online";
const hash = (value: unknown) => sha256Hex(canonicalize(value));
const query = projectionFilters
  .pick({
    agentId: true,
    projectId: true,
    leaseId: true,
    traceId: true,
    kind: true,
    status: true,
  })
  .extend({ fromMs: ms, untilMs: ms })
  .strict();
export const onlineTaskSpec = z
  .strictObject({
    schema: z.literal("amc.online-evaluation/v1"),
    query,
    evaluator: projectionEvaluator,
    runKey: z.string().trim().min(1).max(128),
    mode: z.enum(["window", "backfill", "replay"]),
    trafficClass: z.enum(["unclassified", "synthetic_example"]),
    seed: z.string().min(1).max(128),
    samplePermille: z.number().int().min(0).max(1000),
    cap: z.number().int().min(0).max(1000),
    receiptBeforeMs: ms.optional(),
  })
  .refine(
    (spec) =>
      spec.query.agentId.length <= 256 &&
      spec.query.untilMs > spec.query.fromMs,
    "Invalid scope or time window."
  );
type Spec = z.infer<typeof onlineTaskSpec>;
type Target = {
  eventId: string;
  leaseId: string;
  eventHash: string;
  payloadSha256: string;
  observedMs: number;
  receivedMs: number;
};
type Outcome = ObservationGrade & {
  key: string;
  eventId: string;
  observedMs: number;
  evaluatedMs: number;
};
type Job = {
  schema: "amc.online-evaluation.state/v1";
  id: string;
  owner: string;
  workspaceId: string;
  scheduleId?: string;
  spec: Spec;
  evaluatorDigest: string;
  policyDigest: string;
  capturedMs: number;
  populationDigest: string;
  eligible: number;
  selectedBeforeCap: number;
  targets: Target[];
  outcomes: Outcome[];
  state: "ready" | "paused" | "cancelled" | "complete";
};
const pathFor = (id: string) => folder + "/" + digest.parse(id) + ".json";
const signatureKind = "observability-lane";
function principal(workspace: string, session: string) {
  const actor = localObservabilityPrincipal(workspace, session);
  if (
    actor.roles.includes("AGENT") ||
    (!actor.roles.includes("OWNER") && !actor.roles.includes("OPERATOR"))
  )
    throw Error("A tracked workspace operator session is required.");
  return actor;
}
export function authorizePopulation(
  workspace: string,
  session: string,
  spec: Spec
) {
  const actor = principal(workspace, session);
  if (
    !actor.roles.includes("OWNER") &&
    !hasProjectTraceGrant(workspace, {
      subjectUserId: actor.userId,
      projectId: spec.query.projectId,
      agentId: spec.query.agentId,
    })
  )
    throw Error(
      "A current project and agent trace grant is required for this evaluation."
    );
  return actor;
}
function readJob(workspace: string, id: string): Job | null {
  const bytes = readContainedOrNull(workspace, pathFor(id), 4 * 1024 * 1024);
  if (!bytes) return null;
  const envelope = parseCanonicalJson(bytes) as {
    job: Job;
    signature: ArtifactSignature;
  };
  const job = envelope.job;
  if (
    job?.schema !== "amc.online-evaluation.state/v1" ||
    job.id !== id ||
    job.workspaceId !== workspaceIdFromDirectory(workspace) ||
    !verifyArtifactBytesSignature({
      workspace,
      artifactKind: signatureKind,
      bytes: Buffer.from(canonicalize(job)),
      signature: envelope.signature,
    })
  )
    throw Error("Online job failed verification.");
  return job;
}
function authorizedJob(workspace: string, session: string, id: string) {
  const actor = principal(workspace, session),
    job = readJob(workspace, id);
  if (!job || (job.owner !== actor.userId && !actor.roles.includes("OWNER")))
    throw Error("Online job unavailable to this operator.");
  authorizePopulation(workspace, session, job.spec);
  return job;
}
async function saveJob(workspace: string, session: string, job: Job) {
  const signature = await signArtifactBytesAsync({
    workspace,
    artifactKind: signatureKind,
    bytes: Buffer.from(canonicalize(job)),
  });
  const actor = authorizePopulation(workspace, session, job.spec);
  if (actor.userId !== job.owner && !actor.roles.includes("OWNER"))
    throw Error("Online job unavailable to this operator.");
  writeContained(
    workspace,
    pathFor(job.id),
    canonicalize({ job, signature }),
    0o600
  );
}
function locked<T>(workspace: string, id: string, operation: () => Promise<T>) {
  return withControlFileLockAsync({
    root: ensureContainedDir(workspace, folder),
    name: "job-" + digest.parse(id),
    operation,
  });
}

function population(workspace: string, spec: Spec) {
  const eligible: Target[] = [];
  let cursor: string | undefined;
  for (let pages = 0; ; pages++) {
    if (pages >= 32)
      throw Error(
        "Selection exceeds the 32-page scan limit. Narrow the window or scope."
      );
    const page = listProjectedSpans(workspace, {
      ...spec.query,
      limit: 100,
      cursor,
    });
    for (const span of page.spans) {
      if (span.trafficClass !== spec.trafficClass || span.observedMs === null)
        continue;
      if (
        spec.receiptBeforeMs !== undefined &&
        span.receivedMs >= spec.receiptBeforeMs
      )
        continue;
      eligible.push({
        eventId: span.eventId,
        leaseId: span.leaseId,
        eventHash: span.eventHash,
        payloadSha256: span.payloadSha256,
        observedMs: span.observedMs,
        receivedMs: span.receivedMs,
      });
      if (eligible.length > 3000)
        throw Error("More than 3000 eligible spans. Narrow the window.");
    }
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  const candidates = eligible
    .map((target) => ({ target, rank: hash([spec.seed, target.eventId]) }))
    .filter(
      (row) =>
        parseInt(row.rank.slice(0, 8), 16) <
        spec.samplePermille * (2 ** 32 / 1000)
    )
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  return {
    eligible: eligible.length,
    populationDigest: hash(eligible),
    selectedBeforeCap: candidates.length,
    targets: candidates.slice(0, spec.cap).map((row) => row.target),
  };
}
export function reportOnlineJob(job: Job) {
  const counts = {
    scored: 0,
    unavailable: 0,
    invalid: 0,
    refused: 0,
    passed: 0,
    failed: 0,
  };
  for (const row of job.outcomes) {
    counts[row.disposition]++;
    if (row.score === 1) counts.passed++;
    if (row.score === 0) counts.failed++;
  }
  return {
    id: job.id,
    owner: job.owner,
    spec: job.spec,
    evaluatorDigest: job.evaluatorDigest,
    policyDigest: job.policyDigest,
    populationDigest: job.populationDigest,
    capturedMs: job.capturedMs,
    state: job.state,
    eligible: job.eligible,
    selectedBeforeCap: job.selectedBeforeCap,
    sampled: job.targets.length,
    omittedByCap: job.selectedBeforeCap - job.targets.length,
    processed: job.outcomes.length,
    pending: job.targets.length - job.outcomes.length,
    coverage: job.eligible ? counts.scored / job.eligible : null,
    providerCostUsd: 0,
    ...counts,
    outcomes: job.outcomes,
  };
}
function jobIdentity(workspace: string, owner: string, spec: Spec) {
  const workspaceId = workspaceIdFromDirectory(workspace);
  const evaluatorDigest = evaluatorDefinition(spec.evaluator).digest;
  const policyDigest = TRACE_PROJECTION_POLICY_SHA256;
  const id = hash([
    "amc.online-evaluation/v1",
    workspaceId,
    owner,
    spec,
    evaluatorDigest,
    policyDigest,
  ]);
  return { id, workspaceId, evaluatorDigest, policyDigest };
}

/** Recover a published child without sampling a new population or creating a job. */
export function findOnlineScheduleChild(
  workspace: string,
  session: string,
  owner: string,
  raw: unknown
) {
  const spec = onlineTaskSpec.parse(raw);
  authorizePopulation(workspace, session, spec);
  const { id } = jobIdentity(workspace, owner, spec);
  return readJob(workspace, id)
    ? authorizedJob(workspace, session, id).id
    : null;
}

export async function prepareOnlineJob(
  workspace: string,
  session: string,
  raw: unknown,
  preview = false,
  scheduleId?: string
) {
  const spec = onlineTaskSpec.parse(raw);
  const owner = authorizePopulation(workspace, session, spec).userId;
  const { id, workspaceId, evaluatorDigest, policyDigest } = jobIdentity(
    workspace,
    owner,
    spec
  );
  const make = (): Job => {
    const frozen = population(workspace, spec);
    return {
      schema: "amc.online-evaluation.state/v1",
      id,
      owner,
      ...(scheduleId ? { scheduleId: digest.parse(scheduleId) } : {}),
      workspaceId,
      spec,
      evaluatorDigest,
      policyDigest,
      capturedMs: Date.now(),
      ...frozen,
      state: frozen.targets.length ? "ready" : "complete",
      outcomes: [],
    };
  };
  if (preview) {
    const report = reportOnlineJob(make());
    authorizePopulation(workspace, session, spec);
    return report;
  }
  return locked(workspace, id, async () => {
    const previous = readJob(workspace, id);
    if (previous) return reportOnlineJob(authorizedJob(workspace, session, id));
    const job = make();
    await saveJob(workspace, session, job);
    return reportOnlineJob(job);
  });
}
export function onlineJobStatus(
  workspace: string,
  session: string,
  id: string
) {
  return reportOnlineJob(authorizedJob(workspace, session, id));
}
export async function advanceOnlineJob(
  workspace: string,
  session: string,
  id: string,
  operation: "run" | "pause" | "resume" | "cancel",
  batch = 25,
  scheduleId?: string
) {
  z.enum(["run", "pause", "resume", "cancel"]).parse(operation);
  principal(workspace, session);
  z.number().int().min(1).max(100).parse(batch);
  return locked(workspace, id, async () => {
    const job = authorizedJob(workspace, session, id);
    if (job.scheduleId && job.scheduleId !== scheduleId)
      throw Error("Control this job through its owning schedule.");
    if (scheduleId) job.scheduleId = digest.parse(scheduleId);
    if (job.state === "complete" || job.state === "cancelled")
      return reportOnlineJob(job);
    if (operation === "cancel") job.state = "cancelled";
    else if (operation === "pause") job.state = "paused";
    else if (operation === "resume") job.state = "ready";
    else if (job.state === "ready") {
      if (
        job.evaluatorDigest !==
          evaluatorDefinition(job.spec.evaluator).digest ||
        job.policyDigest !== TRACE_PROJECTION_POLICY_SHA256
      )
        throw Error("Pinned evaluator or projection policy changed.");
      for (const target of job.targets.slice(
        job.outcomes.length,
        job.outcomes.length + batch
      )) {
        const span = resolveProjectedSpan(workspace, {
          agentId: job.spec.query.agentId,
          projectId: job.spec.query.projectId,
          leaseId: target.leaseId,
          eventId: target.eventId,
        });
        const observed =
          span &&
          span.payloadSha256 === target.payloadSha256 &&
          span.eventHash === target.eventHash;
        const result: ObservationGrade = observed
          ? gradeObservation(job.spec.evaluator, {
              status: span.status,
              observedMs: span.observedMs,
              endMs: span.endMs,
              reportedTotalTokens: span.reportedTotalTokens,
            })
          : {
              disposition: "refused",
              score: null,
              measured: null,
              reason: "verified source unavailable or changed",
            };
        job.outcomes.push({
          ...result,
          key: hash([
            id,
            job.evaluatorDigest,
            target.eventId,
            target.eventHash,
          ]),
          eventId: target.eventId,
          observedMs: target.observedMs,
          evaluatedMs: Date.now(),
        });
      }
      if (job.outcomes.length === job.targets.length) job.state = "complete";
    } else return reportOnlineJob(job);
    await saveJob(workspace, session, job);
    return reportOnlineJob(job);
  });
}

/** Explicit read for a separately signed external score import. Frozen targets and live evidence are distinct. */
export function readOnlineTargetScope(workspace: string, session: string, id: string) {
  const job = authorizedJob(workspace, session, id);
  const {agentId, projectId} = job.spec.query;
  const ledger = openLedger(workspace,{readonly:true});
  const live = new Set<string>();
  try {
    withProjectionRead(ledger, () => {
      if (ledger.db.prepare("SELECT 1 FROM evidence_events LIMIT 1 OFFSET 16384").get())
        throw new Error("Workspace exceeds the bounded external evaluation read.");
      const rowFor = ledger.db.prepare("SELECT rowid AS row_id, * FROM evidence_events WHERE id = ?");
      for (const target of job.targets) {
        const row = rowFor.get(target.eventId) as EvidenceEvent & {row_id:number} | undefined;
        const span = row && readProjectedSpanRow(ledger,{agentId,projectId},row);
        if (span && span.leaseId === target.leaseId && span.observedMs === target.observedMs &&
            span.eventHash === target.eventHash && span.payloadSha256 === target.payloadSha256) live.add(target.eventId);
      }
    });
  } finally { ledger.close(); }
  authorizePopulation(workspace,session,job.spec);
  return {scope:{workspaceId:job.workspaceId,agentId,projectId}, targets:job.targets, populationDigest:job.populationDigest, live};
}
