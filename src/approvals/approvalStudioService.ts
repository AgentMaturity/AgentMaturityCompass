import { isApprovalInitiator } from "./approvalQuorum.js";
import { studioRule, alreadyApproved } from "./approvalEligibility.js";
import { z } from "zod";
import { activeUserRecord } from "../auth/authApi.js";
import type { UserRole } from "../auth/roles.js";
import { recordApprovalDecisionMetric } from "../ops/metrics/metricsMiddleware.js";
import { ADMIN_TOKEN_APPROVAL_REFUSED, ADMIN_TOKEN_REFUSED_CODE } from "./adminTokenApproval.js";
import {
  approvalRequestBindingDigest,
  cancelApprovalRequest,
  countedApprovalDecisions,
  listApprovalDecisions,
  loadApprovalRequestRecord,
  updateApprovalRequestStatus
} from "./approvalChainStore.js";
import { deliverApprovalLifecycle, type ApprovalDeliverySummary } from "./approvalDelivery.js";
import { approvalStatusPayload, decideApprovalForIntent, SUBJECT_ERASURE_APPROVAL_TOOL } from "./approvalEngine.js";
import type { ToolHubService } from "../toolhub/toolhubServer.js";
import { isToolhubCommand } from "../toolhub/commandArguments.js";
import { getApprovalInboxItem } from "./approvalInbox.js";
import { loadApprovalPolicy } from "./approvalPolicyEngine.js";
import { needsPlanReview, PROJECT_PLAN_REVIEW_REQUIRED, type ApprovalDecisionKind, type ApprovalRequestRecord } from "./approvalSchemas.js";
import { assertSignatureRequirement, EsignRequiredError } from "../esign/esignEnforce.js";
import type { EsignAttachment } from "../esign/esignSchemas.js";
import type { AskedStep } from "./standing/grant.js";
import { denialWordsRefusal, NO_REASON_GIVEN, NO_REMARK_GIVEN, REASON_LOOKS_SECRET } from "./seam/denialWords.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

/** Drop the parsed password reference on both valid and invalid inputs. JS strings cannot be erased. */
export function clearDecisionPassword(body: unknown): void {
  const raw = body !== null && typeof body === "object" ? (body as { esign?: unknown }).esign : undefined;
  if (raw !== null && typeof raw === "object") (raw as { password?: unknown }).password = "";
}

export const studioApprovalDecisionInputSchema = z.object({
  mode: z.enum(["SIMULATE", "EXECUTE"]).optional(),
  decision: z.enum(["APPROVE_EXECUTE", "APPROVE_SIMULATE", "DENY"]).optional(),
  reason: z.string().trim().min(1).max(1_000).optional(),
  /** The digest the reviewer was shown (the inbox row's requestDigestSha256, or the engine's binding digest). */
  expectedRequestDigestSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /** A yes that also covers the same step, all small changes or the commands for the rest of the chat. The service finds the chat and the step itself. */
  lasts: z.enum(["chat", "small-changes", "commands"]).optional(),
  /** With "small-changes": an owner read what it means and allows them for this folder, for everybody. */
  weaker: z.literal(true).optional(),
  /** HP-40 (design 5.2): sign this decision; needs the reviewed digest. The route takes it off before anything else sees it. */
  esign: z.object({
    meaning: z.string().min(1).max(70),
    statementSha256: z.string().regex(/^[a-f0-9]{64}$/),
    password: z.string().min(1).max(1_024)
  }).strict().optional()
}).strict();

export const studioApprovalDenyInputSchema = z.object({
  reason: z.string().trim().min(1).max(1_000).optional()
}).strict();

export type StudioSignatureInput = NonNullable<z.infer<typeof studioApprovalDecisionInputSchema>["esign"]>;
export type StudioApprovalDecisionInput = Omit<z.infer<typeof studioApprovalDecisionInputSchema>, "esign">;

const CHANGED = "It changed while you were reading. Open it again.";

export class ApprovalStudioError extends Error {
  constructor(readonly statusCode: 400 | 403 | 409 | 429, message: string, readonly retryAfterSeconds?: number, readonly code: string = "APPROVAL_REFUSED") {
    super(message);
  }
}

/** The reason Studio records when the reviewer gave none; the signing statement route digests the same text. */
export function studioDecisionReason(decision: ApprovalDecisionKind, reason: string | undefined): string {
  return reason ?? (decision === "DENY" ? NO_REASON_GIVEN : NO_REMARK_GIVEN);
}

/** Signs the decision about to be written (HP-40); runs after the read-only refusals, before any audit row. */
export type StudioDecisionSigner = (input: { request: ApprovalRequestRecord; decision: ApprovalDecisionKind; reason: string }) =>
  Promise<{ attachment: EsignAttachment; signatureId: string; manifestation: string }>;

interface StudioApprovalAuditInput {
  auditType: string;
  severity: "LOW" | "MEDIUM" | "HIGH";
  agentId: string;
  payload: Record<string, unknown>;
}

type StudioApprovalAuditWriter = (input: StudioApprovalAuditInput) => {
  eventId: string;
  receiptId: string;
};

const statusTransitionLocks = new Map<string, Promise<void>>();

async function withApprovalStatusTransitionLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = statusTransitionLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  const chain = previous.catch(() => undefined).then(() => gate);
  statusTransitionLocks.set(key, chain);
  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (statusTransitionLocks.get(key) === chain) {
      statusTransitionLocks.delete(key);
    }
  }
}

export async function observeApprovalStatusInStudio(params: {
  workspace: string;
  agentId: string;
  approvalRequestId: string;
  reviewBasePath?: string;
}): Promise<{
  status: ReturnType<typeof approvalStatusPayload>;
  approvalDelivery?: ApprovalDeliverySummary;
  approvalEvent?: "APPROVAL_EXPIRED";
}> {
  const key = `${params.workspace}::${params.agentId}::${params.approvalRequestId}`;
  return withApprovalStatusTransitionLock(key, async () => {
    const current = loadApprovalRequestRecord({
      workspace: params.workspace,
      agentId: params.agentId,
      approvalRequestId: params.approvalRequestId,
      requireValidSignature: true
    });
    const status = approvalStatusPayload({
      workspace: params.workspace,
      agentId: params.agentId,
      approvalId: params.approvalRequestId
    });
    if (status.status !== "EXPIRED" || current.status === "EXPIRED") {
      return { status };
    }
    updateApprovalRequestStatus({
      workspace: params.workspace,
      agentId: params.agentId,
      approvalRequestId: params.approvalRequestId,
      status: "EXPIRED"
    });
    const approvalDelivery = await deliverApprovalLifecycle({
      workspace: params.workspace,
      agentId: params.agentId,
      approvalRequestId: params.approvalRequestId,
      trigger: "STATUS_CHECK",
      reviewBasePath: params.reviewBasePath
    });
    return {
      status: approvalStatusPayload({
        workspace: params.workspace,
        agentId: params.agentId,
        approvalId: params.approvalRequestId
      }),
      approvalDelivery,
      approvalEvent: "APPROVAL_EXPIRED"
    };
  });
}

type CommandSource = Pick<ToolHubService, "pendingCommand" | "holdChangedCommand">;

function requireTrustedPendingApproval(params: {
  toolhub?: CommandSource;
  workspace: string;
  agentId: string;
  approvalRequestId: string;
}) {
  const inbox = getApprovalInboxItem(params);
  if (inbox.requestIntegrity.valid && !inbox.contextIntegrity.valid) params.toolhub?.holdChangedCommand(inbox.request);
  if (!inbox.requestIntegrity.valid || !inbox.chainIntegrity.valid || !inbox.contextIntegrity.valid) {
    throw new ApprovalStudioError(409, "approval request context is not trusted", undefined, "APPROVAL_CONTEXT_UNTRUSTED");
  }
  if (inbox.status !== "PENDING") {
    throw new ApprovalStudioError(409, `approval request is not pending: ${inbox.status}`, undefined, "APPROVAL_NOT_PENDING");
  }
  return inbox;
}

type DecideInput = {
  toolhub?: CommandSource;
  workspace: string;
  agentId: string;
  approvalRequestId: string;
  actor: {
    isAdmin: boolean;
    username: string;
    /** Verified caller identity; older trusted local callers retain their username fallback. */
    userId?: string;
    roles: UserRole[];
    /** How the session signed in; only a LOCAL_USER decision is bound to a reviewed inbox digest. */
    authSource?: "LOCAL_USER" | "WORKSPACE_ROUTER";
  };
  input: StudioApprovalDecisionInput;
  requireExplicitDecision: boolean;
  reviewBasePath?: string;
  writeAudit: StudioApprovalAuditWriter;
  /** Present only when the request body carried `esign`: the decision is signed by the session user before it is written. */
  sign?: StudioDecisionSigner;
  /**
   * The bound path (the A4 card): the decision binds this exact request digest, and the actor must carry its own
   * verified userId and live roles; nothing defaults to OWNER here. Omitted: unchanged behaviour.
   */
  expectedRequestDigestSha256?: string;
};
type DecideResponse = Promise<{
  /** Present when the person asked for a yes for the whole chat: until when it holds, or that AMC could not keep it. */
  forChat?: { until: string } | { until: null };
  approval: ReturnType<typeof decideApprovalForIntent>["approval"];
  approvalDelivery: ApprovalDeliverySummary;
  approvalEvent: "APPROVAL_DECISION_RECORDED" | "APPROVAL_QUORUM_MET" | "APPROVAL_DENIED";
  signature?: { signatureId: string; manifestation: string };
}>;

export function decideApprovalInStudio(params: DecideInput): DecideResponse {
  const key = `${params.workspace}::${params.agentId}::${params.approvalRequestId}`;
  return withApprovalStatusTransitionLock(key, () => decideLocked(params));
}

async function decideLocked(params: DecideInput): DecideResponse {
  // The inbox path: a reviewed digest that no longer names this request refuses. The decision of a signed-in, active
  // users.yaml user then binds the engine's digest, so consumers that count only bound decisions (governance records,
  // src/governor/boundRecords.ts) count it, as they count `amc approvals decide --session-token-file`. The admin token
  // names no person and can only deny (refused below for any approval); a workspace-router session is not checked against
  // users.yaml. Both decisions stay unbound.
  let boundDigest = params.expectedRequestDigestSha256;
  const reviewed = params.input.expectedRequestDigestSha256;
  if (boundDigest === undefined && reviewed !== undefined) {
    const request = loadApprovalRequestRecord({ workspace: params.workspace, agentId: params.agentId, approvalRequestId: params.approvalRequestId, requireValidSignature: true });
    const binding = approvalRequestBindingDigest(request);
    if (reviewed !== binding && reviewed !== sha256Hex(canonicalize(request))) throw new ApprovalStudioError(409, CHANGED, undefined, "APPROVAL_CHANGED");
    if (!params.actor.isAdmin && params.actor.authSource === "LOCAL_USER" && params.actor.userId
      && activeUserRecord(params.workspace, params.actor.userId) !== null) boundDigest = binding;
  }
  const bound = boundDigest !== undefined;
  // HP-40: only a signed-in, active users.yaml user signs, and a signature binds the request digest that user reviewed.
  if (params.sign && (params.actor.isAdmin || params.actor.authSource !== "LOCAL_USER" || !bound)) {
    throw new ApprovalStudioError(403, "An electronic signature needs a signed-in workspace user and the reviewed request digest "
      + "(expectedRequestDigestSha256); the admin token cannot sign. Nothing was signed.", undefined, "SIGNER_REQUIRED");
  }
  if (bound && (!params.actor.userId || params.actor.roles.length === 0)) {
    throw new ApprovalStudioError(403, "a bound decision needs the reviewer's verified user id and live roles", undefined, "SIGNER_REQUIRED");
  }
  if (params.requireExplicitDecision && !params.input.decision) {
    throw new ApprovalStudioError(400, "decision is required", undefined, "APPROVAL_DECISION_REQUIRED");
  }
  // The older approve URL also accepts an explicit mode. A missing choice cannot authorize execution.
  const decision = params.input.decision ?? (params.input.mode === "SIMULATE" ? "APPROVE_SIMULATE"
    : params.input.mode === "EXECUTE" ? "APPROVE_EXECUTE" : undefined);
  if (params.actor.isAdmin && decision !== "DENY") {
    throw new ApprovalStudioError(403, ADMIN_TOKEN_APPROVAL_REFUSED, undefined, ADMIN_TOKEN_REFUSED_CODE);
  }
  if (!decision) {
    throw new ApprovalStudioError(400, "Choose a decision or mode before approving. No decision was recorded.", undefined, "APPROVAL_DECISION_REQUIRED");
  }
  const mode = decision === "APPROVE_SIMULATE" ? "SIMULATE" : decision === "APPROVE_EXECUTE" ? "EXECUTE" : "SIMULATE";
  if (params.input.mode && decision !== "DENY" && params.input.mode !== mode) {
    throw new ApprovalStudioError(400, "decision and mode conflict", undefined, "APPROVAL_MODE_CONFLICT");
  }

  const inbox = requireTrustedPendingApproval({
    toolhub: params.toolhub,
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalRequestId
  });
  // Only the project handler supplies the outer digest. An inbox body or signing form cannot select this route.
  if (needsPlanReview(inbox.request) && params.expectedRequestDigestSha256 === undefined) {
    throw new ApprovalStudioError(403, PROJECT_PLAN_REVIEW_REQUIRED, undefined, "PROJECT_PLAN_REVIEW_REQUIRED");
  }
  if (params.expectedRequestDigestSha256 !== undefined && params.expectedRequestDigestSha256 !== approvalRequestBindingDigest(inbox.request)) {
    throw new ApprovalStudioError(409, CHANGED, undefined, "APPROVAL_CHANGED");
  }
  if (inbox.request.toolName === SUBJECT_ERASURE_APPROVAL_TOOL) {
    throw new ApprovalStudioError(403, "Use the signed-in approvals command from your own terminal for an erasure decision.", undefined, "TERMINAL_REQUIRED");
  }
  // The AI reads the words of a no, and in a chat of AMC those of a yes, and the record keeps them. AMC takes no password and no key into either.
  if ((decision === "DENY" || inbox.request.intentId.startsWith("apr_")) && denialWordsRefusal(params.input.reason ?? "") === REASON_LOOKS_SECRET) {
    throw new ApprovalStudioError(400, REASON_LOOKS_SECRET, undefined, "REASON_LOOKS_SECRET");
  }
  const policy = loadApprovalPolicy(params.workspace);
  const rule = studioRule(policy, inbox.request);
  if ((bound || !params.actor.isAdmin) && !params.actor.roles.some((role) => rule.rolesAllowed.includes(role))) {
    throw new ApprovalStudioError(403, `roles not allowed for ${inbox.request.actionClass}`, undefined, "APPROVAL_ROLE_DENIED");
  }
  if (
    rule.requireDistinctUsers && decision !== "DENY" && alreadyApproved(countedApprovalDecisions(inbox.decisions), params.actor)
  ) {
    params.writeAudit({
      auditType: "APPROVAL_QUORUM_FAILED",
      severity: "HIGH",
      agentId: params.agentId,
      payload: {
        approvalRequestId: params.approvalRequestId,
        reason: "distinct approver required",
        username: params.actor.username
      }
    });
    throw new ApprovalStudioError(409, "distinct approver required; same user cannot approve twice", undefined, "APPROVAL_DUPLICATE");
  }

  // A session cookie identifies a person. A4 reviews its own plan and ToolHub checks its live command below.
  if (decision !== "DENY" && params.actor.authSource && params.expectedRequestDigestSha256 === undefined && !isToolhubCommand(inbox.request)) {
    const { approvalCallFor } = await import("../evidence/sessionAudit.js");
    if (approvalCallFor(params.workspace, inbox.request, inbox.status).approveHere === false) {
      const { approvalRequestId, agentId } = inbox.request;
      const command = [approvalRequestId, agentId].every(value => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value))
        ? `amc approvals show ${approvalRequestId} --agent ${agentId}` : "amc approvals show --help";
      throw new ApprovalStudioError(409, "AMC could not show all of this call, so it cannot take a yes here. "
        + "Look at it in the terminal: " + command, undefined, "APPROVAL_CALL_INCOMPLETE");
    }
  }

  try {
    assertSignatureRequirement(params.workspace, inbox.request, decision, params.sign !== undefined);
  } catch (error) {
    if (error instanceof EsignRequiredError) throw new ApprovalStudioError(409, error.message, undefined, "ESIGN_REQUIRED");
    throw error;
  }
  let recheckCommand: (() => void) | undefined;
  if (decision !== "DENY" && isToolhubCommand(inbox.request)) {
    const { approvalCallField } = await import("../evidence/sessionAudit.js");
    recheckCommand = () => {
      if (!bound || !params.toolhub || !approvalCallField(params.workspace, inbox.request, inbox.status,
        { ...params.actor, sessionAuthSource: params.actor.authSource, userId: params.actor.userId ?? null }, params.toolhub).call?.approveHere) {
        throw new ApprovalStudioError(409, "This command is no longer available for your approval. Check its work order and current rules, or request a fresh command.", undefined, "COMMAND_UNAVAILABLE");
      }
    };
    recheckCommand();
  }
  const step = params.input.lasts !== undefined ? await askedForChat(params, inbox.request, decision) : null;
  const reason = studioDecisionReason(decision, params.input.reason);
  const signed = params.sign ? await params.sign({
    request: loadApprovalRequestRecord({ workspace: params.workspace, agentId: params.agentId, approvalRequestId: params.approvalRequestId, requireValidSignature: true }),
    decision, reason
  }) : undefined;
  if (signed) recheckCommand?.();
  recordApprovalDecisionMetric(decision, inbox.request.actionClass);
  const audit = params.writeAudit({
    auditType: "APPROVAL_DECISION_RECORDED",
    severity: "MEDIUM",
    agentId: params.agentId,
    payload: {
      approvalRequestId: params.approvalRequestId,
      decision,
      mode,
      reason
    }
  });
  params.writeAudit({
    auditType: "CONSOLE_APPROVAL_DECIDED",
    severity: "LOW",
    agentId: params.agentId,
    payload: {
      approvalRequestId: params.approvalRequestId,
      decision,
      mode
    }
  });
  params.writeAudit({
    auditType: "APPROVAL_DECIDED",
    severity: "MEDIUM",
    agentId: params.agentId,
    payload: {
      approvalRequestId: params.approvalRequestId,
      decision,
      mode,
      reason
    }
  });

  let decided: ReturnType<typeof decideApprovalForIntent>;
  try {
    decided = decideApprovalForIntent({
      workspace: params.workspace,
      agentId: params.agentId,
      approvalId: params.approvalRequestId,
      decision: decision === "DENY" ? "DENIED" : "APPROVED",
      mode,
      reason,
      decisionReceiptId: audit.receiptId,
      username: params.actor.username,
      userId: params.actor.userId ?? params.actor.username,
      userRoles: bound || params.actor.roles.length > 0 ? params.actor.roles : ["OWNER"],
      // The route resolved this actor from the signed-in session or the admin token (requireRouteRoles).
      reviewerAuthentication: "authenticated",
      ...(bound ? { expectedRequestDigestSha256: boundDigest } : {}),
      ...(params.expectedRequestDigestSha256 && needsPlanReview(inbox.request) ? { reviewedProjectPlan: true } : {}),
      ...(signed === undefined ? {} : { esign: signed.attachment })
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/approval request (?:is not pending|context is untrusted):|approval request changed after review/i.test(message)) {
      if (message.includes("changed after review")) throw new ApprovalStudioError(409, CHANGED, undefined, "APPROVAL_CHANGED");
      throw new ApprovalStudioError(409, message, undefined, message.includes("not pending") ? "APPROVAL_NOT_PENDING" : "APPROVAL_CONTEXT_UNTRUSTED");
    }
    // P1-78 through Studio (P2-13): the initiator's own approval is a refusal, not a server error.
    if (/^initiator cannot approve their own request/.test(message)) throw new ApprovalStudioError(403, message, undefined, "APPROVAL_INITIATOR");
    // HP-40: an unsigned approval on a request that needs a signature, or a signature that does not match the decision.
    if (/^ESIGN_REQUIRED:/.test(message)) throw new ApprovalStudioError(409, message, undefined, "ESIGN_REQUIRED");
    throw error;
  }

  const forChat = step === null ? undefined : await keepForChat(params, inbox.request, step, decided.approval.lastDecisionId);
  const approvalDelivery = await deliverApprovalLifecycle({
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalRequestId,
    trigger: "DECISION_RECORDED",
    reviewBasePath: params.reviewBasePath
  });
  const approvalEvent = decided.approval.status === "QUORUM_MET"
    ? "APPROVAL_QUORUM_MET"
    : decided.approval.status === "DENIED"
      ? "APPROVAL_DENIED"
      : "APPROVAL_DECISION_RECORDED";
  return {
    approval: decided.approval,
    approvalDelivery,
    approvalEvent,
    ...(forChat === undefined ? {} : { forChat }),
    ...(signed === undefined ? {} : { signature: { signatureId: signed.signatureId, manifestation: signed.manifestation } })
  };
}

/** This person's work raised the question. Name matching keeps a possible initiator from voting; only an exact identity gives a right. */
export function askedBy(request: ApprovalRequestRecord, actor: { readonly userId: string | null; readonly authSource?: string }): boolean {
  const { initiator } = request, { userId, authSource } = actor;
  return !!userId && !!initiator && (initiator === userId || initiator === `${authSource}:${userId}`
    || (initiator.startsWith("sha256-16:") && isApprovalInitiator(request, { userId, username: userId })));
}

/** The step of the signed chat that this yes would cover, or a refusal before anything is written. */
async function askedForChat(params: DecideInput, request: ApprovalRequestRecord, decision: ApprovalDecisionKind): Promise<AskedStep> {
  const { chatYesRefusal, commandsRefusal, smallChangesRefusal, EACH_TIME, UNREAD } = await import("./standing/grant.js"), { lasts } = params.input;
  const giver = { userId: params.actor.userId ?? null, authentication: "authenticated" as const };
  const step = (await import("../evidence/sessionAudit.js")).askedStep(params.workspace, request);
  const refusal = step === null ? UNREAD : decision !== "APPROVE_EXECUTE" || params.sign !== undefined ? EACH_TIME
    : lasts === "commands" ? commandsRefusal(params.workspace, request, step, giver)
    : lasts === "small-changes" ? smallChangesRefusal(params.workspace, request, step, giver, allowsFolder(params)) : chatYesRefusal(params.workspace, request, step, false);
  if (step === null || refusal !== null) throw new ApprovalStudioError(409, refusal ?? UNREAD, undefined, "CHAT_YES_REFUSED");
  return step;
}

/** An owner who is signed in, and not the token of the administrator, may allow small changes for this folder. */
const allowsFolder = ({ input, actor }: DecideInput): boolean => input.weaker === true && !actor.isAdmin && actor.roles.includes("OWNER");

/** The yes to this one step is recorded already. When AMC cannot keep it for the chat, the next question comes as always. */
async function keepForChat(params: DecideInput, request: ApprovalRequestRecord, step: AskedStep, decisionId: string): Promise<{ until: string } | { until: null }> {
  try {
    const yes = listApprovalDecisions({ workspace: params.workspace, agentId: request.agentId, approvalRequestId: request.approvalRequestId })
      .find((row) => row.approvalDecisionId === decisionId);
    if (yes === undefined) return { until: null };
    const { giveYesForChat } = await import("./standing/grant.js"), { lasts = "chat" } = params.input;
    if (lasts === "small-changes" && allowsFolder(params)) await (await import("./standing/smallChanges.js")).allowSmallChanges(params.workspace, yes.userId);
    return { until: (await giveYesForChat(params.workspace, request, step, yes, lasts === "chat" ? "step" : lasts)).until };
  } catch { return { until: null }; }
}

type CancelInput = {
  workspace: string;
  agentId: string;
  approvalRequestId: string;
  reviewBasePath?: string;
  /** Omitted by trusted internal callers only. Studio supplies its authenticated caller. */
  actor?: { isAdmin: boolean; userId: string | null; username: string | null; roles: readonly UserRole[]; authSource?: string };
};
type CancelResponse = Promise<{
  request: ReturnType<typeof cancelApprovalRequest>;
  approvalDelivery: ApprovalDeliverySummary;
}>;

export function cancelApprovalInStudio(params: CancelInput): CancelResponse {
  const key = `${params.workspace}::${params.agentId}::${params.approvalRequestId}`;
  return withApprovalStatusTransitionLock(key, () => cancelLocked(params));
}

async function cancelLocked(params: CancelInput): CancelResponse {
  const inbox = getApprovalInboxItem({
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalRequestId
  });
  const actor = params.actor;
  if (actor && !actor.isAdmin && !actor.roles.includes("OWNER")) {
    if (!actor.userId || !actor.username || !askedBy(inbox.request, actor)) throw new ApprovalStudioError(403, "Only the person who asked or an owner can take this question back.", undefined, "CANCEL_FORBIDDEN");
  }
  if (inbox.status !== "PENDING") {
    throw new ApprovalStudioError(409, `approval request is not pending: ${inbox.status}`, undefined, "APPROVAL_NOT_PENDING");
  }
  let request: ReturnType<typeof cancelApprovalRequest>;
  try {
    request = cancelApprovalRequest({
      workspace: params.workspace,
      agentId: params.agentId,
      approvalRequestId: params.approvalRequestId
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/approval request is not pending:/i.test(message)) {
      throw new ApprovalStudioError(409, message, undefined, "APPROVAL_NOT_PENDING");
    }
    throw error;
  }
  const approvalDelivery = await deliverApprovalLifecycle({
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalRequestId,
    trigger: "CANCELLED",
    reviewBasePath: params.reviewBasePath
  });
  return { request, approvalDelivery };
}
