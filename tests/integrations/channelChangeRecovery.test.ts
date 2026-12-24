import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { planChannel } from "../../src/integrations/channelChange.js";
import { channelRecovery, finishChannelWrite, startChannelWrite } from "../../src/integrations/channelRecovery.js";
import { enqueueIntegrationDeliveries } from "../../src/integrations/integrationDeliveryQueue.js";
import { openIntegrationQueueDb } from "../../src/integrations/integrationQueueDb.js";
import { exportIntegrationDeliverySnapshot, getIntegrationDeliveryStatusByQueueId, getIntegrationDeliveryStatusByQueueIds,
  integrationQueueStats, listDueIntegrationChannelIds, listIntegrationDeadLetters,
  listIntegrationDeliveriesNeedingFinalization } from "../../src/integrations/integrationQueueQueries.js";
import { integrationsConfigPath, loadVerifiedIntegrationsConfig } from "../../src/integrations/integrationStore.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { getVaultSecret, lockVault, setVaultSecret } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

const lookup = vi.hoisted(() => vi.fn(async () => [{ address: "20.1.2.3", family: 4 }]));
vi.mock("node:dns/promises", async original => ({ ...await original<typeof import("node:dns/promises")>(), lookup }));

const LOADED_MS = 120_000;
let root: string, workspace: string, path: string;
const slot = "integrations/desk/credential";
const check = () => undefined;
const preview = (input: unknown) => planChannel(workspace, input, randomUUID());
const add = (id = "desk") => ({ op: "add", id, events: ["INCIDENT_CREATED", "INCIDENT_CREATED"], test: false,
  address: "https://fixture.logic.azure.com/workflows/test/triggers/manual/paths/invoke?sig=" + randomUUID() });
const remove = { op: "remove", id: "desk" };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-channel-")));
  workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "operator"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  path = integrationsConfigPath(workspace);
  lookup.mockClear();
}, LOADED_MS);

afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

test("review hides the webhook and refuses invalid endpoints before DNS or storage", async () => {
  const request = add();
  const address = request.address;
  for (const bad of [" " + address, address + "#x", address.replace("https:", "http:"),
    address.replace(".com/", ".com:8443/"), address.replace("fixture.", "user@fixture."),
    address.replace(".com/", ".com.invalid/"), address.replace("/invoke", "/other"),
    address.split("?")[0]!, address + "&sig=duplicate"]) {
    expect(() => preview({ ...request, address: bad })).toThrow(/INPUT_INVALID/);
  }
  expect(() => preview({ ...request, linkBaseUrl: address })).toThrow(/INPUT_INVALID/);
  expect(() => preview(remove)).toThrow(/NOT_FOUND/);
  const plan = preview(request);
  expect(JSON.stringify(plan.display).includes(address.split("=")[1]!)).toBe(false);
  expect(plan.display).toMatchObject({ routedEvents: ["INCIDENT_CREATED"], test: false });
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
  await expect(plan.publish(check)).rejects.toThrow(/INPUT_INVALID/);
  expect(existsSync(path)).toBe(false);
  expect(getVaultSecret(workspace, slot)).toBeNull();
}, LOADED_MS);

test("event edits preserve other routes, reject stale reviews and cancel only the disconnected queue", async () => {
  const request = add();
  await expect(preview(request).publish(check)).resolves.toMatchObject({ enabled: true, test: null, removed: false });
  expect(getVaultSecret(workspace, slot)?.includes(request.address)).toBe(true);
  expect(readFileSync(path, "utf8").includes(request.address)).toBe(false);
  expect(() => preview(request)).toThrow(/INPUT_INVALID/);
  expect(() => preview(remove)).toThrow(/LAST_CHANNEL/);
  const disable = { op: "disable", id: "desk" };
  const old = preview(disable);
  await preview(add("other")).publish(check);
  await expect(old.publish(check)).rejects.toThrow(/REVIEW_CHANGED/);
  const event = { op: "event", id: "desk", event: "INCIDENT_CLOSED", on: true };
  await expect(preview(event).publish(check)).resolves.toMatchObject({ routedEvents: ["INCIDENT_CLOSED", "INCIDENT_CREATED"] });
  await preview({ ...event, event: "INCIDENT_CREATED", on: false }).publish(check);
  expect(loadVerifiedIntegrationsConfig(workspace).integrations.routing).toMatchObject({
    INCIDENT_CREATED: ["other"], INCIDENT_CLOSED: ["desk"]
  });

  const [first, second] = enqueueIntegrationDeliveries({ workspace, nowTs: 50,
    deliveries: ["desk", "other"].map(channelId => ({ channelId, channelType: "teams", eventName: "INCIDENT_CLOSED",
      agentId: "default", payloadBody: "{}" })) });
  expect(listDueIntegrationChannelIds({ workspace, nowTs: 49 })).toEqual([]);
  expect(listDueIntegrationChannelIds({ workspace, limit: 0 })).toEqual(["desk"]);
  await expect(preview(disable).publish(check)).resolves.toMatchObject({ enabled: false, removed: false });
  expect(getVaultSecret(workspace, slot)).toBeNull();
  expect(() => preview(event)).toThrow(/INPUT_INVALID/);
  expect(listDueIntegrationChannelIds({ workspace })).toEqual(["other"]);
  expect(integrationQueueStats(workspace)).toMatchObject({ deadLetter: 1, pending: 1, delivered: 0, oldestPendingTs: 50 });
  expect(listIntegrationDeadLetters(workspace, { channelId: "other" })).toEqual([]);
  expect(listIntegrationDeadLetters(workspace)).toMatchObject([{ channelId: "desk", lastError: "CHANNEL_REMOVED" }]);
  expect(listIntegrationDeliveriesNeedingFinalization(workspace)).toMatchObject([{ queueId: first!.queueId }]);
  expect(getIntegrationDeliveryStatusByQueueIds(workspace, [])).toEqual([]);
  expect(getIntegrationDeliveryStatusByQueueIds(workspace, [second!.queueId, first!.queueId]))
    .toMatchObject([{ state: "DEAD_LETTER" }, { state: "PENDING" }]);
  await expect(preview(remove).publish(check)).resolves.toMatchObject({ removed: true });
  expect(loadVerifiedIntegrationsConfig(workspace).integrations.channels.map(c => c.id)).toEqual(["other"]);
  expect(() => preview(add())).toThrow(/INPUT_INVALID/);
}, LOADED_MS);

test("recovery signs the reviewed settings after the signature write was interrupted", async () => {
  await preview(add()).publish(check);
  const old = readFileSync(path), oldSignature = readFileSync(path + ".sig");
  await preview({ op: "event", id: "desk", event: "GUARD_DENIED", on: true }).publish(check);
  const after = sha256Hex(readFileSync(path));
  writeFileSync(path + ".sig", oldSignature);
  startChannelWrite(workspace, { id: "desk", reviewId: randomUUID(), before: sha256Hex(old), oldSignature: sha256Hex(oldSignature),
    after, disconnect: false, added: null, detach: null });
  const recovery = preview(remove);
  expect(recovery.display).toMatchObject({ op: "recover", files: [{ operation: "sign" }] });
  expect(() => loadVerifiedIntegrationsConfig(workspace)).toThrow();
  await expect(recovery.publish(check)).resolves.toMatchObject({ recovered: true, saved: true, test: null });
  expect(loadVerifiedIntegrationsConfig(workspace).integrations.routing.GUARD_DENIED).toEqual(["desk"]);
  expect(channelRecovery(workspace)).toBeNull();
  await expect(recovery.publish(check)).rejects.toThrow(/REVIEW_CHANGED/);
}, LOADED_MS);

test("an interrupted addition removes only the unused credential that the owner reviewed", async () => {
  const unused = randomUUID(), replacement = randomUUID();
  const intent = { id: "desk", reviewId: randomUUID(), before: null, oldSignature: null,
    after: sha256Hex("planned"), disconnect: false, added: sha256Hex(unused), detach: null };
  startChannelWrite(workspace, intent);
  setVaultSecret(workspace, slot, replacement, null);
  const recovery = channelRecovery(workspace)!;
  expect(recovery.display).toMatchObject({ op: "recover", files: [{ operation: "check" }] });
  expect(() => finishChannelWrite(workspace, randomUUID(), check)).toThrow(/REVIEW_CHANGED/);
  await expect(recovery.publish(check)).rejects.toThrow(/WRITE_INCOMPLETE/);
  expect(getVaultSecret(workspace, slot) === replacement).toBe(true);
  setVaultSecret(workspace, slot, unused, replacement);
  await expect(recovery.publish(check)).resolves.toMatchObject({ recovered: true, saved: false });
  expect(getVaultSecret(workspace, slot)).toBeNull();
  expect(channelRecovery(workspace)).toBeNull();
  expect(() => finishChannelWrite(workspace, intent.reviewId, check)).toThrow(/WRITE_INCOMPLETE/);
}, LOADED_MS);

test("queue exports filter rows while preserving totals and tolerate malformed receipt data", () => {
  expect(getIntegrationDeliveryStatusByQueueId(workspace, "missing")).toBeNull();
  const rows = enqueueIntegrationDeliveries({ workspace, deliveries: ["a", "b", "c", "d"].map(channelId => ({
    channelId, channelType: "webhook", agentId: "default", payloadBody: "{}", orderedSequence: 4, eventName: "GUARD_DENIED"
  })) });
  const db = openIntegrationQueueDb(workspace);
  try {
    const update = db.prepare("UPDATE integration_delivery_queue SET state='DELIVERED', last_http_status=200, delivered_ts=51, finalized_ts=52, delivery_receipt_json=? WHERE channel_id=?");
    update.run("[]", "a");
    update.run("{", "b");
    update.run('{"status":200}', "c");
  } finally { db.close(); }
  const options = { workspace, outFile: "snapshot.json", includePending: false, includeDeadLetters: false };
  expect(() => exportIntegrationDeliverySnapshot(options)).toThrow(/at least one state/);
  const snapshot = exportIntegrationDeliverySnapshot({ ...options, includeDelivered: true });
  expect(snapshot.exportedCount).toBe(3);
  expect(JSON.parse(readFileSync(snapshot.outFile, "utf8"))).toMatchObject({ stats: { pending: 1, delivered: 3 },
    items: [{ deliveryReceipt: null }, { deliveryReceipt: null }, { deliveryReceipt: { status: 200 }, finalizedTs: 52 }] });
  expect(getIntegrationDeliveryStatusByQueueId(workspace, rows[3]!.queueId)).toMatchObject({ state: "PENDING", lastHttpStatus: null });
  expect(exportIntegrationDeliverySnapshot({ workspace, outFile: "pending.json" }).exportedCount).toBe(1);
}, LOADED_MS);
