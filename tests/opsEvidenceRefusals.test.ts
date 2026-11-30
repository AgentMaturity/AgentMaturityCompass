import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { exportBenchmarkArtifactAsync } from "../src/benchmarks/benchExport.js";
import { generateAuditPacket } from "../src/evidence/auditPacket.js";
import { fleetAgentsDir } from "../src/fleet/paths.js";
import { ensureSchema, SCRUB_MIGRATION_VERSION } from "../src/integrations/integrationQueueSchema.js";
import { assertConnectorConfigGeneration, initIntegrationsConfigAsync } from "../src/integrations/integrationStore.js";
import { lockVault } from "../src/vault/vault.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { VAULT_LOCKED_MESSAGE } from "../src/vault/vaultLockedError.js";
import { dispatchIntegrationEventsBatch } from "../src/integrations/integrationDispatcher.js";
import { normalizeWebhookDeliveryError } from "../src/integrations/webhookDelivery.js";
import { opsPolicyPath } from "../src/ops/policy.js";
import { verifyRetention } from "../src/ops/retention/retentionEngine.js";
import { writeRetentionSegment } from "../src/ops/retention/retentionArchive.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionService } from "../src/session/sessionService.js";
import { sha256Hex } from "../src/utils/hash.js";

const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-ops-refusals-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

async function packetRefusal(root: string, outputFile: string): Promise<string> {
  const error = await generateAuditPacket({ workspace: root, outputFile }).then(() => null, (cause: unknown) => cause);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toContain("audit packet did not complete");
  return ((error as Error).cause as Error).message;
}

describe("audit packet output selection", () => {
  it("refuses an output that would become a verifier target or retention archive", async () => {
    const root = workspace();
    expect(await packetRefusal(root, ".amc/targets/packet.target.json")).toBe("audit packet output enters a consumed verifier selector");
    expect(await packetRefusal(root, ".amc/archive/ledger/packet.jsonl.gz")).toBe("audit packet output enters a consumed verifier selector");
    expect(existsSync(join(root, ".amc/targets/packet.target.json"))).toBe(false);
  });

  it("refuses an output that creates a new agent directory or enters an agent's work orders", async () => {
    const root = workspace();
    mkdirSync(join(fleetAgentsDir(root), "agent-a", "workorders"), { recursive: true });
    expect(await packetRefusal(root, ".amc/agents/agent-new/packet.zip")).toBe("audit packet output would create a newly selected agent directory");
    expect(await packetRefusal(root, ".amc/agents/agent-a/workorders/packet.json")).toBe("audit packet output enters a consumed work-order selector");
    expect(existsSync(join(fleetAgentsDir(root), "agent-a", "workorders", "packet.json"))).toBe(false);
  });
});

describe("retention verification", () => {
  it("is not ok when the ops policy no longer matches its signature", async () => {
    const root = workspace();
    appendFileSync(opsPolicyPath(root), "\n# edited after signing\n");
    const result = await verifyRetention(root);
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/^ops policy invalid: /);
  });
});

describe("retention segment continuity", () => {
  it("names a later segment whose predecessor is missing from the archive", async () => {
    const root = workspace(), service = new SessionService(root);
    service.open({ agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    const sessionId = service.sessionId;
    service.close({ reason: "complete" });
    const store = openSessionEventStore(root, undefined, { readOnly: true });
    const rows = (() => { try { return store.readSessionEvents(sessionId); } finally { store.close(); } })();
    const segment = (segmentId: string, index: number, prev: string | null) => writeRetentionSegment({ workspace: root, segmentId,
      startTs: rows[index]!.ts, endTs: rows[index]!.ts, eventLines: [JSON.stringify(rows[index])], firstEventHash: rows[index]!.event_hash,
      lastEventHash: rows[index]!.event_hash, prevSegmentLastEventHash: prev, prunePolicy: { archivePayloadsAfterDays: 7, prunePayloadsAfterDays: 14 } });
    const first = segment("seg_a", 0, null);
    segment("seg_b", 1, rows[0]!.event_hash);
    const continuity = "segment continuity mismatch for seg_b";
    expect((await verifyRetention(root)).errors).not.toContain(continuity);
    for (const path of [first.segmentPath, first.manifestPath, first.sigPath]) rmSync(path);
    const result = await verifyRetention(root);
    expect(result.ok).toBe(false);
    expect(result.segmentCount).toBe(1);
    expect(result.errors).toContain(continuity);
  });
});

describe("integration queue schema", () => {
  const OLD_TABLE = `CREATE TABLE integration_delivery_queue (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, queue_id TEXT NOT NULL UNIQUE, channel_id TEXT NOT NULL, channel_type TEXT NOT NULL,
    event_name TEXT NOT NULL, agent_id TEXT NOT NULL, payload_body TEXT NOT NULL, payload_sha256 TEXT NOT NULL, ordered_sequence INTEGER,
    destination_url TEXT, destination_ref TEXT, secret_ref TEXT, extra_headers_json TEXT NOT NULL, state TEXT NOT NULL,
    attempt_round INTEGER NOT NULL DEFAULT 0, max_rounds INTEGER NOT NULL DEFAULT 3, next_attempt_ts INTEGER NOT NULL, last_error TEXT,
    last_http_status INTEGER, delivery_receipt_json TEXT, created_ts INTEGER NOT NULL, updated_ts INTEGER NOT NULL, delivered_ts INTEGER,
    dead_letter_ts INTEGER, event_id TEXT, receipt_id TEXT, receipt TEXT)`;
  const insert = (db: Database.Database, id: string, values: { url: string | null; secret: string | null; headers: string; error: string | null; receipt: string | null }) =>
    db.prepare(`INSERT INTO integration_delivery_queue (queue_id, channel_id, channel_type, event_name, agent_id, payload_body, payload_sha256,
      destination_url, secret_ref, extra_headers_json, state, next_attempt_ts, last_error, delivery_receipt_json, created_ts, updated_ts)
      VALUES (?, 'c', 'webhook', 'E', 'a', '{}', 'h', ?, ?, ?, 'PENDING', 0, ?, ?, 0, 0)`)
      .run(id, values.url, values.secret, values.headers, values.error, values.receipt);

  it("adds missing columns to an old queue and scrubs only rows that hold destinations or secrets, once", () => {
    const db = new Database(":memory:");
    try {
      db.exec(OLD_TABLE);
      insert(db, "dirty", { url: "https://hooks.example.invalid/x", secret: "vault:hook", headers: '{"Authorization":"Bearer t"}', error: "boom", receipt: "not json" });
      insert(db, "clean", { url: null, secret: null, headers: "{}", error: null, receipt: null });
      expect(ensureSchema(db)).toBe(true);
      const columns = (db.prepare("PRAGMA table_info(integration_delivery_queue)").all() as Array<{ name: string }>).map(column => column.name);
      expect(columns).toEqual(expect.arrayContaining(["connector_generation", "binding_digest", "binding_signature", "finalized_ts"]));
      expect(db.prepare("SELECT destination_url, secret_ref, extra_headers_json, last_error, delivery_receipt_json FROM integration_delivery_queue WHERE queue_id = 'dirty'").get())
        .toEqual({ destination_url: null, secret_ref: null, extra_headers_json: "{}", last_error: normalizeWebhookDeliveryError("boom"), delivery_receipt_json: null });
      expect(db.pragma("user_version", { simple: true })).toBe(SCRUB_MIGRATION_VERSION);
      expect(ensureSchema(db)).toBe(false);
    } finally { db.close(); }
  });
});

describe("integration batch dispatch", () => {
  it("refuses a batch before any effect when the workspace has no integration config", async () => {
    const root = workspace();
    const error = await dispatchIntegrationEventsBatch({ workspace: root, events: [{ eventName: "NOT_ROUTED_EVENT", agentId: "default", summary: "x" }] })
      .then(() => null, (cause: unknown) => cause) as Error & { progress?: Record<string, unknown> };
    expect(error?.message).toBe("Integration publication interrupted; earlier effects may remain");
    expect(error.progress).toMatchObject({ stage: "integration-batch", nextIndex: 0, completedResults: [], macroCaptured: false });
  });

  it("dispatches an event no channel is routed for to nothing", async () => {
    const root = workspace();
    pinWorkspaceMonitor(root);
    await initIntegrationsConfigAsync(root);
    const out = await dispatchIntegrationEventsBatch({ workspace: root, events: [{ eventName: "NOT_ROUTED_EVENT", agentId: "default", summary: "nothing listens" }] });
    expect(out).toEqual({ results: [{ agentId: "default", dispatched: [], eventName: "NOT_ROUTED_EVENT", queued: [], skipped: [] }] });
  });

  it("returns no results for an empty batch without reading the workspace", async () => {
    await expect(dispatchIntegrationEventsBatch({ workspace: "/nonexistent-workspace", events: [] })).resolves.toEqual({ results: [] });
  });
});

describe("benchmark export refusals", () => {
  it("refuses a missing run report and a run whose agent has no config", async () => {
    const root = workspace();
    await expect(exportBenchmarkArtifactAsync({ workspace: root, runId: "run-missing", outFile: "bench.amcbench" }))
      .rejects.toThrow("benchmark run report not found");
    mkdirSync(join(root, ".amc", "runs"), { recursive: true });
    writeFileSync(join(root, ".amc", "runs", "run-legacy.json"), JSON.stringify({ runId: "run-legacy" }));
    rmSync(join(root, ".amc", "agent.config.yaml"), { force: true });
    await expect(exportBenchmarkArtifactAsync({ workspace: root, runId: "run-legacy", outFile: "bench.amcbench" }))
      .rejects.toThrow(/^Agent config not found: /);
    expect(existsSync(join(root, "bench.amcbench"))).toBe(false);
  });
});

describe("integration configuration initialization refusals", () => {
  it("refuses a connector generation that is missing or whose machine state would live inside the workspace", () => {
    const root = workspace();
    expect(() => assertConnectorConfigGeneration(root, undefined, "0".repeat(64))).toThrow("DELIVERY_CONFIGURATION_GENERATION_REQUIRED");
    vi.stubEnv("AMC_HOME", join(root, ".amc-home"));
    expect(() => assertConnectorConfigGeneration(root, 1, "0".repeat(64))).toThrow("DELIVERY_CONFIGURATION_STATE_UNAVAILABLE");
  });

  it("refuses to sign integration configuration while the vault is locked and no passphrase is available", async () => {
    const root = workspace(), path = join(root, ".amc", "integrations.yaml");
    const before = existsSync(path) ? readFileSync(path, "utf8") : null;
    lockVault(root);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    vi.stubEnv("AMC_VAULT_REMEMBER", "0");
    await expect(initIntegrationsConfigAsync(root)).rejects.toThrow(VAULT_LOCKED_MESSAGE);
    expect(existsSync(path) ? readFileSync(path, "utf8") : null).toBe(before);
  });
});
