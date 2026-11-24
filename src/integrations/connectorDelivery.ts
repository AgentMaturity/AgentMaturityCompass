import type Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { getVaultSecretReadOnly } from "../vault/vault.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { buildConnectorRequest, connectorMetadataSchema, isConnectorFollowup, isConnectorResourceId, type ConnectorMetadata } from "./connectorAdapters.js";
import { findConnectorResource, prepareConnectorAttemptWriter, readConnectorAttempt } from "./connectorAttempts.js";
import { resolveConnectorDestination, sendConnectorRequest } from "./connectorTransport.js";
import type { IntegrationQueueRow } from "./integrationDeliveryQueue.js";
import type { ConnectorChannel } from "./integrationSchema.js";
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

function responseResourceId(channel: ConnectorChannel, body: string): string {
  try {
    const json = JSON.parse(body) as { key?: unknown; result?: { sys_id?: unknown } };
    const id = channel.type === "jira" ? json.key : json.result?.sys_id;
    if (isConnectorResourceId(channel, id)) return id;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw new Error("DELIVERY_RESPONSE_INVALID");
  }
  throw new Error("DELIVERY_RESPONSE_INVALID");
}

function connectorClient(input: {
  workspace: string; channel: ConnectorChannel; database: Database.Database; row: IntegrationQueueRow;
  now: () => number; assertCurrent: () => void; targetKey: string; metadata: ConnectorMetadata;
  request: ReturnType<typeof buildConnectorRequest>; secret: string | null;
}): WebhookHttpClient {
  const { workspace, channel, database, row, now, assertCurrent, targetKey, metadata, request, secret } = input;
  const finish = prepareConnectorAttemptWriter(workspace, database, assertCurrent);
  const requestSha256 = sha256Hex(request.body);
  const willCreateResource = metadata.subjectId !== null && !isConnectorFollowup(metadata.eventName)
    && (channel.type === "jira" || channel.type === "servicenow");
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
    let status: number | null = null, error: string | null = null, resourceId: string | null = null;
    try {
      if (!secret?.trim()) throw new Error("DELIVERY_CREDENTIAL_MISSING");
      const destination = channel.type === "teams" ? { ...request, url: resolveConnectorDestination(channel, secret) } : request;
      const response = await sendConnectorRequest({ workspace, channel, request: destination, secret, timeoutMs, beforeSend: assertCurrent });
      if (willCreateResource && response.status >= 200 && response.status < 300) resourceId = responseResourceId(channel, response.body);
      status = response.status;
    } catch (cause) {
      error = normalizeWebhookDeliveryError(cause);
    }
    await finish({ ...key, subjectId: metadata.subjectId, startedTs, completedTs: now(), status, error, resourceId });
    if (status === null) throw new Error(error ?? "DELIVERY_ATTEMPT_INVALID");
    return { status, body: "" };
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
  const resourceId = isConnectorFollowup(metadata.eventName) && (channel.type === "jira" || channel.type === "servicenow")
    ? findConnectorResource(workspace, database, targetKey, metadata.subjectId) : undefined;
  const request = buildConnectorRequest(channel, metadata, resourceId);
  let secret: string | null;
  try { secret = resolveSecretRef(workspace, channel.secretRef); }
  catch { secret = null; } // The attempt records a scrubbed credential refusal and follows the normal backoff.
  const checkCurrent = () => {
    assertCurrent();
    if (secret !== null && getVaultSecretReadOnly(workspace, channel.secretRef.slice(6)) !== secret) {
      throw new Error("DELIVERY_CREDENTIAL_CHANGED");
    }
  };
  return {
    url: request.url,
    payload: request.body,
    secret: randomBytes(32).toString("hex"),
    client: connectorClient({ ...input, targetKey, metadata, request, secret, assertCurrent: checkCurrent })
  };
}
