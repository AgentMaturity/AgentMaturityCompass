import type Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { getVaultSecretReadOnly } from "../vault/vault.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { buildConnectorRequest, CONNECTOR_RESOURCE_REQUIRED, connectorMetadataSchema, isConnectorFollowup, isConnectorResourceId, type ConnectorMetadata } from "./connectorAdapters.js";
import { findConnectorResource, prepareConnectorAttemptWriter, readConnectorAttempt } from "./connectorAttempts.js";
import { resolveConnectorDestination, sendConnectorRequest } from "./connectorTransport.js";
import type { IntegrationQueueRow } from "./integrationDeliveryQueue.js";
import { hasPrivateAddress, isConnectorSecretRef, type ConnectorChannel } from "./integrationSchema.js";
import { resolveSecretRef } from "./integrationStore.js";
import { normalizeWebhookDeliveryError, type WebhookHttpClient } from "./webhookDelivery.js";

const stagedEvent = z.object({ targetKey: z.string().regex(/^[0-9a-f]{64}$/), metadata: connectorMetadataSchema }).strict();

function connectorTargetKey(channel: ConnectorChannel): string {
  const { delivery: _delivery, enabled: _enabled, ...target } = channel;
  return sha256Hex(canonicalize(target));
}

export function stageConnectorEvent(channel: ConnectorChannel, metadata: ConnectorMetadata): string {
  return canonicalize({ targetKey: connectorTargetKey(channel), metadata });
}

function responseResourceId(channel: ConnectorChannel, body: string): string | null {
  try {
    const json = JSON.parse(body) as { key?: unknown; result?: { sys_id?: unknown } } | null;
    const id = channel.type === "jira" ? json?.key : json?.result?.sys_id;
    return isConnectorResourceId(channel, id) ? id : null;
  } catch {
    return null; // HTTP acceptance stands even when the provider's identifier cannot be read.
  }
}

type ConnectorSend = {
  workspace: string; channel: ConnectorChannel; request: ReturnType<typeof buildConnectorRequest> | null;
  secret: string | null; assertCurrent: () => void;
};
type ConnectorOutcome = {
  status: number | null; error: string | null; resourceId: string | null;
  outcome?: "skipped" | "delivered-without-resource";
};

async function sendConnectorAttempt(input: ConnectorSend, headers: Record<string, string>, timeoutMs: number,
  createsResource: boolean): Promise<ConnectorOutcome> {
  const { workspace, channel, request, secret, assertCurrent } = input;
  if (!request) return { status: null, error: CONNECTOR_RESOURCE_REQUIRED, resourceId: null, outcome: "skipped" };
  try {
    if (!secret?.trim()) throw new Error("DELIVERY_CREDENTIAL_MISSING");
    const url = hasPrivateAddress(channel.type) ? resolveConnectorDestination(channel, secret) : request.url;
    const response = await sendConnectorRequest({ workspace, channel, request: { ...request, url, headers: { ...request.headers, ...headers } },
      secret, timeoutMs, beforeSend: assertCurrent });
    const acceptedCreate = createsResource && response.status >= 200 && response.status < 300;
    const resourceId = acceptedCreate ? responseResourceId(channel, response.body) : null;
    return { status: response.status, error: null, resourceId,
      ...(acceptedCreate && resourceId === null ? { outcome: "delivered-without-resource" as const } : {}) };
  } catch (cause) {
    return { status: null, error: normalizeWebhookDeliveryError(cause), resourceId: null };
  }
}

function connectorClient(input: ConnectorSend & {
  database: Database.Database; row: IntegrationQueueRow; now: () => number; targetKey: string; metadata: ConnectorMetadata;
}): WebhookHttpClient {
  const { workspace, channel, database, row, now, assertCurrent, targetKey, metadata, request } = input;
  const finish = prepareConnectorAttemptWriter(workspace, database, assertCurrent);
  const requestSha256 = sha256Hex(request?.body ?? "");
  const createsResource = !isConnectorFollowup(metadata.eventName) && (channel.type === "jira" || channel.type === "servicenow");
  return { async post({ headers, timeoutMs }) {
    assertCurrent();
    const key = { targetKey, requestSha256, queueId: row.queue_id, generation: row.connector_generation ?? 0, round: row.attempt_round + 1,
      attempt: Number(headers["x-amc-webhook-attempt"]) };
    const previous = readConnectorAttempt(workspace, database, key);
    if (previous !== null) {
      if (previous.status === null) throw new Error(previous.error ?? "DELIVERY_ATTEMPT_INVALID");
      return { status: previous.status, body: "" };
    }
    const startedTs = now();
    const result = await sendConnectorAttempt(input, headers, timeoutMs, createsResource);
    await finish({ ...key, ...result, subjectId: metadata.subjectId, startedTs, completedTs: now() });
    if (result.status === null) throw new Error(result.error ?? "DELIVERY_ATTEMPT_INVALID");
    return { status: result.status, body: "" };
  } };
}

export function prepareConnectorQueueRequest(input: {
  workspace: string; database: Database.Database; row: IntegrationQueueRow;
  channel: ConnectorChannel; now: () => number; assertCurrent: () => void;
}) {
  const { workspace, database, row, channel, assertCurrent } = input;
  assertCurrent();
  if (row.payload_body.length > 8192) throw new Error("DELIVERY_QUEUE_BINDING_INVALID");
  const { targetKey, metadata } = stagedEvent.parse(JSON.parse(row.payload_body));
  if (targetKey !== connectorTargetKey(channel) || metadata.eventName !== row.event_name) {
    throw new Error("DELIVERY_CONNECTOR_TARGET_CHANGED");
  }
  const followup = isConnectorFollowup(metadata.eventName) && (channel.type === "jira" || channel.type === "servicenow");
  const resourceId = followup ? findConnectorResource(workspace, database, targetKey, metadata.subjectId) : undefined;
  const request = followup && resourceId === undefined ? null
    : buildConnectorRequest(channel, metadata, resourceId, `int_${row.queue_id}`);
  let secret: string | null = null;
  if (!isConnectorSecretRef(channel.id, channel.secretRef)) throw new Error("DELIVERY_CONNECTOR_CREDENTIAL_REFUSED");
  if (request) {
    try { secret = resolveSecretRef(workspace, channel.secretRef, channel.id); }
    catch { secret = null; } // The attempt records a scrubbed credential refusal and follows the normal backoff.
  }
  const checkCurrent = () => {
    assertCurrent();
    if (secret !== null && getVaultSecretReadOnly(workspace, channel.secretRef.slice(6)) !== secret) {
      throw new Error("DELIVERY_CREDENTIAL_CHANGED");
    }
  };
  return {
    url: request?.url ?? channel.url,
    payload: request?.body ?? "",
    headers: { "x-amc-channel-id": row.channel_id,
      ...(row.ordered_sequence === null ? {} : { "x-amc-ordered-sequence": String(row.ordered_sequence) }) },
    secret: randomBytes(32).toString("hex"),
    client: connectorClient({ ...input, targetKey, metadata, request, secret, assertCurrent: checkCurrent })
  };
}
