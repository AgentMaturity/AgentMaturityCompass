import { joinPath, routePath } from "./upstreamPath.js";
import { openedMetadataJson } from "../ledger/encryption/ledgerCipher.js";
import { isBridgeReceipt, measuredUsage } from "../budgets/measuredUsage.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { randomUUID } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, isIP } from "node:net";
import { resolve } from "node:path";
import type { Duplex } from "node:stream";
import { URL } from "node:url";
import { openLedger } from "../ledger/ledger.js";
import { openGatewaySession } from "./gatewaySession.js";
import { createCloseFence, type CloseFence } from "./gatewayClose.js";
import { getPublicKeyPem } from "../crypto/keys.js";
import { canonicalHost, isNonPublicAddress, type EgressCheck } from "../enforce/egressAllowlist.js";
import { checkWayOut, lookedUp, wayOut } from "../net/outgoing.js";
import { openTunnel } from "../net/upstreamTunnel.js";
import {
  gatewayConfigSnapshot,
  resolveGatewayConfigEnv,
  routeBaseUrls,
  type GatewayConfig
} from "./config.js";
import { holdUpstreams, trustForUpstreams } from "./folderUpstreams.js";
import { applyUpstreamAuth, missingUpstreamAuthRefs, upstreamCredentials } from "./upstreamAuth.js";
import type { CredentialsService } from "../credentials/credentialsService.js";
import { AGENT_AUTH_HEADER_KEYS, AGENT_AUTH_QUERY_KEYS, redactBody, redactHeaders, redactRequestTarget } from "./redaction.js";
import { protectedDataOptedIn } from "../dataflow/processorRegistry.js";
import { admitProviderHttpRequest, dataFlowRefusalBody } from "../dataflow/providerAdmission.js";
import { practiceHeader, practicePermits, practiceProbe, receiptClassification } from "./practiceRoute.js";
import { relayGatewayResponse } from "./streamPassthrough.js";
import { monitorPublicKeyFingerprint } from "../receipts/receipt.js";
import { requestUrl } from "../utils/controlHttpResponses.js";
import { sha256Hex } from "../utils/hash.js";
import { leaseRunIdentity } from "../leases/leaseRunIdentity.js";
import type { LeasePayload } from "../leases/leaseSchema.js";
import { verifyLeaseToken } from "../leases/leaseVerifier.js";
import { readRevokedLeaseIds } from "../leases/leaseStore.js";
import { extractLeaseCarrier } from "../leases/leaseCarriers.js";
import { evaluateBudgetStatus } from "../budgets/budgets.js";
import { CircuitOpenError, TimeoutError, withCircuitBreaker } from "../ops/circuitBreaker.js";
import { checkUpstreamEgress, pinnedLookup, prepareFieldGuard, requestFieldRefusal, type FieldGuard } from "./requestFieldGuard.js";
import { checkEgress, EgressBlocked } from "../residency/checkEgress.js";
import { parseConnectAuthority } from "./connectResidency.js";
import { ipAllowedByCidrs as ipAllowedByList, LOOPBACK_CIDRS, requestUsesHttps, socketIp } from "../studio/clientAddress.js";
import { applySecurityHeaders } from "../studio/securityHeaders.js";
import { applyServerTimeouts } from "../studio/serverTimeouts.js";
import { DEFAULT_GATEWAY_MAX_REQUEST_BYTES, readAll, readBoundedBody, refuseOversizedRequest } from "./requestBody.js";
import { withoutUrlQueries } from "./logSafe.js";
import { droppedKeyNote, leaseHint, upstreamFailure } from "./gatewayHints.js";
import { createPreAuthAuditLimiter, type PreAuthAuditLimiter } from "./preAuthAudit.js";
import { killSwitchDenial, killSwitchEgressDenial } from "../runtime/killSwitch.js";
import { replyStopInfo } from "./replyStop.js";
import { selectRoute, textDestination } from "./textDestination.js";
import { requestModel } from "./inferenceEndpoint.js";
import { consumeOperationDispatch, DISPATCH_HEADER, gatewayListenerUrl, registerOperationGateway } from "./bridgeOperationDispatch.js";
import { textRequestHeaders, type TextRequest } from "./textRequest.js";
import { proxyRefused, questionRefused } from "./gatewayAgentRules.js";
import { dropHopByHopUnderFloor, forwardFloorRefused, proxyFloorRefused, recordGatewayRefusal } from "./gatewayManagedFloor.js";
export interface StartGatewayOptions {
  workspace: string;
  workspaceId?: string;
  configPath?: string;
  logger?: Pick<Console, "log" | "error">;
  listenHost?: string;
  listenPort?: number;
  proxyPort?: number;
  allowedCidrs?: string[];
  /** Request body cap in bytes (LIVE-RUNTIME-01); 8 MiB when absent. Upstream responses are not capped. */
  maxRequestBytes?: number;
  allowQueryCarrierOverride?: boolean;
  /**
   * Credential source for outbound upstream auth. Defaults to the local
   * layered store; supply one to share a store the caller already owns and
   * closes (the composed tree, or a test).
   */
  credentials?: CredentialsService;
}
export interface GatewayHandle {
  /** The actual HTTP listener, with wildcard addresses mapped to loopback. */
  listenerUrl: string;
  gatewaySessionId: string;
  host: string;
  port: number;
  routes: Array<{ prefix: string; upstream: string; baseUrl: string; openaiCompatible: boolean; agentId?: string }>;
  signatureValid: boolean;
  signatureExists: boolean;
  proxyEnabled: boolean;
  proxyPort: number | null;
  server: Server;
  close: () => Promise<void>;
}
interface ParsedJsonInfo {
  model?: string;
  usage?: Record<string, unknown>;
  requestKind?: string;
  hasToolCalls?: boolean;
  /** Anthropic `stop_reason` or the first OpenAI choice's `finish_reason`, and whether the reply says it refused (replyStop.ts). */
  stopReason?: string; refusal?: boolean;
}
function toHeaderObject(headers: IncomingHttpHeaders): Record<string, string | string[] | undefined> {
  const out = Object.create(null) as Record<string, string | string[] | undefined>;
  for (const [key, value] of Object.entries(headers)) {
    out[key] = value;
  }
  return out;
}


function normalizeResponseHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "undefined") {
      continue;
    }
    out[key] = Array.isArray(value) ? value.join(",") : value;
  }
  return out;
}
interface GatewayResilienceConfig {
  upstreamTimeoutMs: number;
  upstreamMaxRetries: number;
  upstreamRetryBaseDelayMs: number;
  retryNonIdempotent: boolean;
  proxyConnectTimeoutMs: number;
}
const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000;
const DEFAULT_UPSTREAM_MAX_RETRIES = 1;
const DEFAULT_UPSTREAM_RETRY_BASE_DELAY_MS = 250;
const DEFAULT_PROXY_CONNECT_TIMEOUT_MS = 60_000;
function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}
function parseBooleanEnv(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") {
    return false;
  }
  return fallback;
}
function gatewayResilienceConfig(): GatewayResilienceConfig {
  return {
    upstreamTimeoutMs: parsePositiveIntEnv(process.env.AMC_GATEWAY_UPSTREAM_TIMEOUT_MS, DEFAULT_UPSTREAM_TIMEOUT_MS),
    upstreamMaxRetries: parsePositiveIntEnv(process.env.AMC_GATEWAY_UPSTREAM_MAX_RETRIES, DEFAULT_UPSTREAM_MAX_RETRIES),
    upstreamRetryBaseDelayMs: parsePositiveIntEnv(
      process.env.AMC_GATEWAY_UPSTREAM_RETRY_BASE_DELAY_MS,
      DEFAULT_UPSTREAM_RETRY_BASE_DELAY_MS
    ),
    retryNonIdempotent: parseBooleanEnv(process.env.AMC_GATEWAY_RETRY_NON_IDEMPOTENT, false),
    proxyConnectTimeoutMs: parsePositiveIntEnv(process.env.AMC_GATEWAY_PROXY_CONNECT_TIMEOUT_MS, DEFAULT_PROXY_CONNECT_TIMEOUT_MS)
  };
}
function isRetryableMethod(method: string, retryNonIdempotent: boolean): boolean {
  if (retryNonIdempotent) {
    return true;
  }
  const normalized = method.toUpperCase();
  return normalized === "GET" || normalized === "HEAD" || normalized === "OPTIONS" || normalized === "DELETE";
}
function isRetryableTransportError(error: unknown): boolean {
  if (error instanceof EgressBlocked) return false;
  if (!(error instanceof Error)) {
    return false;
  }
  if (error instanceof CircuitOpenError || error instanceof TimeoutError) {
    return true;
  }
  const message = error.message.toLowerCase();
  return (
    message.includes("timeout") ||
    message.includes("socket hang up") ||
    message.includes("econnreset") ||
    message.includes("etimedout") ||
    message.includes("econnrefused") ||
    message.includes("network")
  );
}
function backoffMs(baseDelayMs: number, attempt: number): number {
  const factor = Math.pow(2, Math.max(0, attempt - 1));
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.floor(baseDelayMs * factor * jitter);
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, ms));
}

function gatewayErrorStatusCode(error: unknown): number {
  if (error instanceof EgressBlocked) return 403;
  if (error instanceof CircuitOpenError) {
    return 503;
  }
  if (error instanceof TimeoutError) {
    return 504;
  }
  if (error instanceof Error && error.message.toLowerCase().includes("timeout")) {
    return 504;
  }
  return 502;
}

function gatewayErrorBody(error: unknown): { error: string; code?: string } {
  if (error instanceof EgressBlocked) return { error: error.message, code: "AMC_RESIDENCY_EGRESS_BLOCKED" };
  if (error instanceof CircuitOpenError) {
    return { error: "upstream circuit is open; dependency is unhealthy" };
  }
  if (error instanceof TimeoutError || (error instanceof Error && error.message.toLowerCase().includes("timeout"))) {
    return { error: "upstream timeout" };
  }
  return { error: "gateway proxy failure" };
}

async function requestUpstreamWithResilience(params: {
  workspace: string;
  channel: "provider" | "network-tool";
  agentId: string;
  targetUrl: URL;
  method: string;
  headers: Record<string, string>;
  body: Buffer;
  circuitName: string;
  timeoutMs: number;
  maxRetries: number;
  retryBaseDelayMs: number;
  retryNonIdempotent: boolean;
  egress: EgressCheck;
  signal?: AbortSignal; // the close fence's: aborting destroys the pending upstream request
  failures?: unknown[]; // every attempt's error, so the caller can tell whether any byte reached the upstream
}): Promise<IncomingMessage> {
  const totalAttempts = params.maxRetries + 1;
  const canRetry = isRetryableMethod(params.method, params.retryNonIdempotent);
  let lastError: unknown;

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    // Synchronous per-attempt gate precedes breaker accounting and socket creation.
    params.signal?.throwIfAborted();
    checkEgress({ workspace: params.workspace, channel: params.channel, url: params.targetUrl.href,
      agentId: params.agentId });
    const cancellation = new AbortController();
    try {
      const response = await withCircuitBreaker(
        params.circuitName,
        () =>
          new Promise<IncomingMessage>((resolvePromise, rejectPromise) => {
            const impl = params.targetUrl.protocol === "https:" ? httpsRequest : httpRequest;
            // The way out is always a new socket: the keep-alive pool is keyed by name and would reuse a socket to another address.
            const outgoing = impl(
              params.targetUrl,
              { method: params.method, headers: params.headers, signal: params.signal ? AbortSignal.any([params.signal, cancellation.signal]) : cancellation.signal, ...wayOut(params.targetUrl.protocol, params.egress) },
              (res) => resolvePromise(res)
            );
            outgoing.setTimeout(params.timeoutMs, () => {
              outgoing.destroy(new Error(`upstream timeout after ${params.timeoutMs}ms`));
            });
            outgoing.on("error", rejectPromise);
            outgoing.write(params.body);
            outgoing.end();
          }),
        { timeoutMs: params.timeoutMs + 1000 }
      );
      return response;
    } catch (error) {
      cancellation.abort(); // The circuit deadline can precede the socket timeout. Cancel this attempt before any retry.
      lastError = error;
      params.failures?.push(error);
      if (attempt < totalAttempts && canRetry && isRetryableTransportError(error)) {
        await sleep(backoffMs(params.retryBaseDelayMs, attempt));
        continue;
      }
      throw error;
    }
  }

  throw (lastError instanceof Error ? lastError : new Error("upstream request failed"));
}

function isLocalhostUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = canonicalHost(parsed.hostname); // URL keeps IPv6 brackets ("[::1]"); canonicalHost drops them
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

function firstString(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

// Peer address and CIDR matching are shared with Studio and the host router. An absent or empty allow list is loopback only
// (LIVE-RUNTIME-03): the gateway no longer admits every address when no list is given.
const normalizeRemoteIp = socketIp;
export function ipAllowedByCidrs(ip: string, cidrs: string[]): boolean {
  return ipAllowedByList(ip, cidrs.length > 0 ? cidrs : LOOPBACK_CIDRS);
}

function stripAgentProvidedCredentials(
  headers: Record<string, string>,
  targetUrl: URL,
  acceptedLease?: {
    carrier: "x-amc-lease" | "authorization" | "x-api-key" | "x-goog-api-key" | "api-key" | "query";
    token: string;
  }
): {
  hadCredential: boolean;
  strippedHeaders: string[];
  strippedQueryKeys: string[];
} {
  const strippedHeaders: string[] = [];
  const strippedQueryKeys: string[] = [];
  let hadCredential = false;

  for (const key of AGENT_AUTH_HEADER_KEYS) {
    if (typeof headers[key] === "string" && headers[key].length > 0) {
      const raw = headers[key];
      const isAcceptedLeaseHeader =
        acceptedLease &&
        ((acceptedLease.carrier === "x-amc-lease" && key === "x-amc-lease" && raw === acceptedLease.token) ||
          (acceptedLease.carrier === "authorization" && key === "authorization" && raw === `Bearer ${acceptedLease.token}`) ||
          (acceptedLease.carrier === "x-api-key" && key === "x-api-key" && raw === acceptedLease.token) ||
          (acceptedLease.carrier === "x-goog-api-key" && key === "x-goog-api-key" && raw === acceptedLease.token) ||
          (acceptedLease.carrier === "api-key" && key === "api-key" && raw === acceptedLease.token));
      if (!isAcceptedLeaseHeader) {
        hadCredential = true;
      }
      strippedHeaders.push(key);
      delete headers[key];
    }
  }

  for (const key of AGENT_AUTH_QUERY_KEYS) {
    if (targetUrl.searchParams.has(key)) {
      const value = targetUrl.searchParams.get(key);
      const isAcceptedLeaseQuery = acceptedLease && acceptedLease.carrier === "query" && key === "amc_lease" && value === acceptedLease.token;
      if (!isAcceptedLeaseQuery) {
        hadCredential = true;
      }
      strippedQueryKeys.push(key);
      targetUrl.searchParams.delete(key);
    }
  }

  return {
    hadCredential,
    strippedHeaders,
    strippedQueryKeys
  };
}

function verifyLeaseAndMapError(input: {
  workspace: string;
  expectedWorkspaceId?: string;
  leaseToken: string | undefined;
  expectedAgentId: string;
  requiredScope: "gateway:llm" | "proxy:connect"; requestMethod?: string;
  textRequest?: TextRequest;
  routePath?: string;
  model?: string | null;
  upstreamId?: string; egress?: { host: string; config: GatewayConfig };
}): {
  ok: boolean;
  payload?: LeasePayload;
  statusCode: number;
  auditType: "LEASE_INVALID_OR_MISSING" | "LEASE_WORKSPACE_MISMATCH_ATTEMPT" | "LEASE_AGENT_MISMATCH" | "LEASE_SCOPE_DENIED" | "LEASE_ROUTE_DENIED" | "LEASE_MODEL_DENIED" | "KILL_SWITCH_DENIED";
  message: string;
} {
  if (!input.leaseToken) {
    return {
      ok: false,
      statusCode: 401,
      auditType: "LEASE_INVALID_OR_MISSING",
      message: "missing lease token"
    };
  }

  const revocations = readRevokedLeaseIds(input.workspace);
  if (!revocations.ok) {
    return {
      ok: false,
      statusCode: 401,
      auditType: "LEASE_INVALID_OR_MISSING",
      message: `lease revocation signature invalid: ${revocations.reason}`
    };
  }

  const revoked = revocations.ids;
  const verification = verifyLeaseToken({
    workspace: input.workspace,
    token: input.leaseToken,
    expectedWorkspaceId: input.expectedWorkspaceId,
    expectedAgentId: input.expectedAgentId,
    requiredScope: input.requiredScope,
    routePath: input.routePath, requestMethod: input.requestMethod,
    model: input.model, textRequest: input.textRequest,
    revokedLeaseIds: revoked
  });
  if (verification.ok) {
    // P2-26, SR-9: a kill switch (stop_all, or this provider) refuses a verified request with a 403 and an audit row that is
    // never limited; a request no lease vouches for got its bounded lease refusal above and learns nothing of the kill.
    const killed = input.egress ? killSwitchEgressDenial(input.workspace, input.expectedAgentId, input.egress.host, input.egress.config) : killSwitchDenial(input.workspace, { kind: "model", agentId: input.expectedAgentId, providerId: input.upstreamId ?? null });
    if (killed !== null) return { ok: false, statusCode: 403, auditType: "KILL_SWITCH_DENIED", message: killed };
    return {
      ok: true,
      payload: verification.payload ?? undefined,
      statusCode: 200,
      auditType: "LEASE_INVALID_OR_MISSING",
      message: "ok"
    };
  }

  const error = verification.error ?? "lease verification failed";
  if (error.includes("agent mismatch")) {
    return { ok: false, statusCode: 403, auditType: "LEASE_AGENT_MISMATCH", message: error };
  }
  if (error.includes("workspace mismatch")) {
    return { ok: false, statusCode: 403, auditType: "LEASE_WORKSPACE_MISMATCH_ATTEMPT", message: error };
  }
  if (error.includes("scope denied")) {
    return { ok: false, statusCode: 403, auditType: "LEASE_SCOPE_DENIED", message: error };
  }
  if (error.includes("route denied")) {
    return { ok: false, statusCode: 403, auditType: "LEASE_ROUTE_DENIED", message: error };
  }
  if (error.includes("model denied")) {
    return { ok: false, statusCode: 403, auditType: "LEASE_MODEL_DENIED", message: error };
  }
  return { ok: false, statusCode: 401, auditType: "LEASE_INVALID_OR_MISSING", message: error };
}

/** SR-9: the lease verified, whether or not the kill switch then refused; such a request's audit rows are never limited. */
const leaseVouched = (verification: { ok: boolean; auditType: string }): boolean => verification.ok || verification.auditType === "KILL_SWITCH_DENIED";

function usageCountersLastMinute(ledger: ReturnType<typeof openLedger>, agentId: string, now = Date.now()): {
  llmRequests: number;
  llmTokens: number;
} {
  const minuteStart = now - 60_000;
  const events = ledger.getEventsBetween(minuteStart, now);
  let requests = 0;
  let tokens = 0;

  for (const event of events) {
    if (event.event_type !== "llm_request" && event.event_type !== "llm_response") continue;
    // Keep the stored row intact. An unavailable key cannot turn billed tokens into zero.
    const meta = JSON.parse(openedMetadataJson(ledger.workspace, event)) as Record<string, unknown>;
    if ((meta.agentId ?? "default") !== agentId || isBridgeReceipt(event, meta)) {
      continue;
    }
    if (event.event_type === "llm_request") {
      requests += 1;
    }
    if (event.event_type === "llm_response") tokens += measuredUsage(meta.usage, false).tokens;
  }

  return { llmRequests: requests, llmTokens: tokens };
}

function bestEffortJsonInfo(bytes: Buffer, pathname?: string, openaiCompatible = false): ParsedJsonInfo {
  if (bytes.length === 0) {
    return {
      requestKind: pathname?.includes("embeddings")
        ? "embeddings"
        : pathname?.includes("images")
          ? "images"
          : pathname?.includes("audio")
            ? "audio"
            : pathname?.includes("responses")
              ? "responses"
              : pathname?.includes("chat")
                ? "chat"
                : "other"
    };
  }

  try {
    const parsed = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
    const info: ParsedJsonInfo = {};

    if (typeof parsed.model === "string") info.model = parsed.model; else if (typeof parsed.modelId === "string") info.model = parsed.modelId;
    Object.assign(info, replyStopInfo(parsed));

    if (parsed.usage && typeof parsed.usage === "object") info.usage = parsed.usage as Record<string, unknown>;
    else if (parsed.usageMetadata && typeof parsed.usageMetadata === "object") info.usage = parsed.usageMetadata as Record<string, unknown>;

    if (Array.isArray(parsed.tools) || Array.isArray(parsed.tool_calls)) {
      info.hasToolCalls = true;
      info.requestKind = "tools";
    } else if (pathname?.includes("embeddings")) {
      info.requestKind = "embeddings";
    } else if (pathname?.includes("images")) {
      info.requestKind = "images";
    } else if (pathname?.includes("audio")) {
      info.requestKind = "audio";
    } else if (pathname?.includes("responses")) {
      info.requestKind = "responses";
    } else if (pathname?.includes("chat")) {
      info.requestKind = "chat";
    } else if (openaiCompatible && (Array.isArray(parsed.messages) || Array.isArray(parsed.input))) {
      info.requestKind = "chat";
    } else {
      info.requestKind = "other";
    }

    return info;
  } catch {
    return { requestKind: "other" };
  }
}

/** One proxied connection's egress check, made as it opens (P1-66); the caller connects only to the returned addresses. */
async function hostAllowed(params: { config: GatewayConfig; fieldGuard: FieldGuard }, host: string, port: number): Promise<EgressCheck> {
  // Without deny-by-default any name or public IP literal passes by name; every address still meets the non-public rule.
  const name = canonicalHost(host);
  const anyHost = !params.config.proxy.denyByDefault && (isIP(name) === 0 || !isNonPublicAddress(name));
  // A gateway entry covers the host and its subdomains. A leading-dot entry matched nothing here before and still does.
  const allowHosts = [...params.config.proxy.allowlistHosts.flatMap((entry) => entry.startsWith(".") ? [] : [entry, `.${entry}`]), ...(anyHost ? [name] : [])];
  const egress = await checkWayOut(host, port, { allowHosts });
  const guarded = egress.decision.allowed ? await params.fieldGuard.targetRefused(host, egress.addresses) : null;
  return guarded === null ? egress : { addresses: egress.addresses, unresolved: guarded.unresolved, decision: { allowed: false, reason: guarded.reason } };
}

function extractAgentId(route: GatewayConfig["routes"][number], headers: IncomingHttpHeaders): string {
  const headerAgentId = firstString(headers["x-amc-agent-id"] ?? headers["amc-agent-id"]);
  return headerAgentId ?? route.agentId ?? "default";
}

function appendNetworkBlockedAudit(
  appendEvidence: (input: {
    eventType: "audit";
    payload: string;
    meta: Record<string, unknown>;
  }) => void,
  requestId: string,
  agentId: string,
  destinationHost: string,
  destinationPort: number,
  egress: EgressCheck
): void {
  // The reason names the refused address; resolvedAddresses is what the name resolved to when the connection opened.
  // agentId is the lease-verified requester, so the row counts only against that agent.
  const row = { auditType: "NETWORK_EGRESS_BLOCKED", severity: "HIGH", request_id: requestId, agentId, destinationHost, destinationPort,
    reason: egress.decision.reason, resolvedAddresses: egress.addresses };
  appendEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: { ...row, trustTier: "OBSERVED" } });
}

function createProxyServer(params: {
  workspace: string;
  workspaceId?: string;
  config: GatewayConfig;
  gatewaySessionId: () => string;
  fence: Pick<CloseFence, "admit" | "admitTunnel" | "signal">;
  allowedCidrs?: string[];
  maxRequestBytes: number;
  preAuthAudit: PreAuthAuditLimiter;
  fieldGuard: FieldGuard;
  logger: Pick<Console, "error">;
  appendEvidence: (input: {
    eventType: "gateway" | "audit";
    payload: string;
    meta: Record<string, unknown>;
  }) => void;
}): Server {
  const resilience = gatewayResilienceConfig();
  // Both proxy handlers verify the same way. SR-3: a request this does not verify writes its carrier audits within the
  // pre-auth bound, so `audited` answers whether one such audit gets its own row.
  const verifyProxyLease = (carrier: ReturnType<typeof extractLeaseCarrier>, agentId: string | undefined, host: string, clientIp: string) => {
    const verification = verifyLeaseAndMapError({ workspace: params.workspace, expectedWorkspaceId: params.workspaceId, leaseToken: carrier.leaseToken ?? undefined,
      expectedAgentId: agentId ?? "unknown", requiredScope: "proxy:connect", egress: { host, config: params.config } });
    return { verification, audited: (auditType: string): boolean => (Boolean(agentId) && leaseVouched(verification)) || params.preAuthAudit.shouldAudit(clientIp, auditType) };
  };
  // The lease refusal row of both handlers, within the pre-auth bound (LIVE-RUNTIME-21); CONNECT adds its target.
  const auditLeaseRefusal = (requestId: string, clientIp: string, agentId: string | undefined, verification: ReturnType<typeof verifyLeaseAndMapError>,
    kind: "request" | "connect", target: { destinationHost?: string; destinationPort?: number } = {}): void => {
    const auditType = verification.ok ? "LEASE_INVALID_OR_MISSING" : verification.auditType;
    if (!params.preAuthAudit.shouldAudit(clientIp, auditType)) return;
    const row = { auditType, severity: "HIGH", request_id: requestId, ...target, agentId: agentId ?? null };
    params.appendEvidence({ eventType: "audit", payload: JSON.stringify({ ...row, message: agentId ? verification.message : `missing x-amc-agent-id for proxy ${kind}` }),
      meta: { ...row, proxyMode: true, trustTier: "OBSERVED" } });
  };
  // A refusal by name, address or guarded target is a NETWORK_EGRESS_BLOCKED audit for the lease-verified agent. A DNS failure (the
  // target's, or a guarded upstream's) is not an egress attempt: HTTP 502 and an egress_unresolved gateway row for that agent, no audit.
  const recordRefusal = (requestId: string, agentId: string, host: string, port: number, egress: EgressCheck, meta: Record<string, unknown>): void => {
    if (egress.unresolved !== true) {
      appendNetworkBlockedAudit(({ payload, meta: row }) => params.appendEvidence({ eventType: "audit", payload, meta: { ...row, ...meta } }),
        requestId, agentId, host, port, egress);
      return;
    }
    const row = { request_id: requestId, agentId, destinationHost: host, destinationPort: port, stage: "egress_unresolved", status: 502, reason: egress.decision.reason };
    params.appendEvidence({ eventType: "gateway", payload: JSON.stringify(row), meta: { ...row, ...meta, proxyMode: true, trustTier: "OBSERVED" } });
  };
  // A client outside the allow list, over HTTP or CONNECT: refused, with a bounded NETWORK_EGRESS_BLOCKED audit.
  const clientRefused = (requestId: string, clientIp: string): boolean => {
    if (ipAllowedByCidrs(clientIp, params.allowedCidrs ?? [])) return false;
    if (params.preAuthAudit.shouldAudit(clientIp, "NETWORK_EGRESS_BLOCKED")) {
      const row = { auditType: "NETWORK_EGRESS_BLOCKED", severity: "HIGH", request_id: requestId, reason: "client_cidr_denied", clientIp, proxyMode: true };
      params.appendEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: { ...row, trustTier: "OBSERVED" } });
    }
    return true;
  };
  const onRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const requestId = randomUUID();
    const method = (req.method ?? "GET").toUpperCase();
    const clientIp = normalizeRemoteIp(req.socket.remoteAddress);
    applySecurityHeaders(res, { trustedHttps: requestUsesHttps(req, false), noStore: true }); // LIVE-RUNTIME-07; upstream headers override by name
    if (clientRefused(requestId, clientIp)) {
      res.statusCode = 403;
      res.end("client IP not allowed");
      return;
    }
    let targetUrl: URL | null = null;
    try {
      targetUrl = new URL(req.url ?? "");
    } catch {
      res.statusCode = 400;
      res.end("invalid proxy request url");
      return;
    }

    const proxyAgentId = firstString(req.headers["x-amc-agent-id"] ?? req.headers["amc-agent-id"]);
    const leaseCarrier = extractLeaseCarrier({
      headers: req.headers,
      url: targetUrl,
      allowQueryCarrier: params.config.lease.allowQueryCarrier
    });
    const { verification: leaseVerification, audited: carrierAudited } = verifyProxyLease(leaseCarrier, proxyAgentId, targetUrl.hostname, clientIp);
    if (leaseCarrier.nonLeaseCarrier && carrierAudited("AGENT_PROVIDED_KEY_IGNORED")) {
      params.appendEvidence({
        eventType: "audit",
        payload: JSON.stringify({
          auditType: "AGENT_PROVIDED_KEY_IGNORED",
          severity: "MED",
          request_id: requestId,
          agentId: proxyAgentId ?? null,
          leaseCarrier: leaseCarrier.nonLeaseCarrier,
          proxyMode: true
        }),
        meta: {
          auditType: "AGENT_PROVIDED_KEY_IGNORED",
          severity: "MED",
          request_id: requestId,
          agentId: proxyAgentId ?? null,
          leaseCarrier: leaseCarrier.nonLeaseCarrier,
          proxyMode: true,
          trustTier: "OBSERVED"
        }
      });
    }
    if (leaseCarrier.queryCarrierUsed && carrierAudited("LEASE_QUERY_CARRIER_USED")) {
      params.appendEvidence({
        eventType: "audit",
        payload: JSON.stringify({
          auditType: "LEASE_QUERY_CARRIER_USED",
          severity: "LOW",
          request_id: requestId,
          agentId: proxyAgentId ?? null,
          proxyMode: true
        }),
        meta: {
          auditType: "LEASE_QUERY_CARRIER_USED",
          severity: "LOW",
          request_id: requestId,
          agentId: proxyAgentId ?? null,
          proxyMode: true,
          trustTier: "OBSERVED"
        }
      });
    }
    if (!proxyAgentId || !leaseVerification.ok) {
      auditLeaseRefusal(requestId, clientIp, proxyAgentId, leaseVerification, "request");
      res.statusCode = proxyAgentId ? leaseVerification.statusCode : 401;
      res.end(proxyAgentId ? leaseVerification.message : "missing x-amc-agent-id");
      return;
    }

    const host = targetUrl.hostname;
    const port = Number(targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80));
    if (proxyFloorRefused(params.appendEvidence, params.logger, requestId, proxyAgentId, host)) { res.writeHead(403, { "content-type": "text/plain" }).end("blocked by the organisation floor (models.allow)"); return; }
    const ownRules = proxyRefused({ workspace: params.workspace, agentId: proxyAgentId, requestId, logger: params.logger, append: params.appendEvidence });
    if (ownRules !== null) { res.writeHead(403, { "content-type": "text/plain" }).end(ownRules); return; }
    // A host outside the allowlist is refused before any DNS query; a listed one is resolved now and checked by address.
    const egress = await hostAllowed(params, host, port);
    if (!egress.decision.allowed) {
      recordRefusal(requestId, proxyAgentId, host, port, egress, { sessionType: "proxy", sessionId: params.gatewaySessionId() });
      res.statusCode = egress.unresolved === true ? 502 : 403;
      res.end(egress.unresolved === true ? "proxy target not checked: a name did not resolve" : "blocked by AMC proxy allowlist");
      return;
    }

    const body = await readBoundedBody(req, params.maxRequestBytes);
    if (body === null) {
      refuseOversizedRequest(req, res, { requestId, agentId: proxyAgentId, maxBytes: params.maxRequestBytes,
        append: (row) => params.appendEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: { ...row, proxyMode: true, trustTier: "OBSERVED" } }) });
      return;
    }
    const outboundHeaders = normalizeResponseHeaders(req.headers);
    delete outboundHeaders.host;
    delete outboundHeaders["x-amc-agent-id"];
    delete outboundHeaders["amc-agent-id"];
    stripAgentProvidedCredentials(
      outboundHeaders,
      targetUrl,
      leaseCarrier.leaseToken && leaseCarrier.leaseCarrier
        ? { carrier: leaseCarrier.leaseCarrier, token: leaseCarrier.leaseToken }
        : undefined
    );
    const startedTs = Date.now();
    let upstream: IncomingMessage;
    try {
      upstream = await requestUpstreamWithResilience({
        workspace: params.workspace,
        channel: "network-tool",
        agentId: proxyAgentId,
        targetUrl,
        method,
        headers: outboundHeaders,
        body,
        circuitName: `gateway-proxy-http:${host}:${port}`,
        timeoutMs: resilience.upstreamTimeoutMs,
        maxRetries: resilience.upstreamMaxRetries,
        retryBaseDelayMs: resilience.upstreamRetryBaseDelayMs,
        retryNonIdempotent: resilience.retryNonIdempotent,
        egress, signal: params.fence.signal
      });
    } catch (error) {
      const status = gatewayErrorStatusCode(error);
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(gatewayErrorBody(error)));
      // resolvedAddresses: the checked addresses the failed connection was pinned to.
      const row = { request_id: requestId, destinationHost: host, destinationPort: port, resolvedAddresses: egress.addresses, ...lookedUp(egress), method, stage: "request_error", status };
      params.appendEvidence({ eventType: "gateway", payload: JSON.stringify({ ...row, proxyType: "http", error: error instanceof Error ? error.message : String(error) }),
        meta: { ...row, proxyMode: true, trustTier: "OBSERVED" } });
      return;
    }
    const responseBody = await readAll(upstream);
    res.statusCode = upstream.statusCode ?? 502;
    for (const [headerKey, headerValue] of Object.entries(upstream.headers)) {
      if (typeof headerValue !== "undefined") {
        res.setHeader(headerKey, headerValue);
      }
    }
    res.end(responseBody);

    const row = { request_id: requestId, destinationHost: host, destinationPort: port, resolvedAddresses: egress.addresses, ...lookedUp(egress), method, bytesIn: body.length, bytesOut: responseBody.length };
    params.appendEvidence({ eventType: "gateway", payload: JSON.stringify({ ...row, proxyType: "http", durationMs: Date.now() - startedTs }),
      meta: { ...row, proxyMode: true, trustTier: "OBSERVED" } });
  };
  // A rejected handler (a client reset during a body read, a ledger write failure) ends its own connection, never the gateway process.
  const contain = (end: () => void) => (error: unknown): void => { params.logger.error(`gateway proxy error: ${withoutUrlQueries(String(error))}`); end(); };
  const proxy = createServer((req, res) => {
    if (!params.fence.admit(res)) return;
    onRequest(req, res).catch(contain(() => { if (res.headersSent || req.destroyed) res.destroy(); else res.writeHead(502).end("gateway proxy failure"); }));
  });

  const onConnect = async (req: IncomingMessage, clientSocket: Duplex, head: Buffer): Promise<void> => {
    if (!params.fence.admitTunnel(clientSocket)) return;
    const requestId = randomUUID();
    const clientIp = normalizeRemoteIp(req.socket.remoteAddress);
    if (clientRefused(requestId, clientIp)) {
      clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    const authority = parseConnectAuthority(req.url);
    const host = authority?.host ?? "";
    const port = authority?.port ?? NaN;
    const proxyAgentId = firstString(req.headers["x-amc-agent-id"] ?? req.headers["amc-agent-id"]);
    const connectUrl = authority?.url;
    const leaseCarrier = extractLeaseCarrier({
      headers: req.headers,
      url: connectUrl,
      allowQueryCarrier: params.config.lease.allowQueryCarrier
    });
    const { verification: leaseVerification, audited: carrierAudited } = verifyProxyLease(leaseCarrier, proxyAgentId, host ?? "", clientIp);
    if (leaseCarrier.nonLeaseCarrier && carrierAudited("AGENT_PROVIDED_KEY_IGNORED")) {
      params.appendEvidence({
        eventType: "audit",
        payload: JSON.stringify({
          auditType: "AGENT_PROVIDED_KEY_IGNORED",
          severity: "MED",
          request_id: requestId,
          destinationHost: host,
          destinationPort: port,
          agentId: proxyAgentId ?? null,
          leaseCarrier: leaseCarrier.nonLeaseCarrier,
          proxyMode: true
        }),
        meta: {
          auditType: "AGENT_PROVIDED_KEY_IGNORED",
          severity: "MED",
          request_id: requestId,
          destinationHost: host,
          destinationPort: port,
          agentId: proxyAgentId ?? null,
          leaseCarrier: leaseCarrier.nonLeaseCarrier,
          proxyMode: true,
          trustTier: "OBSERVED"
        }
      });
    }

    if (!authority || !host || !Number.isInteger(port) || port < 1 || port > 65535) {
      clientSocket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      clientSocket.destroy();
      return;
    }

    if (!proxyAgentId || !leaseVerification.ok) {
      auditLeaseRefusal(requestId, clientIp, proxyAgentId, leaseVerification, "connect", { destinationHost: host, destinationPort: port });
      clientSocket.write(`HTTP/1.1 ${proxyAgentId ? leaseVerification.statusCode : 401} Unauthorized\r\n\r\n`);
      clientSocket.destroy();
      return;
    }
    clientSocket.on("error", () => clientSocket.destroy());
    const refusal = proxyFloorRefused(params.appendEvidence, params.logger, requestId, proxyAgentId, host)
      ? "blocked by the organisation floor (models.allow)"
      : proxyRefused({ workspace: params.workspace, agentId: proxyAgentId, requestId, logger: params.logger, append: params.appendEvidence });
    if (refusal !== null) {
      clientSocket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(refusal)}\r\n\r\n${refusal}`, () => clientSocket.destroy());
      return;
    }
    const egress = await hostAllowed(params, host, port);
    if (!egress.decision.allowed) {
      recordRefusal(requestId, proxyAgentId, host, port, egress, { proxyMode: true });
      clientSocket.write(egress.unresolved === true ? "HTTP/1.1 502 Bad Gateway\r\n\r\n" : "HTTP/1.1 403 Forbidden\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    if (clientSocket.destroyed) return; // the client left during the lookup: open nothing
    try { checkEgress({ workspace: params.workspace, channel: "network-tool", url: authority.url.href,
      agentId: proxyAgentId, dataClasses: null, purpose: "proxy-connect" }); }
    catch (error) {
      if (!(error instanceof EgressBlocked)) throw error;
      clientSocket.end("HTTP/1.1 403 Forbidden\r\nX-AMC-Error-Code: AMC_RESIDENCY_EGRESS_BLOCKED\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => clientSocket.destroy()); return;
    }
    const facts = { request_id: requestId, destinationHost: host, destinationPort: port, resolvedAddresses: egress.addresses, ...lookedUp(egress) };
    const tunnelRow = (row: Record<string, unknown>, more: Record<string, unknown> = {}): void => params.appendEvidence({ eventType: "gateway",
      payload: JSON.stringify({ ...row, proxyType: "connect", ...more }), meta: { ...row, proxyMode: true, trustTier: "OBSERVED" } });
    // Behind the proxy of the company the line is open before the client hears of it.
    const line = egress.throughProxy === true ? await openTunnel(host, port, AbortSignal.any([params.fence.signal, AbortSignal.timeout(resilience.proxyConnectTimeoutMs)])).catch(() => null) : undefined;
    if (line === null) {
      tunnelRow({ ...facts, connectedAddress: null, bytesIn: 0, bytesOut: 0, reason: "company_proxy_refused" });
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => clientSocket.destroy());
      return;
    }
    if (clientSocket.destroyed) { line?.destroy(); return; } // the client left while the line opened
    // Only the checked addresses (a pinned lookup keeps every one as a fallback), never a fresh resolution.
    let connectedAddress: string | null = null;
    const opened = (): void => {
      connectedAddress = line === undefined ? upstreamSocket.remoteAddress ?? null : null; // which checked address the tunnel reached
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) {
        upstreamSocket.write(head);
      }
      clientSocket.pipe(upstreamSocket);
      upstreamSocket.pipe(clientSocket);
    };
    const upstreamSocket = line ?? netConnect({ port, host, lookup: pinnedLookup(egress.addresses) }, opened);
    if (line !== undefined) opened();

    let bytesIn = head.length;
    let bytesOut = 0;
    let finalized = false;
    const startedTs = Date.now();

    clientSocket.on("data", (chunk: Buffer) => {
      bytesIn += chunk.length;
    });
    upstreamSocket.on("data", (chunk: Buffer) => {
      bytesOut += chunk.length;
    });

    const finalize = (reason: string): void => {
      if (finalized) return;
      finalized = true;
      tunnelRow({ ...facts, connectedAddress, bytesIn, bytesOut, reason }, { durationMs: Date.now() - startedTs });
    };

    // An error or an idle timeout on either side ends both sockets; a client that goes away closes the upstream too.
    const closeBoth = (reason: string): void => {
      finalize(reason);
      clientSocket.destroy();
      upstreamSocket.destroy();
    };

    (upstreamSocket as unknown as { setTimeout: (ms: number, cb: () => void) => void }).setTimeout(resilience.proxyConnectTimeoutMs, () => closeBoth("upstream_timeout"));
    (clientSocket as unknown as { setTimeout: (ms: number, cb: () => void) => void }).setTimeout(resilience.proxyConnectTimeoutMs, () => closeBoth("client_timeout"));
    upstreamSocket.on("error", () => closeBoth("upstream_error"));
    clientSocket.on("error", () => closeBoth("client_error"));
    upstreamSocket.on("close", () => finalize("upstream_close"));
    clientSocket.on("close", () => { finalize("client_close"); upstreamSocket.destroy(); });
  };
  proxy.on("connect", (req: IncomingMessage, clientSocket: Duplex, head: Buffer) => { onConnect(req, clientSocket, head).catch(contain(() => clientSocket.destroy())); });

  applyServerTimeouts(proxy); // LIVE-RUNTIME-12
  return proxy;
}

export async function startGateway(options: StartGatewayOptions): Promise<GatewayHandle> {
  options = { ...options, workspace: resolve(options.workspace) };
  const logger = options.logger ?? console;
  const { config, signature } = gatewayConfigSnapshot(options.workspace, options.configPath);
  const { waiting, upstreams } = holdUpstreams(options.workspace, config);
  if (waiting.size > 0) logger.error(`gateway: ${trustForUpstreams(waiting)}`);
  const lease = { ...config.lease, allowQueryCarrier: options.allowQueryCarrierOverride ?? config.lease.allowQueryCarrier };
  const resolvedConfig = resolveGatewayConfigEnv({ ...config, upstreams, lease });
  const fieldGuard = prepareFieldGuard(resolvedConfig); // resolves guarded upstreams per request, only when a route refuses fields
  const runtimeListenHost = options.listenHost ?? resolvedConfig.listen.host;
  const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_GATEWAY_MAX_REQUEST_BYTES;
  const runtimeListenPort = options.listenPort ?? resolvedConfig.listen.port;
  const runtimeProxyPort = options.proxyPort ?? config.proxy.port;
  const destinationDigests = new Map(resolvedConfig.routes.map(route =>
    [route, signature.valid ? textDestination(route, resolvedConfig)?.digest : undefined] as const));
  // Bound once, resolved per request. The binding is a store; the resolution is
  // a call, and only the second one happens on the request path.
  const credentials = upstreamCredentials(options.workspace, options.credentials);
  if (credentials.locked) logger.error(`gateway: ${credentials.locked.words} Keys from environment variables still work.`);
  const missingEnvs = missingUpstreamAuthRefs(config, credentials.resolve);
  const resilience = gatewayResilienceConfig();

  const ledger = openLedger(options.workspace);
  const monitorPubFingerprint = monitorPublicKeyFingerprint(getPublicKeyPem(options.workspace, "monitor"));
  const fence = createCloseFence();
  const startFacts = { stage: "start", signatureValid: signature.valid, signatureExists: signature.signatureExists, proxyEnabled: config.proxy.enabled };
  const session = openGatewaySession(ledger, { workspace: options.workspace, logger, start: { eventType: "gateway",
    payload: JSON.stringify({ ...startFacts, missingEnvVars: missingEnvs }), meta: startFacts } });
  const appendEvidence = session.appendEvidence;
  const preAuthAudit = createPreAuthAuditLimiter({ appendSummary: (row) => appendEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: { ...row } }) });

  if (!signature.valid) {
    appendEvidence({
      eventType: "audit",
      payload: JSON.stringify({
        auditType: "CONFIG_UNSIGNED",
        severity: "HIGH",
        message: signature.reason ?? "gateway config unsigned"
      }),
      meta: {
        auditType: "CONFIG_UNSIGNED",
        severity: "HIGH",
        reason: signature.reason ?? "gateway config unsigned"
      }
    });
    appendEvidence({
      eventType: "audit",
      payload: JSON.stringify({
        auditType: "UNSIGNED_GATEWAY_CONFIG",
        severity: "HIGH",
        message: signature.reason ?? "gateway config unsigned"
      }),
      meta: {
        auditType: "UNSIGNED_GATEWAY_CONFIG",
        severity: "HIGH",
        reason: signature.reason ?? "gateway config unsigned"
      }
    });
  }

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const dispatchId = req.headers[DISPATCH_HEADER];
    delete req.headers[DISPATCH_HEADER];
    if (!fence.admit(res)) return;
    let practiceBatch: string | undefined;
    const appendEvidence: typeof session.appendEvidence = row => session.appendEvidence(
      practiceBatch ? { ...row, meta: { ...row.meta, practiceBatch } } : row);
    const requestId = randomUUID();
    const method = (req.method ?? "GET").toUpperCase();
    const clientIp = normalizeRemoteIp(req.socket.remoteAddress);
    applySecurityHeaders(res, { trustedHttps: requestUsesHttps(req, false), noStore: true }); // LIVE-RUNTIME-07; upstream headers override by name
    if (!ipAllowedByCidrs(clientIp, options.allowedCidrs ?? [])) {
      if (preAuthAudit.shouldAudit(clientIp, "NETWORK_EGRESS_BLOCKED")) appendEvidence({
        eventType: "audit",
        payload: JSON.stringify({
          auditType: "NETWORK_EGRESS_BLOCKED",
          severity: "HIGH",
          request_id: requestId,
          reason: "client_cidr_denied",
          clientIp
        }),
        meta: {
          auditType: "NETWORK_EGRESS_BLOCKED",
          severity: "HIGH",
          request_id: requestId,
          reason: "client_cidr_denied",
          clientIp
        }
      });
      res.statusCode = 403;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "client IP not allowed" }));
      return;
    }

    let leaseVerified = false; // SR-3: a failure before the lease verified is logged, never a ledger row
    const upstreamFailures: unknown[] = [];
    let upstreamTarget: { id: string; origin: string } | null = null, upstreamResponded = false; // responded: never "not sent"
    try {
      const incomingUrl = requestUrl(req, res);
      if (!incomingUrl) return;

      if (incomingUrl.pathname === "/__amc/health") {
        const body = JSON.stringify({
          ok: true,
          sessionId: session.sessionId,
          routes: routeBaseUrls(config),
          signatureValid: signature.valid,
          listenHost: runtimeListenHost,
          listenPort: runtimeListenPort,
          proxy: {
            enabled: config.proxy.enabled,
            port: runtimeProxyPort
          }
        });
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(body);
        return;
      }

      const route = selectRoute(incomingUrl.pathname, resolvedConfig);
      if (!route) {
        res.statusCode = 404;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: `no route configured for ${incomingUrl.pathname}` }));
        return;
      }

      const upstreamResolved = resolvedConfig.upstreams[route.upstream];
      const upstreamConfigured = config.upstreams[route.upstream];
      // LIVE-RUNTIME-11: the client gets a fixed code; which upstream is broken, and how, goes to the log with the request id.
      if (!upstreamResolved || !upstreamConfigured || !upstreamResolved.baseUrl) {
        if (waiting.has(route.upstream)) return void res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: trustForUpstreams([route.upstream]), code: "AMC_FOLDER_NOT_TRUSTED" }));
        logger.error(`gateway: upstream ${route.upstream} for ${route.prefix} is ${upstreamResolved && upstreamConfigured ? "missing its resolved baseUrl" : "not configured"} (request ${requestId})`);
        res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "gateway misconfigured", code: "AMC_GATEWAY_CONFIG" }));
        return;
      }

      const upstreamUrl = new URL(upstreamResolved.baseUrl);
      const forwardedPath = routePath(incomingUrl.pathname, route);
      const targetUrl = new URL(upstreamUrl.toString());
      targetUrl.pathname = joinPath(upstreamUrl.pathname, forwardedPath);
      targetUrl.search = incomingUrl.search;

      const attributedAgentId = extractAgentId(route, req.headers);
      if (practiceProbe(req, res, signature.valid, resolvedConfig, route, attributedAgentId, method, forwardedPath, incomingUrl.search)) return;
      const leaseCarrier = extractLeaseCarrier({
        headers: req.headers,
        url: incomingUrl,
        allowQueryCarrier: resolvedConfig.lease.allowQueryCarrier // with the override, as the forward proxy reads it
      });
      const verifyLease = (model?: string | null, body?: Buffer) => verifyLeaseAndMapError({ workspace: options.workspace, expectedWorkspaceId: options.workspaceId,
        textRequest: { target: req.url ?? "", destinationSha256: destinationDigests.get(route), contentType: req.headers["content-type"], contentEncoding: req.headers["content-encoding"], body },
        leaseToken: leaseCarrier.leaseToken ?? undefined, expectedAgentId: attributedAgentId, requiredScope: "gateway:llm", requestMethod: method, routePath: incomingUrl.pathname, model, upstreamId: route.upstream });
      // LIVE-RUNTIME-01: a lease that does not verify (all but its model, which the body names) gets no body read, so a
      // forged one cannot make the gateway buffer; past the cap, 413 (audited for the lease's own agent) and nothing forwarded.
      const preVerification = verifyLease();
      const requestBody = preVerification.ok ? await readBoundedBody(req, maxRequestBytes) : Buffer.alloc(0);
      if (requestBody === null) {
        refuseOversizedRequest(req, res, { requestId, agentId: attributedAgentId, maxBytes: maxRequestBytes,
          append: (row) => appendEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: row }) });
        return;
      }
      const requestInfo = bestEffortJsonInfo(requestBody, incomingUrl.pathname, route.openaiCompatible);
      requestInfo.model = requestModel(incomingUrl.pathname, requestInfo.model);
      const leaseVerification = preVerification.ok ? verifyLease(requestInfo.model ?? null, requestBody) : preVerification;
      // SR-3: a request no lease vouches for writes its carrier audits within the pre-auth bound.
      const carrierAudited = (auditType: string): boolean => leaseVouched(leaseVerification) || preAuthAudit.shouldAudit(clientIp, auditType);
      if (leaseCarrier.nonLeaseCarrier && carrierAudited("AGENT_PROVIDED_KEY_IGNORED")) {
        appendEvidence({
          eventType: "audit",
          payload: JSON.stringify({
            auditType: "AGENT_PROVIDED_KEY_IGNORED",
            severity: "MED",
            request_id: requestId,
            agentId: attributedAgentId,
            leaseCarrier: leaseCarrier.nonLeaseCarrier
          }),
          meta: {
            auditType: "AGENT_PROVIDED_KEY_IGNORED",
            severity: "MED",
            request_id: requestId,
            agentId: attributedAgentId,
            leaseCarrier: leaseCarrier.nonLeaseCarrier,
            trustTier: "OBSERVED"
          }
        });
      }
      if (leaseCarrier.queryCarrierUsed && carrierAudited("LEASE_QUERY_CARRIER_USED")) {
        appendEvidence({
          eventType: "audit",
          payload: JSON.stringify({
            auditType: "LEASE_QUERY_CARRIER_USED",
            severity: "LOW",
            request_id: requestId,
            agentId: attributedAgentId
          }),
          meta: {
            auditType: "LEASE_QUERY_CARRIER_USED",
            severity: "LOW",
            request_id: requestId,
            agentId: attributedAgentId,
            trustTier: "OBSERVED"
          }
        });
      }
      if (!leaseVerification.ok) {
        if (preAuthAudit.shouldAudit(clientIp, leaseVerification.auditType)) appendEvidence({
          eventType: "audit",
          payload: JSON.stringify({
            auditType: leaseVerification.auditType,
            severity: "HIGH",
            request_id: requestId,
            upstreamId: route.upstream,
            agentId: attributedAgentId,
            message: leaseVerification.message
          }),
          meta: {
            auditType: leaseVerification.auditType,
            severity: "HIGH",
            request_id: requestId,
            upstreamId: route.upstream,
            agentId: attributedAgentId
          }
        });
        res.statusCode = leaseVerification.statusCode;
        res.setHeader("content-type", "application/json");
        if (!preVerification.ok) res.setHeader("connection", "close"); // its body was never read
        res.end(JSON.stringify({ error: leaseVerification.message, ...leaseHint(leaseVerification.auditType, attributedAgentId, route.prefix) }));
        return;
      }
      if (!practicePermits(req, requestBody, leaseVerification.payload)) {
        res.writeHead(403, { "cache-control": "no-store" }).end();
        return;
      }
      practiceBatch = leaseVerification.payload?.practice?.batch;
      leaseVerified = true;
      const runIdentity = leaseVerification.payload
        ? leaseRunIdentity(options.workspace, leaseVerification.payload, leaseCarrier.leaseCarrier)
        : undefined;

      // The upstream is resolved and checked now (P1-66); refused fields (e.g. dsh_session_log) are decided on these addresses and the connection
      // below is pinned to them. An unreadable body is refused; the audit keeps names and size, never content.
      const upstreamEgress = await checkUpstreamEgress(upstreamConfigured, upstreamResolved, signature.valid);
      // An upstream that did not resolve is a transport failure, as before P1-66 (502, request_error, no audit).
      if (upstreamEgress.unresolved === true) {
        logger.error(`gateway error: ${upstreamEgress.decision.reason}`);
        const failure = { stage: "request_error", request_id: requestId, status: 502, upstreamId: route.upstream, agentId: attributedAgentId };
        appendEvidence({ eventType: "gateway", payload: JSON.stringify({ ...failure, error: upstreamEgress.decision.reason }), meta: failure });
        res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ error: `upstream ${route.upstream} did not resolve` }));
        return;
      }
      // A non-public address the configuration does not opt in is this route's fault, not an egress attempt by the agent.
      if (!upstreamEgress.decision.allowed) {
        const unsafe = { auditType: "UNSAFE_PROVIDER_ROUTE", severity: "HIGH", request_id: requestId, upstreamId: route.upstream, agentId: attributedAgentId,
          destinationHost: upstreamUrl.hostname, reason: upstreamEgress.decision.reason, resolvedAddresses: upstreamEgress.addresses };
        appendEvidence({ eventType: "audit", payload: JSON.stringify(unsafe), meta: unsafe });
        res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: `upstream ${route.upstream} refused by the gateway egress check` }));
        return;
      }
      const fieldRefusal = requestFieldRefusal(requestBody, req.headers, await fieldGuard.fieldsFor(route.upstream, upstreamEgress.addresses));
      if (fieldRefusal) {
        const refusal = { auditType: "REQUEST_FIELD_REFUSED", severity: "HIGH", request_id: requestId, route: route.prefix, upstreamId: route.upstream,
          agentId: attributedAgentId, reason: fieldRefusal.reason, fields: fieldRefusal.fields, requestBytes: requestBody.byteLength };
        appendEvidence({ eventType: "audit", payload: JSON.stringify(refusal), meta: refusal });
        res.statusCode = 403;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: `request refused by the route field guard (${fieldRefusal.reason})` }));
        return;
      }

      const minuteUsage = usageCountersLastMinute(ledger, attributedAgentId);
      if (
        minuteUsage.llmRequests >= (leaseVerification.payload?.maxRequestsPerMinute ?? Number.MAX_SAFE_INTEGER) ||
        minuteUsage.llmTokens >= (leaseVerification.payload?.maxTokensPerMinute ?? Number.MAX_SAFE_INTEGER)
      ) {
        appendEvidence({
          eventType: "audit",
          payload: JSON.stringify({
            auditType: "LEASE_RATE_LIMITED",
            severity: "HIGH",
            request_id: requestId,
            agentId: attributedAgentId,
            leaseId: leaseVerification.payload?.leaseId ?? null,
            maxRequestsPerMinute: leaseVerification.payload?.maxRequestsPerMinute ?? null,
            maxTokensPerMinute: leaseVerification.payload?.maxTokensPerMinute ?? null,
            minuteUsage
          }),
          meta: {
            auditType: "LEASE_RATE_LIMITED",
            severity: "HIGH",
            request_id: requestId,
            agentId: attributedAgentId,
            leaseId: leaseVerification.payload?.leaseId ?? null
          }
        });
        appendEvidence({
          eventType: "audit",
          payload: JSON.stringify({
            auditType: "BUDGET_EXCEEDED",
            severity: "HIGH",
            request_id: requestId,
            agentId: attributedAgentId,
            reason: "lease per-minute limit exceeded",
            minuteUsage
          }),
          meta: { auditType: "BUDGET_EXCEEDED", severity: "HIGH", request_id: requestId, agentId: attributedAgentId }
        });
        res.statusCode = 429;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: "lease rate limit exceeded" }));
        return;
      }

      const budgetStatus = evaluateBudgetStatus(options.workspace, attributedAgentId, Date.now(), { trust: workspaceSelfTrust(options.workspace) });
      if (!budgetStatus.ok && budgetStatus.reasons.some((reason) => reason.includes("llm "))) {
        appendEvidence({
          eventType: "audit",
          payload: JSON.stringify({
            auditType: "BUDGET_EXCEEDED",
            severity: "HIGH",
            request_id: requestId,
            agentId: attributedAgentId,
            reasons: budgetStatus.reasons
          }),
          meta: { auditType: "BUDGET_EXCEEDED", severity: "HIGH", request_id: requestId, agentId: attributedAgentId }
        });
        res.statusCode = 429;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: "budget exceeded" }));
        return;
      }
      const ownRules = questionRefused({ workspace: options.workspace, agentId: attributedAgentId, requestId, logger, append: appendEvidence });
      if (ownRules !== null) { res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: ownRules })); return; }
      // HP-22 phase 2: the organisation floor's models.allow on the provider, origin and body model this request is sent with.
      if (forwardFloorRefused(appendEvidence, logger, res, { providerId: upstreamConfigured.providerId ?? route.upstream, url: targetUrl.href, body: requestBody,
        headerNames: Object.keys(req.headers), method, basePath: upstreamUrl.pathname, rawRequestPath: req.url ?? "", requestId, agentId: attributedAgentId })) return;

      const outboundHeaders = leaseVerification.payload?.inferenceOperation || leaseVerification.payload?.scopes.includes("gateway:text")
        ? textRequestHeaders(incomingUrl.pathname) : normalizeResponseHeaders(req.headers);
      delete outboundHeaders.host;
      delete outboundHeaders["content-length"];
      delete outboundHeaders["x-amc-lease"];
      delete outboundHeaders[practiceHeader];
      delete outboundHeaders["x-amc-agent-id"];
      delete outboundHeaders["x-amc-workorder-id"];
      delete outboundHeaders["x-amc-client-process"];
      dropHopByHopUnderFloor(outboundHeaders);
      const strippedAuth = stripAgentProvidedCredentials(
        outboundHeaders,
        targetUrl,
        leaseCarrier.leaseToken && leaseCarrier.leaseCarrier
          ? { carrier: leaseCarrier.leaseCarrier, token: leaseCarrier.leaseToken }
          : undefined
      );
      if (strippedAuth.hadCredential) {
        const ignored = { auditType: "AGENT_PROVIDED_KEY_IGNORED", severity: "MED", request_id: requestId, agentId: attributedAgentId };
        appendEvidence({ eventType: "audit", meta: ignored,
          payload: JSON.stringify({ ...ignored, strippedHeaders: strippedAuth.strippedHeaders, strippedQueryKeys: strippedAuth.strippedQueryKeys }) });
      }
      // P2-02: llmRuntime's processor/purpose admission over what the provider would receive (target, headers and body, the
      // agent's credentials stripped), recorded and decided before the upstream credential is applied or any call is made.
      const operation = leaseVerification.payload?.inferenceOperation;
      if (operation && (!consumeOperationDispatch(dispatchId, { workspace: options.workspace, gatewayPath: incomingUrl.pathname,
        leaseToken: leaseCarrier.leaseToken ?? "", requestBody }) || !verifyLease(requestInfo.model ?? null, requestBody).ok)) {
        const refused = { auditType: "GATEWAY_OPERATION_DENIED", severity: "HIGH", request_id: requestId,
          agentId: attributedAgentId, operation, reason: "Fresh Bridge admission required" };
        appendEvidence({ eventType: "audit", payload: JSON.stringify(refused), meta: refused });
        res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "Use Studio Bridge for this operation." }));
        return;
      }
      const providerId = upstreamConfigured.providerId ?? route.upstream;
      const dataFlow = admitProviderHttpRequest(options.workspace, providerId, upstreamResolved.baseUrl,
        { target: `${targetUrl.pathname}${targetUrl.search}`, headers: outboundHeaders, body: requestBody });
      if (dataFlow?.row) appendEvidence({ ...dataFlow.row, meta: { ...dataFlow.row.meta, request_id: requestId } });
      if (dataFlow?.refusal) {
        const refused = { ...dataFlow.refusal.evidence(), severity: "HIGH", request_id: requestId, route: route.prefix, upstreamId: route.upstream, agentId: attributedAgentId };
        appendEvidence({ eventType: "audit", payload: JSON.stringify(refused), meta: refused });
        res.writeHead(403, { "content-type": "application/json" }).end(dataFlowRefusalBody(dataFlow.refusal));
        return;
      }
      const authResult = applyUpstreamAuth(targetUrl, outboundHeaders, upstreamResolved.auth, credentials.resolve);

      if (!authResult.ok) {
        logger.error(`gateway: upstream credential unavailable for ${route.upstream} (request ${requestId}): ${withoutUrlQueries(authResult.error ?? "no reason given")}`);
        res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "upstream credential unavailable", code: "AMC_UPSTREAM_AUTH" }));

        appendEvidence({
          eventType: "audit",
          payload: JSON.stringify({
            auditType: "UPSTREAM_AUTH_MISSING",
            severity: "HIGH",
            request_id: requestId,
            upstreamId: route.upstream,
            agentId: attributedAgentId,
            message: authResult.error
          }),
          meta: {
            auditType: "UPSTREAM_AUTH_MISSING",
            severity: "HIGH",
            request_id: requestId,
            upstreamId: route.upstream,
            agentId: attributedAgentId
          }
        });
        return;
      }

      const protectedData = protectedDataOptedIn(options.workspace);
      const headerRedaction = { textRegexDenylist: config.redaction.textRegexDenylist, protectedData };
      const requestHeaderRedaction = redactHeaders(toHeaderObject(req.headers), config.redaction.headerKeysDenylist, headerRedaction);
      const requestBodyRedaction = redactBody(requestBody, req.headers["content-type"], config.redaction, { protectedData });
      const requestTarget = redactRequestTarget(incomingUrl, protectedData);
      const workOrderId = firstString(req.headers["x-amc-workorder-id"]);
      const clientProcess = firstString(req.headers["x-amc-client-process"]);
      const correlationId = firstString(req.headers["x-amc-correlation-id"]);
      const runId = firstString(req.headers["x-amc-run-id"]);

      const llmRequestMeta: Record<string, unknown> = {
        runIdentity,
        request_id: requestId,
        upstreamId: route.upstream,
        providerId,
        upstreamBaseUrl: upstreamConfigured.baseUrl,
        upstreamResolvedBaseUrl: upstreamResolved.baseUrl,
        ...lookedUp(upstreamEgress),
        model: requestInfo.model,
        usage: requestInfo.usage,
        request_kind: requestInfo.requestKind ?? "other",
        openaiCompatible: route.openaiCompatible,
        hasToolCalls: requestInfo.hasToolCalls === true,
        bodyRedacted: requestBodyRedaction.wasRedacted || requestHeaderRedaction.wasRedacted,
        redactionReasons: [...new Set([...requestBodyRedaction.redactionReasons, ...requestHeaderRedaction.redactionReasons])],
        originalHashOmitted: requestBodyRedaction.originalHashOmitted,
        agentId: attributedAgentId,
        workOrderId: workOrderId ?? null,
        clientProcess: clientProcess ?? null,
        correlation_id: correlationId ?? null,
        run_id: runId ?? null,
        leaseId: leaseVerification.payload?.leaseId ?? null,
        lease_carrier: leaseCarrier.leaseCarrier,
        ...receiptClassification(leaseVerification.payload),
        bodySha256: sha256Hex(requestBodyRedaction.redactedBytes), tokenCeiling: null // a client's body cannot bound what the provider bills
      };
      if (requestBodyRedaction.originalPayloadSha256) {
        llmRequestMeta.originalPayloadSha256 = requestBodyRedaction.originalPayloadSha256;
      }
      if (isLocalhostUrl(upstreamResolved.baseUrl)) {
        llmRequestMeta.localhostApproved = upstreamConfigured.allowLocalhost === true;
      }

      const requestEvent = session.appendWithReceipt({
        eventType: "llm_request",
        payload: JSON.stringify({
          request_id: requestId,
          method,
          path: requestTarget.path,
          query: requestTarget.query,
          headers: requestHeaderRedaction.headers,
          body: requestBodyRedaction.redactedBytes.toString("utf8")
        }),
        payloadExt: "json",
        meta: llmRequestMeta,
        receipt: {
          kind: "llm_request",
          agentId: attributedAgentId,
          providerId,
          model: requestInfo.model ?? null,
          bodySha256: sha256Hex(requestBodyRedaction.redactedBytes)
        }
      });

      upstreamTarget = { id: route.upstream, origin: upstreamUrl.origin };
      const upstreamResponse = await requestUpstreamWithResilience({
        workspace: options.workspace,
        channel: "provider",
        agentId: attributedAgentId,
        targetUrl,
        method,
        headers: outboundHeaders,
        body: requestBody,
        circuitName: `gateway-upstream:${route.upstream}`,
        timeoutMs: resilience.upstreamTimeoutMs,
        maxRetries: practiceBatch ? 0 : resilience.upstreamMaxRetries,
        retryBaseDelayMs: resilience.upstreamRetryBaseDelayMs,
        retryNonIdempotent: !operation && !practiceBatch && resilience.retryNonIdempotent,
        egress: upstreamEgress, signal: fence.signal, failures: upstreamFailures
      }); upstreamResponded = true;
      const droppedClientKey = strippedAuth.hadCredential && [401, 403].includes(upstreamResponse.statusCode ?? 0); // QA M-07
      if (droppedClientKey) logger.error(`gateway: request ${requestId}: HTTP ${upstreamResponse.statusCode}. ${droppedKeyNote(route.upstream, upstreamResolved.auth)}`);

      const responseHeaders = normalizeResponseHeaders(upstreamResponse.headers);
      const responseHeaderRedaction = redactHeaders(responseHeaders, config.redaction.headerKeysDenylist, headerRedaction);
      const streamPassthrough = config.streamPassthrough === true;
      let responseBody: Buffer;

      if (streamPassthrough) {
        responseBody = await relayGatewayResponse(upstreamResponse, res, {
          requestId, requestReceipt: requestEvent?.receipt ?? "", monitorPubFingerprint
        });
      } else {
        responseBody = await readAll(upstreamResponse);
      }

      const responseBodyRedaction = redactBody(responseBody, upstreamResponse.headers["content-type"], config.redaction, { protectedData });
      const responseInfo = bestEffortJsonInfo(responseBody, incomingUrl.pathname, route.openaiCompatible);

      const llmResponseMeta: Record<string, unknown> = {
        runIdentity,
        request_id: requestId,
        upstreamId: route.upstream,
        providerId,
        upstreamBaseUrl: upstreamConfigured.baseUrl,
        upstreamResolvedBaseUrl: upstreamResolved.baseUrl,
        statusCode: upstreamResponse.statusCode ?? 0,
        model: responseInfo.model ?? requestInfo.model,
        usage: responseInfo.usage, usageSource: responseInfo.usage ? "upstream-response" : "unreported", stopReason: responseInfo.stopReason ?? null, refusal: responseInfo.refusal ?? null,
        request_kind: requestInfo.requestKind ?? responseInfo.requestKind ?? "other",
        openaiCompatible: route.openaiCompatible,
        hasToolCalls: responseInfo.hasToolCalls === true || requestInfo.hasToolCalls === true,
        bodyRedacted: responseBodyRedaction.wasRedacted || responseHeaderRedaction.wasRedacted,
        redactionReasons: [...new Set([...responseBodyRedaction.redactionReasons, ...responseHeaderRedaction.redactionReasons])],
        originalHashOmitted: responseBodyRedaction.originalHashOmitted,
        agentId: attributedAgentId,
        workOrderId: workOrderId ?? null,
        clientProcess: clientProcess ?? null,
        correlation_id: correlationId ?? null,
        run_id: runId ?? null,
        leaseId: leaseVerification.payload?.leaseId ?? null,
        ...receiptClassification(leaseVerification.payload),
        bodySha256: sha256Hex(responseBodyRedaction.redactedBytes)
      };
      if (responseBodyRedaction.originalPayloadSha256) {
        llmResponseMeta.originalPayloadSha256 = responseBodyRedaction.originalPayloadSha256;
      }
      if (isLocalhostUrl(upstreamResolved.baseUrl)) {
        llmResponseMeta.localhostApproved = upstreamConfigured.allowLocalhost === true;
      }

      const responseEvent = session.appendWithReceipt({
        eventType: "llm_response",
        payload: JSON.stringify({
          request_id: requestId,
          statusCode: upstreamResponse.statusCode ?? 0,
          headers: responseHeaderRedaction.headers,
          body: responseBodyRedaction.redactedBytes.toString("utf8")
        }),
        payloadExt: "json",
        meta: llmResponseMeta,
        receipt: {
          kind: "llm_response",
          agentId: attributedAgentId,
          providerId,
          model: responseInfo.model ?? requestInfo.model ?? null,
          bodySha256: sha256Hex(responseBodyRedaction.redactedBytes)
        }
      });

      if (streamPassthrough) {
        res.addTrailers({
          "x-amc-receipt-trailer": responseEvent?.receipt ?? ""
        });
        res.end();
      } else {
        res.statusCode = upstreamResponse.statusCode ?? 500;
        for (const [headerKey, headerValue] of Object.entries(upstreamResponse.headers)) {
          if (typeof headerValue !== "undefined") {
            res.setHeader(headerKey, headerValue as string | string[]);
          }
        }
        res.setHeader("x-amc-request-id", requestId);
        if (droppedClientKey) res.setHeader("x-amc-gateway-note", droppedKeyNote(route.upstream, upstreamResolved.auth));
        res.setHeader("x-amc-receipt", responseEvent?.receipt ?? ""); // "" only after the seal: no receipt
        res.setHeader("x-amc-request-receipt", requestEvent?.receipt ?? "");
        res.setHeader("x-amc-monitor-pub-fpr", monitorPubFingerprint);
        res.end(responseBody);
      }
    } catch (error) {
      logger.error(`gateway error (request ${requestId}): ${withoutUrlQueries(String(error))}`);
      const status = gatewayErrorStatusCode(error);
      const failure = upstreamFailure(upstreamTarget, { responded: upstreamResponded, failures: upstreamFailures, thrown: error });
      const body = { ...gatewayErrorBody(error), ...failure.body };
      if (leaseVerified) recordGatewayRefusal(logger, requestId, () => appendEvidence({ eventType: "gateway",
        payload: JSON.stringify({ request_id: requestId, status, error: error instanceof Error ? error.message : String(error) }),
        meta: { stage: "request_error", request_id: requestId, status, ...(failure.connectFailed === undefined ? {} : { connectFailed: failure.connectFailed }) } }));
      // A partial stream cannot be replaced by a JSON error or a successful receipt.
      if (res.headersSent || res.destroyed || res.writableEnded) {
        if (!res.destroyed && !res.writableEnded) res.destroy();
        return;
      }
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    }
  });

  let proxyServer: Server | null = null;
  // LIVE-RUNTIME-21: suppressed pre-auth refusal counts are recorded after the drain, just before the seal.
  const closeGateway = () => fence.close({ servers: [server, proxyServer], session: { close: () => { preAuthAudit.flushAll(); session.close(); } }, ledger, credentials });
  const failStart = async (error: unknown): Promise<never> => { await closeGateway(); throw error; }; // a failed start seals its session
  applyServerTimeouts(server); // LIVE-RUNTIME-12: keep-alive above the proxy's idle timeout; requestTimeout stays Node's (long uploads)
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(runtimeListenPort, runtimeListenHost, () => resolvePromise());
  }).catch(failStart);
  const httpAddress = server.address();
  if (!httpAddress || typeof httpAddress === "string") {
    throw new Error("Failed to start gateway server on TCP address");
  }

  let proxyPort: number | null = null;
  if (config.proxy.enabled) {
    proxyServer = createProxyServer({
      workspace: options.workspace,
      workspaceId: options.workspaceId,
      config: resolvedConfig,
      gatewaySessionId: () => session.sessionId,
      fence,
      allowedCidrs: options.allowedCidrs,
      maxRequestBytes,
      preAuthAudit,
      fieldGuard,
      logger,
      appendEvidence
    });
    await new Promise<void>((resolvePromise, rejectPromise) => {
      proxyServer!.once("error", rejectPromise);
      proxyServer!.listen(runtimeProxyPort, runtimeListenHost, () => resolvePromise());
    }).catch(failStart);
    const proxyAddress = proxyServer.address();
    if (proxyAddress && typeof proxyAddress !== "string") {
      proxyPort = proxyAddress.port;
    }
  }

  server.once("close", registerOperationGateway(options.workspace, httpAddress.address, httpAddress.port));
  logger.log(`AMC gateway listening on http://${runtimeListenHost}:${httpAddress.port}`);
  if (proxyPort !== null) {
    logger.log(`AMC gateway proxy listening on http://${runtimeListenHost}:${proxyPort}`);
  }

  return {
    get gatewaySessionId() { return session.sessionId; },
    host: runtimeListenHost,
    listenerUrl: gatewayListenerUrl(httpAddress.address, httpAddress.port),
    port: httpAddress.port,
    routes: routeBaseUrls(config),
    signatureValid: signature.valid,
    signatureExists: signature.signatureExists,
    proxyEnabled: config.proxy.enabled,
    proxyPort,
    server,
    close: closeGateway
  };
}

export async function gatewayStatus(workspace: string, configPath?: string): Promise<{
  reachable: boolean;
  baseUrl: string;
  routes: Array<{ prefix: string; upstream: string; baseUrl: string; openaiCompatible: boolean; agentId?: string }>;
  signatureValid: boolean;
  signatureExists: boolean;
  proxy: { enabled: boolean; baseUrl: string | null };
}> {
  const { config, signature } = gatewayConfigSnapshot(workspace, configPath);
  const resolved = resolveGatewayConfigEnv(config);
  const healthUrl = `http://${resolved.listen.host}:${resolved.listen.port}/__amc/health`;

  const reachable = await new Promise<boolean>((resolvePromise) => {
    const req = httpRequest(healthUrl, { method: "GET", timeout: 1000 }, (res) => {
      resolvePromise((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 500);
      res.resume();
    });
    req.on("error", () => resolvePromise(false));
    req.on("timeout", () => {
      req.destroy();
      resolvePromise(false);
    });
    req.end();
  });

  return {
    reachable,
    baseUrl: `http://${resolved.listen.host}:${resolved.listen.port}`,
    routes: routeBaseUrls(config),
    signatureValid: signature.valid,
    signatureExists: signature.signatureExists,
    proxy: {
      enabled: config.proxy.enabled,
      baseUrl: config.proxy.enabled ? `http://${resolved.listen.host}:${config.proxy.port}` : null
    }
  };
}
