import { currentReviewPrincipal, type TraceReviewCredential } from "../casebooks/traceReviewIdentity.js";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { hashId } from "../bench/benchRedaction.js";
import { activeUserRecord } from "../auth/authApi.js";
import {  type BoundApproval } from "../governor/boundRecords.js";
import {
  fileReviewRecord,
  requestReviewRecord,
  reviewStatusFor,
  verifiedReviewRecords,
  type ReviewRecordDraft,
} from "../approvals/reviewRecords.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import {
  ensureContainedDir,
  listContainedDir,
  renameContained,
  readContained,
  readContainedOrNull,
  writeContained,
} from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { compareHighWater, highWaterKey, highWaterPath, readHighWater, recordHighWater, workspaceScope } from "../keys/highWater.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { inspectPromptPackArtifact } from "./promptPackArtifact.js";
import { verifyWorkspacePromptPack } from "./promptPackVerifier.js";
import { promptSnapshotsDir } from "./promptPolicyStore.js";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const hash = (value: unknown) => sha256Hex(canonicalize(value));
const dir = ".amc/prompt/stages";
const folder = (agent: string, stage: string) => dir + "/" + id.parse(agent) + "/" + id.parse(stage);
const archive = (sha: string) => dir + "/objects/" + digest.parse(sha) + ".amcprompt";
const maxBytes = 16 * 1024 * 1024;
export const managedSnapshotName = /^(?:[0-9]+|edited-[a-f0-9]{64})\.amcprompt$/;
const signatureKind = "lifecycle-artifact";
export interface StageInput {
  agent: string;
  stage: string;
  expected: string | null;
  candidate?: string;
  rollbackTo?: string;
}
interface Transition {
  schema: "amc.prompt-stage-transition/v1";
  scope: string;
  agent: string;
  stage: string;
  previous: string | null;
  fromPack: string | null;
  packSha256: string;
  packId: string;
  action: "promote" | "rollback";
  rollbackTo: string | null;
  requester: string;
}
interface StageEvent {
  transition: Transition;
  approvedSubject: string;
  at: number;
  sequence: number;
  event: string;
}
export type PromptStagePin = {
  event: string;
  agent: string;
  stage: string;
  packSha256: string;
  packId: string;
  systemMessage: string;
};
export function promptStageOperator(workspace: string, token: TraceReviewCredential) {
  const actor = currentReviewPrincipal(workspace, token);
  if (actor.roles.includes("AGENT") || (!actor.roles.includes("OWNER") && !actor.roles.includes("OPERATOR")))
    throw Error("A tracked workspace operator is required.");
  return actor.userId;
}
const eventName = (index: number) => String(index).padStart(5, "0") + ".json";
const pendingEvent = ".pending-event.json";

function stageMark(workspace: string, agent: string, stage: string) {
  if (isWithin(physicalPathWithMissingSuffix(workspace), physicalPathWithMissingSuffix(highWaterPath()))) {
    throw Error("Prompt stages require a protected AMC home outside the workspace.");
  }
  return highWaterKey("prompt-stage", workspaceScope(workspace) + ":" + hash([agent, stage]));
}

function readHistory(workspace: string, agent: string, stage: string): StageEvent[] {
  const path = folder(agent, stage);
  const key = stageMark(workspace, agent, stage), mark = readHighWater(key);
  const count = mark?.sequence ?? 0;
  const files = listContainedDir(workspace, path).filter((f) => !f.startsWith(".")).sort();
  if (count > 1000 || files.length > count) throw Error("Prompt stage history differs from its protected checkpoint.");
  if (files.length + 1 < count) throw Error("Prompt stage history is truncated behind its protected checkpoint.");
  let previous: string | null = null;
  const events: StageEvent[] = [];
  for (let i = 0; i < count; i++) {
    const file = eventName(i);
    if (i < files.length && files[i] !== file) throw Error("Incomplete prompt stage history.");
    const eventPath = path + "/" + file;
    let bytes = readContainedOrNull(workspace, eventPath, 32768);
    // A committed event may still be in staging after interruption between the protected commit and local rename.
    if (!bytes && i === count - 1) {
      bytes = readContainedOrNull(workspace, path + "/" + pendingEvent, 32768) ?? readContainedOrNull(workspace, eventPath, 32768);
    }
    if (!bytes) throw Error("Prompt stage history is truncated behind its protected checkpoint.");
    const record = parseCanonicalJson(bytes) as { value: StageEvent; signature: ArtifactSignature };
    const value = record.value,
      transition = value.transition;
    if (
      value.sequence !== i ||
      transition.previous !== previous ||
      transition.stage !== stage ||
      transition.agent !== agent ||
      transition.scope !== workspaceIdFromDirectory(workspace) ||
      value.event !== hash([transition, value.at, i]) ||
      value.approvedSubject !== hash(transition) ||
      !verifyArtifactBytesSignature({
        workspace,
        artifactKind: signatureKind,
        bytes: Buffer.from(canonicalize(value)),
        signature: record.signature,
      })
    )
      throw Error("Invalid signed prompt stage history.");
    previous = value.event;
    events.push(value);
  }
  if (mark) compareHighWater(key, mark, events.length, previous ?? "");
  return events;
}
export function checkedStagePack(workspace: string, agent: string, bytes: Buffer) {
  const temp = mkdtempSync(join(tmpdir(), "amc-prompt-stage-"));
  try {
    const file = join(temp, "selected.amcprompt");
    writeFileSync(file, bytes, { mode: 0o600 });
    const result = verifyWorkspacePromptPack(workspace, file);
    if (!result.ok || result.lintStatus !== "PASS") throw Error("Prompt pack signature or lint is not admitted.");
    const data = inspectPromptPackArtifact(file);
    if (
      !data.pack.bindings.providerFilesSha256 ||
      data.pack.agent.agentIdHash !== hashId(agent, 8) ||
      data.pack.agent.workspaceIdHash !== hashId(workspace, 8)
    )
      throw Error("Prompt pack lacks a verified provider, agent or workspace binding.");
    return data;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
function candidateBytes(workspace: string, input: StageInput, history: StageEvent[]): Buffer {
  if ((input.candidate !== undefined) === (input.rollbackTo !== undefined))
    throw Error("Select one snapshot or prior stage event.");
  if (input.rollbackTo !== undefined) {
    const prior = history.find((e) => e.event === input.rollbackTo);
    if (!prior) throw Error("Rollback target is not in the stage history.");
    const data = readContained(workspace, archive(prior.transition.packSha256), maxBytes);
    if (sha256Hex(data) !== prior.transition.packSha256) throw Error("Archived prompt pack changed.");
    return data;
  }
  const p = resolve(workspace, input.candidate!),
    snapshot = relative(promptSnapshotsDir(workspace, input.agent), p);
  if (snapshot !== basename(snapshot) || !managedSnapshotName.test(snapshot))
    throw Error("Select a managed snapshot of the requested agent.");
  return readContained(workspace, relative(workspace, p), maxBytes);
}
function prepare(workspace: string, session: TraceReviewCredential, input: StageInput, reviewRequester?: string) {
  let requester: string;
  if (reviewRequester === undefined) requester = promptStageOperator(workspace, session);
  else {
    const actor = currentReviewPrincipal(workspace, session),
      member = activeUserRecord(workspace, reviewRequester);
    if (
      actor.roles.includes("AGENT") ||
      !actor.roles.some((role) => role === "OWNER" || role === "AUDITOR" || role === "APPROVER") ||
      actor.userId === reviewRequester ||
      !member ||
      member.roles.includes("AGENT") ||
      !member.roles.some((role) => role === "OWNER" || role === "OPERATOR")
    )
      throw Error("The review requires a separate human reviewer and an active requesting operator.");
    requester = reviewRequester;
  }
  const history = readHistory(workspace, input.agent, input.stage),
    current = history.at(-1);
  if ((current?.event ?? null) !== input.expected)
    throw Error("Prompt stage changed. Review the current transition.");
  const bytes = candidateBytes(workspace, input, history),
    pack = checkedStagePack(workspace, input.agent, bytes);
  const transition: Transition = {
    schema: "amc.prompt-stage-transition/v1",
    scope: workspaceIdFromDirectory(workspace),
    agent: input.agent,
    stage: input.stage,
    previous: input.expected,
    fromPack: current?.transition.packSha256 ?? null,
    packSha256: sha256Hex(bytes),
    packId: pack.pack.packId,
    action: input.rollbackTo === undefined ? "promote" : "rollback",
    rollbackTo: input.rollbackTo ?? null,
    requester,
  };
  const currentSha256 = hash(transition);
  const subject = { kind: "compiled-plan" as const, id: "prompt-stage-" + currentSha256, currentSha256 };
  return { transition, subject, bytes, pack, sequence: history.length };
}
export function preparePromptStage(workspace: string, session: TraceReviewCredential, input: StageInput) {
  const { transition, subject, pack } = prepare(workspace, session, input);
  let base: ReturnType<typeof checkedStagePack> | undefined;
  if (transition.fromPack) {
    const bytes = readContained(workspace, archive(transition.fromPack), maxBytes);
    if (sha256Hex(bytes) !== transition.fromPack) throw Error("Archived prompt pack changed.");
    base = checkedStagePack(workspace, input.agent, bytes);
  }
  const describe = (data: ReturnType<typeof checkedStagePack>) => ({
    templateId: data.pack.templateId,
    bindings: data.pack.bindings,
    ...data.providerFiles,
  });
  const before = base ? describe(base) : null,
    after = describe(pack);
  const changes = Object.entries(after).flatMap(([field, value]) => {
    const old = before?.[field as keyof typeof after];
    if (old !== undefined && canonicalize(old) === canonicalize(value)) return [];
    return [{ field, before: old ?? null, after: value }];
  });
  return { transition, subject: { kind: subject.kind, id: subject.id, sha256: subject.currentSha256 }, changes };
}
export function requestPromptStageReview(
  workspace: string,
  session: string,
  input: StageInput,
  requester: string,
  decision: "approved" | "rejected",
  reason: string
) {
  const { subject } = prepare(workspace, session, input, requester);
  return requestReviewRecord(workspace, input.agent, {
    sessionTokenFile: session,
    requesterId: requester,
    subject: { kind: subject.kind, id: subject.id, sha256: subject.currentSha256 },
    decision: z.enum(["approved", "rejected"]).parse(decision),
    findings: [
      { code: "prompt_stage_review", severity: "info", note: z.string().trim().min(1).max(2048).parse(reason) },
    ],
    expiresAt: null,
  });
}

export async function filePromptStageReview(workspace: string, session: string, raw: unknown) {
  const actor = localObservabilityPrincipal(workspace, session);
  const record = raw as { draft?: ReviewRecordDraft; approval?: BoundApproval };
  const draft = record?.draft;
  if (
    actor.roles.includes("AGENT") ||
    !draft ||
    !record.approval ||
    draft.reviewer?.userId !== actor.userId ||
    draft.subject?.kind !== "compiled-plan" ||
    draft.subject.id !== "prompt-stage-" + draft.subject.sha256
  )
    throw Error("Invalid prompt stage review handoff.");
  return fileReviewRecord(workspace, draft, record.approval);
}

export async function applyPromptStage(workspace: string, session: TraceReviewCredential, input: StageInput, previewedSubject?: string) {
  promptStageOperator(workspace, session);
  const location = folder(input.agent, input.stage);
  return withControlFileLockAsync({
    root: ensureContainedDir(workspace, location),
    name: "publish",
    operation: async () => {
      const { transition, subject, bytes, sequence } = prepare(workspace, session, input);
      if (previewedSubject !== undefined && subject.currentSha256 !== previewedSubject) throw Error("The previewed stage transition changed.");
      const check = () => {
        const now = Date.now();
        const reviewed = verifiedReviewRecords(workspace).some(
          (review) =>
            review.subject.kind === subject.kind &&
            review.subject.id === subject.id &&
            review.subject.sha256 === subject.currentSha256 &&
            review.decision === "approved" &&
            review.requesterId === transition.requester &&
            review.reviewer.userId !== transition.requester &&
            (review.expiresAt === null || Date.parse(review.expiresAt) > now)
        );
        if (
          promptStageOperator(workspace, session) !== transition.requester ||
          !reviewed ||
          reviewStatusFor(workspace, subject, now) !== "approved"
        )
          throw Error("An independent current approval of this exact stage transition is required.");
      };
      check();
      const at = Date.now(),
        event = hash([transition, at, sequence]);
      const value: StageEvent = { transition, sequence, at, event, approvedSubject: subject.currentSha256 };
      const signature = await signArtifactBytesAsync({
        workspace,
        artifactKind: signatureKind,
        bytes: Buffer.from(canonicalize(value)),
      });
      const existing = readContainedOrNull(workspace, archive(transition.packSha256), maxBytes);
      if (existing && sha256Hex(existing) !== transition.packSha256) throw Error("Archived prompt pack changed.");
      if (!existing) writeContained(workspace, archive(transition.packSha256), bytes, 0o600);
      checkedStagePack(workspace, input.agent, bytes);
      check();
      if (sequence >= 1000) throw Error("Stage history exceeds its bound.");
      const committed = readHistory(workspace, input.agent, input.stage);
      if ((committed.at(-1)?.event ?? null) !== transition.previous) throw Error("Prompt stage changed while signing.");
      if (sequence && !readContainedOrNull(workspace, location + "/" + eventName(sequence - 1), 32768)) {
        renameContained(workspace, location + "/" + pendingEvent, location + "/" + eventName(sequence - 1));
      }
      const encoded = canonicalize({ value, signature });
      if (!verifyArtifactBytesSignature({ workspace, artifactKind: signatureKind, bytes: Buffer.from(canonicalize(value)), signature })) {
        throw Error("Prompt stage signature could not be verified.");
      }
      writeContained(workspace, location + "/" + pendingEvent, encoded, 0o600);
      if (!recordHighWater(stageMark(workspace, input.agent, input.stage), sequence + 1, event)) {
        throw Error("The protected prompt stage checkpoint could not be committed.");
      }
      renameContained(workspace, location + "/" + pendingEvent, location + "/" + eventName(sequence));
      return value;
    },
  });
}
export function promptStageHistory(workspace: string, session: TraceReviewCredential, agent: string, stage: string) {
  promptStageOperator(workspace, session);
  return readHistory(workspace, agent, stage);
}
export function pinPromptStage(workspace: string, session: TraceReviewCredential, agent: string, stage: string): PromptStagePin {
  const current = promptStageHistory(workspace, session, agent, stage).at(-1);
  if (!current) throw Error("Prompt stage is empty.");
  const { packSha256, packId } = current.transition;
  const bytes = readContained(workspace, archive(packSha256), maxBytes);
  if (sha256Hex(bytes) !== packSha256) throw Error("Archived prompt pack changed.");
  const data = checkedStagePack(workspace, agent, bytes);
  promptStageOperator(workspace, session);
  return Object.freeze({
    event: current.event,
    agent,
    stage,
    packSha256,
    packId,
    systemMessage: data.providerFiles.generic.systemMessage,
  });
}
