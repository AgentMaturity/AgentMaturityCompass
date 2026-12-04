import { z } from "zod";
import { verifyPublishedTraceExample } from "../casebooks/traceCaseReview.js";
import { casebookContentSha256, loadCase, loadCasebook, verifyCasebook } from "../casebooks/casebookStore.js";
import { readDatasetRevision } from "../eval/datasetRevisions.js";
import { verifyDecisionPacket } from "../experiments/verifyDecisionPacket.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { verifyHexDigest } from "../crypto/keys.js";
import { runHashVerificationKeys } from "../ledger/runHashSignature.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import type { ProjectMetricSample } from "./projectTraceMetrics.js";
import type { ProjectionScope } from "../watch/traceProjection.js";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const hash = (value: unknown) => sha256Hex(canonicalize(value));
const sourceSchema = z.object({
  reviewDigest: sha,
  source: z.object({
    workspaceId: z.string(),
    agentId: z.string(),
    projectId: z.string(),
    eventId: z.string(),
    eventHash: sha,
    payloadSha256: sha,
    leaseId: z.string(),
    traceId: z.string(),
    spanId: z.string(),
  }),
});
export type CaseLinkInput = {
  fingerprint: string;
  dataset: string;
  revision: string;
  exampleId: string;
  decisionPacket?: unknown;
};
const packet = z.object({
  sha256: sha,
  signature: z.string(),
  payload: z.object({
    report: z.object({
      reportJsonSha256: sha,
      reportSealSig: z.string(),
      agentId: z.string(),
      casebookId: z.string().regex(/^reviewed-[a-f0-9]{64}$/),
      casebookSha256: sha,
      experimentId: z.string(),
      runId: z.string(),
      execution: z.object({
        method: z.literal("native-trials/1"),
        evaluatedSplit: z.literal("validation"),
        caseIds: z.array(z.string()),
      }),
      cases: z.array(z.object({ caseId: z.string() })),
    }),
  }),
});

export function verifyIncidentCaseLink(
  workspace: string,
  session: string,
  scope: ProjectionScope,
  sample: ProjectMetricSample,
  input: CaseLinkInput
) {
  const issue = sample.issues.find((i) => i.fingerprint === sha.parse(input.fingerprint));
  if (!issue) throw Error("The selected issue is absent from this monitor window.");
  const snapshot = readDatasetRevision(workspace, input.dataset, sha.parse(input.revision));
  const example = snapshot.dataset.cases.find((c) => c.id === input.exampleId);
  if (!example) throw Error("The pinned dataset lacks that example.");
  verifyPublishedTraceExample(workspace, session, input.dataset, example);
  const { reviewDigest, source } = sourceSchema.parse(example.evidence);
  if (
    source.workspaceId !== workspaceIdFromDirectory(workspace) ||
    source.agentId !== scope.agentId ||
    source.projectId !== scope.projectId ||
    !issue.examples.some(
      (e) =>
        e.eventId === source.eventId &&
        e.leaseId === source.leaseId &&
        e.traceId === source.traceId &&
        e.spanId === source.spanId
    ) ||
    !sample.evidence.some(
      (e) =>
        e.eventId === source.eventId &&
        e.eventHash === source.eventHash &&
        e.payloadSha256 === source.payloadSha256
    )
  )
    throw Error("The reviewed source does not match a verified representative of this exact issue.");
  const base = {
    fingerprint: issue.fingerprint,
    dataset: input.dataset,
    revision: snapshot.revision,
    exampleId: example.id,
    exampleSha256: hash(example),
    reviewDigest,
    eventId: source.eventId,
    eventHash: source.eventHash,
    payloadSha256: source.payloadSha256,
  };
  if (input.decisionPacket === undefined) return { ...base, decision: null };
  const parsed = packet.parse(input.decisionPacket),
    report = parsed.payload.report;
  const keys = runHashVerificationKeys(workspace);
  const pk = keys.find((k) => verifyHexDigest(parsed.sha256, parsed.signature, k)),
    rk = keys.find((k) => verifyHexDigest(report.reportJsonSha256, report.reportSealSig, k));
  if (!pk || !rk) throw Error("Workspace key history does not verify this decision packet and report.");
  const decision = verifyDecisionPacket(input.decisionPacket, pk, rk);
  if (
    report.agentId !== scope.agentId ||
    !report.execution.caseIds.includes(example.id) ||
    !report.cases.some((c) => c.caseId === example.id) ||
    !verifyCasebook(workspace, report.casebookId, scope.agentId).valid ||
    casebookContentSha256(workspace, report.casebookId, scope.agentId) !== report.casebookSha256
  )
    throw Error("The verified decision does not bind this held-out casebook example.");
  const book = loadCasebook(workspace, report.casebookId, scope.agentId).casebook;
  const bound = book.reviewedDataset;
  if (
    !bound ||
    bound.datasetId !== snapshot.dataset.id ||
    bound.name !== input.dataset ||
    bound.revision !== snapshot.revision ||
    bound.contentSha256 !== snapshot.contentDigest ||
    bound.examplesSha256 !== snapshot.examplesDigest ||
    !book.caseIds.includes(example.id) ||
    loadCase(workspace, report.casebookId, example.id, scope.agentId).validators.reviewedAnswer?.exampleSha256 !==
      base.exampleSha256
  )
    throw Error("The casebook does not bind the selected immutable dataset and reviewed example.");
  return {
    ...base,
    decision: {
      packetSha256: decision.sha256,
      reportSha256: decision.reportJsonSha256,
      casebookSha256: report.casebookSha256,
      casebookId: report.casebookId,
      experimentId: report.experimentId,
      runId: report.runId,
      status: decision.status,
      decision: decision.decision,
    },
  };
}
