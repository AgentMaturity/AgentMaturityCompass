import { join } from "node:path";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";
import { initIntegrationsConfig } from "../src/integrations/integrationStore.js";
import { integrationDeliveryJournalPath } from "../src/integrations/integrationDeliveryStore.js";

test("only a direct owner can test a single enabled destination and read the actual last success", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { otherAsOperator: true });
  try {
    const workspace = join(f.root, "workspace");
    initIntegrationsConfig(workspace);
    const path = "/integrations/test", body = { channelId: "absent" };
    expect((await f.request(path, { body: {} })).status).toBe(400);
    expect((await f.request(path, { body })).status).toBe(404);
    expect((await f.request(path, { body: { channelId: "ops-slack" } })).status).toBe(409);
    expect((await f.request(path, { body, identity: "other" })).status).toBe(403);
    for (const headers of [{ "x-forwarded-for": "127.0.0.1" }, { "x-amc-native-csrf": undefined }])
      expect((await f.request(path, { body, headers })).status).toBe(403);
    const receipts = Array.from({ length: 110 }, (_, i) => ({ ts: i + 1, channelId: "ops-webhook", delivered: i === 0,
      recordId: String(i), eventName: "INTEGRATION_TEST", agentId: "system", deliveryId: String(i), sequence: i + 1,
      attempts: 1, httpStatus: null, error: null, payloadSha256: "a".repeat(64), url: "https://example.org/", receipt: {} }));
    writeFileSync(integrationDeliveryJournalPath(workspace), JSON.stringify({ v: 1, updatedTs: 123, sequenceByChannel: {}, receipts, deadLetters: [] }));
    const response = await f.request("/integrations/status");
    expect((response.body as { status?: unknown }).status).toMatchObject({ channels: [{ lastDeliveredTs: 1, example: true }, { lastDeliveredTs: null, example: false }] });
    const queue = join(workspace, ".amc", "integration-delivery.sqlite");
    if (existsSync(queue)) renameSync(queue, queue + ".saved");
    writeFileSync(queue, "damaged");
    const damaged = await f.request("/integrations/status");
    expect(damaged.status).toBe(503);
    expect(damaged.body.error).toContain("Approvals");
  } finally { await f.close(); }
}, 300_000);
