import { namedCertificates } from "../net/certificates.js";
import { request as httpsRequest } from "node:https";
import * as tls from "node:tls";
import { z } from "zod";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { canonicalHost, decideEgress, isNonPublicAddress, type EgressCheck, type resolveAndCheck } from "../enforce/egressAllowlist.js";
import { checkWayOut, recordUnchecked, wayOut } from "../net/outgoing.js";
import { checkScopedEgress } from "../residency/checkEgress.js";
import { hasPrivateAddress, isConnectorDestination, isConnectorSecretRef, type ConnectorChannel } from "./integrationSchema.js";
import { normalizeWebhookDeliveryError, type WebhookHttpResponse } from "./webhookDelivery.js";

type Request = { url: string; method: "POST" | "PATCH"; body: string; headers: Record<string, string> };
type WireRequest = Omit<Request, "url"> & {
  url: URL; addresses: readonly string[]; throughProxy?: EgressCheck["throughProxy"]; timeoutMs: number; ca?: string; ticketCreate: boolean;
};
type Dependencies = {
  resolve?: Parameters<typeof resolveAndCheck>[2];
  send?: (request: WireRequest) => Promise<WebhookHttpResponse>;
};
type ConnectorDelivery = {
  workspace: string;
  channel: ConnectorChannel;
  request: Request;
  secret: string;
  timeoutMs: number;
  beforeSend?: () => void;
};

const MAX_REPLY_BYTES = 64 * 1024;
const DESTINATION_REFUSED = "DELIVERY_CONNECTOR_DESTINATION_REFUSED";
const CREDENTIAL_REFUSED = "DELIVERY_CONNECTOR_CREDENTIAL_REFUSED";
const EGRESS_REFUSED = "DELIVERY_CONNECTOR_EGRESS_REFUSED";
const RESPONSE_REFUSED = "DELIVERY_CONNECTOR_RESPONSE_REFUSED";
const RESPONSE_TOO_LARGE = "TRANSPORT_RESPONSE_TOO_LARGE";
const credentialRecord = z.strictObject({ origin: z.string().max(2048), value: z.string().min(1).max(4096) });

function httpsDestination(value: string, allowQuery: boolean): URL {
  if (value.length > 4096 || !/^https:\/\/[^/?#]+/i.test(value) || /[\s\\#]/.test(value)) throw new Error(DESTINATION_REFUSED);
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(DESTINATION_REFUSED); }
  if (url.protocol !== "https:" || url.username || url.password || /^https:\/\/[^/?#]*@/i.test(value)
    || (!allowQuery && value.includes("?"))) throw new Error(DESTINATION_REFUSED);
  return url;
}

function signedDestination(channel: ConnectorChannel): URL {
  const signed = httpsDestination(channel.url, false);
  if (!isConnectorDestination(signed, channel.port)) throw new Error(DESTINATION_REFUSED);
  return signed;
}

function boundCredential(channel: ConnectorChannel, origin: string, stored: string): string {
  if (!isConnectorSecretRef(channel.id, channel.secretRef) || stored.length > 32 * 1024) throw new Error(CREDENTIAL_REFUSED);
  let record: unknown;
  try { record = JSON.parse(stored); } catch { throw new Error(CREDENTIAL_REFUSED); }
  const parsed = credentialRecord.safeParse(record);
  if (!parsed.success || parsed.data.origin !== origin) throw new Error(CREDENTIAL_REFUSED);
  return parsed.data.value;
}

function credentialDestination(channel: ConnectorChannel, signed: URL, secret: string): URL {
  if (!hasPrivateAddress(channel.type)) return signed;
  const callback = httpsDestination(secret, true);
  if (callback.origin !== signed.origin) throw new Error(DESTINATION_REFUSED);
  return callback;
}

/** Teams, Slack and an own web address carry the credential in a vault URL. Its origin is still bound before use. */
export function resolveConnectorDestination(channel: ConnectorChannel, secret: string): string {
  const signed = signedDestination(channel);
  return credentialDestination(channel, signed, boundCredential(channel, signed.origin, secret)).href;
}

function authorization(type: ConnectorChannel["type"], secret: string): string | undefined {
  if (hasPrivateAddress(type)) return undefined;
  if (!/^[!-~]{1,4096}$/.test(secret)) throw new Error(CREDENTIAL_REFUSED);
  if (type === "jira") {
    const decoded = Buffer.from(secret, "base64");
    if (decoded.toString("base64") !== secret || !/^[^:\s]+:[!-~]+$/.test(decoded.toString("utf8"))) throw new Error(CREDENTIAL_REFUSED);
    return `Basic ${secret}`;
  }
  return `${type === "splunk_hec" ? "Splunk" : "Bearer"} ${secret}`;
}

function refuseCredentialCopies(type: ConnectorChannel["type"], secret: string, url: URL, body: string): void {
  const credentials = [secret];
  if (type === "jira") {
    const account = Buffer.from(secret, "base64").toString("utf8");
    credentials.push(account.slice(account.indexOf(":") + 1));
  }
  for (const value of credentials) {
    if (body.includes(JSON.stringify(value).slice(1, -1)) || (!hasPrivateAddress(type)
      && (url.href.includes(value) || url.href.includes(encodeURIComponent(value))))) throw new Error(CREDENTIAL_REFUSED);
  }
}

function wireHeaders(input: Record<string, string>, credential: string | undefined): Record<string, string> {
  const headers = { "content-type": "application/json", accept: "application/json" } as Record<string, string>;
  const proof = {
    "x-amc-webhook-delivery-id": /^[A-Za-z0-9_-]{1,100}$/,
    "x-amc-webhook-attempt": /^\d{1,2}$/,
    "x-amc-webhook-timestamp": /^\d{1,16}$/,
    "x-amc-webhook-signature": /^sha256=[a-f0-9]{64}$/,
    "x-amc-channel-id": /^[A-Za-z0-9_.-]{1,100}$/,
    "x-amc-ordered-sequence": /^\d{1,16}$/
  };
  for (const [name, pattern] of Object.entries(proof)) {
    const value = input[name];
    if (typeof value === "string" && pattern.test(value)) headers[name] = value;
  }
  if (credential !== undefined) headers.authorization = credential;
  return headers;
}

function admittedHosts(workspace: string, destination: URL): readonly string[] {
  try {
    checkScopedEgress(workspace, "callback", destination.href, { dataClasses: null, purpose: null });
    const compiled = loadActiveCompiledPolicy(workspace);
    const host = canonicalHost(destination.hostname);
    return compiled?.runtimePolicy.egress.allowHosts ?? [host];
  } catch { throw new Error(EGRESS_REFUSED); }
}

async function readReply(response: NodeJS.ReadableStream & { statusCode?: number }): Promise<WebhookHttpResponse> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > MAX_REPLY_BYTES) throw new Error(RESPONSE_TOO_LARGE);
    chunks.push(buffer);
  }
  return { status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") };
}

function pinnedSend(input: WireRequest): Promise<WebhookHttpResponse> {
  return new Promise((resolve, reject) => {
    let acknowledged: number | undefined;
    const failed = (error: unknown) => {
      if (acknowledged !== undefined) resolve({ status: acknowledged, body: "" });
      else reject(error);
    };
    // Fresh socket and one approved DNS result set. node:https never follows a redirect.
    const request = httpsRequest(input.url, {
      method: input.method, rejectUnauthorized: true, ...wayOut(input.url.protocol, input),
      ca: connectorCas(input.ca),
      signal: AbortSignal.timeout(input.timeoutMs),
      headers: { ...input.headers, "content-length": String(Buffer.byteLength(input.body)) }
    }, response => {
      const status = response.statusCode ?? 0;
      if (input.ticketCreate && isAcceptedResponse(status)) acknowledged = status;
      void readReply(response).then(resolve, failed);
    });
    request.once("error", failed);
    request.end(input.body);
  });
}

function connectorCas(organizationCa?: string): string[] {
  const system = tls.getCACertificates?.("system") ?? [];
  // The store of a computer may hold only what somebody added there, so it counts beside the usual public list.
  return [...tls.rootCertificates, ...system, ...namedCertificates(), ...(organizationCa ? [organizationCa] : [])];
}

function transportError(error: unknown): Error {
  if (error instanceof Error && error.message === RESPONSE_TOO_LARGE) return new Error(RESPONSE_TOO_LARGE);
  // The proxy of the company said no: nothing was sent.
  if ((error as { code?: unknown } | null)?.code === "ERR_PROXY_TUNNEL") return new Error("TRANSPORT_CONNECTION_REFUSED");
  const normalized = normalizeWebhookDeliveryError(error);
  const publicCodes = ["TRANSPORT_TIMEOUT", "TRANSPORT_DNS_ERROR", "TRANSPORT_CONNECTION_REFUSED", "TRANSPORT_CONNECTION_RESET", "TRANSPORT_TLS_ERROR"];
  return new Error(publicCodes.includes(normalized) ? normalized : "TRANSPORT_ERROR");
}

function isAcceptedResponse(status: number): boolean {
  return status >= 200 && status < 300;
}

function checkReply(type: ConnectorChannel["type"], response: WebhookHttpResponse, ticketCreate: boolean): WebhookHttpResponse {
  if (!Number.isInteger(response.status) || response.status < 100 || response.status > 599) throw new Error(RESPONSE_REFUSED);
  const accepted = isAcceptedResponse(response.status);
  if (Buffer.byteLength(response.body) > MAX_REPLY_BYTES) {
    if (ticketCreate && accepted) return { status: response.status, body: "" };
    throw new Error(RESPONSE_TOO_LARGE);
  }
  if (!accepted) return { status: response.status, body: "" };
  if (type === "jira" || type === "servicenow") return response;
  if (type === "splunk_hec") {
    let result: { code?: number } | null;
    try { result = JSON.parse(response.body); } catch { throw new Error(RESPONSE_REFUSED); }
    if (result?.code !== 0) throw new Error(RESPONSE_REFUSED);
  }
  return { status: response.status, body: "" };
}

export async function sendConnectorRequest(input: ConnectorDelivery, dependencies: Dependencies = {}): Promise<WebhookHttpResponse> {
  const { workspace, channel, request, timeoutMs, beforeSend } = input;
  const type = channel.type, { method, body } = request;
  const configured = signedDestination(channel);
  const secret = boundCredential(channel, configured.origin, input.secret);
  const signed = credentialDestination(channel, configured, secret);
  const url = httpsDestination(request.url, hasPrivateAddress(type));
  if (url.origin !== signed.origin || ((hasPrivateAddress(type) || type === "https_json") && url.href !== signed.href)
    || (method !== "POST" && method !== "PATCH")) throw new Error(DESTINATION_REFUSED);
  const headers = wireHeaders(request.headers, authorization(type, secret));
  refuseCredentialCopies(type, secret, url, body);
  const hosts = admittedHosts(workspace, url);
  const check = await checkWayOut(url.hostname, url.port || 443, { allowHosts: hosts }, dependencies.resolve);
  if (!check.decision.allowed || check.addresses.some(isNonPublicAddress)) throw new Error(EGRESS_REFUSED);
  // DNS is an async boundary. Recheck policy and caller authority before opening the pinned socket.
  if (!decideEgress(url.hostname, check.addresses, { allowHosts: admittedHosts(workspace, url) }).allowed) throw new Error(EGRESS_REFUSED);
  beforeSend?.();
  recordUnchecked(check, url.hostname, url.port || 443, workspace);
  const ticketCreate = method === "POST" && ((type === "jira" && url.pathname === "/rest/api/3/issue")
    || (type === "servicenow" && url.pathname === "/api/now/table/incident"));
  let response: WebhookHttpResponse;
  try { response = await (dependencies.send ?? pinnedSend)({ url, addresses: check.addresses, ...(check.throughProxy ? { throughProxy: true } : {}), method, body, headers, timeoutMs, ca: channel.ca, ticketCreate }); }
  catch (error) { throw transportError(error); }
  return checkReply(type, response, ticketCreate);
}
