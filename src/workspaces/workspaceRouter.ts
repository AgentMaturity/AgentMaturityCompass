import { writeControlJson, writeControlError } from "../utils/controlHttpResponses.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { URL } from "node:url";
import { hostedTraceIdentity } from "../identity/hostedTraceRead.js";
import { startStudioApiServer } from "../studio/studioServer.js";
import { serveConsolePath } from "../console/consoleServer.js";
import {
  assertNativeBrowserAdmission, assertNativeApprovalIdentity, isNativeApprovalMutationPath, isNativeProtectedPath, nativeAllowedBrowserOrigins,
  nativeCsrfTokenForSession, NativeAdmissionError
} from "../studio/nativeAdmission.js";
import { ensureAdminToken } from "../studio/studioState.js";
import { createStreamCap, makeRateLimiter } from "../studio/rateLimiter.js";
import { admitLoginAttempt, createLoginThrottle } from "../studio/loginThrottle.js";
import { ipAllowedByCidrs, LOOPBACK_CIDRS, requestUsesHttps, resolveClientAddress, withLoopbackCidrs } from "../studio/clientAddress.js";
import { allowedHostnamesFrom, hostAllowed } from "../studio/hostAllow.js";
import { applySecurityHeaders, SECURITY_HEADER_NAMES } from "../studio/securityHeaders.js";
import { listenWithTimeouts } from "../studio/serverTimeouts.js";
import { HostSseHub, serveHostConsole } from "./hostConsole.js";
import { WorkspaceManager } from "./workspaceManager.js";
import { proxyStudioWorkspaceRequest } from "./workspaceStudioProxy.js";
import { newRouterSecret } from "../studio/routerSecret.js";
import { WorkspaceRuntimeRegistry, WorkspaceRuntimeClosingError } from "./workspaceRuntimeRegistry.js";
import { DEFAULT_WORKSPACE_ID, isWorkspaceId, normalizeWorkspaceId } from "./workspaceId.js";
import {
  appendHostAudit,
  authenticateHostUser,
  createHostUser,
  createWorkspaceRecord,
  disableHostUser,
  findHostUserById,
  getWorkspaceRecord,
  grantMembership,
  listAccessibleWorkspaces,
  listHostUsers,
  revokeMembershipRole,
  setWorkspaceStatus
} from "./hostDb.js";
import { issueHostSessionToken, verifyHostSessionToken } from "./hostAuth.js";
import { parseCookieHeader, type SessionPayload } from "../auth/sessionTokens.js";
import { createTrackedSessionAsync, revokeSessionByToken, verifyTrackedSessionToken } from "../auth/authApi.js";
import { extractLeaseCarrier } from "../leases/leaseCarriers.js";
import { verifyLeaseToken } from "../leases/leaseVerifier.js";
import { readRevokedLeaseIds } from "../leases/leaseStore.js";
import { openLedger } from "../ledger/ledger.js";
import { sha256Hex } from "../utils/hash.js";
import { initWorkspace } from "../workspace.js";
import { hostDeletedWorkspacesDir, hostWorkspaceDir } from "./workspacePaths.js";
import {
  loadIdentityConfig,
  verifyIdentityConfigSignature
} from "../identity/identityConfig.js";
import {
  clearIdentityCookieHeader,
  logoutIdentitySession,
  localPasswordLogin,
  resolveIdentityRequestContext,
  setIdentityCookieHeader
} from "../identity/identityApi.js";
import { verifyIdentitySessionToken } from "../identity/session.js";
import {
  clearOidcCorrelationCookie,
  identitySessionTokenFromCookie,
  oidcCorrelationTokenFromCookie,
  setOidcCorrelationCookie
} from "../identity/sessionCookie.js";
import { completeOidcCallback, startOidcLogin } from "../identity/oidc/oidcRoutes.js";
import { completeSamlAcs, samlMetadataXml, startSamlLogin } from "../identity/saml/samlRoutes.js";
import { handleScimRoute } from "../identity/scim/scimRoutes.js";
import { rolesForUserIdInWorkspace } from "./hostDb.js";
import { loadLatestForecastArtifact } from "../forecast/forecastStore.js";
import { benchComparisonLatestForApi, benchImportsForApi } from "../bench/benchApi.js";
import { loadBinderCache } from "../audit/binderStore.js";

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

function workspaceFromLeaseToken(token: string): string | null {
  try {
    const [payloadPart] = token.split(".");
    if (!payloadPart) {
      return null;
    }
    const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    const bytes = Buffer.from(`${normalized}${pad}`, "base64");
    const payload = JSON.parse(bytes.toString("utf8")) as { workspaceId?: unknown };
    if (typeof payload.workspaceId !== "string") {
      return null;
    }
    return normalizeWorkspaceId(payload.workspaceId);
  } catch {
    return null;
  }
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

function summarizeWorkspaceForecast(manager: WorkspaceManager, workspaceId: string): {
  workspaceId: string;
  generatedTs: number | null;
  status: "OK" | "INSUFFICIENT_EVIDENCE" | "MISSING";
  maturityOverall: number | null;
  integrityIndex: number | null;
  riskIndexComposite: number | null;
  valueComposite: number | null;
  advisoryCount: number;
} {
  try {
    return manager.withWorkspace(workspaceId, (context) => {
      const latest = loadLatestForecastArtifact(context.workspaceDir, {
        type: "WORKSPACE",
        id: "workspace"
      });
      if (!latest) {
        return {
          workspaceId,
          generatedTs: null,
          status: "MISSING" as const,
          maturityOverall: null,
          integrityIndex: null,
          riskIndexComposite: null,
          valueComposite: null,
          advisoryCount: 0
        };
      }
      const maturityOverall =
        latest.series.maturityOverall.points[latest.series.maturityOverall.points.length - 1]?.value ?? null;
      const integrityIndex =
        latest.series.integrityIndex.points[latest.series.integrityIndex.points.length - 1]?.value ?? null;
      const riskIds = [
        "EcosystemFocusRisk",
        "ClarityPathRisk",
        "EconomicSignificanceRisk",
        "RiskAssuranceRisk",
        "DigitalDualityRisk"
      ] as const;
      const riskValues = riskIds
        .map((id) => latest.series.indices[id]?.points.at(-1)?.value)
        .filter((value): value is number => typeof value === "number");
      const riskIndexComposite =
        riskValues.length > 0 ? Number((riskValues.reduce((sum, value) => sum + value, 0) / riskValues.length).toFixed(6)) : null;
      const valueIds = ["EmotionalValue", "FunctionalValue", "EconomicValue", "BrandValue", "LifetimeValue"] as const;
      const valueValues = valueIds
        .map((id) => latest.series.value[id]?.points.at(-1)?.value)
        .filter((value): value is number => typeof value === "number");
      const valueComposite =
        valueValues.length > 0 ? Number((valueValues.reduce((sum, value) => sum + value, 0) / valueValues.length).toFixed(6)) : null;
      return {
        workspaceId,
        generatedTs: latest.generatedTs,
        status: latest.status,
        maturityOverall,
        integrityIndex,
        riskIndexComposite,
        valueComposite,
        advisoryCount: latest.advisories.length
      };
    });
  } catch {
    return {
      workspaceId,
      generatedTs: null,
      status: "MISSING",
      maturityOverall: null,
      integrityIndex: null,
      riskIndexComposite: null,
      valueComposite: null,
      advisoryCount: 0
    };
  }
}

function summarizeWorkspaceBench(manager: WorkspaceManager, workspaceId: string): {
  workspaceId: string;
  comparisonTs: number | null;
  ecosystemPercentile: number | null;
  peerGroup: string | null;
  warnings: string[];
  importsCount: number;
} {
  try {
    return manager.withWorkspace(workspaceId, (context) => {
      const latest = benchComparisonLatestForApi(context.workspaceDir).latest;
      const importsCount = benchImportsForApi(context.workspaceDir).length;
      if (!latest) {
        return {
          workspaceId,
          comparisonTs: null,
          ecosystemPercentile: null,
          peerGroup: null,
          warnings: ["NO_COMPARISON"],
          importsCount
        };
      }
      return {
        workspaceId,
        comparisonTs: latest.generatedTs,
        ecosystemPercentile: latest.percentiles.overall ?? null,
        peerGroup: latest.peerGroup.id,
        warnings: latest.warnings,
        importsCount
      };
    });
  } catch {
    return {
      workspaceId,
      comparisonTs: null,
      ecosystemPercentile: null,
      peerGroup: null,
      warnings: ["BENCH_UNAVAILABLE"],
      importsCount: 0
    };
  }
}

function summarizeWorkspaceAudit(manager: WorkspaceManager, workspaceId: string): {
  workspaceId: string;
  generatedTs: number | null;
  trustLabel: "LOW" | "MEDIUM" | "HIGH" | null;
  controls: { pass: number; fail: number; insufficient: number };
  binderId: string | null;
  status: "OK" | "INSUFFICIENT_EVIDENCE" | "MISSING";
} {
  try {
    return manager.withWorkspace(workspaceId, (context) => {
      const latest = loadBinderCache({
        workspace: context.workspaceDir,
        scopeType: "WORKSPACE",
        scopeId: "workspace"
      });
      if (!latest) {
        return {
          workspaceId,
          generatedTs: null,
          trustLabel: null,
          controls: {
            pass: 0,
            fail: 0,
            insufficient: 0
          },
          binderId: null,
          status: "MISSING" as const
        };
      }
      const controls = latest.sections.controls.families.reduce(
        (acc, family) => {
          acc.pass += family.statusSummary.pass;
          acc.fail += family.statusSummary.fail;
          acc.insufficient += family.statusSummary.insufficient;
          return acc;
        },
        { pass: 0, fail: 0, insufficient: 0 }
      );
      return {
        workspaceId,
        generatedTs: latest.generatedTs,
        trustLabel: latest.trust.trustLabel,
        controls,
        binderId: latest.binderId,
        status: latest.sections.maturity.status
      };
    });
  } catch {
    return {
      workspaceId,
      generatedTs: null,
      trustLabel: null,
      controls: {
        pass: 0,
        fail: 0,
        insufficient: 0
      },
      binderId: null,
      status: "MISSING"
    };
  }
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
        usingIdentitySession: true
      };
    }
  }
  const legacy = mustHostSession(req, hostDir);
  if (!legacy.ok || !legacy.payload) {
    return {
      ok: false,
      status: legacy.status,
      error: legacy.error
    };
  }
  const currentUser = legacy.payload.userId
    ? findHostUserById(hostDir, legacy.payload.userId)
    : null;
  if (
    !currentUser ||
    currentUser.disabled ||
    currentUser.username !== legacy.payload.username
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

/** Re-read the host authority that a router session represents, including after remote signing. */
function workspaceSessionAuthorityCurrent(hostDir: string, workspaceId: string, payload: SessionPayload): boolean {
  const currentUser = findHostUserById(hostDir, payload.userId);
  if (!currentUser || currentUser.disabled || currentUser.username !== payload.username) return false;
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

function replaceSessionCookie(cookieHeader: string | undefined, token: string): string {
  const retained = (cookieHeader ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !part.startsWith("amc_session="));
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
    const workspace = manager.withWorkspace(workspaceId, (context) => context.workspaceDir);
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

function verifyWorkspaceLeaseToken(
  manager: WorkspaceManager,
  workspaceId: string,
  leaseToken: string
): { ok: boolean; error?: string; status: number } {
  try {
    return manager.withWorkspace(workspaceId, (context) => {
      const revocations = readRevokedLeaseIds(context.workspaceDir);
      if (!revocations.ok) {
        return {
          ok: false,
          error: `lease revocation signature invalid: ${revocations.reason}`,
          status: 401
        };
      }
      const revokedLeaseIds = revocations.ids;
      const verification = verifyLeaseToken({
        workspace: context.workspaceDir,
        token: leaseToken,
        expectedWorkspaceId: workspaceId,
        revokedLeaseIds
      });
      if (verification.ok) {
        return { ok: true, status: 200 };
      }
      const error = verification.error ?? "lease verification failed";
      const status = error.includes("scope denied") ||
        error.includes("route denied") ||
        error.includes("model denied") ||
        error.includes("agent mismatch") ||
        error.includes("workspace mismatch")
        ? 403
        : 401;
      return {
        ok: false,
        error,
        status
      };
    });
  } catch (error) {
    return {
      ok: false,
      error: String(error),
      status: 401
    };
  }
}

export async function startWorkspaceRouter(options: StartWorkspaceRouterOptions): Promise<HostRuntime> {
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
  const routerSecret = newRouterSecret(); // follow-up 11: the workspace APIs answer this router only
  let shutdown: Promise<void> | undefined;
  const hostEvents = new HostSseHub();
  const hostStreams = createStreamCap(64, 4); // LIVE-RUNTIME-13, SR-8: per hub and host user; host admins always admitted
  const hostLoginLimiter = makeRateLimiter(20, 60_000);
  const workspaceLoginLimiter = makeRateLimiter(20, 60_000);
  const loginThrottle = createLoginThrottle(); // host accounts: one throttle for the host and workspace login routes
  const routerCidrs = withLoopbackCidrs(options.allowedCidrs); // LIVE-RUNTIME-20: loopback always admitted
  const allowedHostnames = allowedHostnamesFrom([...(options.corsAllowedOrigins ?? []), options.host, process.env.AMC_HOST_PUBLIC_BASEURL]);
  // SR-2: the address the router resolved, and whether it stands for one client; a shared proxy address never hard-refuses a pair.
  const admitHostLogin = (res: ServerResponse, route: string, username: string, clientIp: string, addressTrusted: boolean): Promise<boolean> => admitLoginAttempt(loginThrottle,
    { username, clientIp, addressTrusted, refuse: (retryAfter, error) => { res.setHeader("retry-after", String(retryAfter)); writeControlError(res, 429, error); },
    audit: () => appendHostAudit(options.hostDir, "HUMAN_LOGIN_THROTTLED", username || null, { route, clientIp }) });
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
    roles: SessionPayload["roles"], trustedHttps: boolean): Promise<boolean> => {
    const workspaceDir = manager.withWorkspace(workspaceId, (context) => context.workspaceDir);
    const issued = await createTrackedSessionAsync({ workspace: workspaceDir, ...user, roles, ttlMs: 8 * 60 * 60_000, authSource: "WORKSPACE_ROUTER" });
    if (!workspaceSessionAuthorityCurrent(options.hostDir, workspaceId, issued.payload)) {
      revokeSessionByToken({ workspace: workspaceDir, token: issued.token });
      writeControlError(res, 401, "workspace session authority changed");
      return false;
    }
    setWorkspaceSessionCookie(res, workspaceId, issued.token, Math.floor((issued.payload.expiresTs - issued.payload.issuedTs) / 1000), trustedHttps);
    return true;
  };

  const server = createServer(async (req, res) => {
    if (workspaceApis.closing) { writeControlError(res, 503, "workspace router is stopping"); return; }
    try {
      const url = new URL(req.url ?? "/", `http://${options.host}:${options.port}`);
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

      if ((pathname === "/host/api/login" || pathname === "/host/api/auth/login") && req.method === "POST") {
        if (!hostLoginLimiter(`host-login:${clientIp}`)) {
          writeControlError(res, 429, "too many login attempts");
          return;
        }
        const body = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576)) as {
          username?: unknown;
          password?: unknown;
        };
        const username = typeof body.username === "string" ? body.username : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (!await admitHostLogin(res, "/host/api/login", username, clientIp, addressTrusted)) return;
        let local:
          | ReturnType<typeof localPasswordLogin>
          | {
              ok: false;
              status: number;
              error: string;
              runtimeError: true;
            };
        try {
          local = localPasswordLogin({
            hostDir: options.hostDir,
            config: identityConfig,
            username,
            password,
            setCookie: (token, maxAgeSeconds) => {
              setIdentityCookieHeader({
                config: identityConfig,
                token,
                maxAgeSeconds,
                setHeader: (name, value) => res.setHeader(name, value)
              });
            }
          });
        } catch (error) {
          local = {
            ok: false,
            status: 500,
            error: error instanceof Error ? error.message : String(error),
            runtimeError: true
          };
        }
        if (local.ok && local.user) {
          loginThrottle.succeed(username, clientIp);
          // Backward-compatible host-only session cookie for legacy clients/tests.
          const issued = issueHostSessionToken({
            hostDir: options.hostDir,
            userId: local.user.userId,
            username: local.user.username,
            isHostAdmin: local.user.isHostAdmin
          });
          const existingSetCookie = res.getHeader("set-cookie");
          const legacy = `${hostSessionCookieName()}=${encodeURIComponent(issued.token)}; HttpOnly${trustedHttps ? "; Secure" : ""}; SameSite=Strict; Path=${hostSessionCookiePath()}; Max-Age=${Math.max(
            60,
            Math.floor((issued.payload.expiresTs - issued.payload.issuedTs) / 1000)
          )}`;
          if (Array.isArray(existingSetCookie)) {
            res.setHeader("set-cookie", [...existingSetCookie, legacy]);
          } else if (typeof existingSetCookie === "string") {
            res.setHeader("set-cookie", [existingSetCookie, legacy]);
          } else {
            res.setHeader("set-cookie", legacy);
          }
          json(res, 200, {
            ok: true,
            user: local.user
          });
          return;
        }
        if ("runtimeError" in local && local.runtimeError) {
          // Compatibility path for host deployments that still rely on legacy host sessions
          // without identity-session storage initialized.
          const legacyAuth = authenticateHostUser({
            hostDir: options.hostDir,
            username,
            password
          });
          if (legacyAuth.ok && legacyAuth.user) {
            loginThrottle.succeed(username, clientIp);
            const issued = issueHostSessionToken({
              hostDir: options.hostDir,
              userId: legacyAuth.user.userId,
              username: legacyAuth.user.username,
              isHostAdmin: legacyAuth.user.isHostAdmin
            });
            setHostSessionCookie(
              res,
              issued.token,
              Math.floor((issued.payload.expiresTs - issued.payload.issuedTs) / 1000),
              trustedHttps
            );
            appendHostAudit(options.hostDir, "HUMAN_LOGIN_SUCCESS", legacyAuth.user.username, {
              route: "/host/api/login",
              mode: "legacy_fallback"
            });
            json(res, 200, {
              ok: true,
              user: {
                userId: legacyAuth.user.userId,
                username: legacyAuth.user.username,
                isHostAdmin: legacyAuth.user.isHostAdmin
              },
              authMode: "LEGACY"
            });
            return;
          }
          loginThrottle.fail(username, clientIp, addressTrusted);
          appendHostAudit(options.hostDir, "HUMAN_LOGIN_FAILED", username || null, {
            route: "/host/api/login",
            mode: "legacy_fallback",
            reason: legacyAuth.error ?? "invalid credentials"
          });
          writeControlError(res, 401, "invalid credentials");
          return;
        }
        // LIVE-RUNTIME-06: a disabled account answers like a wrong password; a policy refusal (403) keeps its text.
        if (local.status === 401) loginThrottle.fail(username, clientIp, addressTrusted);
        writeControlError(res, local.status, local.status === 401 ? "invalid credentials" : local.error ?? "login failed");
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
          writeControlError(res, 400, String(error));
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
          writeControlError(res, 400, "missing code/state");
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
            writeControlError(res, 400, message);
            return;
          }
          if (message.includes("nonce mismatch") || message.includes("signature invalid")) {
            writeControlError(res, 401, message);
            return;
          }
          if (message.includes("missing email") || message.includes("email not verified")) {
            writeControlError(res, 403, message);
            return;
          }
          writeControlError(res, 401, message);
          return;
        }
        setIdentityCookieHeader({
          config: identityConfig,
          token: completed.token,
          maxAgeSeconds: identityConfig.identity.session.ttlMinutes * 60,
          setHeader: (_name, value) => appendSetCookie(res, value)
        });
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
            providerId
          });
        } catch (error) {
          writeControlError(res, 400, String(error));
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
          writeControlError(res, 400, "missing SAMLResponse or RelayState");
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
            writeControlError(res, 400, message);
            return;
          }
          if (message.includes("invalid SAML response")) {
            writeControlError(res, 401, message);
            return;
          }
          if (message.includes("missing required")) {
            writeControlError(res, 403, message);
            return;
          }
          writeControlError(res, 401, message);
          return;
        }
        setIdentityCookieHeader({
          config: identityConfig,
          token: completed.token,
          maxAgeSeconds: identityConfig.identity.session.ttlMinutes * 60,
          setHeader: (name, value) => res.setHeader(name, value)
        });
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
        if (!getWorkspaceRecord(options.hostDir, workspaceId)) {
          writeControlError(res, 404, "workspace not found");
          return;
        }
        if (!await mintHostUserWorkspaceSession(res, workspaceId, { userId: auth.userId, username: auth.username }, roles, trustedHttps)) return;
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
        initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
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
        const from = hostWorkspaceDir(options.hostDir, workspaceId);
        const to = `${hostDeletedWorkspacesDir(options.hostDir)}/${workspaceId}_${Date.now()}`;
        try {
          renameSync(from, to);
        } catch {
          // if directory is already absent we still mark deleted in host metadata
        }
        setWorkspaceStatus(options.hostDir, workspaceId, "DELETED");
        appendHostAudit(options.hostDir, "WORKSPACE_DELETED", auth.username, { workspaceId, tombstone: to });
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
      const rest = wsMatch[2] ?? "/";
      const workspacePath = rest === "/api/v1" || rest.startsWith("/api/v1/")
        ? rest
        : rest.startsWith("/api/")
          ? rest.slice("/api".length)
          : rest;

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
        const sessionOk = (() => { try { return verifyWorkspaceSession(manager, urlWorkspaceId, req.headers.cookie).ok; } catch { return false; } })();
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

      if ((workspacePath === "/login" || workspacePath === "/api/login" || workspacePath === "/auth/login") && req.method === "POST") {
        if (!workspaceLoginLimiter(`workspace-login:${urlWorkspaceId}:${clientIp}`)) {
          writeControlError(res, 429, "too many login attempts");
          return;
        }
        const hostAccess = resolveHostAccess(req, options.hostDir);
        let userId = "";
        let username = "";
        let roles: SessionPayload["roles"] = [];

        if (hostAccess.ok && hostAccess.username) {
          userId = hostAccess.userId ?? "";
          username = hostAccess.username;
          roles = resolveWorkspaceRolesForHostAccess(options.hostDir, urlWorkspaceId, hostAccess);
        } else {
          const body = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576)) as { username?: unknown; password?: unknown };
          const inputUsername = typeof body.username === "string" ? body.username : "";
          const inputPassword = typeof body.password === "string" ? body.password : "";
          if (!await admitHostLogin(res, `/w/${urlWorkspaceId}/login`, inputUsername, clientIp, addressTrusted)) return;
          const auth = authenticateHostUser({
            hostDir: options.hostDir,
            username: inputUsername,
            password: inputPassword
          });
          if (!auth.ok || !auth.user) {
            loginThrottle.fail(inputUsername, clientIp, addressTrusted);
            appendHostAudit(options.hostDir, "HUMAN_LOGIN_FAILED", inputUsername || null, { route: `/w/${urlWorkspaceId}/login`, reason: auth.error ?? "invalid credentials" });
            writeControlError(res, 401, "invalid credentials");
            return;
          }
          loginThrottle.succeed(inputUsername, clientIp);
          userId = auth.user.userId;
          username = auth.user.username;
          roles = auth.user.isHostAdmin
            ? ["OWNER", "OPERATOR", "AUDITOR", "APPROVER", "VIEWER"]
            : hostRoleToUserRoles(
                listAccessibleWorkspaces(options.hostDir, auth.user.username).find((row) => row.workspaceId === urlWorkspaceId)?.roles ?? []
              );
        }
        if (roles.length === 0) {
          writeControlError(res, 403, "membership required");
          return;
        }
        const runtime = await ensureWorkspaceApi(urlWorkspaceId).catch(() => null);
        if (!await mintHostUserWorkspaceSession(res, urlWorkspaceId, { userId, username }, roles, trustedHttps)) return;
        json(res, 200, {
          ok: true,
          workspaceId: urlWorkspaceId,
          user: {
            userId,
            username,
            roles
          }
        });
        return;
      }

      if ((workspacePath === "/logout" || workspacePath === "/api/logout" || workspacePath === "/auth/logout") && req.method === "POST") {
        const token = parseCookieHeader(req.headers.cookie, "amc_session");
        if (token) {
          const workspace = manager.withWorkspace(urlWorkspaceId, (context) => context.workspaceDir);
          revokeSessionByToken({ workspace, token });
        }
        clearWorkspaceSessionCookie(res, urlWorkspaceId, trustedHttps);
        json(res, 200, { ok: true });
        return;
      }

      const workspaceSession = verifyWorkspaceSession(manager, urlWorkspaceId, req.headers.cookie);
      let workspaceSessionValid = workspaceSession.ok;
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
      if (lease.leaseToken) {
        const claimWorkspaceId = workspaceFromLeaseToken(lease.leaseToken);
        if (claimWorkspaceId && claimWorkspaceId !== urlWorkspaceId) {
          try {
            manager.withWorkspace(urlWorkspaceId, (context) => {
              const ledger = openLedger(context.workspaceDir);
              try {
                const sessionId = `host-router-${Date.now()}`;
                const payload = JSON.stringify({
                  auditType: "SUSPICIOUS_WORKSPACE_OVERRIDE_ATTEMPT",
                  severity: "HIGH",
                  leaseWorkspaceId: claimWorkspaceId,
                  requestedWorkspaceId: urlWorkspaceId,
                  path: pathname
                });
                ledger.startSession({
                  sessionId,
                  runtime: "unknown",
                  binaryPath: "amc-host-router",
                  binarySha256: sha256Hex("amc-host-router")
                });
                ledger.appendEvidenceWithReceipt({
                  sessionId,
                  runtime: "unknown",
                  eventType: "audit",
                  payload,
                  inline: true,
                  payloadExt: "json",
                  meta: {
                    auditType: "SUSPICIOUS_WORKSPACE_OVERRIDE_ATTEMPT",
                    severity: "HIGH",
                    leaseWorkspaceId: claimWorkspaceId,
                    requestedWorkspaceId: urlWorkspaceId,
                    trustTier: "OBSERVED"
                  },
                  receipt: {
                    kind: "guard_check",
                    agentId: "unknown",
                    providerId: "host-router",
                    model: null,
                    bodySha256: sha256Hex(Buffer.from(payload, "utf8"))
                  }
                });
                ledger.sealSession(sessionId);
              } finally {
                ledger.close();
              }
            });
          } catch {
            // best effort audit logging
          }
          writeControlError(res, 403, "lease workspace mismatch");
          return;
        }
        const leaseVerify = verifyWorkspaceLeaseToken(manager, urlWorkspaceId, lease.leaseToken);
        if (!leaseVerify.ok) {
          writeControlError(res, leaseVerify.status, leaseVerify.error ?? "lease verification failed");
          return;
        }
      }

      if (!lease.leaseToken) {
        const hostAccess = resolveHostAccess(req, options.hostDir);
        const allowLocalDemoAccess = options.allowLocalDemoWorkspace === true && urlWorkspaceId === defaultWorkspaceId;
        if (workspaceSessionValid && workspaceSession.payload) {
          if (workspaceSession.payload.userId === "local-demo") {
            if (!allowLocalDemoAccess) {
              clearWorkspaceSessionCookie(res, urlWorkspaceId, trustedHttps);
              writeControlError(res, 401, "local demo session is not enabled");
              return;
            }
          } else {
            const sessionCurrent = workspaceSessionAuthorityCurrent(options.hostDir, urlWorkspaceId, workspaceSession.payload);
            if (!sessionCurrent) {
              workspaceSessionValid = false;
              clearWorkspaceSessionCookie(res, urlWorkspaceId, trustedHttps);
              writeControlError(res, 401, "workspace session authority changed");
              return;
            }
          }
        }
        if (hostAccess.ok) {
          const roles = resolveWorkspaceRolesForHostAccess(options.hostDir, urlWorkspaceId, hostAccess);
          if (roles.length === 0) {
            writeControlError(res, 403, "membership required");
            return;
          }
          const canMintWorkspaceSession = hostAccess.username && hostAccess.userId;
          if (!workspaceSessionValid && canMintWorkspaceSession && (workspacePath === "/" || workspacePath.startsWith("/console"))) {
            if (!await mintHostUserWorkspaceSession(res, urlWorkspaceId, { userId: hostAccess.userId!, username: hostAccess.username! }, roles, trustedHttps)) return;
            res.statusCode = 302;
            res.setHeader("location", workspacePath === "/console" ? `${pathname}/${url.search}` : pathname + url.search);
            res.end();
            return;
          }
        } else if (allowLocalDemoAccess) {
          if (!workspaceSessionValid) {
            const issued = await createTrackedSessionAsync({
              workspace: manager.withWorkspace(urlWorkspaceId, (context) => context.workspaceDir),
              userId: "local-demo",
              username: "demo",
              roles: ["OWNER", "OPERATOR", "AUDITOR", "APPROVER", "VIEWER"],
              ttlMs: 8 * 60 * 60_000,
              authSource: "WORKSPACE_ROUTER"
            });
            setWorkspaceSessionCookie(
              res,
              urlWorkspaceId,
              issued.token,
              Math.floor((issued.payload.expiresTs - issued.payload.issuedTs) / 1000),
              trustedHttps
            );
            req.headers.cookie = replaceSessionCookie(req.headers.cookie, issued.token);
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
        if (results.some(result => result.status === "rejected")) throw new Error("Workspace router shutdown did not complete cleanly.");
      });
      return shutdown;
    }
  };
}
