import { peopleState } from "../auth/firstPerson.js";
import { ACCOUNT_NEEDED } from "../studio/nativeAdmission.js";
import { isDirectPerson } from "../studio/directPerson.js";
import { z } from "zod";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { trialPrice } from "./trialPrice.js";
import { replyRules } from "../attest/replyCheckSchema.js";
import { practiceBatch } from "../diagnostic/practice/profile.js";
import { practiceBatchId } from "../diagnostic/practice/receipts.js";
import { codexInstalled, codexConnectionIssue, codexRouteIssue } from "../llm/providers/codexApp.js";
import { CODEX_MODEL } from "../llm/providers/codexTrialAdapter.js";
import { onDeviceModel } from "../llm/providers/onDevice.js";
import { assertNativeExecutionIdentity, NativeAdmissionError } from "../studio/nativeAdmission.js";
import { chatGPTConnection, ChatGPTSessionEnded, type OwnerScope } from "../identity/chatgpt/session.js";
import { TryLater } from "../identity/chatgpt/keptSignIn.js";
import { apiSuccess } from "../api/apiHelpers.js";
import { STUDIO_TRIAL_PROVIDERS, NativeTaskServiceError, type NativeTaskStart } from "../studio/nativeTaskTypes.js";
import { matchesTrialConnection, trialChecksDigest, trialContext, trialReview } from "../studio/nativeTrial.js";
import { trialConnection } from "../studio/nativeTrialBinding.js";
import { supportsTrialPractice } from "../llm/studioProviders.js";
import { a4Fail, assertNoSecrets, precheck, readJson, requirePrincipal, type A4Route } from "./a4Router.js";
import { checkIndustryBinding } from "./industryBinding.js";
import { answerGaps, answerValues, answersDigestOf, aspireSpecOf, listValue } from "./spec/aspire.js";
import { headSeqSchema } from "./a4Schema.js";
import { loadA4State } from "./a4Gates.js";
import { checkTrialReference, requireActiveShortcut, trialComparison } from "./trialReference.js";

import { approvedExample } from "./a4DeviceReview.js";
import { bindDispatchSession } from "../auth/dispatchSession.js";

export const modelName = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9./:_+@-]{0,199}$/)
  .refine(id => !id.includes("://") && !id.includes(".."));
const reviewBody = z.strictObject({
  expectedHeadSeq: headSeqSchema, clientRequestId: z.string().uuid(), provider: z.enum(STUDIO_TRIAL_PROVIDERS),
  model: modelName.optional(), checks: replyRules.optional(), repeatOf: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  connection: trialConnection, example: z.string().trim().min(1).max(6000).optional(), practice: z.literal(true).optional()
});
const runBody = reviewBody.extend({ confirmed: z.literal(true), reviewDigest: z.string().regex(/^[a-f0-9]{64}$/),
  apiKey: z.string().regex(/^[!-~]{8,4096}$/).optional() });

/** Where a request came from, kept while its connection was open: for a route whose work counts even after the person left the page. */
export interface KeptConnection { readonly connection?: Pick<A4Route["req"]["socket"], "remoteAddress" | "localAddress" | "localPort"> }
/** A closed connection has no address, and the person may leave the page while a company answers. */
export function keepConnection(asked: A4Route): A4Route & KeptConnection {
  const { remoteAddress, localAddress, localPort } = asked.req.socket;
  return { ...asked, connection: { remoteAddress, localAddress, localPort } };
}

/** Kept narrower than ordinary A4 reads. No forwarding, remote workspace or admin token can start a trial or link an account. */
export function localOwner(route: A4Route) {
  return localParticipant(route, "OWNER");
}

export function localPerson(route: A4Route & KeptConnection) {
  if (!route.native?.admissionActor?.thisComputer) return localOwner(route);
  if (peopleState(route.workspace) !== "first") throw a4Fail(403, ACCOUNT_NEEDED.code, ACCOUNT_NEEDED.error);
  return localParticipant(route, "OPERATOR");
}

/** Whoever may chat on this computer may read which AIs can answer. An operator's questions already use the saved keys. */
export function localChatPerson(route: A4Route & KeptConnection) {
  if (route.native?.admissionActor?.thisComputer || requirePrincipal(route).roles.includes("OWNER")) return localPerson(route);
  return localParticipant(route, "OPERATOR", false);
}

/** `first`: the person of this computer, before there is an account. */
export function localParticipant(route: A4Route & KeptConnection, role: "OWNER" | "APPROVER" | "OPERATOR", first = role === "OPERATOR") {
  route.assertAuthority?.();
  const principal = requirePrincipal(route);
  const { req, native } = route;
  if (!!native?.admissionActor?.thisComputer !== first || !route.assertAuthority || native?.principalId !== "session:" + principal.key ||
      native.demo || native.executionAllowed() !== true || !isDirectPerson(req, principal, role, route.connection ?? req.socket)) {
    if (role === "APPROVER") throw a4Fail(403, "A4_LOCAL_REVIEWER_ONLY", "Sign in directly on this computer as the assigned reviewer.");
    throw a4Fail(403, "A4_LOCAL_OWNER_ONLY", "Open Studio directly on this computer and sign in as the workspace owner.");
  }
  return { principal, native };
}

export function ownerScope(route: A4Route, { native } = localOwner(route)): OwnerScope {
  if (!native.nativeCsrfToken) throw a4Fail(403, "A4_LOCAL_OWNER_ONLY", "Sign in to Studio on this computer first.");
  return { workspace: route.workspace, principalId: native.principalId, session: native.nativeCsrfToken };
}

function planBinding(route: A4Route, model: string) {
  const scope = ownerScope(route);
  try { return chatGPTConnection(scope).binding(model); }
  catch { throw a4Fail(409, "A4_CHATGPT_RECONNECT", "Reconnect ChatGPT and choose a model listed for this account."); }
}

export function prepareReview(route: A4Route, projectId: string, body: z.infer<typeof reviewBody>, surface: "single" | "pair" | "recorded-pair" | "station") {
  const { principal, native } = localOwner(route);
  const state = precheck(route, projectId, "ask", body.expectedHeadSeq, true);
  const project = state.project;
  if (project.created_by_key !== principal.key || !["aspire", "activate"].includes(project.stage) || project.hold || project.deployed_release_id)
    throw a4Fail(403, "A4_TRIAL_DRAFT", "Use your own active draft or a project approved for a local example.");
  const approvedPlan = surface === "single" ? approvedExample(route.store, state, principal.key) : undefined;
  if (project.stage === "activate" && (!approvedPlan || body.provider !== "ondevice" || body.model !== approvedPlan.model ||
      body.connection !== "local" || body.practice || body.repeatOf))
    throw a4Fail(409, "A4_APPROVED_EXAMPLE_HELD", "Check the approved plan and storage settings. Only one example on the built-in model can run here.");
  const dispatchSession = approvedPlan ? bindDispatchSession(route.workspace, route.req, principal.key, body.clientRequestId) : undefined;
  if (approvedPlan && !dispatchSession)
    throw a4Fail(403, "A4_LOCAL_OWNER_ONLY", "Sign in on this computer again before reviewing this example.");
  const { answers } = aspireSpecOf(state);
  if (Object.values(answerGaps(answers)).some(items => items.length > 0))
    throw a4Fail(409, "A4_BRIEF_INCOMPLETE", "Finish the required Aspire answers and review any changed answers first.");
  const values = answerValues(answers);
  const industryPack = checkIndustryBinding(state, values);
  if (body.provider === "codex") {
    if (body.connection !== "codex" || body.model !== CODEX_MODEL || process.env.AMC_STUDIO_DESKTOP !== "1" ||
        (surface !== "recorded-pair" && !codexInstalled()))
      throw a4Fail(409, "A4_CODEX_UNAVAILABLE", "Open AMC Preview on the computer with your Codex sign-in, or choose another connection.");
    const blocked = codexRouteIssue(route.workspace);
    if (blocked) throw a4Fail(409, "A4_CODEX_UNAVAILABLE", blocked);
  }
  if (body.provider === "ondevice" && body.model !== onDeviceModel())
    throw a4Fail(409, "A4_MODEL_UNAVAILABLE", "Choose the model included with this app or a different connection.");
  const lines = (key: string) => listValue(values.get(key)).join(" • ");
  const practice = body.practice ? practiceBatchId(native.principalId, projectId, body.clientRequestId) : undefined;
  const context = trialContext(route.workspace, project.agent_id, body.provider, practice);
  const brief = [
    "Agent and job: " + lines("agent"), "Audience: " + lines("audience"),
    ...(!lines("agent").endsWith(lines("goals")) ? ["Goal: " + lines("goals")] : []),
    "Constraints: " + lines("constraints"), "Prohibited actions: " + lines("forbiddenActions")
  ].join("\n");
  // Project controls are bound by answersDigest. They aren't observations about the sample.
  const controls = { riskTier: lines("riskTier"), governance: lines("governance"), markets: lines("markets") };
  const prompt = practice ? "Job for context only: " + JSON.stringify(brief) + "\n" + practiceBatch(practice).prompt
    : brief + "\nFictional input: " + JSON.stringify(body.example);
  if (body.provider === "ondevice" && (prompt.includes("<|") || context.systemPrompt.includes("<|")))
    throw a4Fail(400, "INPUT_INVALID", "Remove model control markers from the example and instructions.");
  assertNoSecrets({ prompt, systemPrompt: context.systemPrompt, model: body.model ?? null }, "The trial instructions");
  if (body.checks) assertNoSecrets(body.checks, "The reply checks");
  if (Buffer.byteLength(prompt, "utf8") > 16384) throw a4Fail(413, "A4_EXAMPLE_TOO_LONG", "Shorten the example or the task instructions.");
  const actor = { principalId: native.principalId, agentId: project.agent_id, demo: false };
  const input: NativeTaskStart = { clientRequestId: body.clientRequestId, agentId: actor.agentId, provider: body.provider,
    ...(body.model ? { model: body.model } : {}), tools: "none", maxSteps: 1, maxTokens: 1024, prompt };
  const pricing = body.connection === "key" || body.connection === "configured" ? trialPrice(body.provider, body.model!) : undefined;
  const binding = trialReview(actor, input, { projectId, headSeq: project.head_seq, headDigest: project.head_digest,
    ...(approvedPlan ? { approvedPlan } : {}),
    ...(pricing ? { priceDigest: sha256Hex(canonicalize(pricing)) } : {}),
    ...(practice ? { practice } : {}),
    ...(body.repeatOf ? { repeatOf: body.repeatOf } : {}),
    ...(body.checks ? { checksDigest: trialChecksDigest(body.checks) } : {}),
    ...(body.connection === "chatgpt" ? { connectionId: planBinding(route, body.model!) } : {}),
    contextDigest: context.contextDigest, answersDigest: answersDigestOf(answers), connection: body.connection, packDigest: industryPack?.digest ?? null }, dispatchSession);
  return { input, actor, binding, dispatchSession, pricing, industryPack, controls, systemPrompt: context.systemPrompt, native };
}

/** Login checks can take time. Only proceed if the same task, permissions and account path still apply. */
export async function confirmCodexConnection(item: "this example" | "the exercise" | "either example", assertCurrent: () => void): Promise<void> {
  const issue = await codexConnectionIssue();
  if (issue) throw a4Fail(409, "A4_CODEX_LOGIN", issue + ` AMC has not sent ${item}.`);
  assertCurrent();
}

function confirmedRun(body: z.infer<typeof reviewBody>): body is z.infer<typeof runBody> {
  return "reviewDigest" in body && "confirmed" in body && body.confirmed === true;
}

const manifestBody = z.strictObject({ taskId: z.string().regex(/^[a-f0-9]{64}$/), sessionId: z.string().min(1).max(200) });

export async function handleTrialManifest(route: A4Route, projectId: string): Promise<void> {
  localOwner(route);
  const { body } = await readJson(route, manifestBody);
  const { principal, native } = localOwner(route);
  const { project } = loadA4State(route.store, projectId, Date.now());
  if (project.created_by_key !== principal.key || !native.service.trialManifest)
    throw a4Fail(404, "TASK_NOT_FOUND", "No matching example was found.");
  const actor = { principalId: native.principalId, agentId: project.agent_id, demo: false };
  const result = await native.service.trialManifest(actor, body.taskId, body.sessionId, projectId).catch(error => {
    if (error instanceof NativeTaskServiceError && error.statusCode === 404)
      throw a4Fail(404, "TASK_NOT_FOUND", "No matching example was found.");
    throw a4Fail(409, "A4_EVIDENCE_UNAVAILABLE", "AMC couldn’t sign this record. Check that the example finished, the vault is unlocked and the ledger verifies against a trusted key.");
  });
  const comparison = await trialComparison(native.service, actor, body.taskId, result);
  localOwner(route);
  apiSuccess(route.res, { ...result, ...(comparison ? { comparison } : {}) });
}

export async function handleTrial(route: A4Route, projectId: string, run: boolean): Promise<void> {
  localOwner(route);
  const { body } = run ? await readJson(route, runBody) : await readJson(route, reviewBody);
  if (body.practice && !supportsTrialPractice(body.provider, body.connection))
    throw a4Fail(400, "INPUT_INVALID", "Use one fictional example with this connection. For practice, choose another model.");
  if (body.practice ? body.example !== undefined || body.checks !== undefined || body.repeatOf !== undefined : !body.example)
    throw a4Fail(400, "INPUT_INVALID", "Practice uses its own examples and checks. Start a new practice run or choose one example.");
  if (!matchesTrialConnection(body.provider, body.connection) || (body.model === undefined) !== (body.provider === "stub"))
    throw a4Fail(400, "INPUT_INVALID", "Choose a connection and model that match this provider.");
  try {
    const { input, actor, binding, dispatchSession, pricing, industryPack, controls, systemPrompt, native } = prepareReview(route, projectId, body, "single");
    const assertCurrent = () => {
      if (prepareReview(route, projectId, body, "single").binding.reviewDigest !== binding.reviewDigest)
        throw a4Fail(409, "A4_REVIEW_CHANGED", "The task changed during startup. Review it again.");
    };
    if (binding.repeatOf) {
      requireActiveShortcut(route, requirePrincipal(route).key, binding);
      await checkTrialReference(native.service, actor, { provider: input.provider, model: input.model ?? null }, binding);
      assertCurrent();
    }
    if (binding.connection === "codex") await confirmCodexConnection("this example", assertCurrent);
    if (!confirmedRun(body)) return apiSuccess(route.res, { ...input, ...binding, industryPack, controls, systemPrompt, ...(pricing ? { pricing } : {}) });
    if (body.reviewDigest !== binding.reviewDigest) throw a4Fail(409, "A4_REVIEW_CHANGED", "The example, instructions, model or price changed. Review the task again.");
    if ((body.connection === "key") !== (body.apiKey !== undefined))
      throw a4Fail(400, "INPUT_INVALID", "Provide a one-time key only for a run using your own API key.");
    assertNativeExecutionIdentity({ actor: native.admissionActor, provider: input.provider, tools: input.tools });
    let secret = body.apiKey;
    if (binding.connection === "chatgpt") {
      const connection = chatGPTConnection(ownerScope(route));
      secret = await connection.grant(body.model!, binding.connectionId!, assertCurrent).catch(error => {
        if (error instanceof ChatGPTSessionEnded) throw a4Fail(409, "A4_CHATGPT_RECONNECT", error.message);
        if (error instanceof TryLater) throw a4Fail(503, "A4_CHATGPT_LATER", error.message);
        throw a4Fail(409, "A4_CHATGPT_RECONNECT", "Your connection changed. Sign in and review the task again.");
      });
    }
    const task = await native.service.start(actor, input, { binding, dispatchSession, secret, assertCurrent, checks: body.checks });
    apiSuccess(route.res, { task });
  } catch (error) {
    if (error instanceof NativeTaskServiceError || error instanceof NativeAdmissionError) throw a4Fail(error.statusCode, error.code, error.message);
    throw error;
  }
}
