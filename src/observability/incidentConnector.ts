import { getMode } from "../mode/mode.js";
import { captureIntegrationConfiguration } from "../integrations/integrationQueueEnqueue.js";
import { sendConnectorRequest } from "../integrations/connectorTransport.js";
import { getVaultSecretReadOnly } from "../vault/vault.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";

export type IncidentTransport = Parameters<typeof sendConnectorRequest>[1];

export function incidentConnector(workspace: string, channelId: string) {
  if (getMode(workspace) !== "owner")
    throw Error("External incident delivery requires workspace owner mode.");
  const capture = captureIntegrationConfiguration(workspace);
  capture.assertConnectorCurrent();
  const matches = capture.config.integrations.channels.filter((c) => c.id === channelId);
  const channel = matches[0];
  if (matches.length !== 1 || channel?.type !== "https_json" || !channel.enabled)
    throw Error("Select one enabled HTTPS JSON connector in the signed integration settings.");
  return {
    channel,
    bindingSha256: sha256Hex(canonicalize(channel)),
    assertCurrent: capture.assertConnectorCurrent,
  };
}

export async function sendIncidentNotice(
  workspace: string,
  destination: ReturnType<typeof incidentConnector>,
  key: string,
  notice: string,
  beforeSend: () => void,
  transport?: IncidentTransport
) {
  const { channel } = destination;
  const readCredential = () => getVaultSecretReadOnly(workspace, channel.secretRef.slice("vault:".length));
  const secret = readCredential();
  if (!secret) throw Error("Incident provider credential is unavailable.");
  return sendConnectorRequest(
    {
      workspace,
      channel,
      secret,
      timeoutMs: Math.min(10000, channel.delivery?.retry.timeoutMs ?? 10000),
      request: {
        method: "POST",
        url: channel.url,
        body: notice,
        headers: { "x-amc-webhook-delivery-id": key, "x-amc-channel-id": channel.id },
      },
      beforeSend: () => {
        beforeSend();
        if (getMode(workspace) !== "owner") throw Error("Workspace mode changed.");
        destination.assertCurrent();
        if (readCredential() !== secret) throw Error("Incident provider credential changed.");
      },
    },
    transport
  );
}
