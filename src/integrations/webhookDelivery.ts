import { CONNECTOR_RESOURCE_REQUIRED } from "./connectorAdapters.js";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { resolve } from "node:path";
import { getWorkspaceScope, withWorkspaceScope } from "../enforce/evidenceEmitter.js";
import { checkScopedEgress, EgressBlocked } from "../residency/checkEgress.js";
import { sha256Hex } from "../utils/hash.js";

export interface WebhookHttpResponse {
  status: number;
  body: string;
}

export interface WebhookHttpClient {
  post(params: {
    url: string;
    body: string;
    headers: Record<string, string>;
    timeoutMs: number;
  }): Promise<WebhookHttpResponse>;
}

export interface WebhookDeliveryRequest {
  url: string;
  eventType: string;
  payload: Record<string, unknown> | string;
  secret: string;
  headers?: Record<string, string>;
}

export interface WebhookDeliveryPolicy {
  maxAttempts?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  jitterFactor?: number;
  timeoutMs?: number;
}

export interface WebhookDeliveryDependencies {
  client?: WebhookHttpClient;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  rng?: () => number;
}

export interface WebhookAttemptReceipt {
  attempt: number;
  startedTs: number;
  completedTs: number;
  delivered: boolean;
  httpStatus: number | null;
  error: string | null;
  signature: string;
  backoffMs: number | null;
}

export interface WebhookDeliveryReceipt {
  deliveryId: string;
  eventType: string;
  url: string;
  payloadSha256: string;
  createdTs: number;
  completedTs: number;
  delivered: boolean;
  attempts: WebhookAttemptReceipt[];
}

export function redactWebhookDestination(url: string): string {
  if (/^sha256:[a-f0-9]{64}$/i.test(url)) {
    return url.toLowerCase();
  }
  return `sha256:${sha256Hex(url)}`;
}

export function normalizeWebhookDeliveryError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const httpStatus = message.match(/^HTTP\s+([1-5][0-9]{2})$/i);
  if (httpStatus?.[1]) {
    return `HTTP_${httpStatus[1]}`;
  }
  if (/^(?:HTTP_[1-5][0-9]{2}|TRANSPORT_[A-Z_]+|DELIVERY_[A-Z_]+)$/.test(message)) {
    return message;
  }
  const normalized = message.toLowerCase();
  if (normalized.includes("timeout") || normalized.includes("etimedout")) {
    return "TRANSPORT_TIMEOUT";
  }
  if (normalized.includes("enotfound") || normalized.includes("eai_again") || normalized.includes("dns")) {
    return "TRANSPORT_DNS_ERROR";
  }
  if (normalized.includes("econnrefused")) {
    return "TRANSPORT_CONNECTION_REFUSED";
  }
  if (normalized.includes("econnreset") || normalized.includes("socket hang up")) {
    return "TRANSPORT_CONNECTION_RESET";
  }
  if (normalized.includes("certificate") || normalized.includes("tls") || normalized.includes("ssl")) {
    return "TRANSPORT_TLS_ERROR";
  }
  if (normalized.includes("destination") || normalized.includes("secret") || normalized.includes("config")) {
    return "DELIVERY_CONFIGURATION_ERROR";
  }
  return "TRANSPORT_ERROR";
}

export function redactWebhookDeliveryReceipt(receipt: WebhookDeliveryReceipt): WebhookDeliveryReceipt {
  return {
    ...receipt,
    url: redactWebhookDestination(receipt.url),
    attempts: receipt.attempts.map((attempt) => ({
      ...attempt,
      error: attempt.error ? normalizeWebhookDeliveryError(attempt.error) : null
    }))
  };
}

function requestImpl(url: URL) {
  return url.protocol === "https:" ? httpsRequest : httpRequest;
}

async function defaultSleep(ms: number): Promise<void> {
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, ms));
}

function defaultNow(): number {
  return Date.now();
}

function defaultRng(): number {
  return Math.random();
}

function normalizePolicy(policy?: WebhookDeliveryPolicy): Required<WebhookDeliveryPolicy> {
  const maxAttempts = Number.isFinite(policy?.maxAttempts) ? Math.max(1, Math.floor(policy!.maxAttempts!)) : 5;
  const initialBackoffMs = Number.isFinite(policy?.initialBackoffMs)
    ? Math.max(1, Math.floor(policy!.initialBackoffMs!))
    : 250;
  const maxBackoffMs = Number.isFinite(policy?.maxBackoffMs)
    ? Math.max(initialBackoffMs, Math.floor(policy!.maxBackoffMs!))
    : 10_000;
  const jitterFactor = Number.isFinite(policy?.jitterFactor)
    ? Math.min(1, Math.max(0, policy!.jitterFactor!))
    : 0.2;
  const timeoutMs = Number.isFinite(policy?.timeoutMs) ? Math.max(50, Math.floor(policy!.timeoutMs!)) : 10_000;
  return {
    maxAttempts,
    initialBackoffMs,
    maxBackoffMs,
    jitterFactor,
    timeoutMs
  };
}

export function computeBackoffDelayMs(params: {
  attempt: number;
  initialBackoffMs: number;
  maxBackoffMs: number;
  jitterFactor: number;
  rng?: () => number;
}): number {
  const baseDelay = Math.min(
    params.maxBackoffMs,
    params.initialBackoffMs * Math.pow(2, Math.max(0, params.attempt - 1))
  );
  if (params.jitterFactor <= 0) {
    return baseDelay;
  }
  const jitterWindow = Math.floor(baseDelay * params.jitterFactor);
  if (jitterWindow <= 0) {
    return baseDelay;
  }
  const rng = params.rng ?? defaultRng;
  const delta = Math.floor((rng() * 2 - 1) * jitterWindow);
  return Math.max(0, baseDelay + delta);
}

export function signWebhookPayload(params: {
  secret: string;
  payload: string;
  timestamp: number;
}): string {
  const canonical = `${params.timestamp}.${params.payload}`;
  const digest = createHmac("sha256", params.secret).update(canonical).digest("hex");
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(params: {
  secret: string;
  payload: string;
  timestamp: number;
  signature: string;
}): boolean {
  const expected = signWebhookPayload({
    secret: params.secret,
    payload: params.payload,
    timestamp: params.timestamp
  });
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(params.signature, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function buildWebhookHeaders(params: {
  deliveryId: string;
  attempt: number;
  timestamp: number;
  signature: string;
  extraHeaders?: Record<string, string>;
}): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-amc-webhook-delivery-id": params.deliveryId,
    "x-amc-webhook-attempt": String(params.attempt),
    "x-amc-webhook-timestamp": String(params.timestamp),
    "x-amc-webhook-signature": params.signature,
    ...(params.extraHeaders ?? {})
  };
}

export const defaultWebhookHttpClient: WebhookHttpClient = {
  async post(params): Promise<WebhookHttpResponse> {
    const rawWorkspace = getWorkspaceScope();
    const workspace = rawWorkspace?.trim() ? resolve(rawWorkspace) : rawWorkspace;
    const destination = params.url;
    const body = params.body;
    const timeoutMs = params.timeoutMs;
    const url = new URL(destination);
    const request = requestImpl(url);
    const options = {
      method: "POST",
      headers: {
        ...params.headers,
        "content-length": String(Buffer.byteLength(body))
      }
    };
    return new Promise<WebhookHttpResponse>((resolvePromise, rejectPromise) => {
      checkScopedEgress(workspace, "callback", destination, { dataClasses: null, purpose: null });
      const req = request(
        url,
        options,
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
          res.on("end", () => {
            resolvePromise({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8")
            });
          });
        }
      );
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`webhook timeout after ${timeoutMs}ms`));
      });
      req.on("error", rejectPromise);
      req.write(body);
      req.end();
    });
  }
};

type WebhookRetryInput = {
  request: WebhookDeliveryRequest;
  policy?: WebhookDeliveryPolicy;
  dependencies?: WebhookDeliveryDependencies;
  deliveryId?: string;
};

export function deliverWebhookWithRetry(params: WebhookRetryInput): Promise<WebhookDeliveryReceipt> {
  return deliverWithRetry(params, true);
}

/** The connector client applies residency and pinned egress admission at its send boundary. */
export function deliverConnectorWithRetry(params: WebhookRetryInput & { dependencies: WebhookDeliveryDependencies & { client: WebhookHttpClient } }): Promise<WebhookDeliveryReceipt> {
  return deliverWithRetry(params, false);
}

async function deliverWithRetry(params: WebhookRetryInput, checkCallback: boolean): Promise<WebhookDeliveryReceipt> {
  const rawWorkspace = getWorkspaceScope();
  const workspace = rawWorkspace?.trim() ? resolve(rawWorkspace) : rawWorkspace;
  const { url, eventType, secret, payload, headers: requestHeaders } = params.request;
  const extraHeaders = { ...requestHeaders };
  const policy = normalizePolicy({ ...params.policy });
  const dependencies = { ...params.dependencies };
  const client = dependencies.client ?? defaultWebhookHttpClient;
  const post = client.post.bind(client);
  const sleep = dependencies.sleep ?? defaultSleep;
  const now = dependencies.now ?? defaultNow;
  const rng = dependencies.rng ?? defaultRng;
  const deliveryId = params.deliveryId ?? `wh_${randomUUID().replace(/-/g, "")}`;
  const payloadBody = typeof payload === "string" ? payload : JSON.stringify(payload);
  const payloadSha256 = sha256Hex(payloadBody);
  const createdTs = now();
  const attempts: WebhookAttemptReceipt[] = [];

  for (let attempt = 1; attempt <= policy.maxAttempts; attempt += 1) {
    const startedTs = now();
    const timestampSeconds = Math.floor(startedTs / 1000);
    const signature = signWebhookPayload({
      secret,
      payload: payloadBody,
      timestamp: timestampSeconds
    });
    const headers = buildWebhookHeaders({
      deliveryId,
      attempt,
      timestamp: timestampSeconds,
      signature,
      extraHeaders
    });

    try {
      const request = {
        url,
        body: payloadBody,
        headers,
        timeoutMs: policy.timeoutMs
      };
      const send = () => {
        if (checkCallback) checkScopedEgress(workspace, "callback", url, { dataClasses: null, purpose: null });
        return post(request);
      };
      const response = await (workspace !== undefined && workspace.trim()
        ? withWorkspaceScope(workspace, send)
        : send());
      const delivered = response.status >= 200 && response.status < 300;
      const backoffMs = !delivered && attempt < policy.maxAttempts
        ? computeBackoffDelayMs({
          attempt,
          initialBackoffMs: policy.initialBackoffMs,
          maxBackoffMs: policy.maxBackoffMs,
          jitterFactor: policy.jitterFactor,
          rng
        })
        : null;
      attempts.push({
        attempt,
        startedTs,
        completedTs: now(),
        delivered,
        httpStatus: response.status,
        error: null,
        signature,
        backoffMs
      });
      if (delivered) {
        return {
          deliveryId,
          eventType,
          url,
          payloadSha256,
          createdTs,
          completedTs: now(),
          delivered: true,
          attempts
        };
      }
      if (backoffMs !== null) {
        await sleep(backoffMs);
      }
    } catch (error) {
      if (error instanceof EgressBlocked) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const skip = !checkCallback && message === CONNECTOR_RESOURCE_REQUIRED;
      const backoffMs = !skip && attempt < policy.maxAttempts
        ? computeBackoffDelayMs({
          attempt,
          initialBackoffMs: policy.initialBackoffMs,
          maxBackoffMs: policy.maxBackoffMs,
          jitterFactor: policy.jitterFactor,
          rng
        })
        : null;
      attempts.push({
        attempt,
        startedTs,
        completedTs: now(),
        delivered: false,
        httpStatus: null,
        error: message,
        signature,
        backoffMs
      });
      if (skip) break;
      if (backoffMs !== null) {
        await sleep(backoffMs);
      }
    }
  }

  return {
    deliveryId,
    eventType,
    url,
    payloadSha256,
    createdTs,
    completedTs: now(),
    delivered: false,
    attempts
  };
}

export class WebhookDeliveryTracker {
  private readonly receipts = new Map<string, WebhookDeliveryReceipt>();

  record(receipt: WebhookDeliveryReceipt): void {
    this.receipts.set(receipt.deliveryId, receipt);
  }

  get(deliveryId: string): WebhookDeliveryReceipt | null {
    return this.receipts.get(deliveryId) ?? null;
  }

  list(limit = 100): WebhookDeliveryReceipt[] {
    return Array.from(this.receipts.values())
      .sort((a, b) => b.createdTs - a.createdTs)
      .slice(0, Math.max(0, limit));
  }
}

export async function deliverTrackedWebhook(params: {
  tracker: WebhookDeliveryTracker;
  request: WebhookDeliveryRequest;
  policy?: WebhookDeliveryPolicy;
  dependencies?: WebhookDeliveryDependencies;
  deliveryId?: string;
}): Promise<WebhookDeliveryReceipt> {
  const receipt = await deliverWebhookWithRetry({
    request: params.request,
    policy: params.policy,
    dependencies: params.dependencies,
    deliveryId: params.deliveryId
  });
  params.tracker.record(receipt);
  return receipt;
}
