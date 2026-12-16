import type { IncomingMessage, ServerResponse } from "node:http";
import type { StudioSignatureInput } from "../approvals/approvalStudioService.js";
import type { StudioApiAuthContext } from "./apiDelegation.js";
import { authenticateUser, sessionFromRequest } from "../auth/authApi.js";
import { parseCookieHeader } from "../auth/sessionTokens.js";
import type { UserRole } from "../auth/roles.js";
import { loadApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { ADMIN_TOKEN_REFUSED_CODE } from "../approvals/adminTokenApproval.js";
import { approvalRequestBindingDigest, type ApprovalDecisionKind, type ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import {
  ApprovalStudioError,
  decideApprovalInStudio,
  studioApprovalDecisionInputSchema,
  studioDecisionReason,
  clearDecisionPassword,
  type StudioDecisionSigner
} from "../approvals/approvalStudioService.js";
import { assertSignableApproval } from "../esign/esignApproval.js";
import { floorEsignSelectors } from "../esign/esignEnforce.js";
import { appendReauthFailure } from "../esign/esignLedger.js";
import { esignRequiredFor } from "../esign/esignQuorum.js";
import { approvalDecisionRecord, ESIGN_LIMITS, manifestationLine } from "../esign/esignRecord.js";
import { draftEsignature, failureReason, finishEsignature, type EsignDraft } from "../esign/esignSign.js";
import { getMode } from "../mode/mode.js";
import { sha256Hex } from "../utils/hash.js";
import { ipAllowedByCidrs, LOOPBACK_CIDRS, requestUsesHttps } from "./clientAddress.js";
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

export type StudioSigningOptions = Pick<StudioEsignContext, "signingThrottle" | "trustForwarded">;
type SigningRequest = StudioSigningOptions & Pick<StudioEsignContext, "req" | "workspace" | "clientIp"> & {
  auth: Pick<StudioApiAuthContext, "isAdmin" | "agentId" | "userId" | "sessionAuthSource">;
};

const DECIDER_ROLES: UserRole[] = ["APPROVER", "OWNER", "AUDITOR"];
const STATEMENT_ROUTE = /^\/api\/approvals\/([^/]+)\/([^/]+)\/signing-statement$/;
const DECIDE_ROUTE = /^\/approvals\/(?:([^/]+)\/approve|requests\/([^/]+)\/decide)$/;

type Signer = { userId: string; username: string; roles: UserRole[]; sessionToken: string; sessionIssuedTs: number };

/** The signed-in workspace user behind this request, from the session cookie itself; null for the admin token, an agent or a router session. */
function sessionSigner(ctx: SigningRequest): Signer | null {
  const { auth } = ctx;
  if (auth.isAdmin || auth.agentId !== null || auth.sessionAuthSource !== "LOCAL_USER" || !auth.userId) return null;
  const session = sessionFromRequest({ workspace: ctx.workspace, req: ctx.req });
  const token = parseCookieHeader(ctx.req.headers.cookie, "amc_session");
  if (!session.ok || session.payload === null || session.authSource !== "LOCAL_USER" || !token || session.payload.userId !== auth.userId) return null;
  return { userId: session.payload.userId, username: session.payload.username, roles: [...session.payload.roles] as UserRole[], sessionToken: token,
    sessionIssuedTs: session.payload.issuedTs };
}

/** A password crosses the wire only on loopback at both ends, or over TLS (directly or from a trusted proxy). */
function transportRefusal(ctx: SigningRequest): string | null {
  const local = (ctx.req.socket.localAddress ?? "").replace(/^::ffff:/, "");
  if (ipAllowedByCidrs(local, LOOPBACK_CIDRS) && ipAllowedByCidrs(ctx.clientIp, LOOPBACK_CIDRS)) return null;
  return requestUsesHttps(ctx.req, ctx.trustForwarded) ? null
    : "Signing from a LAN address needs TLS: serve Studio behind an HTTPS proxy, or sign from this machine. Nothing was signed.";
}

/** The statement for one decision, from the one builder the CLI uses (draftEsignature, signingStatement). */
function statementFor(workspace: string, signer: Signer, request: ApprovalRequestRecord, decision: ApprovalDecisionKind, reason: string, meaning: string) {
  const requirement = esignRequiredFor(request, decision) ? request.esignRequirement! : null;
  return { requirement, signing: draftEsignature({ workspace, principal: signer, meaning, record: approvalDecisionRecord(request, decision, reason), request, reason,
    requirement, selector: null }) };
}

const refusal = (error: unknown, status: 403 | 409 = 409): ApprovalStudioError =>
  error instanceof ApprovalStudioError ? error : new ApprovalStudioError(status, error instanceof Error ? error.message : String(error));

/** Use the same transport, cookie, reauthentication and throttle for a reviewed A4 decision. */
export function projectSigner(ctx: SigningRequest) {
  return (userId: string, esign: StudioSignatureInput): StudioDecisionSigner => {
    const transport = transportRefusal(ctx);
    if (transport) throw new ApprovalStudioError(403, transport);
    const signer = sessionSigner(ctx);
    if (!signer || signer.userId !== userId) throw new ApprovalStudioError(403, "Sign in to this workspace to sign your decision.");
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
      throw new ApprovalStudioError(409, "The signing statement changed since it was shown; fetch it again and review it. Nothing was signed.");
    }
    if (process.env.AMC_NO_SIGN === "1") throw new ApprovalStudioError(409, "Electronic signatures require signed evidence; unset AMC_NO_SIGN. Nothing was signed.");
    const session = sha256Hex(signer.sessionToken), requestId = request.approvalRequestId;
    const gate = ctx.signingThrottle.check(signer.userId, session);
    if (!gate.allowed) {
      if (gate.firstRefusal) await writeStudioAuditEventAsync({ workspace, auditType: "HUMAN_LOGIN_THROTTLED", severity: "MEDIUM",
        payload: { username: signer.username, clientIp: ctx.clientIp, purpose: "esign" } });
      throw new ApprovalStudioError(429, `${gate.error}. Nothing was signed.`, gate.retryAfterSeconds);
    }
    const result = authenticateUser({ workspace, username: signer.username, password: esign.password });
    if (!result.ok || result.user?.userId !== signer.userId) {
      const attempt = ctx.signingThrottle.fail(signer.userId, session, requestId);
      appendReauthFailure(workspace, { userId: signer.userId, reason: failureReason(result, signer.userId), attempt, recordDigest: signing.draft.recordDigest });
      // 403, not 401: the console treats any 401 as an ended session and signs the user out.
      throw new ApprovalStudioError(403, "The password was not accepted; the attempt was recorded. Nothing was signed.");
    }
    const failedAttempts = ctx.signingThrottle.succeed(signer.userId, session, requestId);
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
    ...(ctx.auth.isAdmin ? { code: ADMIN_TOKEN_REFUSED_CODE } : {})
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
  if (!found) { ctx.json(ctx.res, 404, { error: "approval not found" }); return; }
  const text = await ctx.readBody();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    ctx.json(ctx.res, 400, { error: "invalid approval decision JSON" }); // never the parser's message: it can quote the body
    return;
  }
  const parsed = studioApprovalDecisionInputSchema.safeParse(body);
  const esign = parsed.success ? parsed.data.esign : undefined;
  try {
    if (!parsed.success) { ctx.json(ctx.res, 400, { error: "invalid approval decision" }); return; }
    const { esign: _taken, ...input } = parsed.data;
    let sign: StudioDecisionSigner | undefined;
    if (esign !== undefined) {
      const transport = transportRefusal(ctx);
      if (transport !== null) { ctx.json(ctx.res, 403, { error: transport }); return; }
      const signer = sessionSigner(ctx);
      if (signer === null) return refuseUnsignedDecision(ctx);
      if (input.expectedRequestDigestSha256 === undefined) {
        ctx.json(ctx.res, 400, { error: "A signature needs expectedRequestDigestSha256, the request digest you reviewed. Nothing was signed." });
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
      ...(decided.signature === undefined ? {} : { signature: decided.signature }) });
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
