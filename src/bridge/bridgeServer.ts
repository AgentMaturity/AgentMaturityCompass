import { beginOperationDispatch, DISPATCH_HEADER } from "../gateway/bridgeOperationDispatch.js";
import { canonicalize, parseProviderFrame } from "../utils/json.js";
import { writeControlJson, writeControlError } from "../utils/controlHttpResponses.js";
import { residencyFetch } from "../residency/checkEgress.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { openLedger, hashBinaryOrPath } from "../ledger/ledger.js";
import { appendTransparencyEntry } from "../transparency/logChain.js";
import { readSignedBridgeConfig } from "./bridgeConfigStore.js";
import { verifyBridgeLease } from "./bridgeAuth.js";
import { inferenceOperation } from "../gateway/inferenceEndpoint.js";
import { resolveBridgeRoute, buildModelIntent } from "./bridgeRoutes.js";
import { summarizeBridgeBody, bridgeSha256 } from "./bridgeRedaction.js";
import { appendBridgeAudit, appendBridgeOutputValidated, appendBridgeRequestReceipt, appendBridgeResponseReceipt } from "./bridgeReceipts.js";
import { appendBridgeEvidence, appendBridgeTelemetryEvent, bridgeTelemetryEventSchema } from "./bridgeTelemetry.js";
import { enforceBridgePolicy } from "./bridgePolicyEnforcer.js";
import { preparePromptForBridgeRequest, validateBridgeResponseWithPromptPolicy } from "../prompt/promptPackApi.js";
import type { PromptPackProvider } from "../prompt/promptPackSchema.js";
import type { PromptPolicy } from "../prompt/promptPolicySchema.js";
import { evaluateRuntimeFirewall, loadRuntimeFirewallPolicy, runtimeFirewallEnabled, type RuntimeFirewallDecision } from "../runtime/firewall.js";
import {
  HookIngressError,
  MAX_HOOK_CORRELATION_BODY_BYTES,
  MAX_OBSERVED_HOOK_BODY_BYTES,
  OBSERVED_AEP_HOOK_PATH,
  OBSERVED_AEP_HOOK_ROUTE,
  OBSERVED_HOOK_CORRELATION_PATH,
  OBSERVED_HOOK_CORRELATION_ROUTE,
  consumeObservedHookRateLimit,
  ingestObservedAepHookEvent,
  parseHookCorrelationLookup,
  resolveUnmatchedObservedHookAction,
} from "./hookIngress.js";
import {
  CONTROL_HOOK_PATH,
  CONTROL_HOOK_ROUTE,
  MAX_CONTROL_HOOK_BODY_BYTES,
} from "./hookControl.js";
import { handleHookControlRequestAsync } from "./hookControlRoute.js";
import { guardHookAudit, hookAuditLatchState, latchedMessage } from "./hookAuditLatch.js";
import { HookControlError, isHookProvider } from "./hookProviders.js";
import { handleLeasedHookRoute, isLeasedHookPath } from "./leasedHookRoutes.js";
interface HandleBridgeRequestOptions {
  workspace: string;
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  pathname: string;
  maxRequestBytes: number;
  gatewayBaseUrl: string | null;
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readUpstreamBody(
  body: ReadableStream<Uint8Array> | null,
  onChunk?: (chunk: Buffer) => void | Promise<void>
): Promise<Buffer> {
  if (!body) {
    return Buffer.alloc(0);
  }
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value || value.byteLength === 0) {
      continue;
    }
    const chunk = Buffer.from(value);
    chunks.push(chunk);
    if (onChunk) {
      await onChunk(chunk);
    }
  }
  return Buffer.concat(chunks);
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  writeControlJson(res, status, payload);
}

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127.");
}

function parseJsonBody(body: Buffer): unknown {
  if (body.byteLength === 0) {
    return {};
  }
  return JSON.parse(body.toString("utf8")) as unknown;
}

function extractUsage(payload: unknown): Record<string, unknown> | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const row = payload as Record<string, unknown>;
  if (row.usage && typeof row.usage === "object") {
    return row.usage as Record<string, unknown>;
  }
  if (row.usageMetadata && typeof row.usageMetadata === "object") {
    return row.usageMetadata as Record<string, unknown>;
  }
  return null;
}

function extractModel(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const row = payload as Record<string, unknown>;
  if (typeof row.model === "string") {
    return row.model;
  }
  if (typeof row.modelId === "string") {
    return row.modelId;
  }
  return null;
}

function promptProviderForBridge(provider: string): PromptPackProvider {
  if (provider === "openai" || provider === "anthropic" || provider === "gemini" || provider === "xai" || provider === "openrouter") {
    return provider;
  }
  return "generic";
}

function isStreamingBridgeRequest(req: IncomingMessage, body: unknown): boolean {
  const row = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  if (row?.stream === true) {
    return true;
  }
  const accept = req.headers.accept;
  const acceptValue = typeof accept === "string" ? accept : "";
  return acceptValue.toLowerCase().includes("text/event-stream");
}

export function shouldBlockStreamingForTruthguard(params: {
  streamPassthrough: boolean;
  promptPolicy: PromptPolicy | null;
}): boolean {
  if (!params.streamPassthrough || !params.promptPolicy) {
    return false;
  }
  return (
    params.promptPolicy.promptPolicy.truth.requireTruthguardForBridgeResponses === true &&
    params.promptPolicy.promptPolicy.truth.enforcementMode === "ENFORCE"
  );
}

function auditDeniedBridgeCall(params: {
  workspace: string;
  agentId: string;
  requestId: string;
  auditType: string;
  status: number;
  reason: string;
  provider: string | null;
}): void {
  const ledger = openLedger(params.workspace);
  const sessionId = `bridge-deny-${params.requestId}`;
  try {
    ledger.startSession({
      sessionId,
      runtime: "gateway",
      binaryPath: "amc-bridge",
      binarySha256: hashBinaryOrPath("amc-bridge", "1")
    });
    appendBridgeAudit({
      ledger,
      sessionId,
      auditType: params.auditType,
      severity: params.status >= 500 ? "HIGH" : params.status >= 400 ? "MEDIUM" : "LOW",
      details: {
        requestId: params.requestId,
        agentId: params.agentId,
        status: params.status,
        reason: params.reason,
        provider: params.provider
      }
    });
    ledger.sealSession(sessionId);
  } finally {
    ledger.close();
  }
}

function bridgeFirewallAuditSeverity(decision: RuntimeFirewallDecision): "LOW" | "MEDIUM" | "HIGH" {
  if (decision.severity === "critical" || decision.severity === "high") return "HIGH";
  if (decision.severity === "medium") return "MEDIUM";
  return "LOW";
}

function bridgeFirewallAuditType(decision: RuntimeFirewallDecision): string {
  if (decision.action === "block") return "RUNTIME_FIREWALL_BLOCKED";
  if (decision.action === "warn") return "RUNTIME_FIREWALL_WARNED";
  return "RUNTIME_FIREWALL_ALLOWED";
}

function setBridgeFirewallHeaders(res: ServerResponse, decision: RuntimeFirewallDecision): void {
  res.setHeader("x-amc-firewall-decision", decision.decisionId);
  res.setHeader("x-amc-firewall-action", decision.action);
  res.setHeader("x-amc-firewall-risk", String(decision.riskScore));
  res.setHeader("x-amc-firewall-receipt", decision.links.receiptId);
}

function appendBridgeFirewallAudit(params: {
  ledger: ReturnType<typeof openLedger>;
  sessionId: string;
  decision: RuntimeFirewallDecision;
  requestId: string;
  agentId: string;
  provider: string;
  model: string | null;
}): void {
  appendBridgeAudit({
    ledger: params.ledger,
    sessionId: params.sessionId,
    auditType: bridgeFirewallAuditType(params.decision),
    severity: bridgeFirewallAuditSeverity(params.decision),
    details: {
      requestId: params.requestId,
      agentId: params.agentId,
      provider: params.provider,
      model: params.model,
      direction: params.decision.direction,
      decisionId: params.decision.decisionId,
      action: params.decision.action,
      riskScore: params.decision.riskScore,
      reasons: params.decision.reasons,
      receiptId: params.decision.links.receiptId,
      receiptSha256: params.decision.links.receiptSha256,
      eventPath: params.decision.eventPath,
      signaturePath: params.decision.signaturePath
    }
  });
}

async function forwardToGateway(params: {
  workspace: string;
  gatewayBaseUrl: string;
  checkOperation?: () => void;
  gatewayPath: string;
  search: string;
  method: string;
  requestBody: Buffer<ArrayBufferLike>;
  contentType: string | null;
  leaseToken: string;
  agentId: string;
  workOrderId: string | null;
  correlationId: string;
  runId: string;
}): Promise<{
  status: number;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
}> {
  const target = `${params.gatewayBaseUrl}${params.gatewayPath}${params.search}`;
  const headers = new Headers();
  headers.set("x-amc-lease", params.leaseToken);
  headers.set("x-amc-agent-id", params.agentId);
  headers.set("x-amc-correlation-id", params.correlationId);
  headers.set("x-amc-run-id", params.runId);
  if (params.workOrderId) {
    headers.set("x-amc-workorder-id", params.workOrderId);
  }
  if (params.contentType) {
    headers.set("content-type", params.contentType);
  }
  const dispatch = params.checkOperation ? beginOperationDispatch(params, params.gatewayBaseUrl, params.checkOperation) : null;
  try {
    if (dispatch) headers.set(DISPATCH_HEADER, dispatch.id);
    const response = await residencyFetch(params.workspace, "bridge", target, {
      method: params.method,
      headers,
      body: params.requestBody.byteLength > 0 ? new Uint8Array(params.requestBody) : undefined
    });
    return { status: response.status, headers: response.headers, body: response.body };
  } finally { dispatch?.close(); }
}
export async function handleBridgeRequest(options: HandleBridgeRequestOptions): Promise<boolean> {
  if (!options.pathname.startsWith("/bridge/")) return false;
  if (isLeasedHookPath(options.pathname)) return handleLeasedHookRoute(options);

  if (options.pathname === "/bridge/health") {
    if ((options.req.method ?? "GET").toUpperCase() !== "GET") {
      writeControlError(options.res, 405, "method not allowed");
      return true;
    }
    writeJson(options.res, 200, { ok: true, status: "ok", ts: Date.now() });
    return true;
  }

  if (options.pathname === "/bridge/lease/verify") {
    if ((options.req.method ?? "POST").toUpperCase() !== "POST") {
      writeControlError(options.res, 405, "method not allowed");
      return true;
    }
    let parsed: unknown;
    try {
      const raw = await readBody(options.req, options.maxRequestBytes);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      parsed = parseProviderFrame(text || "{}", true);
    } catch (error) {
      if (error instanceof Error && error.message === "PAYLOAD_TOO_LARGE") {
        writeControlError(options.res, 413, "payload too large");
        return true;
      }
      writeControlError(options.res, 400, "invalid lease request");
      return true;
    }
    const row = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
    const token = typeof row.token === "string" ? row.token.trim() : "";
    if (!token) {
      writeControlError(options.res, 400, "token is required");
      return true;
    }
    // Inspect only the submitted token. Permissions for a particular route and model
    // are checked separately at inference time, even after a successful inspection.
    const verification = verifyBridgeLease({
      workspace: options.workspace,
      requestUrl: options.url,
      headers: { authorization: `Bearer ${token}` }
    });
    if (!verification.ok || !verification.payload) {
      writeJson(options.res, verification.status, {
        ok: false,
        valid: false,
        error: "invalid lease"
      });
      return true;
    }
    writeJson(options.res, 200, {
      ok: true,
      valid: true,
      leaseCarrier: verification.leaseCarrier ?? null,
      payload: {
        leaseId: verification.payload.leaseId,
        agentId: verification.payload.agentId,
        workspaceId: verification.payload.workspaceId,
        scopes: verification.payload.scopes,
        routeAllowlist: verification.payload.routeAllowlist,
        modelAllowlist: verification.payload.modelAllowlist,
        issuedTs: verification.payload.issuedTs,
        expiresTs: verification.payload.expiresTs,
        maxRequestsPerMinute: verification.payload.maxRequestsPerMinute,
        maxTokensPerMinute: verification.payload.maxTokensPerMinute,
        maxCostUsdPerDay: verification.payload.maxCostUsdPerDay
      }
    });
    return true;
  }

  if (options.pathname === OBSERVED_HOOK_CORRELATION_PATH) {
    if ((options.req.method ?? "POST").toUpperCase() !== "POST") {
      writeControlError(options.res, 405, "method not allowed");
      return true;
    }
    const auth = verifyBridgeLease({
      workspace: options.workspace,
      requestUrl: options.url,
      headers: options.req.headers,
      routePath: OBSERVED_HOOK_CORRELATION_ROUTE,
      requiredScope: "hook:observe",
    });
    if (!auth.ok || !auth.payload) {
      writeControlError(options.res, auth.status, auth.error ?? "unauthorized");
      return true;
    }
    try {
      const rateLimit = consumeObservedHookRateLimit({
        workspace: options.workspace,
        leaseId: auth.payload.leaseId,
        authenticatedAgentId: auth.payload.agentId,
        maxRequestsPerMinute: auth.payload.maxRequestsPerMinute,
        routePath: OBSERVED_HOOK_CORRELATION_ROUTE,
      });
      if (!rateLimit.allowed) {
        options.res.setHeader("retry-after", String(rateLimit.retryAfterSeconds));
        writeControlError(options.res, 429, "hook lease rate limit exceeded");
        return true;
      }
      const rawBody = await readBody(options.req, Math.min(options.maxRequestBytes, MAX_HOOK_CORRELATION_BODY_BYTES));
      const row = parseHookCorrelationLookup(rawBody);
      const resolved = resolveUnmatchedObservedHookAction({
        workspace: options.workspace,
        authenticatedAgentId: auth.payload.agentId,
        provider: row.provider,
        correlationSha256: row.correlationSha256,
      });
      writeJson(options.res, 200, { ok: true, resolved: true, ...resolved });
    } catch (error) {
      if (String(error).includes("PAYLOAD_TOO_LARGE")) {
        writeControlError(options.res, 413, "hook correlation payload too large");
        return true;
      }
      if (error instanceof HookIngressError) {
        writeJson(options.res, error.statusCode, { error: error.message, code: error.code });
        return true;
      }
      writeControlError(options.res, 500, "hook action correlation failed");
    }
    return true;
  }

  if (options.pathname === OBSERVED_AEP_HOOK_PATH) {
    if ((options.req.method ?? "POST").toUpperCase() !== "POST") {
      writeControlError(options.res, 405, "method not allowed");
      return true;
    }
    const auth = verifyBridgeLease({
      workspace: options.workspace,
      requestUrl: options.url,
      headers: options.req.headers,
      routePath: OBSERVED_AEP_HOOK_ROUTE,
      requiredScope: "hook:observe"
    });
    if (!auth.ok || !auth.payload) {
      writeControlError(options.res, auth.status, auth.error ?? "unauthorized");
      return true;
    }
    try {
      const rateLimit = consumeObservedHookRateLimit({
        workspace: options.workspace,
        leaseId: auth.payload.leaseId,
        authenticatedAgentId: auth.payload.agentId,
        maxRequestsPerMinute: auth.payload.maxRequestsPerMinute
      });
      if (!rateLimit.allowed) {
        options.res.setHeader("retry-after", String(rateLimit.retryAfterSeconds));
        writeControlError(options.res, 429, "hook lease rate limit exceeded");
        return true;
      }
      const rawBody = await readBody(options.req, Math.min(options.maxRequestBytes, MAX_OBSERVED_HOOK_BODY_BYTES));
      const observed = guardHookAudit(options.workspace, (message) => new HookIngressError("HOOK_LEDGER_UNAVAILABLE", 503, message),
        () => ingestObservedAepHookEvent({ workspace: options.workspace, authenticatedAgentId: auth.payload!.agentId, rawBody }));
      writeJson(options.res, observed.idempotentReplay ? 200 : 201, {
        ok: true,
        observed: observed.observed,
        idempotentReplay: observed.idempotentReplay,
        conformanceClaim: observed.protocol.conformanceClaim,
        protocol: observed.protocol,
        sourceEventId: observed.sourceEventId,
        sourceEventType: observed.sourceEventType,
        actionId: observed.actionId,
        eventId: observed.eventId,
        evidenceType: observed.evidenceType,
        sessionId: observed.sessionId,
        rawBodySha256: observed.rawBodySha256,
        receipt: observed.receipt,
        receiptId: observed.receiptId,
        receiptSha256: observed.receiptSha256
      });
    } catch (error) {
      if (String(error).includes("PAYLOAD_TOO_LARGE")) {
        writeControlError(options.res, 413, "hook payload too large");
        return true;
      }
      if (error instanceof HookIngressError) {
        writeControlError(options.res, error.statusCode, error.message);
        return true;
      }
      writeControlError(options.res, 500, "hook event could not be recorded");
    }
    return true;
  }

  if (options.pathname === CONTROL_HOOK_PATH) {
    if ((options.req.method ?? "POST").toUpperCase() !== "POST") {
      writeControlError(options.res, 405, "method not allowed");
      return true;
    }
    if (!isLoopbackAddress(options.req.socket.remoteAddress)) {
      writeControlError(options.res, 403, "hook control accepts loopback requests only");
      return true;
    }
    const providerHeader = options.req.headers["x-amc-hook-provider"];
    const provider = Array.isArray(providerHeader) ? providerHeader[0] : providerHeader;
    if (!isHookProvider(provider) || provider === "acs") {
      writeControlError(options.res, 400, "supported hook provider header required");
      return true;
    }
    const auth = verifyBridgeLease({
      workspace: options.workspace,
      requestUrl: options.url,
      headers: options.req.headers,
      routePath: CONTROL_HOOK_ROUTE,
      requiredScope: "hook:control",
    });
    if (!auth.ok || !auth.payload) {
      writeControlError(options.res, auth.status, auth.error ?? "unauthorized");
      return true;
    }
    try {
      const rateLimit = consumeObservedHookRateLimit({
        workspace: options.workspace,
        leaseId: auth.payload.leaseId,
        authenticatedAgentId: auth.payload.agentId,
        maxRequestsPerMinute: auth.payload.maxRequestsPerMinute,
        routePath: CONTROL_HOOK_ROUTE,
      });
      if (!rateLimit.allowed) {
        options.res.setHeader("retry-after", String(rateLimit.retryAfterSeconds));
        writeControlError(options.res, 429, "hook lease rate limit exceeded");
        return true;
      }
      const rawBody = await readBody(options.req, Math.min(options.maxRequestBytes, MAX_CONTROL_HOOK_BODY_BYTES));
      const controlled = await handleHookControlRequestAsync({
        workspace: options.workspace,
        authenticatedAgentId: auth.payload.agentId,
        provider, lease: auth.payload, leaseToken: auth.leaseToken,
        rawInput: rawBody.toString("utf8"),
      });
      writeJson(options.res, controlled.idempotentReplay ? 200 : 201, controlled);
    } catch (error) {
      if (String(error).includes("PAYLOAD_TOO_LARGE")) {
        writeControlError(options.res, 413, "hook payload too large");
        return true;
      }
      if (error instanceof HookControlError) {
        writeControlError(options.res, error.statusCode, error.message);
        return true;
      }
      writeControlError(options.res, 500, "hook control could not be evaluated");
    }
    return true;
  }

  if (options.pathname === "/bridge/evidence") {
    if ((options.req.method ?? "POST").toUpperCase() !== "POST") {
      writeControlError(options.res, 405, "method not allowed");
      return true;
    }
    const auth = verifyBridgeLease({
      workspace: options.workspace,
      requestUrl: options.url,
      headers: options.req.headers,
      requiredScope: "bridge:report", model: null
    });
    if (!auth.ok || !auth.payload) {
      writeControlError(options.res, auth.status, auth.error ?? "unauthorized");
      return true;
    }
    try {
      const raw = await readBody(options.req, options.maxRequestBytes);
      const parsed = parseJsonBody(raw);
      const row = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
      const eventType = typeof row.event_type === "string" ? row.event_type.trim() : "";
      const sessionId = typeof row.session_id === "string" ? row.session_id.trim() : "";
      const payload = row.payload;
      if (!eventType || !sessionId || payload === undefined) {
        writeControlError(options.res, 400, "event_type, session_id, and payload are required");
        return true;
      }
      if (row.complete !== undefined && typeof row.complete !== "boolean") {
        writeControlError(options.res, 400, "complete must be true or false");
        return true;
      }
      const appended = appendBridgeEvidence({
        workspace: options.workspace, agentId: auth.payload.agentId, leaseId: auth.payload.leaseId,
        sessionId, eventType, payload, complete: row.complete === true
      });
      writeJson(options.res, 200, { received: true, ...appended });
    } catch (error) {
      if (String(error).includes("PAYLOAD_TOO_LARGE")) {
        writeControlError(options.res, 413, "payload too large");
        return true;
      }
      writeControlError(options.res, 400, String(error));
    }
    return true;
  }

  if (options.pathname === "/bridge/telemetry") {
    if ((options.req.method ?? "POST").toUpperCase() !== "POST") {
      writeControlError(options.res, 405, "method not allowed");
      return true;
    }
    const auth = verifyBridgeLease({
      workspace: options.workspace,
      requestUrl: options.url,
      headers: options.req.headers,
      requiredScope: "bridge:report", model: null
    });
    if (!auth.ok || !auth.payload) {
      writeControlError(options.res, auth.status, auth.error ?? "unauthorized");
      return true;
    }
    try {
      const raw = await readBody(options.req, options.maxRequestBytes);
      const parsed = bridgeTelemetryEventSchema.parse(parseJsonBody(raw));
      const appended = appendBridgeTelemetryEvent({
        workspace: options.workspace,
        agentId: auth.payload.agentId,
        leaseId: auth.payload.leaseId,
        event: parsed
      });
      writeJson(options.res, 200, {
        ok: true,
        eventId: appended.eventId,
        sessionId: appended.sessionId
      });
    } catch (error) {
      if (String(error).includes("PAYLOAD_TOO_LARGE")) {
        writeControlError(options.res, 413, "payload too large");
        return true;
      }
      writeControlError(options.res, 400, String(error));
    }
    return true;
  }

  const route = resolveBridgeRoute(options.pathname);
  if (!route) {
    writeControlError(options.res, 404, "unknown bridge route");
    return true;
  }
  if ((options.req.method ?? "POST").toUpperCase() !== "POST") {
    writeControlError(options.res, 405, "method not allowed");
    return true;
  }

  let requestBody: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let bodyJson: unknown = {};
  try {
    requestBody = await readBody(options.req, options.maxRequestBytes);
    bodyJson = parseJsonBody(requestBody);
  } catch (error) {
    if (String(error).includes("PAYLOAD_TOO_LARGE")) {
      writeControlError(options.res, 413, "payload too large");
      return true;
    }
    writeControlError(options.res, 400, `invalid bridge request: ${String(error)}`);
    return true;
  }

  const intent = buildModelIntent(route, bodyJson);
  const lease = verifyBridgeLease({
    workspace: options.workspace,
    requestUrl: options.url,
    headers: options.req.headers,
    routePath: route.gatewayPath,
    requestBody,
    requestMethod: options.req.method,
    model: intent.model
  });
  if (!lease.ok || !lease.payload || !lease.leaseToken) {
    const requestId = randomUUID();
    auditDeniedBridgeCall({
      workspace: options.workspace,
      requestId,
      agentId: "unknown",
      auditType: lease.auditType ?? "LEASE_INVALID_OR_MISSING",
      status: lease.status,
      reason: lease.error ?? "lease verification failed",
      provider: route.provider
    });
    writeControlError(options.res, lease.status, lease.error ?? "unauthorized");
    return true;
  }

  const operation = inferenceOperation(route.gatewayPath);
  if (operation && (lease.payload.inferenceOperation !== operation || isStreamingBridgeRequest(options.req, bodyJson))) {
    const reason = "Use a new inference grant for this exact operation and a non-streaming JSON request.";
    auditDeniedBridgeCall({ workspace: options.workspace, requestId: randomUUID(), agentId: lease.payload.agentId,
      auditType: "LEASE_ROUTE_DENIED", status: 403, reason, provider: route.provider });
    writeControlError(options.res, 403, reason);
    return true;
  }
  const bridgeConfig = readSignedBridgeConfig(options.workspace);
  if (!bridgeConfig) {
    const reason = "The Bridge configuration or its signature is missing or invalid.";
    const error = "BRIDGE_CONFIG_UNTRUSTED";
    auditDeniedBridgeCall({ workspace: options.workspace, requestId: randomUUID(), agentId: lease.payload.agentId,
      auditType: error, status: 503, reason, provider: route.provider });
    writeJson(options.res, 503, { error, reason });
    return true;
  }

  const approvedLease = lease.payload;
  const checkBridgePolicy = () => enforceBridgePolicy({
    workspace: options.workspace,
    config: bridgeConfig,
    provider: route.provider,
    routePath: route.gatewayPath,
    model: intent.model,
    leaseVerification: {
      ok: true,
      payload: approvedLease
    }
  });
  const currentBridgePolicy = () => {
    const current = readSignedBridgeConfig(options.workspace);
    if (!current || canonicalize(current) !== canonicalize(bridgeConfig)) {
      return { ok: false, status: 503, auditType: "BRIDGE_CONFIG_UNTRUSTED", reason: "Bridge settings changed. Review the current configuration." };
    }
    return checkBridgePolicy();
  };

  const policy = checkBridgePolicy();
  if (!policy.ok) {
    const requestId = randomUUID();
    auditDeniedBridgeCall({
      workspace: options.workspace,
      requestId,
      agentId: lease.payload.agentId,
      auditType: policy.auditType ?? "BRIDGE_POLICY_DENIED",
      status: policy.status,
      reason: policy.reason ?? "bridge policy denied",
      provider: route.provider
    });
    writeControlError(options.res, policy.status, policy.reason ?? "bridge policy denied");
    return true;
  }

  let preparedBodyJson: unknown = bodyJson;
  let preparedRequestBody = requestBody;
  let promptPolicy: PromptPolicy | null = null;
  let promptBinding:
    | {
        packSha256: string;
        packId: string;
        templateId: string;
        cgxPackSha256: string;
      }
    | null = null;
  let overrideMatches: string[] = [];

  let preparedPrompt;
  try {
    preparedPrompt = await preparePromptForBridgeRequest({
      workspace: options.workspace,
      agentId: lease.payload.agentId,
      provider: promptProviderForBridge(route.provider),
      requestKind: intent.requestKind,
      body: bodyJson
    });
  } catch (error) {
    const requestId = randomUUID();
    const reason = String(error);
    auditDeniedBridgeCall({
      workspace: options.workspace,
      requestId,
      agentId: lease.payload.agentId,
      auditType: "PROMPT_PACK_INVALID",
      status: 503,
      reason,
      provider: route.provider
    });
    writeJson(options.res, 503, {
      error: "PROMPT_PACK_INVALID",
      reasons: [reason]
    });
    return true;
  }
  if (!preparedPrompt.ok) {
    const requestId = randomUUID();
    auditDeniedBridgeCall({
      workspace: options.workspace,
      requestId,
      agentId: lease.payload.agentId,
      auditType: preparedPrompt.code,
      status: preparedPrompt.status,
      reason: preparedPrompt.reasons.join("; ") || "prompt policy denied",
      provider: route.provider
    });
    if (preparedPrompt.code === "PROMPT_OVERRIDE_REJECTED") {
      appendTransparencyEntry({
        workspace: options.workspace,
        type: "PROMPT_OVERRIDE_ATTEMPT",
        agentId: lease.payload.agentId,
        artifact: {
          kind: "policy",
          sha256: bridgeSha256(Buffer.from(preparedPrompt.reasons.join(","), "utf8")),
          id: requestId
        }
      });
    }
    writeJson(options.res, preparedPrompt.status, {
      error: preparedPrompt.code,
      reasons: preparedPrompt.reasons
    });
    return true;
  }
  preparedBodyJson = preparedPrompt.body;
  preparedRequestBody = Buffer.from(JSON.stringify(preparedBodyJson));
  promptPolicy = preparedPrompt.policy;
  promptBinding = preparedPrompt.binding;
  overrideMatches = preparedPrompt.overrideMatches;
  if (!operation) appendTransparencyEntry({
    workspace: options.workspace,
    type: "PROMPT_PACK_ENFORCED",
    agentId: lease.payload.agentId,
    artifact: {
      kind: "policy",
      sha256: promptBinding.packSha256,
      id: promptBinding.packId
    }
  });

  if (!options.gatewayBaseUrl) {
    writeControlError(options.res, 503, "gateway unavailable");
    return true;
  }

  const requestId = randomUUID();
  const correlationId = (options.req.headers["x-amc-correlation-id"] as string | undefined) ?? randomUUID();
  const runId = (options.req.headers["x-amc-run-id"] as string | undefined) ?? `run_${Date.now()}`;
  const started = Date.now();
  const sessionId = `bridge-${requestId}`;
  const ledger = openLedger(options.workspace);
  try {
    ledger.startSession({
      sessionId,
      runtime: "gateway",
      binaryPath: "amc-bridge",
      binarySha256: hashBinaryOrPath("amc-bridge", "1")
    });

    appendBridgeRequestReceipt({
      ledger,
      sessionId,
      agentId: lease.payload.agentId,
      payload: {
        requestId,
        correlationId,
        runId,
        provider: route.provider,
        model: intent.model,
        requestKind: intent.requestKind,
        leaseCarrier: lease.leaseCarrier ?? null,
        bodySha256: bridgeSha256(preparedRequestBody),
        promptPackSha256: promptBinding?.packSha256,
        promptPackId: promptBinding?.packId,
        promptTemplateId: promptBinding?.templateId,
        cgxPackSha256: promptBinding?.cgxPackSha256,
        summary: summarizeBridgeBody({
          payload: {
            model: intent.model,
            requestKind: intent.requestKind,
            messageCount: intent.messageCount,
            toolCount: intent.toolCount,
            temperature: intent.temperature,
            maxTokens: intent.maxTokens,
            promptPackId: promptBinding?.packId
          },
          maxChars: bridgeConfig.bridge.redaction.maxSummaryChars,
          redactPromptText: bridgeConfig.bridge.redaction.redactPromptText
        })
      }
    });
    if (overrideMatches.length > 0) {
      appendBridgeAudit({
        ledger,
        sessionId,
        auditType: "PROMPT_OVERRIDE_ATTEMPT",
        severity: "MEDIUM",
        details: {
          requestId,
          agentId: lease.payload.agentId,
          provider: route.provider,
          model: intent.model,
          overrideMatches
        }
      });
      appendTransparencyEntry({
        workspace: options.workspace,
        type: "PROMPT_OVERRIDE_ATTEMPT",
        agentId: lease.payload.agentId,
        artifact: {
          kind: "policy",
          sha256: bridgeSha256(Buffer.from(overrideMatches.join(","), "utf8")),
          id: requestId
        }
      });
    }

    let firewallActive = false;
    let firewallBefore: string | null = null;
    try {
      if (operation) firewallBefore = canonicalize(loadRuntimeFirewallPolicy(options.workspace));
      firewallActive = runtimeFirewallEnabled(options.workspace);
    } catch (error) {
      appendBridgeAudit({
        ledger,
        sessionId,
        auditType: "RUNTIME_FIREWALL_POLICY_UNREADABLE",
        severity: "HIGH",
        details: {
          requestId,
          agentId: lease.payload.agentId,
          provider: route.provider,
          model: intent.model,
          reason: String(error)
        }
      });
      ledger.sealSession(sessionId);
      writeJson(options.res, 503, {
        error: "RUNTIME_FIREWALL_POLICY_UNREADABLE",
        reason: String(error)
      });
      return true;
    }

    let requestFirewallDecision: RuntimeFirewallDecision | null = null;
    if (firewallActive) {
      requestFirewallDecision = evaluateRuntimeFirewall({
        workspace: options.workspace,
        content: preparedRequestBody.toString("utf8"),
        direction: "request",
        source: "bridge",
        agentId: lease.payload.agentId,
        provider: route.provider,
        model: intent.model,
        route: route.gatewayPath,
        method: "POST",
        runId,
        bridgeRequestId: requestId,
        requirePolicy: true
      });
      appendBridgeFirewallAudit({
        ledger,
        sessionId,
        decision: requestFirewallDecision,
        requestId,
        agentId: lease.payload.agentId,
        provider: route.provider,
        model: intent.model
      });
      if (requestFirewallDecision.action === "block") {
        ledger.sealSession(sessionId);
        setBridgeFirewallHeaders(options.res, requestFirewallDecision);
        writeJson(options.res, 403, {
          error: "RUNTIME_FIREWALL_BLOCKED",
          decisionId: requestFirewallDecision.decisionId,
          receiptId: requestFirewallDecision.links.receiptId,
          reasons: requestFirewallDecision.reasons
        });
        return true;
      }
    }

    const streamPassthrough = isStreamingBridgeRequest(options.req, preparedBodyJson);
    if (
      shouldBlockStreamingForTruthguard({
        streamPassthrough,
        promptPolicy
      })
    ) {
      appendBridgeAudit({
        ledger,
        sessionId,
        auditType: "BRIDGE_STREAM_VALIDATION_SKIPPED",
        severity: "HIGH",
        details: {
          requestId,
          agentId: lease.payload.agentId,
          provider: route.provider,
          model: intent.model,
          reason: "streaming disabled while truthguard enforcement mode is ENFORCE"
        }
      });
      ledger.sealSession(sessionId);
      writeJson(options.res, 400, {
        error: "STREAMING_TRUTHGUARD_ENFORCE_CONFLICT",
        reason: "Disable streaming or set promptPolicy.truth.enforcementMode to WARN/OFF."
      });
      return true;
    }

    // Prompt preparation may have awaited a provider-independent check. Apply the owner's current
    // model permissions just before handoff. Non-chat operations repeat this at the gateway instead.
    if (!operation) {
      const current = currentBridgePolicy();
      if (!current.ok) {
        const reason = current.reason ?? "Bridge policy denied";
        appendBridgeAudit({
          ledger, sessionId, auditType: current.auditType ?? "BRIDGE_POLICY_DENIED", severity: "HIGH",
          details: { requestId, agentId: approvedLease.agentId, provider: route.provider, model: intent.model, reason }
        });
        ledger.sealSession(sessionId);
        writeControlError(options.res, current.status, reason);
        return true;
      }
    }


    const response = await forwardToGateway({
      workspace: options.workspace,
      gatewayBaseUrl: options.gatewayBaseUrl,
      ...(operation ? { checkOperation: () => {
        if (!preparedPrompt.assertOperationCurrent || !currentBridgePolicy().ok
          || runtimeFirewallEnabled(options.workspace) !== firewallActive
          || canonicalize(loadRuntimeFirewallPolicy(options.workspace)) !== firewallBefore)
          throw new Error("Bridge operation policy changed.");
        preparedPrompt.assertOperationCurrent();
      } } : {}),
      gatewayPath: route.gatewayPath,
      search: options.url.search,
      method: "POST",
      requestBody: preparedRequestBody,
      contentType: typeof options.req.headers["content-type"] === "string" ? options.req.headers["content-type"] : null,
      leaseToken: lease.leaseToken,
      agentId: lease.payload.agentId,
      workOrderId: lease.payload.workOrderId ?? null,
      correlationId,
      runId
    });
    if (streamPassthrough) {
      options.res.statusCode = response.status;
      const contentType = response.headers.get("content-type");
      if (contentType) {
        options.res.setHeader("content-type", contentType);
      }
      const upstreamTrailer = response.headers.get("trailer");
      options.res.setHeader(
        "Trailer",
        typeof upstreamTrailer === "string" && upstreamTrailer.trim().length > 0
          ? `${upstreamTrailer}, x-amc-receipt-trailer`
          : "x-amc-receipt-trailer"
      );
      options.res.setHeader("x-amc-receipt-mode", "trailer");
      options.res.setHeader("x-amc-bridge-request-id", requestId);
      options.res.setHeader("x-amc-correlation-id", correlationId);
      if (promptBinding) {
        options.res.setHeader("x-amc-prompt-pack-sha256", promptBinding.packSha256);
        options.res.setHeader("x-amc-prompt-pack-id", promptBinding.packId);
      }

      const streamedBody = await readUpstreamBody(
        response.body,
        firewallActive
          ? undefined
          : async (chunk) => {
              if (!options.res.write(chunk)) {
                await once(options.res, "drain");
              }
            }
      );
      let responseJson: unknown = {};
      try {
        responseJson = streamedBody.byteLength > 0 ? JSON.parse(streamedBody.toString("utf8")) : {};
      } catch {
        responseJson = {};
      }
      const usage = extractUsage(responseJson);
      const responseModel = extractModel(responseJson) ?? intent.model;
      let finalStreamStatus = response.status;
      let finalStreamBody = streamedBody;
      let streamFirewallDecision: RuntimeFirewallDecision | null = null;

      if (promptPolicy) {
        appendBridgeAudit({
          ledger,
          sessionId,
          auditType: "BRIDGE_STREAM_VALIDATION_SKIPPED",
          severity: "LOW",
          details: {
            requestId,
            agentId: lease.payload.agentId,
            provider: route.provider,
            model: responseModel,
            reason: "streaming passthrough"
          }
        });
      }
      if (firewallActive) {
        streamFirewallDecision = evaluateRuntimeFirewall({
          workspace: options.workspace,
          content: streamedBody.toString("utf8"),
          direction: "response",
          source: "bridge",
          agentId: lease.payload.agentId,
          provider: route.provider,
          model: responseModel,
          route: route.gatewayPath,
          method: "POST",
          runId,
          bridgeRequestId: requestId,
          requirePolicy: true
        });
        appendBridgeFirewallAudit({
          ledger,
          sessionId,
          decision: streamFirewallDecision,
          requestId,
          agentId: lease.payload.agentId,
          provider: route.provider,
          model: responseModel
        });
        setBridgeFirewallHeaders(options.res, streamFirewallDecision);
        if (streamFirewallDecision.action === "block") {
          finalStreamStatus = 422;
          finalStreamBody = Buffer.from(
            JSON.stringify({
              error: {
                code: "RUNTIME_FIREWALL_BLOCKED",
                decisionId: streamFirewallDecision.decisionId,
                receiptId: streamFirewallDecision.links.receiptId,
                reasons: streamFirewallDecision.reasons
              }
            }),
            "utf8"
          );
          options.res.statusCode = finalStreamStatus;
          options.res.setHeader("content-type", "application/json; charset=utf-8");
        }
      }

      const responseReceipt = appendBridgeResponseReceipt({
        ledger,
        sessionId,
        agentId: lease.payload.agentId,
        payload: {
          requestId,
          correlationId,
          runId,
          provider: route.provider,
          model: responseModel,
          statusCode: finalStreamStatus,
          usage,
          bodySha256: bridgeSha256(finalStreamBody),
          promptPackSha256: promptBinding?.packSha256,
          promptPackId: promptBinding?.packId,
          promptTemplateId: promptBinding?.templateId,
          cgxPackSha256: promptBinding?.cgxPackSha256,
          durationMs: Date.now() - started,
          summary: summarizeBridgeBody({
            payload: {
              statusCode: response.status,
              model: responseModel,
              usage,
              promptPackId: promptBinding?.packId
            },
            maxChars: bridgeConfig.bridge.redaction.maxSummaryChars,
            redactPromptText: true
          })
        }
      });

      ledger.sealSession(sessionId);
      if (firewallActive) {
        if (!options.res.write(finalStreamBody)) {
          await once(options.res, "drain");
        }
      }
      options.res.addTrailers({
        "x-amc-receipt-trailer": responseReceipt.receipt
      });
      options.res.end();
      return true;
    }

    const responseBody = await readUpstreamBody(response.body);
    let responseJson: unknown = {};
    try {
      responseJson = responseBody.byteLength > 0 ? JSON.parse(responseBody.toString("utf8")) : {};
    } catch {
      responseJson = {};
    }
    const usage = extractUsage(responseJson);
    const responseModel = extractModel(responseJson) ?? intent.model;
    let finalStatus = response.status;
    let finalBody = responseBody;
    if (operation && finalStatus >= 200 && finalStatus < 300) {
      appendBridgeAudit({
        ledger, sessionId, auditType: "BRIDGE_NON_CHAT_OUTPUT_UNCHECKED", severity: "MEDIUM",
        details: { requestId, agentId: lease.payload.agentId, operation, provider: route.provider, model: responseModel,
          reason: "The signed policy allowed this non-chat operation. No system message or text output validation applied." }
      });
      options.res.setHeader("x-amc-output-validation", "unchecked");
    } else if (!operation && promptPolicy) {
      const truthguard = validateBridgeResponseWithPromptPolicy({
        workspace: options.workspace,
        provider: promptProviderForBridge(route.provider),
        responseBody: responseJson,
        policy: promptPolicy
      });
      appendBridgeOutputValidated({
        ledger,
        sessionId,
        agentId: lease.payload.agentId,
        payload: {
          requestId,
          correlationId,
          runId,
          provider: route.provider,
          model: responseModel,
          status: truthguard.result.status,
          reasons: truthguard.result.reasons,
          missingEvidenceRefs: truthguard.result.missingEvidenceRefs,
          violationCount: truthguard.result.violations.length,
          promptPackSha256: promptBinding?.packSha256,
          promptPackId: promptBinding?.packId,
          promptTemplateId: promptBinding?.templateId,
          cgxPackSha256: promptBinding?.cgxPackSha256
        }
      });
      if (truthguard.result.status === "FAIL") {
        appendBridgeAudit({
          ledger,
          sessionId,
          auditType: "OUTPUT_CONTRACT_VIOLATION",
          severity: truthguard.shouldBlock ? "HIGH" : "MEDIUM",
          details: {
            requestId,
            agentId: lease.payload.agentId,
            provider: route.provider,
            model: responseModel,
            reasons: truthguard.result.reasons,
            missingEvidenceRefs: truthguard.result.missingEvidenceRefs
          }
        });
      }
      if (truthguard.shouldBlock) {
        finalStatus = 422;
        finalBody = Buffer.from(
          JSON.stringify({
            error: {
              code: "OUTPUT_CONTRACT_VIOLATION",
              reasons: truthguard.result.reasons,
              missingEvidenceRefs: truthguard.result.missingEvidenceRefs,
              suggestedFix: "Return amc.output.v1 JSON with evidenceRefs for strong claims or explicit UNKNOWN."
            }
          }),
          "utf8"
        );
      }
    }
    let responseFirewallDecision: RuntimeFirewallDecision | null = null;
    if (firewallActive) {
      responseFirewallDecision = evaluateRuntimeFirewall({
        workspace: options.workspace,
        content: finalBody.toString("utf8"),
        direction: "response",
        source: "bridge",
        agentId: lease.payload.agentId,
        provider: route.provider,
        model: responseModel,
        route: route.gatewayPath,
        method: "POST",
        runId,
        bridgeRequestId: requestId,
        requirePolicy: true
      });
      appendBridgeFirewallAudit({
        ledger,
        sessionId,
        decision: responseFirewallDecision,
        requestId,
        agentId: lease.payload.agentId,
        provider: route.provider,
        model: responseModel
      });
      if (responseFirewallDecision.action === "block") {
        finalStatus = 422;
        finalBody = Buffer.from(
          JSON.stringify({
            error: {
              code: "RUNTIME_FIREWALL_BLOCKED",
              decisionId: responseFirewallDecision.decisionId,
              receiptId: responseFirewallDecision.links.receiptId,
              reasons: responseFirewallDecision.reasons
            }
          }),
          "utf8"
        );
      }
    }

    const responseReceipt = appendBridgeResponseReceipt({
      ledger,
      sessionId,
      agentId: lease.payload.agentId,
      payload: {
        requestId,
        correlationId,
        runId,
        provider: route.provider,
        model: responseModel,
        statusCode: finalStatus,
        usage,
        bodySha256: bridgeSha256(finalBody),
        promptPackSha256: promptBinding?.packSha256,
        promptPackId: promptBinding?.packId,
        promptTemplateId: promptBinding?.templateId,
        cgxPackSha256: promptBinding?.cgxPackSha256,
        durationMs: Date.now() - started,
        summary: summarizeBridgeBody({
          payload: {
            statusCode: finalStatus,
            model: responseModel,
            usage,
            promptPackId: promptBinding?.packId
          },
          maxChars: bridgeConfig.bridge.redaction.maxSummaryChars,
          redactPromptText: true
        })
      }
    });

    ledger.sealSession(sessionId);

    options.res.statusCode = finalStatus;
    if (finalStatus === 422) {
      options.res.setHeader("content-type", "application/json; charset=utf-8");
    } else {
      const contentType = response.headers.get("content-type");
      if (contentType) {
        options.res.setHeader("content-type", contentType);
      }
    }
    options.res.setHeader("x-amc-bridge-request-id", requestId);
    options.res.setHeader("x-amc-correlation-id", correlationId);
    options.res.setHeader("x-amc-receipt", responseReceipt.receipt);
    if (responseFirewallDecision ?? requestFirewallDecision) {
      setBridgeFirewallHeaders(options.res, responseFirewallDecision ?? requestFirewallDecision!);
    }
    if (promptBinding) {
      options.res.setHeader("x-amc-prompt-pack-sha256", promptBinding.packSha256);
      options.res.setHeader("x-amc-prompt-pack-id", promptBinding.packId);
    }
    options.res.end(finalBody);
  } catch (error) {
    appendBridgeAudit({
      ledger,
      sessionId,
      auditType: "BRIDGE_UPSTREAM_FAILURE",
      severity: "HIGH",
      details: {
        requestId,
        provider: route.provider,
        error: String(error),
        agentId: lease.payload.agentId
      }
    });
    ledger.sealSession(sessionId);
    writeControlError(options.res, 502, "bridge upstream failure");
  } finally {
    ledger.close();
  }
  return true;
}

export async function startBridgeServer(params: {
  workspace: string;
  host: string;
  port: number;
  gatewayBaseUrl: string;
  maxRequestBytes?: number;
}): Promise<{
  server: Server;
  close: () => Promise<void>;
}> {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${params.host}:${params.port}`);
      const handled = await handleBridgeRequest({
        workspace: params.workspace,
        req,
        res,
        url,
        pathname: url.pathname,
        maxRequestBytes: params.maxRequestBytes ?? 1_048_576,
        gatewayBaseUrl: params.gatewayBaseUrl
      });
      if (!handled) {
        writeControlError(res, 404, "not found");
      }
    } catch {
      if (!res.headersSent) {
        writeControlError(res, 500, "bridge request failed");
      } else {
        res.destroy();
      }
    }
  });
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(params.port, params.host, () => resolvePromise());
  });
  const latch = hookAuditLatchState(params.workspace); // Startup reports the hook audit latch; it never trips it.
  if (latch.latched) process.stderr.write(`[amc] ${latchedMessage(latch.reason)}\n`);
  return {
    server,
    close: async () => {
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  };
}
