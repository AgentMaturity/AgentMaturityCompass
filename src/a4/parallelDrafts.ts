import { setTimeout as delay } from "node:timers/promises";
import YAML from "yaml";
import { CODEX_REQUEST_TIMEOUT_MS } from "../llm/providers/codexApp.js";
import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { mentionsRecord } from "./draftEvidenceId.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { replyFileTarget } from "../attest/runManifestSchema.js";
import { readReplyText } from "../attest/replyTextFile.js";
import { replyRules } from "../attest/replyCheckSchema.js";
import { matchReplyRules } from "../attest/replyTerms.js";
import { verifyRunWithReply } from "../attest/runManifestVerification.js";
import { actionPolicySchema } from "../governor/actionPolicySchema.js";
import { assertActionPolicyWriterReady, verifyActionPolicySignature } from "../governor/actionPolicyStore.js";
import { assertNativeExecutionIdentity, NativeAdmissionError } from "../studio/nativeAdmission.js";
import { reviewWindow } from "../studio/draftRecovery.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { SETTLE_MS } from "../studio/nativeTaskReads.js";
import { readTrialReply } from "../studio/nativePractice.js";
import { nativeTaskId, NativeTaskDescriptors, taskBodyHash } from "../studio/nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import { STUDIO_DRAFT_CONNECTIONS, STUDIO_DRAFT_PROVIDERS } from "../llm/studioProviders.js";
import { matchesTrialConnection } from "../studio/nativeTrial.js";
import { assertQueueText, draftChildId, taskQueue, type DraftDelivery } from "../studio/taskQueueStore.js";
import { actionPolicyState } from "../tools/guards/actionPolicyGuard.js";
import { sha256Hex } from "../utils/hash.js";
import { a4Fail, assertNoSecrets, readJson, type A4Route } from "./a4Router.js";
import { headSeqSchema } from "./a4Schema.js";
import { combineDrafts, draftGitVersion, draftName, draftZipAvailable, supportsDraftZip } from "./draftWorktrees.js";
import { confirmCodexConnection, localOwner, modelName, prepareReview } from "./trialRouter.js";

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const draft = z.strictObject({ file: draftName, example: z.string().trim().min(1).max(6000), checks: replyRules.optional() });
const request = z.strictObject({
  expectedHeadSeq: headSeqSchema, clientRequestId: z.string().uuid(),
  provider: z.enum(STUDIO_DRAFT_PROVIDERS), model: modelName.optional(),
  connection: z.enum(STUDIO_DRAFT_CONNECTIONS), level: z.enum(["separate", "review-merge"]), drafts: z.tuple([draft, draft])
});
const approved = request.extend({ confirmed: z.literal(true), reviewDigest: hex });
const combine = approved.extend({ mergeDigest: hex });
type Request = z.infer<typeof request>;
const changed = () => a4Fail(409, "A4_REVIEW_CHANGED", "These drafts, permissions or results changed. Review them again.");
const blocked = () => a4Fail(409, "A4_DRAFT_POLICY", "Workspace policy does not allow this choice. Check the signed Action Policy or try separate drafts.");

function checkApproval(workspace: string, requested: Request["level"]) {
  try {
    assertActionPolicyWriterReady(workspace);
    if (actionPolicyState(workspace) === "not configured") return sha256Hex("amc/signed-absence/tool-free-drafts/v1");
    let verified: string | undefined;
    const status = verifyActionPolicySignature(workspace, undefined, (bytes, digest) => {
      const level = actionPolicySchema.parse(YAML.parse(bytes.toString("utf8"), { maxAliasCount: 0 })).parallelDrafts;
      if (level !== "deny" && (level !== "separate" || requested === "separate")) verified = digest;
    });
    if (status.valid && verified) return verified;
  } catch { /* Neither an invalid signature nor a pending rewrite grants permission. */ }
  throw blocked();
}

function prepare(route: A4Route, project: string, body: Request, surface: "pair" | "recorded-pair") {
  const { level, connection, provider, model, clientRequestId, expectedHeadSeq } = body;
  if (!matchesTrialConnection(provider, connection) || (model === undefined) !== (provider === "stub"))
    throw a4Fail(400, "INPUT_INVALID", "Choose one matching connection for both drafts.");
  const policyDigest = checkApproval(route.workspace, level);
  const one = (index: 0 | 1) => {
    const { file, example, checks } = body.drafts[index];
    const reviewed = prepareReview(route, project, { provider, connection, model, expectedHeadSeq,
      clientRequestId: draftChildId(clientRequestId, index), example, checks }, surface);
    // Check the fictional text separately. The user's complete brief is kept in the trial, never copied into the queue.
    assertQueueText({ ...reviewed.input, prompt: example });
    const taskId = nativeTaskId(reviewed.actor.principalId, reviewed.input.clientRequestId);
    return { ...reviewed, file, taskId, checks };
  };
  const pair = [one(0), one(1)] as const;
  const { input, actor, native, controls, industryPack } = pair[0];
  const parent = { ...input, clientRequestId, prompt: "Prepare two text drafts for the owner's review." };
  const parentTaskId = nativeTaskId(actor.principalId, clientRequestId);
  const children = pair.map(({ taskId, file, input, binding, systemPrompt }) =>
    ({ taskId, file, prompt: input.prompt, systemPrompt, reviewDigest: binding.reviewDigest }));
  const scope = { parentTaskId, level, provider, model: model ?? null, connection, policyDigest, children,
    ...(connection === "codex" ? { promptCount: 2, mayIncurCharges: true, upstreamActions: "unknown" } : {}) };
  const reviewDigest = taskBodyHash(["amc/parallel-drafts/v1", scope]);
  const assertCurrent = (): void => {
    if (prepare(route, project, body, surface).review.reviewDigest !== reviewDigest) throw changed();
  };
  return { pair, parent, actor, native, assertCurrent, review: { ...scope, reviewDigest, controls, industryPack } };
}

type Plan = ReturnType<typeof prepare>;
async function checkDelivery(level: Request["level"]) {
  if (level === "review-merge" && (!draftZipAvailable() || !supportsDraftZip(await draftGitVersion())))
    throw a4Fail(409, "A4_DRAFT_ZIP_UNAVAILABLE", "Combining drafts needs Git 2.38 or newer on Mac or Linux. Keep the replies separate to continue.");
}

async function reply(route: A4Route, projectId: string, child: Plan["pair"][number], sessionId: string, settling = false) {
  const { taskId, actor, native, file, binding } = child;
  try {
    const signed = await native.service.trialManifest!(actor, taskId, sessionId, projectId);
    const { run, verdict } = verifyRunWithReply(signed.manifest, signed.keyFingerprint);
    const descriptor = new NativeTaskDescriptors(route.workspace).read(taskId);
    if (!descriptor || descriptor.trial?.reviewDigest !== binding.reviewDigest || run.trial?.reviewDigest !== binding.reviewDigest) throw changed();
    const { textBlocks } = readTrialReply(route.workspace, descriptor, run);
    const text = textBlocks.join("");
    // This endpoint and the ZIP both contain the original bytes. Never return text hidden by Studio.
    const replySha256 = sha256Hex(text);
    if (readReplyText(Buffer.from(text)) !== text || redactSdkText(text) !== text ||
        replyFileTarget(run, verdict)?.digest !== replySha256) throw changed();
    assertNoSecrets({ text }, "This draft");
    const result = { taskId, sessionId, file, text, replySha256, sealEventHash: run.sealEventHash };
    if (!child.checks) return result;
    // Each verdict must cover this exact text and this child's reviewed rules. Only the checker can issue it.
    if (!verdict || run.trial.check?.setup.checksDigest !== binding.checksDigest || verdict.textDigest !== replySha256 ||
        taskBodyHash(verdict.rules) !== taskBodyHash(matchReplyRules(text, child.checks))) throw changed();
    return { ...result, check: { status: verdict.status, claimed: verdict.claimed, rules: verdict.rules } };
  } catch (error) {
    if (settling && error instanceof SessionHistoryRefused && error.code === "CHANGED") return null;
    throw a4Fail(409, "A4_EVIDENCE_UNAVAILABLE", "AMC could not verify both drafts for sharing. A reply may contain sensitive text. Check each run. No files were combined.");
  }
}

// Codex gives no output ceiling. Until usage arrives, signed budgets can hold
// another dispatch from the same agent. Never waive that hold or retry a send.
async function waitForFirstCodexDraft(route: A4Route, projectId: string, first: Plan["pair"][0]) {
  const deadline = performance.now() + CODEX_REQUEST_TIMEOUT_MS + 10_000;
  while (!route.res.destroyed && performance.now() < deadline) {
    const task = first.native.service.poll(first.actor, first.taskId).task;
    if (task.state === "closed" && task.history.status === "authenticated") {
      if (!task.sessionId || task.turnEndReason !== "complete") throw changed();
      await reply(route, projectId, first, task.sessionId);
      return;
    }
    if ((task.state === "closed" && !task.history.retryable) ||
        ["failed", "released", "releasing", "cancel-requested"].includes(task.state)) throw changed();
    await delay(500);
  }
  throw changed();
}

async function handle(route: A4Route, projectId: string, action: string) {
  localOwner(route);
  if (action === "review") {
    const { body } = await readJson(route, request);
    const { review, assertCurrent } = prepare(route, projectId, body, "pair");
    await checkDelivery(review.level);
    if (review.connection === "codex") await confirmCodexConnection("either example", assertCurrent);
    return review;
  }
  const { body } = action === "merge" || action === "keep" ? await readJson(route, combine) : await readJson(route, approved);
  // Reading or saving an existing pair never starts another provider request.
  const { pair, parent, actor, native, review, assertCurrent } = prepare(route, projectId, body, action === "run" ? "pair" : "recorded-pair");
  const { parentTaskId, level, policyDigest, reviewDigest } = review;
  if (reviewDigest !== body.reviewDigest) throw changed();
  // A changed host must still permit reading and keeping the existing drafts.
  if (level === "review-merge" && (action === "run" || action === "merge")) {
    await checkDelivery(level);
    assertCurrent();
  }
  const queue = taskQueue(route.workspace);
  const ids = [parentTaskId, pair[0].taskId, pair[1].taskId];
  const stop = async () => {
    try { await native.service.stopDraftPair!(parentTaskId); }
    catch { throw a4Fail(409, "A4_DRAFT_PENDING", "AMC could not confirm that both requests stopped. Check Previous runs before trying again."); }
    return { state: "blocked", parentTaskId, reason: "DRAFT_FAILED" };
  };
  if (action === "run") {
    if (review.connection === "codex") await confirmCodexConnection("either example", assertCurrent);
    if (!native.service.assertDraftCapacity || !native.service.stopDraftPair) throw blocked();
    native.service.assertDraftCapacity();
    assertNativeExecutionIdentity({ actor: native.admissionActor, provider: parent.provider, tools: "none" });
    const descriptors = new NativeTaskDescriptors(route.workspace);
    if (ids.some(id => descriptors.read(id))) throw changed();
    const claimed = queue.claimDrafts(actor.principalId, [parent, ...pair.map(c => c.input)], { level, policyDigest, reviewDigest });
    const checkDispatch = () => {
      assertCurrent();
      if (review.connection !== "codex") return;
      const heads = queue.series(ids);
      if (route.res.destroyed || heads.length !== claimed.length || heads.some((head, i) => head.digest !== claimed[i]!.digest))
        throw changed();
    };
    const start = async ({ input, binding, taskId, checks }: Plan["pair"][number]) => {
      checkDispatch();
      const task = await native.service.start(actor, input, { binding, assertCurrent: checkDispatch, checks });
      if (task.state === "failed" || task.taskId !== taskId) throw changed();
    };
    if (review.connection === "codex") {
      try {
        await start(pair[0]);
        await waitForFirstCodexDraft(route, projectId, pair[0]);
        await start(pair[1]);
      } catch { return stop(); }
    } else if ((await Promise.allSettled(pair.map(start))).some(result => result.status === "rejected")) return stop();
    return { state: "working", parentTaskId };
  }
  const heads = queue.series(ids);
  if (heads.length !== 3 || heads.some(h => h.admission.draft?.reviewDigest !== reviewDigest ||
      h.admission.principalId !== actor.principalId || h.admission.draft.level !== level)) throw changed();
  if (action === "read" && heads[0]!.state === "FAILED")
    return { state: "blocked", parentTaskId, reason: heads[0]!.reason };
  const separate = level === "separate";
  if (action === "merge" && separate) throw blocked();
  const finished = heads[0]!.reason === "DRAFTS_SEPARATE";
  if (finished && action !== "read" || (!finished && Date.now() - heads[0]!.ts >= reviewWindow)) throw changed();
  if (!finished && heads.some(h => h.state !== "CLAIMED")) throw changed();
  const a = native.service.poll(actor, pair[0].taskId).task;
  const b = native.service.poll(actor, pair[1].taskId).task;
  const tasks = [a, b];
  const ended = tasks.filter(task => task.state === "closed" || task.state === "released");
  if (tasks.some(task => task.state === "failed") || ended.some(task => !task.sessionId ||
      (task.history.status === "authenticated" && (task.state === "released" || task.turnEndReason !== "complete")))) {
    if (finished) throw changed();
    return stop();
  }
  // Both drafts append to one store. A read can race the other draft's last write.
  // Missing evidence never authorizes delivery. It also does not prove that a child failed.
  const unavailable = ended.filter(task => task.history.status !== "authenticated");
  if (unavailable.length) {
    if (action === "read" && unavailable.every(task => task.history.retryable)) return { state: "working", parentTaskId };
    throw a4Fail(409, "A4_EVIDENCE_UNAVAILABLE", "AMC could not verify both replies. Check their records before continuing.");
  }
  if (a.state !== "closed" || b.state !== "closed" || !a.sessionId || !b.sessionId) {
    if (action !== "read") throw changed();
    return { state: "working", parentTaskId };
  }
  const sessionIds: [string, string] = [a.sessionId, b.sessionId];
  // Poll only while the last close settles. A hard refusal from either child always wins.
  const age = Date.now() - Math.max(a.updatedAt, b.updatedAt);
  const settling = action === "read" && age >= 0 && age < SETTLE_MS;
  const [first, second] = await Promise.all([reply(route, projectId, pair[0], a.sessionId, settling),
    reply(route, projectId, pair[1], b.sessionId, settling)]);
  if (!first || !second) return { state: "working", parentTaskId };
  const children: [typeof first, typeof second] = [first, second];
  const mergeDigest = taskBodyHash(["amc/owner-reviewed-pair/v1", reviewDigest, children]);
  const delivery: DraftDelivery = { mergeDigest, children: [pair[0].taskId, pair[1].taskId],
    replies: [children[0].replySha256, children[1].replySha256] };
  assertCurrent();
  if (action === "keep" && (!("mergeDigest" in body) || body.mergeDigest !== mergeDigest)) throw changed();
  // A sample repeats the owner's input. Only a model reply can hold an invented reference.
  const reference = parent.provider !== "stub" && children.some(child => mentionsRecord(child.text));
  if (reference && action === "merge") throw a4Fail(409, "A4_DRAFT_EVIDENCE_ID",
    "A reply contains what looks like an AMC evidence ID. AMC supplied none for these examples. Check each draft separately. No files were combined.");
  const missed = children.some(child => "check" in child && child.check.status !== "passed");
  if (missed && action === "merge") throw a4Fail(409, "A4_DRAFT_CHECK_FAILED",
    "A draft missed a text rule. Read the replies separately. No files were combined.");
  if (finished || separate || reference || missed || action === "keep") {
    if (!finished) queue.finishDrafts(heads, "SEPARATE", { sessionIds, delivery });
    else if (heads[0]!.delivery?.mergeDigest !== mergeDigest) throw changed();
    return { state: "separate", parentTaskId, children };
  }
  if (action === "read") return { state: "review", parentTaskId, children, mergeDigest };
  if (!("mergeDigest" in body) || body.mergeDigest !== mergeDigest) throw changed();
  const combined = await combineDrafts(children, identity => {
    assertCurrent();
    if (Date.now() - heads[0]!.ts >= reviewWindow) throw changed();
    heads[0] = queue.stageDrafts(heads[0]!, { ...identity, mergeDigest });
  }, index => {
    assertCurrent();
    const head = heads[index + 1]!;
    if (queue.read(head.taskId)?.digest !== head.digest) throw changed();
  }).catch(async () => {
    if (heads[0]?.stage) await stop();
    throw a4Fail(409, "A4_COMBINE_FAILED",
    "AMC could not combine these drafts. Check that Git 2.38 or newer is available on this computer. You can still copy each reply."); });
  assertCurrent();
  if (!combined) {
    queue.finishDrafts(heads, "MERGE_CONFLICT", { sessionIds, delivery });
    return { state: "blocked", parentTaskId, reason: "MERGE_CONFLICT" };
  }
  const [result] = queue.finishDrafts(heads, "COMBINED", { sessionIds, delivery: { ...delivery, combined: combined.receipt } });
  return { state: "combined", parentTaskId, eventId: result!.eventId, ...combined.receipt, archive: combined.archive };
}

export async function handleParallelDrafts(route: A4Route, projectId: string, action: string) {
  try {
    const response = await handle(route, projectId, action);
    localOwner(route);
    apiSuccess(route.res, response);
  } catch (error) {
    if (error instanceof NativeTaskServiceError || error instanceof NativeAdmissionError)
      throw a4Fail(error.statusCode, error.code, error.message);
    throw error;
  }
}
