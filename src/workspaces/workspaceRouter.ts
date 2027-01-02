import { manageSignIns } from "../auth/sessionRecords.js";
import { requestUrl, writeControlJson, writeControlError } from "../utils/controlHttpResponses.js";
import { bindAnswerWorkspace } from "../utils/answerJson.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { archiveHostWorkspace, checkWorkspaceArchive, hostLifecycleLock, WorkspaceArchiveError } from "./hostArchive.js";
import { URL } from "node:url";
import { writeOpenAuditCounts } from "../gateway/preAuthAudit.js";
import { hostedTraceIdentity } from "../identity/hostedTraceRead.js";
import { startStudioApiServer } from "../studio/studioServer.js";
import { serveConsolePath } from "../console/consoleServer.js";
import {
  assertNativeBrowserAdmission, assertNativeApprovalIdentity, isNativeApprovalMutationPath, isNativeProtectedPath, nativeAllowedBrowserOrigins,
  nativeCsrfTokenForSession, NativeAdmissionError
} from "../studio/nativeAdmission.js";
import { ensureAdminToken } from "../studio/studioState.js";
import { createStreamCap, makeRateLimiter } from "../studio/rateLimiter.js";
import { hostPasswordFlow } from "./hostLogin.js";
import { currentHostProof, hostProof, type HostProof } from "./hostOwner.js";
import { createIdentitySession } from "../identity/sessionStore.js";
import { ipAllowedByCidrs, LOOPBACK_CIDRS, requestUsesHttps, resolveClientAddress, withLoopbackCidrs } from "../studio/clientAddress.js";
import { allowedHostnamesFrom, hostAllowed } from "../studio/hostAllow.js";
import { applySecurityHeaders, SECURITY_HEADER_NAMES } from "../studio/securityHeaders.js";
import { listenWithTimeouts } from "../studio/serverTimeouts.js";
import { HostSseHub, serveHostConsole } from "./hostConsole.js";
import { WorkspaceManager } from "./workspaceManager.js";
import { directLocalOtlp } from "../studio/otlpIngress.js";
import { isOtlpPath } from "../watch/otlpReceiver.js";
import { proxyStudioWorkspaceRequest, readsAsAnotherPath } from "./workspaceStudioProxy.js";
import { newRouterSecret } from "../studio/routerSecret.js";
import { WorkspaceRuntimeRegistry, WorkspaceRuntimeClosingError } from "./workspaceRuntimeRegistry.js";
import { DEFAULT_WORKSPACE_ID, InvalidWorkspaceIdError, isWorkspaceId, normalizeWorkspaceId } from "./workspaceId.js";
import {
  appendHostAudit,
  createHostUser,
  createWorkspaceRecord,
  disableHostUser,
  findHostUserById,
  getWorkspaceRecord,
  grantMembership,
  listAccessibleWorkspaces,
  listHostUsers,
  revokeMembershipRole,
} from "./hostDb.js";
import { issueTrackedHostSession, legacyHostSessionLink, parentSessionCurrent } from "./hostSessionLink.js";
import { verifyHostSessionToken } from "./hostAuth.js";
import { seenFrom } from "../auth/browserSignIn.js";
import { OLD_SESSION_COOKIE, parseCookieHeader, SESSION_COOKIE_OF_A_FOLDER, type SessionPayload } from "../auth/sessionTokens.js";
import { createTrackedSessionAsync, revokeSessionByToken, verifyTrackedSessionToken } from "../auth/authApi.js";
import { extractLeaseCarrier } from "../leases/leaseCarriers.js";
import { createWorkspaceLeaseAdmission } from "./workspaceLeaseAdmission.js";
import { sha256Hex } from "../utils/hash.js";
import { refusedNameWords } from "../utils/pathSafety.js";
import { initWorkspace } from "../workspace.js";
import { hostWorkspaceDir } from "./workspacePaths.js";
import { assertStandaloneWorkspace } from "./standaloneWorkspace.js";
import {
  loadIdentityConfig,
  verifyIdentityConfigSignature
} from "../identity/identityConfig.js";
import {
  clearIdentityCookieHeader,
  logoutIdentitySession,
  resolveIdentityRequestContext,
  setIdentityCookieHeader
} from "../identity/identityApi.js";
import { verifyIdentitySessionToken } from "../identity/session.js";
import { clearOidcCorrelationCookie, oidcCorrelationTokenFromCookie, setOidcCorrelationCookie } from "../identity/oidcCorrelationCookie.js";
import { identitySessionTokenFromCookie } from "../identity/sessionCookie.js";
import { completeOidcCallback, startOidcLogin } from "../identity/oidc/oidcRoutes.js";
import { completeSamlAcs, samlMetadataXml, startSamlLogin } from "../identity/saml/samlRoutes.js";
import { handleScimRoute } from "../identity/scim/scimRoutes.js";
import { rolesForUserIdInWorkspace, revokeHostSessionRow } from "./hostDb.js";
import { summarizeWorkspaceAudit, summarizeWorkspaceBench, summarizeWorkspaceForecast } from "./workspacePortfolioSummaries.js";

interface WorkspaceApiRuntime {
  workspaceId: string;
  port: number;
  host: string;
  token: string;
  routerSecret: string;
  close: () => Promise<void>;
}

interface HostRuntime {
  host: string;
  port: number;
  server: Server;
  close: () => Promise<void>;
}

interface StartWorkspaceRouterOptions {
  hostDir: string;
  host: string;
  port: number;
  defaultWorkspaceId?: string;
  allowLocalDemoWorkspace?: boolean;
  localDemoInstance?: string;
  allowedCidrs?: string[];
  trustedProxyHops?: number;
  /** The proxies whose forwarding headers count (AMC_TRUSTED_PROXY_CIDRS, SR-1/SR-2); absent or empty, none do. */
  trustedProxyCidrs?: readonly string[];
  maxRequestBytes?: number;
  corsAllowedOrigins?: string[];
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost";
}

async function readBody(req: IncomingMessage, maxBytes = 1_048_576): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  writeControlJson(res, status, payload);
}

function hostSessionCookiePath(): string {
  return "/host";
}

function hostSessionCookieName(): string {
  return "amc_host_session";
}

function appendSetCookie(res: ServerResponse, cookie: string): void {
  const existing = res.getHeader("set-cookie");
  if (!existing) {
    res.setHeader("set-cookie", cookie);
    return;
  }
  if (Array.isArray(existing)) {
    res.setHeader("set-cookie", [...existing, cookie]);
    return;
  }
  res.setHeader("set-cookie", [String(existing), cookie]);
}

function existingIdentitySessionId(
  hostDir: string,
  config: ReturnType<typeof loadIdentityConfig>,
  cookieHeader: string | undefined
): string | null {
  try {
    const token = identitySessionTokenFromCookie(cookieHeader, config);
    if (!token) return null;
    const verified = verifyIdentitySessionToken({ hostDir, token });
    return verified.ok && verified.payload ? verified.payload.sessionId : null;
  } catch {
    return null;
  }
}

/** A completed single sign-on gets the identity session cookie for the configured session lifetime. */
function setSingleSignOnCookie(
  config: ReturnType<typeof loadIdentityConfig>,
  token: string,
  setHeader: (name: string, value: string) => void
): void {
  setIdentityCookieHeader({ config, token, maxAgeSeconds: config.identity.session.ttlMinutes * 60, setHeader });
}

function setHostSessionCookie(res: ServerResponse, token: string, maxAgeSeconds: number, secure = false): void {
  res.setHeader(
    "set-cookie",
    `${hostSessionCookieName()}=${encodeURIComponent(token)}; HttpOnly${secure ? "; Secure" : ""}; SameSite=Strict; Path=${hostSessionCookiePath()}; Max-Age=${Math.max(
      60,
      maxAgeSeconds
    )}`
  );
}

function clearHostSessionCookie(res: ServerResponse, secure = false): void {
  res.setHeader(
    "set-cookie",
    `${hostSessionCookieName()}=; HttpOnly${secure ? "; Secure" : ""}; SameSite=Strict; Path=${hostSessionCookiePath()}; Max-Age=0`
  );
}

function setWorkspaceSessionCookie(
  res: ServerResponse,
  workspaceId: string,
  token: string,
  maxAgeSeconds: number,
  secure = false
): void {
  const path = `/w/${workspaceId}`;
  res.setHeader(
    "set-cookie",
    `amc_session=${encodeURIComponent(token)}; HttpOnly${secure ? "; Secure" : ""}; SameSite=Strict; Path=${path}; Max-Age=${Math.max(60, maxAgeSeconds)}`
  );
}

function clearWorkspaceSessionCookie(res: ServerResponse, workspaceId: string, secure = false): void {
  const path = `/w/${workspaceId}`;
  res.setHeader(
    "set-cookie",
    `amc_session=; HttpOnly${secure ? "; Secure" : ""}; SameSite=Strict; Path=${path}; Max-Age=0`
  );
}

function summarizeWorkspaceReadiness(manager: WorkspaceManager, workspaceId: string): {
  workspaceId: string;
  ready: boolean;
  reasons: string[];
} {
  const ready = manager.workspaceReady(workspaceId);
  return {
    workspaceId,
    ready: ready.ok,
    reasons: ready.reasons
  };
}

function leasePresentForRequest(req: IncomingMessage, url: URL): boolean {
  const lease = extractLeaseCarrier({
    headers: req.headers,
    url,
    allowQueryCarrier: false
  });
  return Boolean(lease.leaseToken);
}

function mustHostSession(req: IncomingMessage, hostDir: string): {
  ok: boolean;
  status: number;
  payload?: ReturnType<typeof verifyHostSessionToken>["payload"];
  error?: string;
} {
  const token = parseCookieHeader(req.headers.cookie, hostSessionCookieName());
  if (!token) {
    return { ok: false, status: 401, error: "missing host session" };
  }
  const verified = verifyHostSessionToken({
    hostDir,
    token
  });
  if (!verified.ok || !verified.payload) {
    return { ok: false, status: 401, error: verified.error ?? "invalid host session" };
  }
  return { ok: true, status: 200, payload: verified.payload };
}

interface ResolvedHostAccess {
  ok: boolean;
  status: number;
  username?: string;
  userId?: string | null;
  isHostAdmin?: boolean;
  csrfToken?: string | null;
  usingIdentitySession?: boolean;
  proof?: HostProof;
  error?: string;
}

function resolveHostAccess(req: IncomingMessage, hostDir: string): ResolvedHostAccess {
  const identitySig = verifyIdentityConfigSignature(hostDir);
  if (identitySig.valid) {
    const identityConfig = loadIdentityConfig(hostDir);
    const resolved = resolveIdentityRequestContext({
      hostDir,
      config: identityConfig,
      cookieHeader: req.headers.cookie
    });
    if (resolved.ok && resolved.user) {
      return {
        ok: true,
        status: 200,
        username: resolved.user.username,
        userId: resolved.user.userId,
        isHostAdmin: resolved.user.isHostAdmin,
        csrfToken: resolved.user.csrfToken,
        proof: resolved.user.proof,
        usingIdentitySession: true
      };
    }
    return { ok: false, status: 401, error: "unauthorized" };
  }
  if (identitySig.reason !== "identity config missing") return { ok: false, status: 503, error: "IDENTITY_CONFIG_UNTRUSTED" };
  const legacy = mustHostSession(req, hostDir);
  if (!legacy.ok || !legacy.payload) {
    return {
      ok: false,
      status: legacy.status,
      error: legacy.error
    };
  }
  const parentSession = legacyHostSessionLink(hostDir, legacy.payload);
  if (!parentSession) return { ok: false, status: 401, error: "sign in again" };
  const currentUser = legacy.payload.userId
    ? findHostUserById(hostDir, legacy.payload.userId)
    : null;
  if (
    !currentUser ||
    currentUser.disabled ||
    currentUser.username !== legacy.payload.username ||
    !currentHostProof(hostDir, currentUser, legacy.payload.ownerGeneration)
  ) {
    return {
      ok: false,
      status: 401,
      error: "host session user is no longer active"
    };
  }
  return {
    ok: true,
    status: 200,
    username: legacy.payload.username,
    userId: legacy.payload.userId ?? null,
    isHostAdmin: currentUser.isHostAdmin,
    csrfToken: null,
    proof: { ...hostProof(legacy.payload.ownerGeneration), parentSession },
    usingIdentitySession: false
  };
}

function requireHostAccess(req: IncomingMessage, hostDir: string, requireAdmin = false): ResolvedHostAccess {
  const resolved = resolveHostAccess(req, hostDir);
  if (!resolved.ok) {
    return resolved;
  }
  if (requireAdmin && !resolved.isHostAdmin) {
    return {
      ok: false,
      status: 403,
      error: "host admin required",
      username: resolved.username,
      userId: resolved.userId,
      isHostAdmin: resolved.isHostAdmin,
      csrfToken: resolved.csrfToken,
      usingIdentitySession: resolved.usingIdentitySession
    };
  }
  return resolved;
}

function hostRoleToUserRoles(hostRoles: string[]): SessionPayload["roles"] {
  const mapped = new Set<SessionPayload["roles"][number]>();
  for (const role of hostRoles) {
    const upper = role.toUpperCase();
    if (upper === "OWNER" || upper === "AUDITOR" || upper === "OPERATOR" || upper === "VIEWER") {
      mapped.add(upper as SessionPayload["roles"][number]);
    }
  }
  if (mapped.has("OWNER")) {
    mapped.add("APPROVER");
  }
  return Array.from(mapped) as SessionPayload["roles"];
}

function resolveWorkspaceRolesForHostAccess(hostDir: string, workspaceId: string, access: ResolvedHostAccess): SessionPayload["roles"] {
  if (!access.ok || !access.username) {
    return [];
  }
  if (access.isHostAdmin) {
    return ["OWNER", "OPERATOR", "AUDITOR", "APPROVER", "VIEWER"];
  }
  if (access.userId) {
    const roles = rolesForUserIdInWorkspace({ hostDir, userId: access.userId, workspaceId });
    return hostRoleToUserRoles(roles);
  }
  const legacy = listAccessibleWorkspaces(hostDir, access.username).find((row) => row.workspaceId === workspaceId);
  return hostRoleToUserRoles(legacy?.roles ?? []);
}

function activeWorkspaceRoles(hostDir: string, id: string, access: ResolvedHostAccess, res: ServerResponse): SessionPayload["roles"] | null {
  const roles = resolveWorkspaceRolesForHostAccess(hostDir, id, access);
  if (roles.length === 0) {
    writeControlError(res, 403, "membership required");
    return null;
  }
  if (getWorkspaceRecord(hostDir, id)?.status !== "ACTIVE") {
    writeControlError(res, 404, "workspace not found");
    return null;
  }
  return roles;
}

/** Re-read the host authority that a router session represents, including after remote signing. */
function workspaceSessionAuthorityCurrent(hostDir: string, workspaceId: string, payload: SessionPayload): boolean {
  const currentUser = findHostUserById(hostDir, payload.userId);
  if (!currentUser || currentUser.disabled || currentUser.username !== payload.username) return false;
  if (payload.authSource !== "WORKSPACE_ROUTER") return false;
  if (payload.parentSession && !parentSessionCurrent(hostDir, payload.userId, payload.parentSession)) return false;
  if (payload.authentication === "federated" && !payload.parentSession) return false;
  if (payload.authentication !== "federated" && !currentHostProof(hostDir, currentUser, payload.ownerGeneration)) return false;
  const currentRoles = resolveWorkspaceRolesForHostAccess(hostDir, workspaceId, {
    ok: true, status: 200, username: currentUser.username, userId: currentUser.userId, isHostAdmin: currentUser.isHostAdmin
  }).sort();
  const tokenRoles = [...payload.roles].sort();
  return tokenRoles.length === currentRoles.length && tokenRoles.every((role, index) => role === currentRoles[index]);
}

function parseUrlEncodedForm(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split("&")) {
    if (!part) {
      continue;
    }
    const [key, value = ""] = part.split("=");
    if (!key) {
      continue;
    }
    out[decodeURIComponent(key)] = decodeURIComponent(value.replace(/\+/g, " "));
  }
  return out;
}

/** This server signs people in under its own cookies and checks those. The AMC behind it would read the cookie of a folder first, which could name another person. */
function withoutFolderSignIns(cookies: string): string {
  return cookies.split(";").filter(part => !SESSION_COOKIE_OF_A_FOLDER.test(part.split("=", 1)[0]!.trim())).join(";");
}

function replaceSessionCookie(cookieHeader: string | undefined, token: string): string {
  const retained = (cookieHeader ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !part.startsWith(`${OLD_SESSION_COOKIE}=`));
  retained.push(`amc_session=${encodeURIComponent(token)}`);
  return retained.join("; ");
}

function verifyWorkspaceSession(
  manager: WorkspaceManager,
  workspaceId: string,
  cookieHeader: string | undefined
): { ok: boolean; payload: SessionPayload | null } {
  const token = parseCookieHeader(cookieHeader, "amc_session");
  if (!token) {
    return { ok: false, payload: null };
  }
  try {
    const workspace = manager.existingWorkspaceDir(workspaceId);
    const verified = verifyTrackedSessionToken({
      workspace,
      token
    });
    return {
      ok: verified.ok && Boolean(verified.payload),
      payload: verified.payload ?? null
    };
  } catch {
    return { ok: false, payload: null };
  }
}

/** A person in a browser comes back to the page for signing in, and it says who refused, or that the way there did not open. A program gets the status and the error. */
function refuseCompanySignIn(req: IncomingMessage, res: ServerResponse, providerId: string, status: number, error: string, what: "refused" | "unopened" = "refused"): void {
  if (!/\btext\/html\b/.test(req.headers.accept ?? "")) return writeControlError(res, status, error);
  res.statusCode = 303;
  res.setHeader("location", `/host/console#${what}=${/^[A-Za-z0-9-]{1,64}$/.test(providerId) ? providerId : ""}`);
  res.end();
}

export async function startWorkspaceRouter(options: StartWorkspaceRouterOptions, prepare?: () => Promise<void>): Promise<HostRuntime> {
  assertStandaloneWorkspace(options.hostDir);
  const release = hostLifecycleLock(options.hostDir);
  try {
    await prepare?.();
    return await startOwnedWorkspaceRouter(options, release);
  } catch (error) {
    release();
    throw error;
  }
}

async function startOwnedWorkspaceRouter(options: StartWorkspaceRouterOptions, release: () => void): Promise<HostRuntime> {
  if (options.allowLocalDemoWorkspace === true && !isLoopbackHost(options.host)) {
    throw new Error("Local demo workspace requires a loopback host (127.0.0.1, ::1, or localhost).");
  }
  const manager = new WorkspaceManager({
    hostDir: options.hostDir,
    defaultWorkspaceId: options.defaultWorkspaceId ?? DEFAULT_WORKSPACE_ID,
    maxOpenWorkspaces: 32
  });
  const defaultWorkspaceId = manager.resolveWorkspaceId(options.defaultWorkspaceId ?? DEFAULT_WORKSPACE_ID);
  const workspaceApis = new WorkspaceRuntimeRegistry<WorkspaceApiRuntime>();
  const authorityFor = (workspaceId: string) => (payload: SessionPayload) => payload.userId === "local-demo"
    ? options.allowLocalDemoWorkspace === true && workspaceId === defaultWorkspaceId && payload.authSource === "WORKSPACE_ROUTER"
    : workspaceSessionAuthorityCurrent(options.hostDir, workspaceId, payload);
  const routerSecret = newRouterSecret(); // follow-up 11: the workspace APIs answer this router only
  let shutdown: Promise<void> | undefined;
  const hostEvents = new HostSseHub();
  const hostStreams = createStreamCap(64, 4); // LIVE-RUNTIME-13, SR-8: per hub and host user; host admins always admitted
  const hostLoginLimiter = makeRateLimiter(20, 60_000);
  const workspaceLoginLimiter = makeRateLimiter(20, 60_000);
  const passwords = hostPasswordFlow(options.hostDir, hostSessionCookieName());
  const admitLease = createWorkspaceLeaseAdmission(manager);

  const routerCidrs = withLoopbackCidrs(options.allowedCidrs); // LIVE-RUNTIME-20: loopback always admitted
  const allowedHostnames = allowedHostnamesFrom([...(options.corsAllowedOrigins ?? []), options.host, process.env.AMC_HOST_PUBLIC_BASEURL]);
  const publicNativeOrigins = (): readonly string[] => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : options.port;
    return nativeAllowedBrowserOrigins(options.host, port, options.corsAllowedOrigins);
  };

  const ensureWorkspaceApi = async (workspaceId: string): Promise<WorkspaceApiRuntime> => {
    const normalized = manager.resolveWorkspaceId(workspaceId);
    return workspaceApis.getOrCreate(normalized, async () => {
      const runtime = manager.withWorkspace(normalized, (context) => {
        const token = ensureAdminToken(context.workspaceDir);
        return {
          workspaceId: normalized,
          workspaceDir: context.workspaceDir,
          token
        };
      });
      if (workspaceApis.closing) throw new WorkspaceRuntimeClosingError();
      // Port 0: the kernel picks the port at listen time, so no other process can take it between a probe and the bind.
      const api = await startStudioApiServer({
        workspace: runtime.workspaceDir,
        host: "127.0.0.1",
        port: 0,
        token: runtime.token,
        allowedCidrs: routerCidrs,
        trustedProxyHops: 1, trustedProxyCidrs: LOOPBACK_CIDRS, // the router is its only peer and sets x-forwarded-for itself (LIVE-RUNTIME-20)
        maxRequestBytes: options.maxRequestBytes,
        corsAllowedOrigins: options.corsAllowedOrigins,
        nativeAllowedOrigins: publicNativeOrigins(),
        publicConsoleBasePath: `/w/${normalized}/console`,
        hostedTraceIdentity: hostedTraceIdentity(options.hostDir, normalized),
        sessionAuthority: authorityFor(normalized),
        routerSecret
      });
      const result: WorkspaceApiRuntime = {
        workspaceId: normalized,
        host: "127.0.0.1",
        port: api.port,
        token: runtime.token,
        routerSecret,
        close: async () => api.close()
      };
      return result;
    });
  };

  /** A host user's workspace session and its cookie; refused (401, revoked) when the host authority changed while it was signed. */
  const mintHostUserWorkspaceSession = async (res: ServerResponse, workspaceId: string, user: { userId: string; username: string },
    roles: SessionPayload["roles"], trustedHttps: boolean, proof: HostProof | undefined): Promise<boolean> => {
    return workspaceApis.withSessionWrite(workspaceId, async () => {
      if (!proof) { writeControlError(res, 401, "sign in again"); return false; }
      const workspaceDir = manager.withWorkspace(workspaceId, (context) => context.workspaceDir);
      const issued = await createTrackedSessionAsync({ workspace: workspaceDir, ...user, ...proof, roles, ttlMs: 8 * 60 * 60_000, authSource: "WORKSPACE_ROUTER", seen: seenFrom(res.req) });
      if (workspaceApis.blocked(workspaceId) || !workspaceSessionAuthorityCurrent(options.hostDir, workspaceId, issued.payload)) {
        revokeSessionByToken({ workspace: workspaceDir, token: issued.token });
        writeControlError(res, 401, "workspace session authority changed");
        return false;
      }
      setWorkspaceSessionCookie(res, workspaceId, issued.token, Math.floor((issued.payload.expiresTs - issued.payload.issuedTs) / 1000), trustedHttps);
      return true;
    });
  };

  const server = createServer(async (req, res) => {
    if (workspaceApis.closing) { writeControlError(res, 503, "workspace router is stopping"); return; }
    bindAnswerWorkspace(res, options.hostDir);
    if (req.headers.cookie) req.headers.cookie = withoutFolderSignIns(req.headers.cookie);
    try {
      const url = requestUrl(req, res);
      if (!url) return;
      const pathname = url.pathname;
      // LIVE-RUNTIME-19/-20: the client and whether a trusted hop vouches for it; the host name; the allow list; headers.
      const { clientIp, trustForwarded, addressTrusted } = resolveClientAddress(req, { trustedProxyHops: options.trustedProxyHops ?? 0, trustedProxyCidrs: options.trustedProxyCidrs ?? [] });
      if (!trustForwarded && !hostAllowed(req.headers.host, allowedHostnames)) {
        writeControlError(res, 403, "host not allowed");
        return;
      }
      if (!ipAllowedByCidrs(clientIp, routerCidrs)) {
        json(res, 403, { error: "client IP not allowed", ip: clientIp });
        return;
      }
      const trustedHttps = requestUsesHttps(req, trustForwarded);
      applySecurityHeaders(res, { trustedHttps, noStore: true });

      if (pathname === "/host/healthz" || pathname === "/healthz") { // D-R14: host liveness, never one tenant's readiness
        if (req.method === "HEAD" && options.allowLocalDemoWorkspace && options.localDemoInstance) {
          res.setHeader("x-amc-local-demo", options.localDemoInstance);
        }
        json(res, 200, { ok: true, mode: "host" });
        return;
      }

      if (pathname === "/host/readyz" || pathname === "/readyz") {
        const ids = manager.listWorkspaceIds();
        const workspaces = ids.map((workspaceId) => summarizeWorkspaceReadiness(manager, workspaceId));
        const readyCount = workspaces.filter((row) => row.ready).length;
        const notReadyCount = workspaces.length - readyCount;
        const hostReady = notReadyCount === 0;
        // LIVE-RUNTIME-09: the per-workspace rows only for a signed-in host user (admins all, members their own).
        const access = resolveHostAccess(req, options.hostDir);
        const visible = access.ok && !access.isHostAdmin ? new Set(listAccessibleWorkspaces(options.hostDir, access.username ?? "").map((row) => row.workspaceId)) : null;
        json(res, hostReady ? 200 : 503, {
          status: hostReady ? "READY" : "NOT_READY",
          mode: "host",
          summary: {
            total: workspaces.length,
            ready: readyCount,
            notReady: notReadyCount
          },
          ...(access.ok ? { workspaces: visible ? workspaces.filter((row) => visible.has(row.workspaceId)) : workspaces } : {})
        });
        return;
      }

      if (pathname === "/host/events") {
        const auth = requireHostAccess(req, options.hostDir);
        if (!auth.ok) {
          writeControlError(res, auth.status, auth.error ?? "unauthorized");
          return;
        }
        const release = hostStreams.admit(`host-user:${auth.userId ?? auth.username ?? clientIp}`, () => { hostEvents.remove(res); res.destroy(); }, auth.isHostAdmin === true);
        if (!release) { writeControlError(res, 503, "too many event streams"); return; }
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive"
        });
        res.write(`data: ${JSON.stringify({ type: "PORTFOLIO_UPDATED", ts: Date.now(), version: 1 })}\n\n`);
        hostEvents.add(res);
        req.on("close", () => { hostEvents.remove(res); release(); });
        res.once("close", release);
        return;
      }

      if (pathname.startsWith("/host/") && pathname !== "/host/healthz" && pathname !== "/host/readyz") {
        if (leasePresentForRequest(req, url)) {
          writeControlError(res, 403, "lease-auth is not allowed on host endpoints");
          return;
        }
      }

      const identitySig = verifyIdentityConfigSignature(options.hostDir);
      const hostPasswordSessionRoute = (req.method === "POST" && (
        pathname === "/host/api/auth/login" || pathname === "/host/api/auth/logout"
      )) || (req.method === "GET" && pathname === "/host/api/auth/me");
      if (!identitySig.valid && pathname.startsWith("/host/api/auth/") &&
          !(hostPasswordSessionRoute && identitySig.reason === "identity config missing")) {
        json(res, 503, { error: "IDENTITY_CONFIG_UNTRUSTED", reason: identitySig.reason });
        return;
      }
      const identityConfig = loadIdentityConfig(options.hostDir);

      if (!identitySig.valid && pathname.startsWith(identityConfig.identity.scim.basePath)) {
        json(res, 503, {
          error: "IDENTITY_CONFIG_UNTRUSTED",
          reason: identitySig.reason
        });
        return;
      }

      const passwordContext = {
        req, res, config: identityConfig, policy: identitySig, clientIp, addressTrusted, trustedHttps,
        read: () => readBody(req, Math.min(options.maxRequestBytes ?? 16_384, 16_384))
      };
      const hostCheck = pathname === "/host/api/owner-check" && (req.method === "GET" || req.method === "POST");
      if (hostCheck || ((pathname === "/host/api/login" || pathname === "/host/api/auth/login") && req.method === "POST")) {
        if (!hostLoginLimiter(`host-login:${clientIp}`)) {
          writeControlError(res, 429, "too many login attempts");
          return;
        }
        const login = await passwords.verify({ ...passwordContext, route: "/host/api/login", check: hostCheck,
          path: "/host", origins: publicNativeOrigins() });
        if (!login) return;
        const { user, proof } = login;
        if (identitySig.valid) {
          const issued = createIdentitySession({ hostDir: options.hostDir, userId: user.userId, authType: "LOCAL",
            ownerGeneration: proof.ownerGeneration, ttlMinutes: identityConfig.identity.session.ttlMinutes });
          setIdentityCookieHeader({ config: identityConfig, token: issued.token,
            maxAgeSeconds: Math.floor((issued.payload.expTs - issued.payload.issuedTs) / 1000),
            setHeader: (name, value) => res.setHeader(name, value) });
        } else {
          // Only hosts with no identity configuration use the legacy host cookie.
          const issued = issueTrackedHostSession({ hostDir: options.hostDir, ...user, ownerGeneration: proof.ownerGeneration });
          setHostSessionCookie(res, issued.token, Math.floor((issued.payload.expiresTs - issued.payload.issuedTs) / 1000), trustedHttps);
        }
        appendHostAudit(options.hostDir, "HUMAN_LOGIN_SUCCESS", user.username, { route: "/host/api/login", method: proof.authentication });
        json(res, 200, { ok: true, user, ...(identitySig.valid ? {} : { authMode: "LEGACY" }) });
        return;
      }

      if (pathname === "/host/api/auth/providers" && req.method === "GET") {
        json(res, 200, {
          providers: identityConfig.identity.providers
            .filter((provider) => provider.enabled)
            .map((provider) => ({
              id: provider.id,
              type: provider.type,
              displayName: provider.displayName
            })),
          localAuth: {
            enabled: identityConfig.identity.localAuth.enabled,
            passwordLoginEnabled: identityConfig.identity.localAuth.passwordLoginEnabled
          },
          identitySignatureValid: identitySig.valid
        });
        return;
      }

      if (pathname === "/host/api/auth/me" && req.method === "GET") {
        const auth = requireHostAccess(req, options.hostDir);
        if (!auth.ok) {
          writeControlError(res, auth.status, auth.error ?? "unauthorized");
          return;
        }
        json(res, 200, {
          ok: true,
          user: {
            username: auth.username,
            userId: auth.userId ?? null,
            isHostAdmin: Boolean(auth.isHostAdmin)
          },
          authMode: auth.usingIdentitySession ? "IDENTITY" : "LEGACY"
        });
        return;
      }

      if ((pathname === "/host/api/auth/logout" || pathname === "/host/api/logout") && req.method === "POST") {
        passwords.clear(req);
        const legacy = mustHostSession(req, options.hostDir);
        if (legacy.ok && legacy.payload) revokeHostSessionRow(options.hostDir, "local_" + legacy.payload.nonce);
        clearHostSessionCookie(res, trustedHttps);
        logoutIdentitySession({
          hostDir: options.hostDir,
          config: identityConfig,
          cookieHeader: req.headers.cookie,
          clearCookie: () => clearIdentityCookieHeader({
            config: identityConfig,
            setHeader: (name, value) => res.appendHeader(name, value)
          })
        });
        json(res, 200, { ok: true });
        return;
      }

      if (pathname.startsWith("/host/api/auth/oidc/") && pathname.endsWith("/login") && req.method === "GET") {
        const providerId = pathname.split("/")[5] ?? "";
        const priorSessionId = existingIdentitySessionId(options.hostDir, identityConfig, req.headers.cookie);
        let started;
        try {
          started = await startOidcLogin({
            hostDir: options.hostDir,
            config: identityConfig,
            providerId,
            priorSessionId
          });
        } catch (error) {
          refuseCompanySignIn(req, res, providerId, 400, String(error), "unopened");
          return;
        }
        setOidcCorrelationCookie({
          config: identityConfig,
          providerId,
          token: started.browserToken,
          secure: trustedHttps,
          res: { setHeader: (_name, value) => appendSetCookie(res, value) }
        });
        res.statusCode = 302;
        res.setHeader("location", started.redirectUrl);
        res.end();
        return;
      }

      if (pathname.startsWith("/host/api/auth/oidc/") && pathname.endsWith("/callback") && req.method === "GET") {
        const providerId = pathname.split("/")[5] ?? "";
        const code = url.searchParams.get("code") ?? "";
        const state = url.searchParams.get("state") ?? "";
        if (!code || !state) {
          refuseCompanySignIn(req, res, providerId, 400, "missing code/state");
          return;
        }
        const browserToken = oidcCorrelationTokenFromCookie(req.headers.cookie) ?? "";
        const currentSessionId = existingIdentitySessionId(options.hostDir, identityConfig, req.headers.cookie);
        let completed;
        try {
          completed = await completeOidcCallback({
            hostDir: options.hostDir,
            config: identityConfig,
            providerId,
            code,
            state,
            browserToken,
            currentSessionId
          });
        } catch (error) {
          const message = String(error);
          if (message.includes("state mismatch") || message.includes("state expired")) {
            refuseCompanySignIn(req, res, providerId, 400, message);
            return;
          }
          if (message.includes("nonce mismatch") || message.includes("signature invalid")) {
            refuseCompanySignIn(req, res, providerId, 401, message);
            return;
          }
          if (message.includes("missing email") || message.includes("email not verified")) {
            refuseCompanySignIn(req, res, providerId, 403, message);
            return;
          }
          refuseCompanySignIn(req, res, providerId, 401, message);
          return;
        }
        setSingleSignOnCookie(identityConfig, completed.token, (_name, value) => appendSetCookie(res, value));
        clearOidcCorrelationCookie({
          config: identityConfig,
          providerId,
          secure: trustedHttps,
          res: { setHeader: (_name, value) => appendSetCookie(res, value) }
        });
        appendSetCookie(
          res,
          `${hostSessionCookieName()}=; HttpOnly${trustedHttps ? "; Secure" : ""}; SameSite=Strict; Path=${hostSessionCookiePath()}; Max-Age=0`
        );
        res.statusCode = 302;
        res.setHeader("location", "/host/console");
        res.end();
        return;
      }

      if (pathname.startsWith("/host/api/auth/saml/") && pathname.endsWith("/metadata") && req.method === "GET") {
        const providerId = pathname.split("/")[5] ?? "";
        res.statusCode = 200;
        res.setHeader("content-type", "application/samlmetadata+xml; charset=utf-8");
        res.end(samlMetadataXml(identityConfig, providerId));
        return;
      }

      if (pathname.startsWith("/host/api/auth/saml/") && pathname.endsWith("/login") && req.method === "GET") {
        const providerId = pathname.split("/")[5] ?? "";
        let started;
        try {
          started = startSamlLogin({
            hostDir: options.hostDir,
            config: identityConfig,
            providerId,
            address: clientIp
          });
        } catch (error) {
          refuseCompanySignIn(req, res, providerId, 400, String(error), "unopened");
          return;
        }
        res.statusCode = 302;
        res.setHeader("location", started.redirectUrl);
        res.end();
        return;
      }

      if (pathname.startsWith("/host/api/auth/saml/") && pathname.endsWith("/acs") && req.method === "POST") {
        const providerId = pathname.split("/")[5] ?? "";
        const raw = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const form = parseUrlEncodedForm(raw);
        const samlResponse = form.SAMLResponse ?? "";
        const relayState = form.RelayState ?? "";
        if (!samlResponse || !relayState) {
          refuseCompanySignIn(req, res, providerId, 400, "missing SAMLResponse or RelayState");
          return;
        }
        let completed;
        try {
          completed = completeSamlAcs({
            hostDir: options.hostDir,
            config: identityConfig,
            providerId,
            samlResponseB64: samlResponse,
            relayState
          });
        } catch (error) {
          const message = String(error);
          if (message.includes("relay state")) {
            refuseCompanySignIn(req, res, providerId, 400, message);
            return;
          }
          if (message.includes("invalid SAML response")) {
            refuseCompanySignIn(req, res, providerId, 401, message);
            return;
          }
          if (message.includes("missing required")) {
            refuseCompanySignIn(req, res, providerId, 403, message);
            return;
          }
          refuseCompanySignIn(req, res, providerId, 401, message);
          return;
        }
        setSingleSignOnCookie(identityConfig, completed.token, (name, value) => res.setHeader(name, value));
        res.statusCode = 302;
        res.setHeader("location", "/host/console");
        res.end();
        return;
      }

      if (await handleScimRoute({
        req,
        res,
        url,
        hostDir: options.hostDir,
        identityConfig,
        isHttps: options.host.startsWith("https") || options.port === 443,
        maxRequestBytes: options.maxRequestBytes
      })) {
        return;
      }

      if (pathname === "/host/api/workspaces" && req.method === "GET") {
        const auth = requireHostAccess(req, options.hostDir);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "unauthorized");
          return;
        }
        const visible = listAccessibleWorkspaces(options.hostDir, auth.username);
        const enriched = visible.map((row) => ({
          ...row,
          readiness: summarizeWorkspaceReadiness(manager, row.workspaceId)
        }));
        json(res, 200, {
          workspaces: enriched
        });
        return;
      }

      const workspaceOpen = /^\/host\/api\/workspaces\/([^/]+)\/open$/.exec(pathname);
      if (workspaceOpen && req.method === "GET") {
        const auth = requireHostAccess(req, options.hostDir);
        if (!auth.ok || !auth.username || !auth.userId) {
          writeControlError(res, auth.ok ? 401 : auth.status, auth.error ?? "unauthorized");
          return;
        }
        const workspaceId = workspaceOpen[1]!;
        if (!isWorkspaceId(workspaceId)) {
          writeControlError(res, 404, "workspace not found");
          return;
        }
        const roles = resolveWorkspaceRolesForHostAccess(options.hostDir, workspaceId, auth);
        if (roles.length === 0) {
          writeControlError(res, 403, "membership required");
          return;
        }
        if (getWorkspaceRecord(options.hostDir, workspaceId)?.status !== "ACTIVE") {
          writeControlError(res, 404, "workspace not found");
          return;
        }
        if (!await mintHostUserWorkspaceSession(res, workspaceId, { userId: auth.userId, username: auth.username }, roles, trustedHttps, auth.proof)) return;
        res.writeHead(302, { location: `/w/${workspaceId}/console/` }).end();
        return;
      }

      if (pathname === "/host/api/portfolio/forecast" && req.method === "GET") {
        const auth = requireHostAccess(req, options.hostDir);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "unauthorized");
          return;
        }
        const visible = listAccessibleWorkspaces(options.hostDir, auth.username);
        const rows = visible.map((row) => ({
          workspaceId: row.workspaceId,
          name: row.name,
          status: row.status,
          roles: row.roles,
          readiness: summarizeWorkspaceReadiness(manager, row.workspaceId),
          forecast: summarizeWorkspaceForecast(manager, row.workspaceId)
        }));
        json(res, 200, {
          workspaceCount: rows.length,
          rows
        });
        return;
      }

      if (pathname === "/host/api/bench/portfolio" && req.method === "GET") {
        const auth = requireHostAccess(req, options.hostDir);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "unauthorized");
          return;
        }
        const visible = listAccessibleWorkspaces(options.hostDir, auth.username);
        const rows = visible.map((row) => ({
          workspaceId: row.workspaceId,
          name: row.name,
          status: row.status,
          roles: row.roles,
          readiness: summarizeWorkspaceReadiness(manager, row.workspaceId),
          bench: summarizeWorkspaceBench(manager, row.workspaceId)
        }));
        json(res, 200, {
          workspaceCount: rows.length,
          rows
        });
        return;
      }

      if (pathname === "/host/api/audit/portfolio" && req.method === "GET") {
        const auth = requireHostAccess(req, options.hostDir);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "unauthorized");
          return;
        }
        const visible = listAccessibleWorkspaces(options.hostDir, auth.username);
        const rows = visible.map((row) => ({
          workspaceId: row.workspaceId,
          name: row.name,
          status: row.status,
          roles: row.roles,
          readiness: summarizeWorkspaceReadiness(manager, row.workspaceId),
          audit: summarizeWorkspaceAudit(manager, row.workspaceId)
        }));
        json(res, 200, {
          workspaceCount: rows.length,
          rows
        });
        return;
      }

      if (pathname === "/host/api/users" && req.method === "GET") {
        const auth = requireHostAccess(req, options.hostDir, true);
        if (!auth.ok) {
          writeControlError(res, auth.status, auth.error ?? "host admin required");
          return;
        }
        json(res, 200, { users: listHostUsers(options.hostDir) });
        return;
      }

      if (pathname === "/host/api/workspaces" && req.method === "POST") {
        const auth = requireHostAccess(req, options.hostDir, true);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "host admin required");
          return;
        }
        const body = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576)) as {
          workspaceId?: unknown;
          name?: unknown;
        };
        const workspaceId = normalizeWorkspaceId(typeof body.workspaceId === "string" ? body.workspaceId : "");
        const name = typeof body.name === "string" && body.name.trim().length > 0 ? body.name.trim() : workspaceId;
        const created = createWorkspaceRecord({
          hostDir: options.hostDir,
          workspaceId,
          name
        });
        const dir = hostWorkspaceDir(options.hostDir, workspaceId);
        initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated", startingRules: true });
        grantMembership({
          hostDir: options.hostDir,
          username: auth.username,
          workspaceId,
          role: "OWNER"
        });
        grantMembership({
          hostDir: options.hostDir,
          username: auth.username,
          workspaceId,
          role: "AUDITOR"
        });
        appendHostAudit(options.hostDir, "WORKSPACE_CREATED", auth.username, {
          workspaceId
        });
        hostEvents.emit({
          type: "WORKSPACE_CREATED",
          ts: Date.now(),
          workspaceId,
          version: 1,
          summaryHash: sha256Hex(`${workspaceId}:${created.createdTs}`)
        });
        json(res, 201, {
          workspace: created,
          ready: summarizeWorkspaceReadiness(manager, workspaceId)
        });
        return;
      }

      if (pathname === "/host/api/workspaces/delete" && req.method === "POST") {
        const auth = requireHostAccess(req, options.hostDir, true);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "host admin required");
          return;
        }
        const body = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576)) as { workspaceId?: unknown };
        const workspaceId = normalizeWorkspaceId(typeof body.workspaceId === "string" ? body.workspaceId : "");
        const liveAdmin = () => {
          const current = requireHostAccess(req, options.hostDir, true);
          return current.ok && current.userId === auth.userId && current.username === auth.username;
        };
        if (!liveAdmin()) { writeControlError(res, 403, "host administrator access changed"); return; }
        checkWorkspaceArchive(options.hostDir, workspaceId);
        const to = await workspaceApis.withStoppedWorkspace(workspaceId, () => {
          manager.closeWorkspace(workspaceId);
          if (!liveAdmin()) return null;
          return archiveHostWorkspace(options.hostDir, workspaceId, auth.username!);
        });
        if (!to) { writeControlError(res, 403, "host administrator access changed"); return; }

        hostEvents.emit({
          type: "WORKSPACE_DELETED",
          ts: Date.now(),
          workspaceId,
          version: 1,
          summaryHash: sha256Hex(`${workspaceId}:${to}`)
        });
        json(res, 200, { ok: true, workspaceId, tombstone: to });
        return;
      }

      if (pathname === "/host/api/users/add" && req.method === "POST") {
        const auth = requireHostAccess(req, options.hostDir, true);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "host admin required");
          return;
        }
        const body = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576)) as {
          username?: unknown;
          password?: unknown;
          isHostAdmin?: unknown;
        };
        const created = createHostUser({
          hostDir: options.hostDir,
          username: typeof body.username === "string" ? body.username : "",
          password: typeof body.password === "string" ? body.password : "",
          isHostAdmin: Boolean(body.isHostAdmin)
        });
        appendHostAudit(options.hostDir, "USER_CREATED", auth.username, {
          username: created.username,
          isHostAdmin: created.isHostAdmin
        });
        json(res, 201, { ok: true, user: created });
        return;
      }

      if (pathname === "/host/api/users/disable" && req.method === "POST") {
        const auth = requireHostAccess(req, options.hostDir, true);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "host admin required");
          return;
        }
        const body = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576)) as { username?: unknown };
        const username = typeof body.username === "string" ? body.username : "";
        disableHostUser(options.hostDir, username);
        appendHostAudit(options.hostDir, "USER_DISABLED", auth.username, { username });
        json(res, 200, { ok: true });
        return;
      }

      if (pathname === "/host/api/memberships/grant" && req.method === "POST") {
        const auth = requireHostAccess(req, options.hostDir, true);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "host admin required");
          return;
        }
        const body = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576)) as {
          username?: unknown;
          workspaceId?: unknown;
          role?: unknown;
        };
        grantMembership({
          hostDir: options.hostDir,
          username: typeof body.username === "string" ? body.username : "",
          workspaceId: normalizeWorkspaceId(typeof body.workspaceId === "string" ? body.workspaceId : ""),
          role: String(body.role ?? "VIEWER") as "OWNER" | "OPERATOR" | "AUDITOR" | "VIEWER"
        });
        appendHostAudit(options.hostDir, "MEMBERSHIP_GRANTED", auth.username, {
          username: body.username,
          workspaceId: body.workspaceId,
          role: body.role
        });
        json(res, 200, { ok: true });
        return;
      }

      if (pathname === "/host/api/memberships/revoke" && req.method === "POST") {
        const auth = requireHostAccess(req, options.hostDir, true);
        if (!auth.ok || !auth.username) {
          writeControlError(res, auth.status, auth.error ?? "host admin required");
          return;
        }
        const body = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576)) as {
          username?: unknown;
          workspaceId?: unknown;
          role?: unknown;
        };
        revokeMembershipRole({
          hostDir: options.hostDir,
          username: typeof body.username === "string" ? body.username : "",
          workspaceId: normalizeWorkspaceId(typeof body.workspaceId === "string" ? body.workspaceId : ""),
          role: String(body.role ?? "VIEWER") as "OWNER" | "OPERATOR" | "AUDITOR" | "VIEWER"
        });
        appendHostAudit(options.hostDir, "MEMBERSHIP_REVOKED", auth.username, {
          username: body.username,
          workspaceId: body.workspaceId,
          role: body.role
        });
        json(res, 200, { ok: true });
        return;
      }

      if (serveHostConsole(pathname, res)) return; // LIVE-RUNTIME-15: the host portfolio page and its script, under CSP

      const isDefaultWorkspaceAlias = pathname.startsWith("/api/") ||
        pathname === "/api" ||
        pathname.startsWith("/console") ||
        pathname.startsWith("/events/");
      if (isDefaultWorkspaceAlias) {
        const defaultId = manager.resolveWorkspaceId(options.defaultWorkspaceId ?? DEFAULT_WORKSPACE_ID);
        res.statusCode = 307;
        res.setHeader("location", `/w/${encodeURIComponent(defaultId)}${pathname}${url.search}`);
        res.end();
        return;
      }

      const wsMatch = /^\/w\/([^/]+)(\/.*)?$/.exec(pathname);
      if (!wsMatch) {
        writeControlError(res, 404, "not found");
        return;
      }
      const urlWorkspaceId = normalizeWorkspaceId(wsMatch[1] ?? "");
      if (workspaceApis.blocked(urlWorkspaceId)) throw new WorkspaceRuntimeClosingError();
      const rest = wsMatch[2] ?? "/";
      const workspacePath = rest === "/api/v1" || rest.startsWith("/api/v1/")
        ? rest
        : rest.startsWith("/api/")
          ? rest.slice("/api".length)
          : rest;
      // Studio parses the forwarded address again and would read this one as another path than the one checked here.
      if (readsAsAnotherPath(workspacePath)) return writeControlError(res, 404, "not found");

      if (isOtlpPath(workspacePath) && !directLocalOtlp(req, options)) {
        writeControlError(res, 403, "Workspace OTLP export requires a local connection");
        return;
      }
      if (workspacePath === "/healthz") {
        json(res, 200, {
          ok: true,
          mode: "workspace",
          workspaceId: urlWorkspaceId
        });
        return;
      }

      if (workspacePath === "/readyz") {
        // LIVE-RUNTIME-09: one answer for every id to an anonymous caller, so readiness is no existence oracle. SR-5: a host
        // user who is no member of this workspace (host admins are members of all) gets that same answer.
        const session = verifyWorkspaceSession(manager, urlWorkspaceId, req.headers.cookie);
        const sessionOk = session.ok && session.payload && authorityFor(urlWorkspaceId)(session.payload);
        if (!sessionOk && resolveWorkspaceRolesForHostAccess(options.hostDir, urlWorkspaceId, resolveHostAccess(req, options.hostDir)).length === 0) {
          writeControlError(res, 401, "authentication required");
          return;
        }
        const readiness = summarizeWorkspaceReadiness(manager, urlWorkspaceId);
        json(res, readiness.ready ? 200 : 503, {
          status: readiness.ready ? "READY" : "NOT_READY",
          workspaceId: readiness.workspaceId,
          reasons: readiness.reasons
        });
        return;
      }

      const tenantCheck = workspacePath === "/auth/owner-check" && (req.method === "GET" || req.method === "POST");
      if (tenantCheck || ((workspacePath === "/login" || workspacePath === "/api/login" || workspacePath === "/auth/login") && req.method === "POST")) {
        if (!workspaceLoginLimiter(`workspace-login:${urlWorkspaceId}:${clientIp}`)) {
          writeControlError(res, 429, "too many login attempts");
          return;
        }
        const hostAccess = resolveHostAccess(req, options.hostDir);
        let principal: { userId: string; username: string; isHostAdmin: boolean }, proof: HostProof;
        if (!tenantCheck && hostAccess.ok && hostAccess.username && hostAccess.userId && hostAccess.proof) {
          principal = { userId: hostAccess.userId, username: hostAccess.username, isHostAdmin: hostAccess.isHostAdmin === true };
          proof = hostAccess.proof;
          passwords.clear(req);
        } else {
          const login = await passwords.verify({ ...passwordContext, route: `/w/${urlWorkspaceId}/login`,
            path: `/w/${urlWorkspaceId}/`, check: tenantCheck, origins: publicNativeOrigins() });
          if (!login) return;
          principal = login.user;
          proof = login.proof;
        }
        const { userId, username } = principal;
        const roles = activeWorkspaceRoles(options.hostDir, urlWorkspaceId, { ...principal, ok: true, status: 200 }, res);
        if (!roles) return;
        await ensureWorkspaceApi(urlWorkspaceId);
        if (!await mintHostUserWorkspaceSession(res, urlWorkspaceId, { userId, username }, roles, trustedHttps, proof)) return;
        appendHostAudit(options.hostDir, "HUMAN_LOGIN_SUCCESS", username, { route: `/w/${urlWorkspaceId}/login`, method: proof.authentication });
        json(res, 200, { ok: true, workspaceId: urlWorkspaceId, user: { userId, username, roles } });
        return;
      }

      if ((workspacePath === "/logout" || workspacePath === "/api/logout" || workspacePath === "/auth/logout") && req.method === "POST") {
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const token = parseCookieHeader(req.headers.cookie, "amc_session");
        if (body) {
          const current = verifyWorkspaceSession(manager, urlWorkspaceId, req.headers.cookie);
          const authorized = current.ok && !!current.payload && current.payload.userId !== "local-demo" && authorityFor(urlWorkspaceId)(current.payload);
          const result = manageSignIns(manager.existingWorkspaceDir(urlWorkspaceId), token, authorized, body);
          if (result) { json(res, result.status, result.body); return; }
        }
        passwords.clear(req);
        if (token) {
          const workspace = manager.withWorkspace(urlWorkspaceId, (context) => context.workspaceDir);
          revokeSessionByToken({ workspace, token });
        }
        clearWorkspaceSessionCookie(res, urlWorkspaceId, trustedHttps);
        json(res, 200, { ok: true });
        return;
      }

      const workspaceSession = verifyWorkspaceSession(manager, urlWorkspaceId, req.headers.cookie);
      const workspaceSessionValid = workspaceSession.ok;
      if (workspaceSessionValid && workspaceSession.payload && !authorityFor(urlWorkspaceId)(workspaceSession.payload)) {
        clearWorkspaceSessionCookie(res, urlWorkspaceId, trustedHttps);
        writeControlError(res, 401, "workspace session authority changed");
        return;
      }
      const nativeRequest = isNativeProtectedPath(workspacePath, req.method ?? "GET");
      if (nativeRequest) {
        // Native routes never mint a demo session implicitly, and a host login
        // alone does not substitute for the scoped, tracked workspace session.
        const payload = workspaceSession.ok ? workspaceSession.payload : null;
        const actor = { isAdmin: false, userId: payload?.userId ?? null,
          nativeCsrfToken: payload ? nativeCsrfTokenForSession(payload) : null };
        assertNativeBrowserAdmission({ req, actor, allowedOrigins: publicNativeOrigins() });
        if (isNativeApprovalMutationPath(workspacePath, req.method ?? "GET")) assertNativeApprovalIdentity(actor);
      }
      const lease = extractLeaseCarrier({
        headers: req.headers,
        url,
        allowQueryCarrier: false
      });
      if (nativeRequest && lease.leaseToken) {
        // A lease must not select the branch that skips current human membership
        // checks merely because the same request also carries a session cookie.
        writeControlError(res, 403, "agent leases cannot authorize native task workspace requests");
        return;
      }
      if (lease.leaseToken && workspaceSessionValid) {
        writeControlError(res, 403, "choose a workspace session or an agent lease");
        return;
      }
      if (lease.leaseToken) {
        const leaseVerify = admitLease(urlWorkspaceId, lease.leaseToken, pathname, clientIp, {
          method: req.method, workspacePath, search: url.search,
          contentType: req.headers["content-type"], contentEncoding: req.headers["content-encoding"]
        });
        if (!leaseVerify.ok) {
          writeControlError(res, leaseVerify.status, leaseVerify.error ?? "lease verification failed");
          return;
        }
      }

      if (!lease.leaseToken) {
        const hostAccess = resolveHostAccess(req, options.hostDir);
        const allowLocalDemoAccess = options.allowLocalDemoWorkspace === true && urlWorkspaceId === defaultWorkspaceId;
        if (hostAccess.ok) {
          const roles = activeWorkspaceRoles(options.hostDir, urlWorkspaceId, hostAccess, res);
          if (!roles) return;
          const canMintWorkspaceSession = hostAccess.username && hostAccess.userId;
          if (!workspaceSessionValid && canMintWorkspaceSession && (workspacePath === "/" || workspacePath.startsWith("/console"))) {
            if (!await mintHostUserWorkspaceSession(res, urlWorkspaceId, { userId: hostAccess.userId!, username: hostAccess.username! }, roles, trustedHttps, hostAccess.proof)) return;
            res.statusCode = 302;
            res.setHeader("location", workspacePath === "/console" ? `${pathname}/${url.search}` : pathname + url.search);
            res.end();
            return;
          }
        } else if (allowLocalDemoAccess) {
          if (!workspaceSessionValid) {
            await workspaceApis.withSessionWrite(urlWorkspaceId, async () => {
              const issued = await createTrackedSessionAsync({
                workspace: manager.withWorkspace(urlWorkspaceId, (context) => context.workspaceDir),
                userId: "local-demo",
                username: "demo",
                roles: ["OWNER", "OPERATOR", "AUDITOR", "APPROVER", "VIEWER"],
                ttlMs: 8 * 60 * 60_000,
                authSource: "WORKSPACE_ROUTER"
              });
              if (workspaceApis.blocked(urlWorkspaceId)) {
                revokeSessionByToken({ workspace: manager.existingWorkspaceDir(urlWorkspaceId), token: issued.token });
                throw new WorkspaceRuntimeClosingError();
              }
              setWorkspaceSessionCookie(
                res,
                urlWorkspaceId,
                issued.token,
                Math.floor((issued.payload.expiresTs - issued.payload.issuedTs) / 1000),
                trustedHttps
              );
              req.headers.cookie = replaceSessionCookie(req.headers.cookie, issued.token);
            });
          }
        } else if (!workspaceSessionValid) {
          if (req.method === "GET" && rest === workspacePath &&
              (workspacePath === "/console/login" || workspacePath === "/console/login.html" || workspacePath.startsWith("/console/assets/")) &&
              serveConsolePath(workspacePath, res, `/w/${urlWorkspaceId}/console`)) return;
          writeControlError(res, 401, "missing workspace session");
          return;
        }
      }

      if (req.method === "GET" && workspacePath === "/console") {
        res.statusCode = 302;
        res.setHeader("location", `${pathname}/${url.search}`);
        res.end();
        return;
      }

      const runtime = await ensureWorkspaceApi(urlWorkspaceId);
      for (const name of SECURITY_HEADER_NAMES) res.removeHeader(name); // the workspace API's own headers apply (LIVE-RUNTIME-07)
      // The query is part of the request: without it every filter and parameter of a workspace API read is silently dropped
      // (Policy Packs answered ACTION_RULE_MISSING, Compare ignored compareTo). No inner route authenticates by query.
      await proxyStudioWorkspaceRequest(req, res, runtime, `${workspacePath}${url.search}`, { clientIp, trustedHttps });
    } catch (error) {
      if (error instanceof WorkspaceArchiveError) {
        json(res, 409, { error: error.message, code: error.code });
        return;
      }
      if (error instanceof WorkspaceRuntimeClosingError) { writeControlError(res, 503, error.message); return; }
      if (error instanceof NativeAdmissionError) {
        json(res, error.statusCode, { error: error.message, code: error.code });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("PAYLOAD_TOO_LARGE")) {
        writeControlError(res, 413, "payload too large");
        return;
      }
      if (error instanceof SyntaxError) {
        writeControlError(res, 400, "invalid JSON body");
        return;
      }
      if (error instanceof InvalidWorkspaceIdError) { writeControlError(res, 400, error.message); return; }
      if (error instanceof URIError) { writeControlError(res, 400, "AMC cannot read this request. Check it and try again."); return; }
      const refused = refusedNameWords(error);
      if (refused !== null) { writeControlError(res, 400, refused); return; }
      console.error("[workspace host] %s %s failed:", req.method, (req.url ?? "").split("?")[0], error);
      writeControlError(res, 500, "internal server error");
    }
  });

  await listenWithTimeouts(server, options.port, options.host, { requestTimeout: 120_000 }); // LIVE-RUNTIME-12

  const bound = server.address(); // the bound port, so `port: 0` reports the port the router really listens on
  return {
    host: options.host,
    port: typeof bound === "object" && bound ? bound.port : options.port,
    server,
    close: () => {
      if (shutdown) return shutdown;
      hostEvents.closeAll();
      // Begin service teardown before HTTP drain: hosted streams may be waiting on those services.
      const runtimesClosing = workspaceApis.close();
      shutdown = Promise.allSettled([runtimesClosing, new Promise<void>(done => server.close(() => done()))]).then(results => {
        writeOpenAuditCounts();
        if (results.some(result => result.status === "rejected")) throw new Error("Workspace router shutdown did not complete cleanly.");
        release();
      });
      return shutdown;
    }
  };
}
