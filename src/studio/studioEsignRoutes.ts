import { checkStudioPassword, sessionSigner, transportRefusal, type Signer, type SigningRequest } from "./studioPassword.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { StudioSignatureInput } from "../approvals/approvalStudioService.js";
import type { UserRole } from "../auth/roles.js";
import { loadApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { ADMIN_TOKEN_REFUSED_CODE } from "../approvals/adminTokenApproval.js";
import { approvalOutcomeFields } from "../approvals/approvalOutcome.js";
import { approvalRequestBindingDigest, type ApprovalDecisionKind, type ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import {
  ApprovalStudioError,
  decideApprovalInStudio,
  studioApprovalDecisionInputSchema,
  studioDecisionReason,
  clearDecisionPassword,
  type StudioDecisionSigner
} from "../approvals/approvalStudioService.js";
import { REASON_TOO_LONG } from "../approvals/seam/denialWords.js";
import { assertSignableApproval } from "../esign/esignApproval.js";
import { floorEsignSelectors } from "../esign/esignEnforce.js";
import { appendReauthFailure } from "../esign/esignLedger.js";
import { esignRequiredFor } from "../esign/esignQuorum.js";
import { approvalDecisionRecord, ESIGN_LIMITS, manifestationLine } from "../esign/esignRecord.js";
import { draftEsignature, failureReason, finishEsignature, type EsignDraft } from "../esign/esignSign.js";
import { getMode } from "../mode/mode.js";
import { sha256Hex } from "../utils/hash.js";
import { StepRefusal, type LocalOwner } from "./localOwner.js";
import type { SigningThrottle } from "./loginThrottle.js";
import { writeStudioAuditEvent, writeStudioAuditEventAsync } from "./studioAudit.js";
import type { AuthContext } from "./toolhubIntentAuthority.js";

/**
 * HP-40, design 5.2: Studio signing. `GET /api/approvals/{agentId}/{approvalId}/signing-statement` returns the exact
 * statement the CLI would print, and the decision routes accept an optional `esign: { meaning, statementSha256,
 * password }`. Only a signed-in workspace user signs: the password is re-checked with `authenticateUser` under signing's
 * own throttle (keyed on the user and the session, apart from /auth/login's), over loopback or TLS only. The request body and the password are never logged, audited
 * or echoed; the password field is blanked on every object this module holds once the decision returns.
 */
interface StudioEsignContext {
  toolhub?: Parameters<typeof decideApprovalInStudio>[0]["toolhub"];
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  method: string;
  query: URLSearchParams;
  workspace: string;
  auth: AuthContext;
  requireRouteRoles: (roles: UserRole[]) => boolean;
  readBody: () => Promise<string>;
  json: (res: ServerResponse, status: number, payload: unknown) => void;
  pickAgentApproval: (workspace: string, approvalId: string) => { agentId: string } | null;
  reviewBasePath?: string;
  onDecided: (event: Awaited<ReturnType<typeof decideApprovalInStudio>>["approvalEvent"], agentId: string) => void;
  /** Signing's own throttle, keyed on (user, session); never the /auth/login throttle (review M3-1). */
  signingThrottle: SigningThrottle;
  clientIp: string;
  addressTrusted: boolean;
  trustForwarded: boolean;
}

export type StudioSigningOptions = Pick<SigningRequest, "signingThrottle" | "trustForwarded" | "linkPhone">;
const DECIDER_ROLES: UserRole[] = ["APPROVER", "OWNER", "AUDITOR"];
const STATEMENT_ROUTE = /^\/api\/approvals\/([^/]+)\/([^/]+)\/signing-statement$/;
const DECIDE_ROUTE = /^\/approvals\/(?:([^/]+)\/approve|requests\/([^/]+)\/decide)$/;

function approvalRefusalCode(status: number): string {
  switch (status) {
    case 400: return "APPROVAL_INVALID";
    case 401: return "AUTH_REQUIRED";
    case 403: return "APPROVAL_ROLE_DENIED";
    case 413: return "INPUT_TOO_LARGE";
    case 429: return "WRITE_THROTTLED";
    default: return "APPROVAL_INTERNAL";
  }
}

/** Authentication and admission can refuse a decision before the handler sees it. */
export function withDecisionCode(res: ServerResponse, status: number, payload: unknown): unknown {
  if (status < 400 || res.req?.method !== "POST" || !DECIDE_ROUTE.test((res.req.url ?? "").split("?")[0]!)) return payload;
  if (!payload || typeof payload !== "object" || "code" in payload) return payload;
  return { ...payload, code: approvalRefusalCode(status) };
}

/** The owner behind this request; null for every other role, the admin token, the demo, an agent and a session of the workspace router. */
export function localOwner(ctx: SigningRequest): LocalOwner | null {
  const signer = sessionSigner(ctx), { workspace } = ctx;
  if (!signer?.roles.includes("OWNER") || signer.userId === "local-demo") return null;
  const { userId, username } = signer;
  return { userId, username, confirm: async (password, { about, nothing }) => {
    if (transportRefusal(ctx) !== null) throw new StepRefusal(403, "PASSWORD_NOT_PRIVATE", `Others in your network could read your password here. Open AMC on the computer where it runs, or through HTTPS. ${nothing}`);
    const checked = checkStudioPassword(ctx, signer, password, about);
    if ("gate" in checked) {
      const { gate } = checked, minutes = Math.ceil(gate.retryAfterSeconds / 60);
      if (gate.firstRefusal) await writeStudioAuditEventAsync({ workspace, auditType: "HUMAN_LOGIN_THROTTLED", severity: "MEDIUM",
        payload: { username, clientIp: ctx.clientIp, purpose: "owner-step" } });
      throw new StepRefusal(429, "TOO_MANY_TRIES", `Too many wrong passwords. Wait ${minutes === 1 ? "a minute" : `${minutes} minutes`}, then try again. ${nothing}`, gate.retryAfterSeconds);
    }
    // 403, not 401: the console treats any 401 as an ended session and signs the user out.
    if ("result" in checked) {
      await writeStudioAuditEventAsync({ workspace, auditType: "OWNER_REAUTH_FAILED", severity: "MEDIUM",
        payload: { username, about, attempt: checked.attempt, reason: failureReason(checked.result, userId) } });
      throw new StepRefusal(403, "PASSWORD_WRONG", `That is not your password. ${nothing}`);
    }
    // The session can be older than a change of the account's role.
    if (!checked.roles.includes("OWNER")) throw new StepRefusal(403, "ACCOUNT_NEEDED", `Your account may not decide this any more. Ask an owner of this workspace. ${nothing}`);
  } };
}

/** The statement for one decision, from the one builder the CLI uses (draftEsignature, signingStatement). */
function statementFor(workspace: string, signer: Signer, request: ApprovalRequestRecord, decision: ApprovalDecisionKind, reason: string, meaning: string) {
  const requirement = esignRequiredFor(request, decision) ? request.esignRequirement! : null;
  return { requirement, signing: draftEsignature({ workspace, principal: signer, meaning, record: approvalDecisionRecord(request, decision, reason), request, reason,
    requirement, selector: null }) };
}

const refusal = (error: unknown, status: 403 | 409 = 409): ApprovalStudioError =>
  error instanceof ApprovalStudioError ? error : new ApprovalStudioError(status, error instanceof Error ? error.message : String(error), undefined,
    status === 403 ? "APPROVAL_INITIATOR" : error instanceof Error && error.message.startsWith("You have already approved") ? "APPROVAL_DUPLICATE" : "SIGNING_REFUSED");

/** Use the same transport, cookie, reauthentication and throttle for a reviewed A4 decision. */
export function projectSigner(ctx: SigningRequest) {
  return (userId: string, esign: StudioSignatureInput): StudioDecisionSigner => {
    const transport = transportRefusal(ctx);
    if (transport) throw new ApprovalStudioError(403, transport, undefined, "SIGNING_TLS_REQUIRED");
    const signer = sessionSigner(ctx);
    if (!signer || signer.userId !== userId) throw new ApprovalStudioError(403, "Sign in to this workspace to sign your decision.", undefined, "SIGNER_REQUIRED");
    return makeSigner(ctx, signer, esign);
  };
}

function makeSigner(ctx: SigningRequest, signer: Signer, esign: StudioSignatureInput): StudioDecisionSigner {
  const { workspace } = ctx;
  return async ({ request, decision, reason }) => {
    // Read-only refusals first, so that only a race leaves a signature row with no decision (an orphan).
    let signing: EsignDraft;
    try {
      assertSignableApproval(workspace, request, decision, signer);
      if (decision !== "DENY") floorEsignSelectors(); // a refused organisation floor blocks approvals (esignDecisionFields)
      signing = statementFor(workspace, signer, request, decision, reason, esign.meaning).signing;
    } catch (error) {
      throw refusal(error, error instanceof Error && /^The initiator cannot approve/.test(error.message) ? 403 : 409);
    }
    if (sha256Hex(signing.statement) !== esign.statementSha256) {
      throw new ApprovalStudioError(409, "The signing statement changed since it was shown; fetch it again and review it. Nothing was signed.", undefined, "SIGNING_STATEMENT_CHANGED");
    }
    if (process.env.AMC_NO_SIGN === "1") throw new ApprovalStudioError(409, "Electronic signatures require signed evidence; unset AMC_NO_SIGN. Nothing was signed.", undefined, "SIGNING_DISABLED");
    const verified = checkStudioPassword(ctx, signer, esign.password, request.approvalRequestId);
    if ("gate" in verified) {
      const { gate } = verified;
      if (gate.firstRefusal) await writeStudioAuditEventAsync({ workspace, auditType: "HUMAN_LOGIN_THROTTLED", severity: "MEDIUM",
        payload: { username: signer.username, clientIp: ctx.clientIp, purpose: "esign" } });
      throw new ApprovalStudioError(429, `${gate.error}. Nothing was signed.`, gate.retryAfterSeconds, "SIGNING_THROTTLED");
    }
    if ("attempt" in verified) {
      const { result, attempt } = verified;
      appendReauthFailure(workspace, { userId: signer.userId, reason: failureReason(result, signer.userId), attempt, recordDigest: signing.draft.recordDigest });
      // 403, not 401: the console treats any 401 as an ended session and signs the user out.
      throw new ApprovalStudioError(403, "The password was not accepted; the attempt was recorded. Nothing was signed.", undefined, "PASSWORD_REFUSED");
    }
    const { failedAttempts } = verified;
    let done: Awaited<ReturnType<typeof finishEsignature>>;
    try {
      done = await finishEsignature(workspace, signing, { sessionToken: signer.sessionToken, sessionIssuedTs: signer.sessionIssuedTs, failedAttempts,
        operator: { tty: false, channel: "studio", mode: getMode(workspace) } });
    } catch (error) {
      if (error instanceof Error && /^time\.required is set/.test(error.message)) throw refusal(error);
      throw error;
    }
    return { attachment: done.attachment, signatureId: done.attachment.record.signatureId, manifestation: manifestationLine(done.attachment.record, done.attested) };
  };
}

function answerError(ctx: StudioEsignContext, error: unknown): boolean {
  if (!(error instanceof ApprovalStudioError)) return false;
  if (error.retryAfterSeconds !== undefined) ctx.res.setHeader("retry-after", String(error.retryAfterSeconds));
  ctx.json(ctx.res, error.statusCode, { error: error.message, ...(error.code === undefined ? {} : { code: error.code }) });
  return true;
}

function refuseUnsignedDecision(ctx: StudioEsignContext): void {
  ctx.json(ctx.res, 403, {
    error: "Only a signed-in workspace user can sign; the admin token cannot. Nothing was signed.",
    ...(ctx.auth.isAdmin ? { code: ADMIN_TOKEN_REFUSED_CODE } : ctx.method === "POST" ? { code: "SIGNER_REQUIRED" } : {})
  });
}

async function signingStatementRoute(ctx: StudioEsignContext, agentId: string, approvalId: string): Promise<void> {
  if (!ctx.requireRouteRoles(DECIDER_ROLES)) return;
  const signer = sessionSigner(ctx);
  if (signer === null) return refuseUnsignedDecision(ctx);
  const transport = transportRefusal(ctx);
  if (transport) { ctx.json(ctx.res, 403, { error: transport }); return; }
  const decisionParam = ctx.query.get("decision") ?? "APPROVE_EXECUTE";
  const reasonParam = ctx.query.get("reason")?.trim();
  const meaning = ctx.query.get("meaning") ?? "";
  if (!["APPROVE_EXECUTE", "APPROVE_SIMULATE", "DENY"].includes(decisionParam) || meaning.length === 0 || meaning.length > 70
    || (reasonParam !== undefined && (reasonParam.length === 0 || reasonParam.length > 1_000))) {
    ctx.json(ctx.res, 400, { error: "meaning is required; decision is APPROVE_EXECUTE, APPROVE_SIMULATE or DENY; reason is 1 to 1000 characters" });
    return;
  }
  let request: ApprovalRequestRecord;
  try {
    request = loadApprovalRequestRecord({ workspace: ctx.workspace, agentId, approvalRequestId: approvalId, requireValidSignature: true });
  } catch {
    ctx.json(ctx.res, 404, { error: "approval not found or not trusted" });
    return;
  }
  const decision = decisionParam as ApprovalDecisionKind;
  try {
    const { requirement, signing } = statementFor(ctx.workspace, signer, request, decision, studioDecisionReason(decision, reasonParam), meaning);
    ctx.res.setHeader("Cache-Control", "no-store");
    ctx.json(ctx.res, 200, { statement: signing.statement, statementSha256: sha256Hex(signing.statement),
      requestBindingDigest: approvalRequestBindingDigest(request), requirement, limits: ESIGN_LIMITS });
  } catch (error) {
    answerError(ctx, refusal(error));
  }
}

async function decideRoute(ctx: StudioEsignContext, approvalId: string, explicit: boolean): Promise<void> {
  if (!ctx.requireRouteRoles(DECIDER_ROLES)) return;
  const found = ctx.pickAgentApproval(ctx.workspace, approvalId);
  if (!found) { ctx.json(ctx.res, 404, { code: "APPROVAL_NOT_FOUND", error: "approval not found" }); return; }
  const text = await ctx.readBody();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    ctx.json(ctx.res, 400, { code: "APPROVAL_INVALID_JSON", error: "invalid approval decision JSON" }); // never the parser's message: it can quote the body
    return;
  }
  const parsed = studioApprovalDecisionInputSchema.safeParse(body);
  const esign = parsed.success ? parsed.data.esign : undefined;
  try {
    if (parsed.error?.issues.some(issue => issue.path[0] === "reason" && issue.code === "too_big")) {
      ctx.json(ctx.res, 400, { code: "REASON_TOO_LONG", error: REASON_TOO_LONG });
      return;
    }
    if (!parsed.success) { ctx.json(ctx.res, 400, { code: "APPROVAL_INVALID", error: "invalid approval decision" }); return; }
    const { esign: _taken, ...input } = parsed.data;
    let sign: StudioDecisionSigner | undefined;
    if (esign !== undefined) {
      const transport = transportRefusal(ctx);
      if (transport !== null) { ctx.json(ctx.res, 403, { code: "SIGNING_TLS_REQUIRED", error: transport }); return; }
      const signer = sessionSigner(ctx);
      if (signer === null) return refuseUnsignedDecision(ctx);
      if (input.expectedRequestDigestSha256 === undefined) {
        ctx.json(ctx.res, 400, { code: "APPROVAL_DIGEST_REQUIRED", error: "A signature needs expectedRequestDigestSha256, the request digest you reviewed. Nothing was signed." });
        return;
      }
      sign = makeSigner(ctx, signer, esign);
    }
    const decided = await decideApprovalInStudio({
      workspace: ctx.workspace, agentId: found.agentId, approvalRequestId: approvalId,
      actor: { isAdmin: ctx.auth.isAdmin, username: ctx.auth.username ?? "admin-token", userId: ctx.auth.userId ?? "bootstrap-admin",
        roles: [...ctx.auth.roles], authSource: ctx.auth.sessionAuthSource },
      input, toolhub: ctx.toolhub, requireExplicitDecision: explicit, reviewBasePath: ctx.reviewBasePath,
      writeAudit: (entry) => writeStudioAuditEvent({ workspace: ctx.workspace, ...entry }),
      ...(sign === undefined ? {} : { sign })
    });
    ctx.onDecided(decided.approvalEvent, found.agentId);
    ctx.json(ctx.res, 200, { approval: decided.approval, approvalDelivery: decided.approvalDelivery,
      ...approvalOutcomeFields(ctx.workspace, found.agentId, approvalId), ...(decided.forChat === undefined ? {} : { forChat: decided.forChat }), ...(decided.signature === undefined ? {} : { signature: decided.signature }) });
  } catch (error) {
    if (!answerError(ctx, error)) throw error;
  } finally {
    // JavaScript strings cannot be wiped; drop every reference this module holds so nothing passes the password on.
    if (esign !== undefined) esign.password = "";
    clearDecisionPassword(body);
  }
}

/** True when the request was one of these routes and has been answered. */
export async function handleStudioEsignRoutes(ctx: StudioEsignContext): Promise<boolean> {
  const statement = ctx.method === "GET" ? STATEMENT_ROUTE.exec(ctx.pathname) : null;
  if (statement) {
    await signingStatementRoute(ctx, decodeURIComponent(statement[1] ?? ""), decodeURIComponent(statement[2] ?? ""));
    return true;
  }
  const decide = ctx.method === "POST" ? DECIDE_ROUTE.exec(ctx.pathname) : null;
  if (!decide) return false;
  await decideRoute(ctx, decodeURIComponent(decide[1] ?? decide[2] ?? ""), decide[2] !== undefined);
  return true;
}
