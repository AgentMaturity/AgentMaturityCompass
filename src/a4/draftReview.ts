/** Give one local reviewer a short-lived view of an already checked example.
 * Only the current signed COMMENT may grant access. No comment text is parsed as a grant.
 * This never starts a model, casts a gate vote, issues a lease or records a maturity score. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { mentionsRecord } from "../console/assets/a4RecordHint.js";
import { loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { verifyRunManifest } from "../attest/runManifestVerification.js";
import { listVerifiedUsers } from "../auth/authApi.js";
import { readTrialReply } from "../studio/nativePractice.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { trialContext } from "../studio/nativeTrial.js";
import { signedTrial } from "../studio/nativeTrialManifest.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import type { A4ReadinessState } from "./a4Readiness.js";
import { a4Fail, assertNoSecrets, mutationResult, precheck, priorRequest, readJson, requirePrincipal, type A4Route } from "./a4Router.js";
import { clientRequestIdSchema, headSeqSchema } from "./a4Schema.js";
import { loadA4State } from "./a4Gates.js";
import { A4StoreError, type A4RequestKey } from "./a4Store.js";
import { checkIndustryBinding } from "./industryBinding.js";
import { answerGaps, answerValues, answersDigestOf, aspireSpecOf } from "./spec/aspire.js";
import { requireActiveShortcut } from "./trialReference.js";
import { localParticipant } from "./trialRouter.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const member = z.string().regex(/^LOCAL_USER:.{1,220}$/);
const head = z.strictObject({ expectedHeadSeq: headSeqSchema });
const ref = head.extend({ taskId: hash, sessionId: z.string().min(1).max(200) });
const propose = ref.extend({ clientRequestId: clientRequestIdSchema, digest: hash, recipient: member, confirmed: z.literal(true) });
const inspect = head.extend({ reviewId: z.string().uuid() });
const withdraw = inspect.extend({ clientRequestId: clientRequestIdSchema });
const feedback = withdraw.extend({ digest: hash, choice: z.enum(["keep", "return"]) });
const requesting = (value: z.infer<typeof ref>): value is z.infer<typeof propose> => "recipient" in value;
const deciding = (value: z.infer<typeof inspect>): value is z.infer<typeof feedback> => "choice" in value;
const lifetime = 24 * 60 * 60_000;
const marker = z.strictObject({
  schema: z.literal("amc.a4-draft-review/v1"), status: z.enum(["waiting", "kept", "returned", "withdrawn"]),
  reviewId: z.string().uuid(), ownerKey: member, recipient: member, taskId: hash, digest: hash,
  requestedAt: z.number().int().positive(), expiresAt: z.number().int().positive(), requestHash: hash.optional()
});
export type DraftReview = z.infer<typeof marker>;

function refused(): never {
  throw a4Fail(403, "A4_REVIEW_PRIVATE", "Only the creator and the chosen local reviewer can use this request.");
}
function changed(): never {
  throw a4Fail(409, "A4_REVIEW_OUTDATED", "This request or its signed record changed. Reopen the project and check the draft.");
}

function reviewAt(state: A4ReadinessState, seq: number) {
  const link = state.chain.find(item => item.seq === seq);
  if (link?.kind !== "COMMENT" || link.body.cardId !== "draft-review" || !link.body.draftReview) return;
  const parsed = marker.safeParse(link.body.draftReview);
  if (!parsed.success) return changed();
  const m = parsed.data;
  const actor = m.status === "waiting" || m.status === "withdrawn" ? m.ownerKey : m.recipient;
  if (link.body.actorKey !== actor || m.ownerKey !== state.project.created_by_key || m.ownerKey === m.recipient ||
      m.expiresAt !== m.requestedAt + lifetime || Date.now() < m.requestedAt) return changed();
  return { review: m, link };
}

const latest = (state: A4ReadinessState) => reviewAt(state, state.project.head_seq)?.review;

function participants(workspace: string, state: A4ReadinessState) {
  const { users, signerFingerprint } = listVerifiedUsers(workspace);
  const owner = state.project.created_by_key;
  const active = users.filter(person => person.status === "ACTIVE");
  const creator = active.find(person => "LOCAL_USER:" + person.userId === owner && person.roles.includes("OWNER"));
  if (!creator) return refused();
  const recipients = active.flatMap(user => {
    const key = "LOCAL_USER:" + user.userId;
    const assigned = state.members.some(person => person.principalKey === key && person.username === user.username &&
      person.roles.some(role => role === "approver" || role === "reviewer"));
    return key !== owner && assigned && user.roles.includes("APPROVER") ? [{ key, name: user.username }] : [];
  });
  return { recipients, creator: creator.username, signerFingerprint };
}

/** Reconstruct readable text only after admission. The reply checker and the sealed transcript
 * must still agree with the original manifest. Never sign a replacement while reading. */
function checkedDraft(route: A4Route, state: A4ReadinessState, taskId: string, sessionId?: string) {
  const { workspace } = route;
  const project = state.project;
  const task = new NativeTaskDescriptors(workspace).read(taskId);
  if (!task || task.principalId !== "session:" + project.created_by_key || task.agentId !== project.agent_id ||
      task.trial?.projectId !== project.project_id || (sessionId && task.sessionId !== sessionId)) return refused();
  const trial = task.trial;
  if (task.provider === "stub" || trial.connection === "sample" || trial.practice)
    throw a4Fail(409, "A4_REVIEW_REAL_RUN", "Choose a connected model and run one fictional example with a check first.");
  if (!task.sessionId || task.archivedAt !== undefined || task.detached || task.demo || task.tools !== "none" ||
      task.forkedFrom || !trial.checksDigest) return changed();
  const { answers } = aspireSpecOf(state);
  const pack = checkIndustryBinding(state, answerValues(answers));
  const { policy, verdict } = loadVerifiedApprovalPolicy(workspace);
  if (verdict === "unsigned" || Object.values(answerGaps(answers)).some(items => items.length > 0) ||
      trial.answersDigest !== answersDigestOf(answers) || trial.packDigest !== (pack?.digest ?? null) ||
      trial.contextDigest !== trialContext(workspace, project.agent_id, task.provider).contextDigest) return changed();
  requireActiveShortcut(route, project.created_by_key, trial);
  const result = signedTrial(workspace, task, task.sessionId, project.project_id, loadTrustContext(), { recordedOnly: true });
  const check = "replyCheck" in result && result.replyCheck;
  if (!check || check.status !== "passed")
    throw a4Fail(409, "A4_REVIEW_CHECK_REQUIRED", "Choose an example that passed the checks you set before running it.");
  const run = verifyRunManifest(result.manifest, result.keyFingerprint);
  const { prompt, textBlocks } = readTrialReply(workspace, task, run);
  const reply = textBlocks.join("");
  if (!reply.trim() || sha256Hex(reply) !== check.textDigest || run.endings.length !== 1 || run.endings[0] !== "complete" ||
      run.requests[0]?.offeredTools?.length !== 0 || /[\0\u202a-\u202e\u2066-\u2069]/u.test(prompt + reply)) return changed();
  // The owner's preview and request, and an invited reviewer's open and decide, all stop here.
  if (mentionsRecord(reply)) throw a4Fail(409, "A4_REVIEW_EVIDENCE_ID",
    "The reply contains what looks like an AMC evidence ID. AMC supplied none for this example, so AMC does not share this reply for review.");
  assertNoSecrets({ prompt, reply }, "This example");
  return { prompt, reply, policy, descriptor: sha256Hex(canonicalize(task)), runDigest: check.runDigest, fingerprint: result.keyFingerprint,
    checked: check.rules.map(rule => rule.kind), checkedAt: check.recordedAt,
    provider: task.provider, model: task.model, packId: pack?.id ?? null };
}

/** A verification may take time. Recheck both identities and the project after it finishes,
 * and again in the store's write transaction before the signed decision can take effect. */
function currentPeople(route: A4Route, state: A4ReadinessState, people: ReturnType<typeof participants>) {
  route.assertAuthority?.();
  const current = participants(route.workspace, state);
  if (canonicalize(people) !== canonicalize(current)) return changed();
  const project = route.store.readHead(state.project.project_id);
  if (!project || project.head_seq !== state.project.head_seq || project.head_digest !== state.project.head_digest) return changed();
}

function access(route: A4Route, state: A4ReadinessState, taskId: string, sessionId?: string, recipient?: string, pending?: DraftReview) {
  route.assertAuthority?.();
  const people = participants(route.workspace, state);
  if (recipient && !people.recipients.some(person => person.key === recipient)) return refused();
  let draft: ReturnType<typeof checkedDraft>;
  try { draft = checkedDraft(route, state, taskId, sessionId); }
  catch (error) {
    if (error instanceof A4StoreError) throw error;
    return changed();
  }
  const bind = (details: Omit<typeof draft, "descriptor">) =>
    sha256Hex(canonicalize({ ...people, ...details, taskId, projectId: state.project.project_id }));
  let digest = bind(draft);
  // Earlier signed invitations bound the checked content without the task descriptor.
  // Only their exact digest can opt into this read path. Recheck the descriptor in both cases.
  if (pending && !pending.requestHash && digest !== pending.digest) {
    const { descriptor: _, ...original } = draft;
    digest = bind(original);
  }
  const { prompt, reply, provider, model, packId, checked, checkedAt } = draft;
  const recheck = () => {
    const task = new NativeTaskDescriptors(route.workspace).read(taskId);
    const approval = loadVerifiedApprovalPolicy(route.workspace);
    if (!task || !task.trial || sha256Hex(canonicalize(task)) !== draft.descriptor ||
        approval.verdict === "unsigned" || canonicalize(approval.policy) !== canonicalize(draft.policy) ||
        task.trial.contextDigest !== trialContext(route.workspace, task.agentId, task.provider).contextDigest) return changed();
    currentPeople(route, state, people);
    return digest;
  };
  recheck();
  const view = { digest, prompt, reply, provider, model, packId, checked, checkedAt, creator: people.creator, recipients: people.recipients };
  return { view, recheck };
}

function record(route: A4Route, state: A4ReadinessState, value: DraftReview, request: A4RequestKey | undefined, recheck: () => string) {
  route.assertAuthority?.();
  if (!request) return changed();
  const action = {
    waiting: "The creator asked for feedback on one checked example.",
    withdrawn: "The creator withdrew the request for feedback.",
    returned: "The reviewer asked for changes to the draft.",
    kept: "The reviewer would keep this draft."
  }[value.status];
  const result = route.store.addComment(state.project.project_id, {
    actor: requirePrincipal(route), cardId: "draft-review", request, draftReview: marker.parse({ ...value, requestHash: request.bodyHash }),
    reviewChecks: { response: summary(value), readiness: () => {
      const digest = recheck();
      if (Date.now() < value.requestedAt || Date.now() >= value.expiresAt) return changed();
      return digest;
    } },
    body: action + " Local feedback only. This does not approve a release.", expectedHeadSeq: state.project.head_seq
  });
  if (result.replay) {
    const reviewer = value.status === "kept" || value.status === "returned";
    if (active(route, state.project.project_id, state.project.head_seq, reviewer, request)) return changed();
    return;
  }
  apiSuccess(route.res, mutationResult(result, summary(value)));
}

function summary(m: DraftReview) {
  return { status: m.status, reviewId: m.reviewId, expiresAt: m.expiresAt, effect: "feedback-only" };
}

function active(route: A4Route, projectId: string, expected: number, reviewer: boolean, request?: A4RequestKey) {
  const { principal } = localParticipant(route, reviewer ? "APPROVER" : "OWNER");
  const replay = priorRequest(route.store, request, projectId);
  const seq = replay ? route.store.readHead(projectId)?.head_seq ?? expected : expected;
  const state = precheck(route, projectId, reviewer ? "requestChanges" : "ask", seq, true);
  const creator = state.project.created_by_key === principal.key;
  if ((reviewer && creator) || (!reviewer && !creator)) return refused();
  if (state.project.stage !== "aspire" || state.project.hold || state.project.deployed_release_id) return changed();
  if (replay) {
    // The cache locates the retry. Only the verified COMMENT supplies its response.
    // The signed hash binds the route, project, chosen action and all request fields.
    const saved = reviewAt(state, expected + 1);
    if (!request || !saved || saved.link.body.actorKey !== principal.key ||
        saved.review.requestHash !== request.bodyHash) return changed();
    const people = participants(route.workspace, state);
    const recipient = saved.review.recipient;
    if ((reviewer && recipient !== principal.key) ||
        (saved.review.status !== "withdrawn" && !people.recipients.some(person => person.key === recipient))) return refused();
    currentPeople(route, state, people);
    apiSuccess(route.res, { projectId, seq: saved.link.seq, kind: saved.link.kind,
      bodyDigest: sha256Hex(canonicalize(saved.link.body)), ...summary(saved.review), replay: true });
    return null;
  }
  return state;
}

export async function handleDraftReview(route: A4Route, projectId: string, action: string) {
  route.res.setHeader("Cache-Control", "private, no-store");
  const actor = requirePrincipal(route);
  if (action === "preview" || action === "request") {
    const { body, request } = action === "preview" ? await readJson(route, ref) : await readJson(route, propose);
    const state = active(route, projectId, body.expectedHeadSeq, false, request);
    if (!state) return;
    const pending = latest(state);
    if (pending?.status === "waiting" && pending.expiresAt > Date.now())
      throw a4Fail(409, "A4_REVIEW_PENDING", "There is already a request for this project. Open it to check its status or withdraw it first.");
    const { view, recheck } = access(route, state, body.taskId, body.sessionId, requesting(body) ? body.recipient : undefined);
    if (!requesting(body)) return apiSuccess(route.res, view);
    if (body.digest !== view.digest) return changed();
    const now = Date.now();
    return record(route, state, {
      schema: "amc.a4-draft-review/v1", status: "waiting", reviewId: randomUUID(), taskId: body.taskId,
      recipient: body.recipient, ownerKey: actor.key, digest: view.digest, requestedAt: now, expiresAt: now + lifetime
    }, request, recheck);
  }
  if (action === "inbox") {
    const { body } = await readJson(route, head);
    const reviewer = !actor.roles.includes("OWNER") || loadA4State(route.store, projectId, Date.now()).project.created_by_key !== actor.key;
    const state = active(route, projectId, body.expectedHeadSeq, reviewer);
    if (!state) return;
    const m = latest(state);
    if (!m || (reviewer && m.recipient !== actor.key) || (m.status === "waiting" && m.expiresAt <= Date.now()))
      return apiSuccess(route.res, { status: "none" });
    const people = participants(route.workspace, state);
    const recipient = people.recipients.find(person => person.key === m.recipient);
    if (reviewer && !recipient) return refused();
    return apiSuccess(route.res, { ...summary(m), reviewer, creator: people.creator, recipient: recipient?.name ?? null,
      ...(!reviewer ? { taskId: m.taskId } : {}) });
  }
  const { body, request } = action === "decide" ? await readJson(route, feedback)
    : action === "withdraw" ? await readJson(route, withdraw) : await readJson(route, inspect);
  const state = active(route, projectId, body.expectedHeadSeq, action !== "withdraw", request);
  if (!state) return;
  const m = latest(state);
  if (!m || m.status !== "waiting" || m.reviewId !== body.reviewId || m.expiresAt <= Date.now()) return changed();
  if (action === "withdraw") {
    const people = participants(route.workspace, state);
    return record(route, state, { ...m, status: "withdrawn" }, request, () => {
      currentPeople(route, state, people);
      return m.digest;
    });
  }
  if (actor.key !== m.recipient) return refused();
  const { view: { recipients: _, ...view }, recheck } = access(route, state, m.taskId, undefined, m.recipient, m);
  if (m.digest !== view.digest || m.expiresAt <= Date.now()) return changed();
  if (!deciding(body)) return apiSuccess(route.res, { ...view, ...summary(m) });
  if (body.digest !== m.digest) return changed();
  return record(route, state, { ...m, status: body.choice === "keep" ? "kept" : "returned" }, request, recheck);
}
