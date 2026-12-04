import {
  typedRubric,
  traceLabels as label,
  validateTraceLabel,
} from "./traceCaseRubrics.js";
import { z } from "zod";
import { activeUserRecord } from "../auth/authApi.js";
import { currentReviewPrincipal as human, type TraceReviewCredential } from "./traceReviewIdentity.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import {
  ensureContainedDir,
  listContainedDir,
  readContainedOrNull,
  renameContained,
  writeContained,
} from "../utils/containedFs.js";
import { compareHighWater, highWaterKey, highWaterPath, readHighWater, recordHighWater, workspaceScope } from "../keys/highWater.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import {
  appendReviewedDatasetCase,
  readDatasetRevision,
  type DatasetCase,
} from "../eval/datasetRevisions.js";
import { hasProjectTraceGrant } from "../watch/projectTraceGrants.js";
import { resolveProjectedSpan } from "../watch/traceProjection.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const text = z
  .string()
  .min(1)
  .max(8192)
  .refine((value) => value.trim().length > 0, "text is blank");
const key = z.string().min(1).max(256);
const sourceKey = z.strictObject({
  agentId: key,
  projectId: key,
  leaseId: key,
  eventId: key,
});
export const traceCaseDraftInput = z.strictObject({
  source: sourceKey,
  dataset: key,
  expectedHead: digest,
  prompt: text,
  reviewers: z.tuple([key, key]),
  rubricDefinition: typedRubric.optional(),
});
const sourceRecord = sourceKey.extend({
  workspaceId: key,
  traceId: key,
  spanId: key,
  eventHash: digest,
  payloadSha256: digest,
  policySha256: digest,
  parentSpanId: key.nullable(),
  kind: key,
  status: key,
  trafficClass: key,
  sessionId: key,
});
export type TraceCaseLabel = z.infer<typeof label>;
const rubric = {
  version: 1,
  subject: "span",
  type: "independent-exact-text-reference",
  instruction:
    "Write the expected answer from an independent reference, reject an unsuitable case, or abstain when evidence is insufficient.",
} as const;
export const traceCaseRubricSha256 = sha256Hex(canonicalize(rubric));
const day = 86_400_000;
const queue = ".amc/reviews/trace-cases";
const assignments = (reviewer: string) =>
  ".amc/reviews/trace-assignments/" + sha256Hex(reviewer);
const slot = z.strictObject({
  reviewer: key,
  expiresAt: z.number().int(),
  recused: z.boolean(),
  label: label.nullable(),
});
const recordSchema = z.strictObject({
  schema: z.literal("amc.trace-case/v1"),
  id: digest,
  sequence: z.number().int().nonnegative(),
  previous: digest.nullable(),
  actor: key,
  action: z.enum(["draft", "label", "recuse", "reassign", "adjudicate"]),
  at: z.number().int(),
  reason: z.string().max(8192),
  requester: key,
  source: sourceRecord,
  dataset: key,
  head: digest,
  prompt: text,
  rubric: digest,
  rubricDefinition: typedRubric.optional(),
  slots: z.tuple([slot, slot]),
  resolution: label.nullable(),
});
type RecordState = z.infer<typeof recordSchema>;
type SourceKey = z.infer<typeof sourceKey>;
type Actor = ReturnType<typeof human>;
const idHash = (value: unknown) => sha256Hex(canonicalize(value));
const recordId = (
  source: RecordState["source"],
  dataset: string,
  head: string,
  rubricDigest: string
) => idHash({ source, dataset, head, rubric: rubricDigest });
const folder = (id: string) => queue + "/" + digest.parse(id);
const versionFile = (version: number) =>
  String(version).padStart(5, "0") + ".json";

function operator(actor: Actor): boolean {
  return actor.roles.includes("OWNER") || actor.roles.includes("OPERATOR");
}
function requireSourceScope(
  workspace: string,
  actor: Actor,
  source: SourceKey
) {
  if (actor.roles.includes("OWNER")) return;
  if (
    !hasProjectTraceGrant(workspace, {
      subjectUserId: actor.userId,
      projectId: source.projectId,
      agentId: source.agentId,
    })
  )
    throw new Error("A current project and agent trace grant is required.");
}
function eligible(workspace: string, assignee: string, excluded: string[]) {
  const member = activeUserRecord(workspace, assignee);
  if (!member || member.roles.includes("AGENT") || excluded.includes(assignee))
    throw new Error("Select a distinct active human reviewer.");
}
function sourceFor(
  workspace: string,
  keyFields: SourceKey
): RecordState["source"] {
  const args = sourceKey.parse(keyFields);
  const span = resolveProjectedSpan(workspace, args);
  if (!span)
    throw new Error(
      "Verified trace projection unavailable in the selected scope."
    );
  return sourceRecord.parse({
    ...args,
    workspaceId: span.workspaceId,
    traceId: span.traceId,
    spanId: span.spanId,
    eventHash: span.eventHash,
    payloadSha256: span.payloadSha256,
    policySha256: span.policySha256,
    parentSpanId: span.parentSpanId,
    kind: span.kind,
    status: span.status,
    trafficClass: span.trafficClass,
    sessionId: span.sessionId,
  });
}
function checkSource(workspace: string, source: RecordState["source"]) {
  const { agentId, projectId, leaseId, eventId } = source;
  if (
    idHash(sourceFor(workspace, { agentId, projectId, leaseId, eventId })) !==
    idHash(source)
  )
    throw new Error(
      "Trace evidence or field policy changed. A fresh review is required."
    );
}
const stagedReview = ".pending-review.json";
const maxReviewBytes = 160 * 1024;
type ReviewCheckpoint = { sequence: number; sha256: string };

function checkpointKey(workspace: string, id: string) {
  if (isWithin(physicalPathWithMissingSuffix(workspace), physicalPathWithMissingSuffix(highWaterPath())))
    throw new Error("Trace reviews require a protected AMC home outside the workspace.");
  return highWaterKey("trace-review", workspaceScope(workspace) + ":" + digest.parse(id));
}

function history(workspace: string, id: string, enrollment?: ReviewCheckpoint): RecordState[] {
  const dir = folder(id);
  const markKey = checkpointKey(workspace, id), mark = readHighWater(markKey);
  const names = listContainedDir(workspace, dir)
    .filter((name) => !name.startsWith("."))
    .sort();
  if (!mark && !enrollment && names.length)
    throw new Error("A workspace owner must enroll the previous signed review using an independently trusted tip.");
  const count = mark?.sequence ?? (enrollment ? enrollment.sequence + 1 : 0);
  if (count > 512 || names.length > count || names.length + 1 < count)
    throw new Error("Review history length differs from its protected checkpoint or trusted tip.");
  const records: RecordState[] = [];
  let previous: string | null = null;
  for (let i = 0; i < count; i++) {
    const name = versionFile(i);
    if (i < names.length && names[i] !== name)
      throw new Error("Review history is incomplete.");
    const path = dir + "/" + name;
    let body = readContainedOrNull(workspace, path, maxReviewBytes);
    if (!body && mark && i === count - 1) {
      // The checkpoint may have committed just before an interrupted atomic rename.
      body = readContainedOrNull(workspace, dir + "/" + stagedReview, maxReviewBytes)
        ?? readContainedOrNull(workspace, path, maxReviewBytes);
    }
    if (!body) throw new Error("Review history is truncated behind the protected checkpoint or trusted tip.");
    const envelope = parseCanonicalJson(body) as {
      record: unknown;
      signature: ArtifactSignature;
    };
    const record = recordSchema.parse(envelope.record);
    const bytes = Buffer.from(canonicalize(record));
    if (
      record.id !== id ||
      recordId(record.source, record.dataset, record.head, record.rubric) !==
        id ||
      record.rubric !== idHash(record.rubricDefinition ?? rubric) ||
      record.sequence !== i ||
      record.previous !== previous ||
      !verifyArtifactBytesSignature({
        workspace,
        bytes,
        signature: envelope.signature,
        artifactKind: "lifecycle-artifact",
      })
    ) {
      throw new Error("Review history failed verification.");
    }
    previous = sha256Hex(bytes);
    records.push(record);
  }
  if (mark) compareHighWater(markKey, mark, count, previous ?? "");
  if (enrollment && (count !== enrollment.sequence + 1 || previous !== enrollment.sha256))
    throw new Error("The signed review differs from the independently trusted tip.");
  return records;
}
async function save(
  workspace: string,
  raw: RecordState,
  checkCurrent: () => void
) {
  const record = recordSchema.parse(raw);
  if (record.sequence >= 512) throw new Error("Review history limit reached.");
  const bytes = Buffer.from(canonicalize(record));
  const spec = {
    workspace,
    bytes,
    artifactKind: "lifecycle-artifact" as const,
  };
  const signature = await signArtifactBytesAsync(spec);
  if (!verifyArtifactBytesSignature({ ...spec, signature }))
    throw new Error("Review signature failed verification.");
  const dir = folder(record.id);
  const prior = history(workspace, record.id);
  if (prior.length !== record.sequence || (prior.length ? idHash(prior.at(-1)) : null) !== record.previous)
    throw new Error("The signed review changed during this action.");
  if (prior.length && !readContainedOrNull(workspace, dir + "/" + versionFile(prior.length - 1), maxReviewBytes))
    renameContained(workspace, dir + "/" + stagedReview, dir + "/" + versionFile(prior.length - 1));
  checkCurrent();
  // Prepopulate discovery before committing the signed revision. A crash can only leave a hint that fails its read check.
  if (record.action === "draft" || record.action === "reassign") {
    for (const assigned of record.slots)
      writeContained(
        workspace,
        assignments(assigned.reviewer) + "/" + record.id,
        "",
        0o600
      );
  }
  writeContained(
    workspace,
    dir + "/" + stagedReview,
    canonicalize({ record, signature }),
    0o600
  );
  if (!recordHighWater(checkpointKey(workspace, record.id), record.sequence + 1, sha256Hex(bytes)))
    throw new Error("The protected trace review checkpoint could not be committed.");
  renameContained(workspace, dir + "/" + stagedReview, dir + "/" + versionFile(record.sequence));
}
function locked<T>(workspace: string, id: string, operation: () => Promise<T>) {
  return withControlFileLockAsync({
    root: ensureContainedDir(workspace, queue),
    name: digest.parse(id),
    operation,
  });
}

/** Existing histories require an independently retained tip. Never infer one from an uncheckpointed workspace. */
export async function enrollTraceCaseHistory(workspace: string, token: string, id: string, sequence: number, sha256: string) {
  const admit = () => {
    const actor = human(workspace, token);
    if (!actor.roles.includes("OWNER")) throw new Error("A tracked local workspace owner must enroll previous reviews.");
    return actor.userId;
  };
  const owner = admit();
  const expected = { sequence: z.number().int().min(0).max(511).parse(sequence), sha256: digest.parse(sha256) };
  return locked(workspace, id, async () => {
    const records = history(workspace, id, expected);
    checkSource(workspace, records[expected.sequence]!.source);
    if (admit() !== owner) throw new Error("Owner authority changed.");
    if (!recordHighWater(checkpointKey(workspace, id), expected.sequence + 1, expected.sha256))
      throw new Error("The protected trace review checkpoint could not be committed.");
    return { id, sequence: expected.sequence, reviewDigest: expected.sha256 };
  });
}

export async function createTraceCase(
  workspace: string,
  token: TraceReviewCredential,
  input: z.infer<typeof traceCaseDraftInput>
) {
  const actor = human(workspace, token);
  if (!operator(actor)) throw new Error("An operator session is required.");
  requireSourceScope(workspace, actor, input.source);
  const source = sourceFor(workspace, input.source),
    head = digest.parse(input.expectedHead);
  const dataset = key.parse(input.dataset),
    prompt = text.parse(input.prompt);
  const definition =
    input.rubricDefinition === undefined
      ? undefined
      : typedRubric.parse(input.rubricDefinition);
  const rubricSha256 = idHash(definition ?? rubric);
  const id = recordId(source, dataset, head, rubricSha256);
  const check = () => {
    const currentActor = human(workspace, token);
    if (currentActor.userId !== actor.userId || !operator(currentActor))
      throw new Error("Operator authority changed.");
    requireSourceScope(workspace, currentActor, source);
    checkSource(workspace, source);
    if (readDatasetRevision(workspace, dataset).revision !== head)
      throw new Error("Dataset revision changed.");
    eligible(workspace, input.reviewers[0], [actor.userId, input.reviewers[1]]);
    eligible(workspace, input.reviewers[1], [actor.userId]);
  };
  return locked(workspace, id, async () => {
    check();
    const first = history(workspace, id)[0];
    if (first) {
      if (
        prompt !== first.prompt ||
        idHash(input.reviewers) !== idHash(first.slots.map((s) => s.reviewer))
      )
        throw new Error(
          "A draft for this span and target already exists with different inputs."
        );
      return { id, created: false, rubricSha256: first.rubric };
    }
    const now = Date.now();
    const assigned = (reviewer: string) => ({
      reviewer,
      expiresAt: now + 7 * day,
      recused: false,
      label: null,
    });
    await save(
      workspace,
      {
        schema: "amc.trace-case/v1",
        id,
        sequence: 0,
        previous: null,
        actor: actor.userId,
        action: "draft",
        at: now,
        requester: actor.userId,
        reason: "",
        source,
        dataset,
        head,
        prompt,
        rubric: rubricSha256,
        ...(definition ? { rubricDefinition: definition } : {}),
        slots: [assigned(input.reviewers[0]), assigned(input.reviewers[1])],
        resolution: null,
      },
      check
    );
    return { id, created: true, rubricSha256 };
  });
}

function decision(record: RecordState): {
  status: "pending" | "disputed" | "accepted" | "rejected";
  reference?: string;
} {
  const [a, b] = record.slots.map((s) => s.label);
  const resolved =
    record.resolution ?? (a && b && idHash(a) === idHash(b) ? a : null);
  if (resolved && "value" in resolved)
    return { status: "accepted", reference: String(resolved.value) };
  if (resolved?.kind === "reject") return { status: "rejected" };
  return { status: a && b ? "disputed" : "pending" };
}
function latest(workspace: string, id: string) {
  const rows = history(workspace, id),
    record = rows.at(-1);
  if (!record) throw new Error("Review unavailable.");
  return { rows, record };
}

export function showTraceCase(workspace: string, token: TraceReviewCredential, id: string) {
  const actor = human(workspace, token);
  const { record, rows } = latest(workspace, id);
  const assigned = record.slots.find((s) => s.reviewer === actor.userId);
  if (assigned && (assigned.recused || assigned.expiresAt <= Date.now()))
    throw new Error("Review assignment inactive.");
  if (!assigned) {
    if (typeof token !== "string") throw new Error("Review unavailable.");
    if (!operator(actor) && !actor.roles.includes("AUDITOR"))
      throw new Error("Review unavailable.");
    requireSourceScope(workspace, actor, record.source);
  }
  checkSource(workspace, record.source);
  const view = {
    id,
    sequence: record.sequence,
    rubric: record.rubricDefinition ?? rubric,
    rubricSha256: record.rubric,
    prompt: record.prompt,
    source: record.source,
    sourceTrust: "self-reported" as const,
  };
  if (assigned)
    return {
      ...view,
      assignment: assigned,
      status: assigned.label ? "submitted" : "awaiting your review",
    };
  const opened = record.slots.every((s) => s.label !== null);
  return {
    ...view,
    dataset: record.dataset,
    head: record.head,
    slots: record.slots.map((s) =>
      opened
        ? s
        : {
            reviewer: s.reviewer,
            expiresAt: s.expiresAt,
            recused: s.recused,
            submitted: s.label !== null,
          }
    ),
    ...decision(record),
    history: rows.map((r) => ({
      sequence: r.sequence,
      actor: r.actor,
      at: r.at,
      action: r.action,
      ...(opened ? { reason: r.reason, digest: idHash(r) } : {}),
    })),
  };
}

export type ReviewAction =
  | { action: "label"; label: TraceCaseLabel }
  | { action: "recuse"; reason: string }
  | { action: "reassign"; from: string; to: string; reason: string }
  | { action: "adjudicate"; label: TraceCaseLabel; reason: string };

export async function changeTraceCase(
  workspace: string,
  token: TraceReviewCredential,
  id: string,
  expectedSequence: number,
  rubricSha256: string,
  action: ReviewAction
) {
  if (typeof token !== "string" && action.action !== "label" && action.action !== "recuse") throw new Error("Review unavailable.");
  const principal = human(workspace, token);
  return locked(workspace, id, async () => {
    const { rows, record } = latest(workspace, id);
    const updated = structuredClone(record),
      slot = updated.slots.find((s) => s.reviewer === principal.userId);
    const now = Date.now();
    const assertActor = () => {
      const actor = human(workspace, token);
      if (actor.userId !== principal.userId)
        throw new Error("Review principal changed.");
      if (action.action === "reassign" || action.action === "adjudicate")
        requireSourceScope(workspace, actor, record.source);
      if (action.action === "reassign" && !operator(actor))
        throw new Error("Reassignment requires an operator.");
      if (
        action.action === "adjudicate" &&
        !actor.roles.some((r) => r === "OWNER" || r === "AUDITOR")
      )
        throw new Error("An independent adjudicator is required.");
      if (action.action === "label" || action.action === "recuse") {
        const own = record.slots.find((s) => s.reviewer === actor.userId);
        if (!own || own.label || own.recused || own.expiresAt <= Date.now())
          throw new Error("Review assignment inactive.");
      }
      if (action.action === "reassign")
        eligible(workspace, action.to, [
          actor.userId,
          record.requester,
          ...rows.flatMap((r) => r.slots.map((s) => s.reviewer)),
        ]);
      checkSource(workspace, record.source);
    };
    assertActor();
    if (record.rubric !== rubricSha256 || record.sequence !== expectedSequence)
      throw new Error("Review revision or rubric changed.");
    if (record.resolution) throw new Error("The case is already adjudicated.");
    if (action.action === "label")
      slot!.label = validateTraceLabel(action.label, record.rubricDefinition);
    else if (action.action === "recuse") slot!.recused = true;
    else if (action.action === "reassign") {
      const replaced = updated.slots.find((s) => s.reviewer === action.from);
      if (!replaced || replaced.label)
        throw new Error("Only an outstanding assignment can be transferred.");
      Object.assign(replaced, {
        reviewer: action.to,
        recused: false,
        expiresAt: now + 7 * day,
      });
    } else {
      if (
        principal.userId === record.requester ||
        rows.some((r) =>
          r.slots.some((s) => s.reviewer === principal.userId)
        ) ||
        decision(record).status !== "disputed"
      )
        throw new Error(
          "Only an independent person may adjudicate a completed disagreement."
        );
      updated.resolution = validateTraceLabel(
        action.label,
        record.rubricDefinition
      );
      if (updated.resolution.kind === "abstain")
        throw new Error("Resolve with a reference or rejection.");
    }
    Object.assign(updated, {
      sequence: record.sequence + 1,
      previous: idHash(record),
      actor: principal.userId,
      at: now,
      action: action.action,
      reason: action.action === "label" ? "" : text.parse(action.reason),
    });
    await save(workspace, updated, assertActor);
    return { id, sequence: updated.sequence, reviewDigest: idHash(updated) };
  });
}

function reviewedExample(record: RecordState, reference: string): DatasetCase {
  return {
    id: "trace-" + record.id,
    prompt: record.prompt,
    expected: reference,
    assertion: "exact",
    source: { id: record.source.eventId, format: "amc.reviewed-trace/v1" },
    evidence: {
      source: record.source,
      sourceTrust: "self-reported",
      rubric: record.rubric,
      reviewDigest: idHash(record),
      reviewId: record.id,
      reviewers: record.slots.map((s) => s.reviewer),
      adjudicator: record.resolution ? record.actor : null,
    },
  };
}

/** A portable example or a claimed reviewer name cannot satisfy this signed local review check. */
export function verifyPublishedTraceExample(
  workspace: string,
  token: string,
  dataset: string,
  example: DatasetCase
): void {
  const actor = human(workspace, token);
  if (!operator(actor))
    throw new Error("Casebook curation requires an operator.");
  if (!/^trace-[a-f0-9]{64}$/.test(example.id))
    throw new Error("A published trace case identity is required.");
  const { record } = latest(workspace, example.id.slice(6)),
    result = decision(record);
  requireSourceScope(workspace, actor, record.source);
  if (
    record.dataset !== dataset ||
    result.status !== "accepted" ||
    result.reference === undefined ||
    canonicalize(reviewedExample(record, result.reference)) !==
      canonicalize(example)
  )
    throw new Error("Example differs from its signed review.");
  checkSource(workspace, record.source);
}

export async function publishTraceCase(
  workspace: string,
  token: string,
  id: string
) {
  const authorized = () => {
    const actor = human(workspace, token);
    if (!operator(actor)) throw new Error("Publishing requires an operator.");
    return actor;
  };
  const publisher = authorized();
  return locked(workspace, id, async () => {
    const { record } = latest(workspace, id),
      result = decision(record);
    requireSourceScope(workspace, authorized(), record.source);
    if (result.status !== "accepted" || result.reference === undefined)
      throw new Error("An independently reviewed reference is required.");
    const reviewDigest = idHash(record);
    const check = () => {
      const current = authorized();
      if (current.userId !== publisher.userId)
        throw new Error("Publishing authority changed.");
      requireSourceScope(workspace, current, record.source);
      checkSource(workspace, record.source);
    };
    check();
    const revision = appendReviewedDatasetCase(
      workspace,
      record.dataset,
      record.head,
      reviewedExample(record, result.reference),
      check
    );
    return {
      id,
      exampleId: "trace-" + id,
      dataset: record.dataset,
      revision: revision.revision,
      reviewDigest,
    };
  });
}

/** Reveal only this tracked user's current assignments. A reviewer never receives another reviewer's labels. */
export function traceCaseInbox(
  workspace: string,
  token: TraceReviewCredential,
  after?: string,
  limit = 50
) {
  const actor = human(workspace, token),
    now = Date.now();
  if (after !== undefined) digest.parse(after);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error("Choose a page size from 1 to 100.");
  const ids = listContainedDir(workspace, assignments(actor.userId))
    .filter((id) => digest.safeParse(id).success && (!after || id > after))
    .sort();
  const page = ids.slice(0, limit);
  let unavailable = 0;
  const items = page.flatMap((id) => {
    try {
      const record = history(workspace, id).at(-1);
      const own = record?.slots.find((s) => s.reviewer === actor.userId);
      if (!record || !own || own.recused || own.label || own.expiresAt <= now)
        return [];
      checkSource(workspace, record.source);
      return [
        {
          id,
          sequence: record.sequence,
          expiresAt: own.expiresAt,
          rubricSha256: record.rubric,
        },
      ];
    } catch {
      unavailable++;
      return [];
    }
  });
  return { items, next: ids.length > limit ? page.at(-1) : null, unavailable };
}
