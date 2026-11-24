import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { defaultWebhookHttpClient } from "../src/integrations/webhookDelivery.js";
import { openIntegrationQueueDb } from "../src/integrations/integrationQueueDb.js";
import { initWorkspace } from "../src/workspace.js";
import { initIntegrationsConfig, integrationsConfigPath, signIntegrationsConfigAsync } from "../src/integrations/integrationStore.js";
import { dispatchApprovalIntegrationEvent, dispatchIntegrationEvent, dispatchIntegrationEventWithAuthority, drainDueIntegrationDeliveries, enqueueConnectorIntegrationEvent } from "../src/integrations/integrationDispatcher.js";
import { getIntegrationDeliveryStatusByQueueId, requeueIntegrationDeadLetters } from "../src/integrations/integrationDeliveryQueue.js";
import { verifyHexDigestAny } from "../src/crypto/keys.js";
import { getPurposeKeyHistory } from "../src/keys/signingKeys.js";
import { sha256Hex } from "../src/utils/hash.js";
import { integrationsDispatchCli, integrationsStatusCli, integrationsTestCli } from "../src/integrations/integrationsCli.js";
import { setMode } from "../src/mode/mode.js";
import { setVaultSecret } from "../src/vault/vault.js";

const wire = vi.hoisted(() => vi.fn());
vi.mock("../src/integrations/connectorTransport.js", () => ({
  resolveConnectorDestination: () => "https://jira.example.com/rest/api/3/issue",
  sendConnectorRequest: wire
}));
let root: string | undefined;

async function workspace(withSecret = true, approvalChannels = ["jira"]) {
  root = mkdtempSync(join(tmpdir(), "amc-c17-queue-"));
  const folder = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "example-isolated-connector-test-passphrase");
  initWorkspace({ workspacePath: folder, trustBoundaryMode: "isolated" });
  initIntegrationsConfig(folder);
  if (withSecret) setVaultSecret(folder, "integrations/jira/credential", JSON.stringify({
    origin: "https://jira.example.com", value: "ZGVtb0BleGFtcGxlLmNvbTp0b2tlbg=="
  }));
  const path = integrationsConfigPath(folder);
  const config = YAML.parse(readFileSync(path, "utf8"));
  config.integrations.channels.push({
    id: "jira", type: "jira", enabled: true, url: "https://jira.example.com", secretRef: "vault:integrations/jira/credential",
    linkBaseUrl: "https://amc.example.com", projectKey: "AMC", issueTypeId: "10001",
    delivery: { ordered: true, recordDeadLetters: true, maxRounds: 2, retry: { maxAttempts: 1, initialBackoffMs: 1, maxBackoffMs: 1 } }
  });
  config.integrations.routing.APPROVAL_REQUEST_CREATED = approvalChannels;
  config.integrations.routing.APPROVAL_DECISION_RECORDED = ["jira"];
  writeFileSync(path, YAML.stringify(config));
  await signIntegrationsConfigAsync(folder);
  return folder;
}

function approval(workspace: string, eventName = "APPROVAL_REQUEST_CREATED") {
  return { workspace, eventName, agentId: "approval", summary: "PLANTED_PROMPT_MARKER",
    details: { approvalRequestId: "apprreq_12345678901234567890123456789012", requestDigestSha256: "a".repeat(64), status: "PENDING", prompt: "PLANTED_PROMPT_MARKER" } };
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
  wire.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test("approval publication can return a signed queue entry before the HTTP transport runs", async () => {
  const folder = await workspace();
  wire.mockResolvedValue({ status: 201, body: '{"key":"AMC-123"}' });
  const first = await dispatchApprovalIntegrationEvent(approval(folder));
  expect(first.queued).toHaveLength(1);
  expect(wire).not.toHaveBeenCalled();
  const result = await drainDueIntegrationDeliveries({ workspace: folder });
  expect(result.processed).toMatchObject([{ state: "DELIVERED", lastHttpStatus: 201 }]);
  expect(wire.mock.calls[0][0].request.body).not.toContain("PLANTED_PROMPT_MARKER");
  const followup = await dispatchApprovalIntegrationEvent(approval(folder, "APPROVAL_DECISION_RECORDED"));
  expect(followup.queued).toHaveLength(1);
  wire.mockResolvedValue({ status: 201, body: "" });
  await drainDueIntegrationDeliveries({ workspace: folder });
  expect(wire.mock.calls[1][0].request.url).toBe("https://jira.example.com/rest/api/3/issue/AMC-123/comment");
  const db = openIntegrationQueueDb(folder);
  try {
    db.exec(`UPDATE integration_connector_attempts SET record_json = json_set(record_json, '$.resourceId', 'AMC-999') WHERE has_resource = 1`);
  } finally {
    db.close();
  }
  await dispatchApprovalIntegrationEvent(approval(folder, "APPROVAL_DECISION_RECORDED"));
  const denied = await drainDueIntegrationDeliveries({ workspace: folder });
  expect(denied.processed).toMatchObject([{ state: "PENDING", lastError: "DELIVERY_ATTEMPT_INVALID" }]);
  expect(wire).toHaveBeenCalledTimes(2);
});

test("failed connector attempts back off, end in dead letters and omit vendor text", async () => {
  const folder = await workspace();
  wire.mockResolvedValue({ status: 503, body: "PLANTED_VENDOR_SECRET" });
  const first = await dispatchApprovalIntegrationEvent(approval(folder));
  const queued = first.queued[0]!;
  const at = Date.now() + 1000;
  const failed = await drainDueIntegrationDeliveries({ workspace: folder, nowTs: at });
  expect(failed.processed).toMatchObject([{ state: "PENDING", attemptRound: 1, lastHttpStatus: 503 }]);
  const beforeDue = await drainDueIntegrationDeliveries({ workspace: folder, nowTs: at + 1 });
  expect(beforeDue.processed).toEqual([]);
  const restoreBeforeQueueCommit = openIntegrationQueueDb(folder);
  try {
    restoreBeforeQueueCommit.prepare("UPDATE integration_delivery_queue SET attempt_round = 0, next_attempt_ts = ? WHERE queue_id = ?")
      .run(at, queued.queueId);
  } finally {
    restoreBeforeQueueCommit.close();
  }
  const recovered = await drainDueIntegrationDeliveries({ workspace: folder, nowTs: at });
  expect(recovered.processed).toMatchObject([{ state: "PENDING", attemptRound: 1, lastHttpStatus: 503 }]);
  expect(wire).toHaveBeenCalledTimes(1);

  const terminal = await drainDueIntegrationDeliveries({ workspace: folder, nowTs: at + 60_000 });
  expect(terminal.processed).toMatchObject([{ state: "DEAD_LETTER", attemptRound: 2, lastHttpStatus: 503 }]);
  const status = getIntegrationDeliveryStatusByQueueId(folder, queued.queueId);
  expect(JSON.stringify(status)).not.toContain("PLANTED_VENDOR_SECRET");
  const db = openIntegrationQueueDb(folder);
  try {
    const rows = db.prepare("SELECT record_json, signature FROM integration_connector_attempts ORDER BY round").all() as
      Array<{ record_json: string; signature: string }>;
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain("PLANTED_VENDOR_SECRET");
    const keys = getPurposeKeyHistory(folder, "artifact-seal");
    for (const row of rows) expect(verifyHexDigestAny(sha256Hex(row.record_json), row.signature, keys)).toBe(true);
    expect(JSON.parse(rows[0]!.record_json)).toMatchObject({ requestSha256: sha256Hex(wire.mock.calls[0][0].request.body), status: 503 });
  } finally {
    db.close();
  }
  const next = at + 61_000;
  expect(requeueIntegrationDeadLetters({ workspace: folder, nowTs: next }).queueIds).toEqual([queued.queueId]);
  wire.mockResolvedValue({ status: 201, body: '{"key":"AMC-456"}' });
  expect((await drainDueIntegrationDeliveries({ workspace: folder, nowTs: next })).processed)
    .toMatchObject([{ state: "DELIVERED", attemptRound: 1 }]);
  expect(wire).toHaveBeenCalledTimes(3);
});

test("a missing vault credential records a refused attempt without contacting the host", async () => {
  const folder = await workspace(false);
  await dispatchApprovalIntegrationEvent(approval(folder));
  const result = await drainDueIntegrationDeliveries({ workspace: folder });
  expect(result.processed).toMatchObject([{ state: "PENDING", lastError: "DELIVERY_CREDENTIAL_MISSING" }]);
  expect(wire).not.toHaveBeenCalled();
  const db = openIntegrationQueueDb(folder);
  try {
    const row = db.prepare("SELECT record_json FROM integration_connector_attempts").get() as { record_json: string };
    expect(JSON.parse(row.record_json)).toMatchObject({ status: null, error: "DELIVERY_CREDENTIAL_MISSING" });
  } finally {
    db.close();
  }
});

test("legacy webhook and Slack paths still use the shared client", async () => {
  const folder = await workspace();
  const path = integrationsConfigPath(folder);
  const config = YAML.parse(readFileSync(path, "utf8"));
  const slack = config.integrations.channels.find((channel: { id: string }) => channel.id === "ops-slack");
  slack.enabled = true;
  slack.delivery = { ordered: false };
  config.integrations.routing.INCIDENT_CREATED = ["ops-webhook", "ops-slack"];
  writeFileSync(path, YAML.stringify(config));
  await signIntegrationsConfigAsync(folder);
  setVaultSecret(folder, "integrations/ops-slack-webhook", "https://hooks.example.com/test");
  const post = vi.spyOn(defaultWebhookHttpClient, "post").mockResolvedValue({ status: 200, body: "" });
  const result = await dispatchIntegrationEvent({ workspace: folder, eventName: "INCIDENT_CREATED", agentId: "system", summary: "fixture event" });
  expect(result.dispatched.map(row => row.channelId)).toEqual(["ops-webhook", "ops-slack"]);
  expect(post.mock.calls.map(([request]) => request.headers["x-amc-channel-id"])).toEqual(["ops-webhook", "ops-slack"]);
  expect(wire).not.toHaveBeenCalled();
});

test.each(["unreadable JSON", '{"key":"OTHER-123"}'])("accepts a Jira create with 2xx and unusable response %s exactly once", async body => {
  const folder = await workspace();
  wire.mockResolvedValue({ status: 201, body });
  const staged = await dispatchApprovalIntegrationEvent(approval(folder));
  const queueId = staged.queued[0]!.queueId;
  const result = await drainDueIntegrationDeliveries({ workspace: folder });
  expect(result.processed).toMatchObject([{ state: "DELIVERED", lastHttpStatus: 201 }]);
  const request = wire.mock.calls[0]?.[0].request;
  const deliveryId = `int_${queueId}`;
  expect(request.headers["x-amc-webhook-delivery-id"]).toBe(deliveryId);
  expect(JSON.parse(request.body)).toMatchObject({ fields: { labels: [deliveryId] } });
  expect(wire).toHaveBeenCalledTimes(1);

  const follow = await dispatchApprovalIntegrationEvent(approval(folder, "APPROVAL_DECISION_RECORDED"));
  const outcome = await drainDueIntegrationDeliveries({ workspace: folder });
  expect(outcome.processed).toMatchObject([{ queueId: follow.queued[0]!.queueId, state: "DEAD_LETTER",
    attemptRound: 1, lastError: "DELIVERY_CONNECTOR_RESOURCE_REQUIRED" }]);
  await drainDueIntegrationDeliveries({ workspace: folder, nowTs: Date.now() + 600_000 });
  expect(wire).toHaveBeenCalledTimes(1);
  const db = openIntegrationQueueDb(folder);
  try {
    const records = (db.prepare("SELECT record_json FROM integration_connector_attempts ORDER BY rowid").all() as
      Array<{ record_json: string }>).map(row => JSON.parse(row.record_json));
    expect(records).toMatchObject([
      { queueId, status: 201, resourceId: null, error: null, outcome: "delivered-without-resource" },
      { queueId: follow.queued[0]!.queueId, status: null, resourceId: null,
        error: "DELIVERY_CONNECTOR_RESOURCE_REQUIRED", outcome: "skipped" }
    ]);
  } finally { db.close(); }
});

test("agent mode refuses manual connector dispatch and test but still delivers configured webhooks", async () => {
  const folder = await workspace();
  wire.mockResolvedValue({ status: 201, body: '{"key":"AMC-123"}' });
  setMode(folder, "agent");
  await expect(integrationsDispatchCli(approval(folder))).rejects.toThrow(/owner mode/i);
  await expect(dispatchIntegrationEventWithAuthority(approval(folder), () => {})).rejects.toMatchObject({
    cause: expect.objectContaining({ message: expect.stringMatching(/owner mode/i) })
  });
  await expect(integrationsTestCli({ workspace: folder, channelId: "jira" })).rejects.toThrow(/owner mode/i);
  const post = vi.spyOn(defaultWebhookHttpClient, "post").mockResolvedValue({ status: 200, body: "" });
  const result = await integrationsTestCli({ workspace: folder, channelId: "ops-webhook" });
  expect(result.dispatched).toMatchObject([{ channelId: "ops-webhook" }]);
  expect(post).toHaveBeenCalledTimes(1);

  setMode(folder, "owner");
  const path = integrationsConfigPath(folder);
  const config = YAML.parse(readFileSync(path, "utf8"));
  config.integrations.routing.APPROVAL_REQUEST_CREATED.push("ops-webhook");
  writeFileSync(path, YAML.stringify(config));
  await signIntegrationsConfigAsync(folder);
  setMode(folder, "agent");
  const mixed = await integrationsDispatchCli(approval(folder));
  expect(mixed.dispatched).toMatchObject([{ channelId: "ops-webhook" }]);
  expect(mixed.skipped).toEqual(["jira:owner-mode-required"]);
  expect(post).toHaveBeenCalledTimes(2);

  const queued = await enqueueConnectorIntegrationEvent(approval(folder));
  expect(queued.queued).toMatchObject([{ channelId: "jira" }]);
  expect(post).toHaveBeenCalledTimes(2);
  expect(wire).not.toHaveBeenCalled();
});

const workspaceModes = ["agent", "owner"] as const;

test.each(workspaceModes)("standard dispatch in %s mode drops connectors and preserves the mixed route's webhook", async mode => {
  const folder = await workspace(true, ["jira", "ops-webhook"]);
  setMode(folder, mode);
  const post = vi.spyOn(defaultWebhookHttpClient, "post").mockResolvedValue({ status: 200, body: "" });
  wire.mockResolvedValue({ status: 201, body: '{"key":"AMC-123"}' });

  const dispatched = await dispatchIntegrationEvent(approval(folder));
  expect(dispatched.dispatched.map(row => row.channelId)).toEqual(["ops-webhook"]);
  expect(dispatched.queued).toEqual([]);
  expect(post).toHaveBeenCalledOnce();
  expect(wire).not.toHaveBeenCalled();
  const db = openIntegrationQueueDb(folder);
  try {
    expect(db.prepare("SELECT channel_id FROM integration_delivery_queue ORDER BY seq").all()).toEqual([{ channel_id: "ops-webhook" }]);
  } finally {
    db.close();
  }

  const queued = await enqueueConnectorIntegrationEvent(approval(folder));
  expect(queued.queued.map(row => row.channelId)).toEqual(["jira"]);
  expect(wire).not.toHaveBeenCalled();
  const drained = await drainDueIntegrationDeliveries({ workspace: folder });
  expect(drained.processed).toMatchObject([{ channelId: "jira", state: "DELIVERED" }]);
  expect(wire).toHaveBeenCalledOnce();
  expect(post).toHaveBeenCalledOnce();
});

test.each(workspaceModes)("standard dispatch in %s mode refuses an explicitly selected connector", async mode => {
  const folder = await workspace(true, ["jira", "ops-webhook"]);
  setMode(folder, mode);
  const post = vi.spyOn(defaultWebhookHttpClient, "post").mockResolvedValue({ status: 200, body: "" });
  wire.mockResolvedValue({ status: 201, body: '{"key":"AMC-123"}' });

  await expect(dispatchIntegrationEvent({ ...approval(folder), forceChannelId: "jira" }))
    .rejects.toThrow("Connector channels require a signed source event or an owner-mode integration command.");
  const db = openIntegrationQueueDb(folder);
  try {
    expect(db.prepare("SELECT channel_id FROM integration_delivery_queue").all()).toEqual([]);
  } finally {
    db.close();
  }
  expect(post).not.toHaveBeenCalled();
  expect(wire).not.toHaveBeenCalled();
});

test("vendor failures cannot persist a planted vault credential in attempts, dead letters or status", async () => {
  const folder = await workspace();
  const encoded = Buffer.from("demo@example.com:fixture-plant-token").toString("base64");
  setVaultSecret(folder, "integrations/jira/credential", JSON.stringify({ origin: "https://jira.example.com", value: encoded }));
  wire.mockRejectedValue(new Error(`remote echoed fixture-plant-token and ${encoded}`));
  const initial = await dispatchApprovalIntegrationEvent(approval(folder));
  const now = Date.now() + 1000;
  await drainDueIntegrationDeliveries({ workspace: folder, nowTs: now });
  await drainDueIntegrationDeliveries({ workspace: folder, nowTs: now + 60_000 });
  const status = integrationsStatusCli(folder);
  expect(status.queueDeadLetters).toMatchObject([{ queueId: initial.queued[0]!.queueId, lastError: "TRANSPORT_ERROR" }]);
  expect(status.unresolvedDeadLetters).toMatchObject([{ channelId: "jira", error: "TRANSPORT_ERROR" }]);
  const db = openIntegrationQueueDb(folder);
  try {
    const records = db.prepare("SELECT record_json, signature FROM integration_connector_attempts").all();
    expect(records).toHaveLength(2);
    const persisted = JSON.stringify({ status, records });
    expect(persisted).not.toContain("fixture-plant-token");
    expect(persisted).not.toContain(encoded);
  } finally { db.close(); }
});
