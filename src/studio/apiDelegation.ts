import { apiError } from "../api/apiHelpers.js";
import { ipAllowedByCidrs, LOOPBACK_CIDRS } from "./clientAddress.js";
import { transportRefusal } from "./studioPassword.js";
import { localPlan } from "./nativePlanChat.js";
import { PASS_HEADER, passAtDoor } from "./programPass.js";
import { fromThisComputer } from "./startLink.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApiRoute, isPublicApiRoute } from "../api/index.js";
import { resolveApiRolePolicy } from "../api/accessPolicy.js";
import type { NativeTaskApiContext } from "../api/nativeTasksRouter.js";
import type { NativeTaskService } from "./nativeTaskTypes.js";
import { localOwner, projectSigner, type StudioSigningOptions } from "./studioEsignRoutes.js";
import { assertNativeBrowserAdmission, isOwnAccountPath, isOwnerPath, isOwnerSetupWrite, isSignedObservation, isNativeStudioPath, NativeAdmissionError } from "./nativeAdmission.js";
import { ADMIN_TOKEN_REFUSED_CODE, ADMIN_TOKEN_STATEMENT_REFUSED } from "../approvals/adminTokenApproval.js";
import { extractLeaseCarrier } from "../leases/leaseCarriers.js";

export interface StudioApiAuthContext {
  isAdmin: boolean;
  agentId: string | null;
  username: string | null;
  roles: ReadonlySet<string>;
  userId?: string | null;
  nativeCsrfToken?: string | null;
  thisComputer?: true;
  sessionAuthSource?: "LOCAL_USER" | "WORKSPACE_ROUTER";
}

export interface StudioApiRateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetTs: number;
  retryAfterSeconds: number;
}

export interface StudioApiDelegationParams {
  pathname: string;
  method: string;
  clientIp: string;
  workspace: string;
  token: string;
  req: IncomingMessage;
  res: ServerResponse;
  authenticate: (req: IncomingMessage, workspace: string, adminToken: string) => StudioApiAuthContext | null;
  requireRoles: (params: {
    auth: StudioApiAuthContext;
    res: ServerResponse;
    roles: string[];
    workspace: string;
  }) => boolean;
  json: (res: ServerResponse, status: number, payload: unknown) => void;
  apiLimiter: (key: string) => StudioApiRateLimitDecision;
  privilegedApiLimiter: (key: string) => StudioApiRateLimitDecision;
  localReadLimiter?: (key: string) => StudioApiRateLimitDecision;
  setRateLimitHeaders: (res: ServerResponse, decision: StudioApiRateLimitDecision) => void;
  toolhub?: import("../api/index.js").ApiRouteContext["toolhub"];
  nativeTaskService?: NativeTaskService;
  catalogRecoveryOnly?: boolean;
  signing?: StudioSigningOptions;
  nativeAllowedOrigins?: readonly string[];
  nativeExecutionAllowed?: () => boolean;
}

/**
 * The identity a write is attributed to, derived from how the caller
 * authenticated — never from request input.
 *
 * By ROLE rather than `username ?? agentId`: agent-token and lease credentials
 * carry a synthetic username ("agent-token", "agent-lease") with the real
 * identity in `agentId`, so the username-first form would record every agent
 * caller under one constant. The bootstrap admin holds the AGENT role too but
 * has no agentId, and is attributed by its own name.
 */
export function principalFromAuth(auth: StudioApiAuthContext): string | null {
  if (auth.roles.has("AGENT") && auth.agentId && auth.agentId.trim().length > 0) {
    return `agent:${auth.agentId.trim()}`;
  }
  const username = auth.username?.trim() ?? "";
  return username.length > 0 ? username : null;
}

/**
 * A program that shows a pass: it gets the role VIEWER and a name of its own, and passes the same check of roles as a
 * person. It has no principal id, because routers take one for a person, and no task service.
 */
async function withProgramPass({ req, res, workspace, pathname, method, json, requireRoles, clientIp, signing }: StudioApiDelegationParams): Promise<boolean> {
  res.setHeader("Cache-Control", "no-store");
  if (transportRefusal({ req, clientIp, trustForwarded: signing?.trustForwarded === true }) !== null) {
    json(res, 403, { ok: false, error: "Others in your network could read this pass here. Use it on the computer where AMC runs, or through HTTPS.", code: "PASS_NOT_PRIVATE" });
    return true;
  }
  const door = () => passAtDoor({ workspace, method, pathname, headers: req.headers }), seen = door();
  if (!seen.ok) { json(res, seen.status, { ok: false, error: seen.error, code: seen.code }); return true; }
  const username = `program:${seen.name}`, roles: ReadonlySet<string> = new Set(["VIEWER"]);
  if (!requireRoles({ auth: { isAdmin: false, agentId: null, username, roles }, res, workspace, roles: resolveApiRolePolicy(pathname, method).roles })) return true;
  // The routers know GET only. Node leaves the body out of an answer to HEAD.
  return handleApiRoute(pathname, "GET", req, res, workspace, undefined, username, undefined, () => door().ok, false, undefined, roles);
}

export async function handleStudioApiDelegation(params: StudioApiDelegationParams): Promise<boolean> {
  if (!params.pathname.startsWith("/api/v1/")) {
    return false;
  }

  const programChat = params.pathname === "/api/v1/program-chats" || params.pathname.startsWith("/api/v1/program-chats/");
  if (programChat) params.res.setHeader("Cache-Control", "no-store");
  const quotaAuth = params.authenticate(params.req, params.workspace, params.token);
  const quotaKey = quotaAuth?.username ?? quotaAuth?.agentId ?? `ip:${params.clientIp}`;
  const privileged = quotaAuth?.isAdmin === true || (quotaAuth?.roles.has("OWNER") ?? false);
  // Tabs share one allowance. A local page refresh can read fifteen resources.
  const localRead = params.method === "GET" && quotaAuth?.sessionAuthSource === "LOCAL_USER" &&
    quotaAuth.userId && quotaAuth.userId !== "local-demo" && !quotaAuth.isAdmin && !quotaAuth.agentId &&
    params.req.headers[PASS_HEADER] === undefined && params.req.socket?.localPort &&
    fromThisComputer(params.req, params.req.socket.localPort);
  const limiter = localRead && params.localReadLimiter ? params.localReadLimiter :
    privileged ? params.privilegedApiLimiter : params.apiLimiter;
  const quota = limiter(`api:${quotaKey}`);
  params.setRateLimitHeaders(params.res, quota);
  if (!quota.allowed) {
    if (programChat) apiError(params.res, 429, "Wait a moment and try again.", "BUSY");
    else params.json(params.res, 429, { error: "API rate limit exceeded" });
    return true;
  }

  if (params.req.headers[PASS_HEADER] !== undefined) return withProgramPass(params);

  const trigger = /^\/api\/v1\/triggers\/([a-z0-9][a-z0-9_-]{0,127})$/.exec(params.pathname);
  if (trigger) {
    const { req, res, json } = params, headers = req.headers;
    res.setHeader("Cache-Control", "no-store");
    if (params.method !== "POST") { json(res, 405, { error: "Use POST." }); return true; }
    // This endpoint is a signal, never an instruction channel. Reject even an empty JSON object.
    if (req.url !== params.pathname || headers["transfer-encoding"] || (headers["content-length"] ?? "0") !== "0") {
      json(res, 400, { error: "Send the workflow path without a query or request body." }); return true;
    }
    const carrier = extractLeaseCarrier({ headers });
    if (!params.nativeExecutionAllowed?.() || !params.nativeTaskService?.triggerWorkflow ||
      ["authorization", "cookie", "origin", "x-api-key", "x-goog-api-key", "api-key", "x-amc-agent-token", "x-amc-admin-token"].some(h => headers[h] !== undefined)) {
      json(res, 403, { error: "Only a dedicated event lease is accepted." }); return true;
    }
    if (!carrier.leaseToken || carrier.leaseCarrier !== "x-amc-lease") {
      json(res, 401, { error: "A dedicated event lease is required." }); return true;
    }
    try {
      const taskId = await params.nativeTaskService.triggerWorkflow(trigger[1]!, carrier.leaseToken);
      json(res, 202, { ok: true, data: { taskId } });
    } catch { json(res, 403, { error: "The event cannot be admitted. Review the signed workflow and permission." }); }
    return true;
  }

  let principalId: string | undefined;
  let principal: string | undefined;
  let memoryReview: import("./studioPassword.js").SigningRequest | undefined;
  let browserOwnerId: string | undefined;
  let nativeTasks: NativeTaskApiContext | undefined;
  let revalidateAuthority: (() => boolean) | undefined;
  let adminToken = false;
  let roles: ReadonlySet<string> | undefined;
  if (!isPublicApiRoute(params.pathname)) {
    const apiAuth = params.authenticate(params.req, params.workspace, params.token);
    if (!apiAuth) {
      if (programChat) apiError(params.res, 401, "Sign in to AMC again.", "SESSION_REQUIRED");
      else params.json(params.res, 401, { error: "missing or invalid token" });
      return true;
    }
    if (programChat && (apiAuth.isAdmin || apiAuth.agentId || apiAuth.thisComputer || apiAuth.userId === "local-demo"
      || apiAuth.sessionAuthSource !== "LOCAL_USER" || (!apiAuth.roles.has("OWNER") && !apiAuth.roles.has("OPERATOR")))) {
      apiError(params.res, 403, "Sign in to a local AMC account as an owner or operator.", "PERSON_ONLY");
      return true;
    }
    if (!apiAuth.isAdmin && apiAuth.agentId) {
      params.json(params.res, 403, { error: "agent or lease auth cannot access internal /api/v1 routes" });
      return true;
    }
    const accessPolicy = resolveApiRolePolicy(params.pathname, params.method);
    const nativeDemo = apiAuth.userId === "local-demo" && isNativeStudioPath(params.pathname);
    if (
      !params.requireRoles({
        auth: apiAuth,
        res: params.res,
        workspace: params.workspace,
        // Demo VIEWER is admitted only to the separately constrained stub/no-tools task API.
        roles: nativeDemo ? ["VIEWER"] : accessPolicy.roles
      })
    ) {
      return true;
    }
    principal = principalFromAuth(apiAuth) ?? undefined;
    adminToken = apiAuth.isAdmin;
    roles = apiAuth.roles;
    principalId = adminToken ? "bootstrap-admin" : apiAuth.userId ? `session:${apiAuth.sessionAuthSource ?? "LOCAL_USER"}:${apiAuth.userId}` : undefined;
    if (params.method === "POST" && ["/api/v1/fleet/freeze/lift", "/api/v1/drift/freeze/lift"].includes(params.pathname)
        && (adminToken || !principal)) {
      params.json(params.res, 403, { ok: false, error: adminToken ? ADMIN_TOKEN_STATEMENT_REFUSED : "Sign in as an owner to lift a stop.",
        code: adminToken ? ADMIN_TOKEN_REFUSED_CODE : "PERSON_REQUIRED" });
      return true;
    }
    const identity = JSON.stringify([apiAuth.isAdmin, apiAuth.userId ?? null, apiAuth.username, apiAuth.agentId, apiAuth.sessionAuthSource ?? null, apiAuth.thisComputer]);
    const signedObservation = isSignedObservation(params.pathname, params.method);
    const ownerSetup = isOwnerSetupWrite(params.pathname, params.method);
    revalidateAuthority = () => {
      if (signedObservation && (apiAuth.userId === "local-demo" || !params.nativeExecutionAllowed?.())) {
        params.json(params.res, 403, { error: "Sign in to a writable workspace before recording observations." });
        return false;
      }
      if (ownerSetup && !params.nativeExecutionAllowed?.()) {
        params.json(params.res, 403, { error: "This workspace does not allow owner setup changes." });
        return false;
      }
      const current = params.authenticate(params.req, params.workspace, params.token);
      if (!current) {
        params.json(params.res, 401, { error: "missing or invalid token" });
        return false;
      }
      const currentIdentity = JSON.stringify([current.isAdmin, current.userId ?? null, current.username, current.agentId, current.sessionAuthSource ?? null, current.thisComputer]);
      if (currentIdentity !== identity || (!current.isAdmin && current.agentId)) {
        params.json(params.res, 403, { error: "authenticated authority changed while the request was prepared" });
        return false;
      }
      return params.requireRoles({ auth: current, res: params.res, workspace: params.workspace, roles: nativeDemo ? ["VIEWER"] : accessPolicy.roles });
    };
    const removingMemory = params.pathname === "/api/v1/memory" && params.method.toUpperCase() === "DELETE";
    if (isNativeStudioPath(params.pathname) || removingMemory || ownerSetup || signedObservation) {
      const actor = { thisComputer: apiAuth.thisComputer, isAdmin: apiAuth.isAdmin, userId: apiAuth.userId ?? null, nativeCsrfToken: apiAuth.nativeCsrfToken ?? null };
      try {
        assertNativeBrowserAdmission({ req: params.req, actor, allowedOrigins: params.nativeAllowedOrigins ?? [] });
      } catch (error) {
        if (!(error instanceof NativeAdmissionError)) throw error;
        if (programChat) apiError(params.res, error.statusCode, error.message, error.code);
        else params.json(params.res, error.statusCode, { ok: false, error: error.message, code: error.code });
        return true;
      }
      if (removingMemory || ownerSetup) {
        if (actor.isAdmin || !actor.userId || !apiAuth.roles.has("OWNER") || actor.userId === "local-demo") {
          params.json(params.res, 403, { error: "Sign in as a workspace owner to make this change." });
          return true;
        }
        browserOwnerId = actor.userId;
        if ((params.pathname === "/api/v1/memory/review" || params.pathname === "/api/v1/policy/ai-rules") && params.signing) {
          memoryReview = { ...params.signing, workspace: params.workspace, req: params.req, auth: apiAuth, clientIp: params.clientIp };
        }
      } else if (!signedObservation) {
        const service = params.nativeTaskService;
        if (!service && !(params.catalogRecoveryOnly && params.pathname.startsWith("/api/v1/a4/"))) {
          if (programChat) apiError(params.res, 503, "AMC cannot open a helper chat right now. Try again later.", "HELPER_UNAVAILABLE");
          else params.json(params.res, 503, { error: "Native task service is unavailable." });
          return true;
        }
        // A renamed/recreated username must not inherit another user's task ownership.
        if (!principalId) { params.json(params.res, 401, { error: "Sign in again." }); return true; }
        const plan = service && params.pathname.startsWith("/api/v1/native-tasks") && params.nativeExecutionAllowed
          ? localPlan(params.req, params.workspace, principalId, service.openKeyStore, () => params.authenticate(params.req, params.workspace, params.token),
            params.nativeExecutionAllowed) : undefined;
        const signing = params.signing && !params.catalogRecoveryOnly
          ? { ...params.signing, auth: apiAuth, req: params.req, workspace: params.workspace, clientIp: params.clientIp } : null;
        const atThisComputer = ipAllowedByCidrs(params.clientIp, LOOPBACK_CIDRS), ownerPath = isOwnerPath(params.pathname);
        if (ownerPath && !atThisComputer) {
          apiError(params.res, 403, "Open AMC on the computer where it runs and sign in as an owner.", "ACCOUNT_NEEDED");
          return true;
        }
        // Everybody reads what an AI was told in their own chat. Some of its words come only for an owner (src/api/toldRouter.ts).
        const owner = signing && atThisComputer && (ownerPath || params.pathname === "/api/v1/told") ? localOwner(signing) : null;
        nativeTasks = { currentAuth: () => params.authenticate(params.req, params.workspace, params.token), ...(plan ? { plan } : {}), get service() {
          if (!service) throw new Error("Native execution is unavailable while reviewing a catalog change.");
          return service;
        }, principalId, demo: actor.userId === "local-demo",
          nativeCsrfToken: actor.nativeCsrfToken, admissionActor: actor,
          ...(signing && params.pathname.startsWith("/api/v1/a4/projects/") ? { projectSigner: projectSigner(signing) } : {}),
          ...(owner ? { owner } : {}),
          ...(signing && isOwnAccountPath(params.pathname) ? { passwords: signing } : {}),
          executionAllowed: params.nativeExecutionAllowed ?? (() => false) };
      }
    }
  }

  return handleApiRoute(
    params.pathname,
    params.method,
    params.req,
    params.res,
    params.workspace,
    params.token,
    principal,
    nativeTasks,
    revalidateAuthority,
    adminToken,
    browserOwnerId,
    roles,
    principalId,
    params.toolhub,
    memoryReview
  );
}
