import { z } from "zod";
import { readFileBounded } from "../utils/boundedRead.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { signArtifactBytesAsync, verifyArtifactBytesSignature } from "../lifecycle/artifactSignature.js";
import { readExperimentDecision } from "../experiments/experimentRunner.js";
import { buildHoldoutPartition } from "../experiments/holdoutPartition.js";
import { loadCasebook, verifyCasebook } from "../casebooks/casebookStore.js";
import { verifyPublishedTraceExample } from "../casebooks/traceCaseReview.js";
import { readDatasetRevision, type DatasetCase } from "./datasetRevisions.js";

const id = z.string().min(1).max(240);
const rights = z.strictObject({
  purpose: z.literal("local-training-preparation"),
  project: id,
  rows: z
    .array(z.strictObject({ id, allowed: z.boolean(), basis: id, expiresMs: z.number().int().safe().positive() }))
    .max(4096),
});
const origin = z.object({
  source: z.object({ workspaceId: id, projectId: id, agentId: id, traceId: id }),
  reviewDigest: z.string().regex(/^[0-9a-f]{64}$/),
});
export type TrainingRights = z.infer<typeof rights>;
const hash = (x: unknown) => sha256Hex(canonicalize(x));
interface Options {
  workspace: string;
  token: string;
  agent: string;
  experiment: string;
  policy: string;
  rightsFile: string;
  project: string;
}
function owner(input: Options) {
  const who = localObservabilityPrincipal(input.workspace, input.token);
  if (!who.roles.includes("OWNER") || who.roles.includes("AGENT"))
    throw new Error("Local training preparation requires a tracked human workspace owner.");
  return who.userId;
}

/** Omit an entire source trace if any case from it is in validation. Missing rights default to exclusion. */
export function selectTrainingExamples(input: {
  project: string;
  examples: DatasetCase[];
  searchIds: string[];
  validationIds: string[];
  rights: TrainingRights;
  now: number;
}) {
  const grant = rights.parse(input.rights);
  if (grant.project !== input.project || input.validationIds.length === 0)
    throw new Error("An exact project and a nonempty holdout are required.");
  const use = new Map(grant.rows.map((r) => [r.id, r]));
  if (use.size !== grant.rows.length) throw new Error("Duplicate training rights row.");
  const byId = new Map(input.examples.map((c) => [c.id, c]));
  const group = (c: DatasetCase) => {
    const e = origin.parse(c.evidence);
    return {
      project: e.source.projectId,
      key: hash([e.source.workspaceId, e.source.projectId, e.source.agentId, e.source.traceId]),
    };
  };
  const blocked = new Set(
    input.validationIds.map((id) => {
      const c = byId.get(id);
      if (!c) throw new Error("Missing validation example.");
      return group(c).key;
    })
  );
  const records: Array<{ id: string; basis: string; exampleDigest: string; prompt: string; reference: string }> = [];
  let heldOut = 0,
    related = 0,
    unlicensed = 0,
    outsideProject = 0;
  for (const id of [...new Set([...input.searchIds, ...input.validationIds])].sort()) {
    const c = byId.get(id);
    if (!c) throw new Error("Frozen example missing.");
    const g = group(c),
      r = use.get(id);
    if (g.project !== input.project) {
      outsideProject++;
      continue;
    }
    if (input.validationIds.includes(id)) {
      heldOut++;
      continue;
    }
    if (blocked.has(g.key)) {
      related++;
      continue;
    }
    if (!r?.allowed || r.expiresMs <= input.now) {
      unlicensed++;
      continue;
    }
    if (typeof c.expected !== "string" || c.assertion !== "exact")
      throw new Error("A reviewed exact reference is required.");
    records.push({ id, basis: r.basis, exampleDigest: hash(c), prompt: c.prompt, reference: c.expected });
  }
  return { records, heldOut, related, unlicensed, outsideProject };
}

function capture(input: Options) {
  const actor = owner(input);
  const { result } = readExperimentDecision({
    workspace: input.workspace,
    agentId: input.agent,
    experimentId: input.experiment,
    policyPath: input.policy,
  });
  if (result.status !== "pass" || !result.report.execution)
    throw new Error("Only an admitted passing held-out experiment may prepare a training export.");
  const casebookId = result.report.casebookId,
    agent = input.agent;
  if (!verifyCasebook(input.workspace, casebookId, agent).valid) throw new Error("Frozen casebook signature refused.");
  const book = loadCasebook(input.workspace, casebookId, agent).casebook,
    frozen = book.reviewedDataset;
  if (!frozen) throw new Error("The casebook lacks a frozen reviewed dataset.");
  const split = buildHoldoutPartition({
    population: book.caseIds.map((id) => ({ id, stratum: casebookId })),
    seed: input.experiment,
  });
  const validationIds = split.strata.flatMap((s) => s.validationIds),
    searchIds = split.strata.flatMap((s) => s.searchIds);
  if (
    split.digest !== result.report.execution.partitionDigest ||
    hash([...validationIds].sort()) !== hash([...result.report.execution.caseIds].sort())
  )
    throw new Error("The retained held-out population differs from the signed run.");
  const dataset = readDatasetRevision(input.workspace, frozen.name, frozen.revision);
  if (dataset.contentDigest !== frozen.contentSha256) throw new Error("Frozen dataset digest mismatch.");
  const grant = rights.parse(JSON.parse(readFileBounded(input.rightsFile, 1024 * 1024).toString("utf8")));
  const selected = selectTrainingExamples({
    project: input.project,
    examples: dataset.dataset.cases,
    searchIds,
    validationIds,
    rights: grant,
    now: Date.now(),
  });
  const byId = new Map(dataset.dataset.cases.map((c) => [c.id, c]));
  for (const row of selected.records)
    verifyPublishedTraceExample(input.workspace, input.token, frozen.name, byId.get(row.id)!);
  const manifest = {
    schema: "amc.training-selection/v1",
    purpose: grant.purpose,
    project: input.project,
    actor,
    operation: "prepare-local-file",
    providerCalls: 0,
    providerBudgetUsd: "0",
    rightsDigest: hash(grant),
    revision: frozen.revision,
    casebookId,
    reportDigest: result.report.reportJsonSha256,
    partitionDigest: split.digest,
    excluded: {
      holdout: selected.heldOut,
      relatedSource: selected.related,
      ineligible: selected.unlicensed,
      otherProject: selected.outsideProject,
    },
    examples: selected.records.map(({ id, basis, exampleDigest }) => ({ id, basis, exampleDigest })),
  };
  return {
    digest: hash(manifest),
    manifest,
    rows: selected.records.map(({ id, prompt, reference }) => ({ id, input: prompt, expected: reference })),
  };
}
export function previewTrainingSelection(input: Options) {
  const { digest, manifest } = capture(input);
  return { digest, manifest };
}
export async function prepareTrainingSelection(input: Options, confirmed: string) {
  const plan = capture(input);
  if (plan.digest !== confirmed || !plan.rows.length)
    throw new Error("A nonempty current selection and its exact preview digest are required.");
  const payload = { manifest: plan.manifest, examples: plan.rows },
    bytes = Buffer.from(canonicalize(payload));
  const args = { workspace: input.workspace, artifactKind: "lifecycle-artifact" as const, bytes };
  const signature = await signArtifactBytesAsync(args);
  if (!verifyArtifactBytesSignature({ ...args, signature }) || capture(input).digest !== confirmed)
    throw new Error("Selection authority or signed content changed.");
  return { payload, signature };
}
