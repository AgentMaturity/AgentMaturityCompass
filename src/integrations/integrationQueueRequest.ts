import { sha256Hex } from "../utils/hash.js";
import type { IntegrationQueueRow } from "./integrationDeliveryQueue.js";
import { loadIntegrationsConfig, resolveSecretRef, verifyIntegrationsConfigSignature } from "./integrationStore.js";

function parseHeaders(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function buildLegacyDeliveryRequest(params: {
  workspace: string;
  row: IntegrationQueueRow;
}): {
  url: string;
  secret: string;
  headers: Record<string, string>;
} {
  const signature = verifyIntegrationsConfigSignature(params.workspace);
  if (!signature.valid) {
    throw new Error("integrations config invalid");
  }
  const channel = loadIntegrationsConfig(params.workspace).integrations.channels.find(
    (candidate) => candidate.id === params.row.channel_id
  );
  if (!channel || !channel.enabled || channel.type !== params.row.channel_type) {
    throw new Error("integration channel configuration missing or disabled");
  }
  const headers: Record<string, string> = {
    ...parseHeaders(params.row.extra_headers_json),
    "x-amc-channel-id": params.row.channel_id
  };
  if (typeof params.row.ordered_sequence === "number") {
    headers["x-amc-ordered-sequence"] = String(params.row.ordered_sequence);
  }

  if (channel.type === "webhook") {
    const secret = resolveSecretRef(params.workspace, channel.secretRef);
    if (!secret || secret.trim().length === 0) {
      throw new Error("missing webhook secret");
    }
    return {
      url: channel.url,
      secret: secret.trim(),
      headers
    };
  }

  if (channel.type !== "slack_webhook") throw new Error("integration channel configuration missing or disabled");
  const url = resolveSecretRef(params.workspace, channel.webhookUrlRef);
  if (!url || url.trim().length === 0) {
    throw new Error("missing Slack webhook destination");
  }
  return {
    url: url.trim(),
    secret: sha256Hex(`${params.row.channel_id}:${params.row.event_name}`),
    headers
  };
}
