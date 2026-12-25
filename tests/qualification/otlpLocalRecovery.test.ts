import { addUser, createSession, initUsersConfig } from "../../src/auth/authApi.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { rebuildProjectTraceIndex, receiptWindowSelect } from "../../src/observability/projectTraceIndex.js";
import { projectPrefix } from "../../src/watch/traceProjection.js";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { cpus, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { createBackupAsync, restoreBackup } from "../../src/ops/backup/backupEngine.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../../src/leases/leaseCli.js";
import { TELEMETRY_BATCH_RECORDS } from "../../src/bridge/hookIntake.js";
import { handleOtlpHttp } from "../../src/watch/otlpReceiver.js";
import { listProjectedSpans, projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import { closeSqlitePool } from "../../src/storage/sqlitePool.js";
import { lockVault } from "../../src/vault/vault.js";
import { pinWorkspaceMonitor, workspaceKeyTrust } from "../helpers/trustContext.js";

const round = (n: number) => Math.round(n * 100) / 100;
function timing(series: number[]) {
  const order = [...series].sort((a, b) => a - b);
  const percentile = (p: number) => round(order[Math.ceil(p * order.length) - 1]!);
  return { n: order.length, p50: percentile(0.50), p95: percentile(0.95), p99: percentile(0.99) };
}
afterEach(() => vi.unstubAllEnvs());

test("bounded local trace load survives a trusted snapshot restore at its recorded cutoff", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-bounded-recovery-")));
  const workspace = join(root, "source"), restored = join(root, "restored"), bundle = join(root, "snapshot.amcbackup");
  mkdirSync(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomBytes(32).toString("hex"));
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", randomBytes(32).toString("hex"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  const traceId = "a".repeat(32), groups = ["alpha", "bravo"];
  const config = (group: string) => ({ agentId: "agent-" + group, projectId: group });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void handleOtlpHttp({ workspace, req, res, pathname: url.pathname, url });
  });
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace); ensureLeaseRevocationStore(workspace);
    const trust = workspaceKeyTrust(workspace);
    const tokens = groups.map(group => issueLeaseForCli({ workspace, workspaceId: "default", agentId: config(group).agentId, claimKind: "synthetic_example",
      ttl: "10m", scopes: "hook:observe", routes: "/hooks/otlp/v1/traces," + projectionLeaseRoute(group), models: "*", rpm: 60, tpm: 1 }).token);
    await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
    const endpoint = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/v1/traces";
    const time = BigInt(Date.now()) * 1000000n;
    const batch = (first: number, count: number) => JSON.stringify({resourceSpans: [{scopeSpans: [{spans: Array.from({ length: count }, (_, i) => ({
      traceId, spanId: (first + i).toString(16).padStart(16, "0"), name: "fixture", kind: 1,
      startTimeUnixNano: (time + BigInt(first + i)).toString(), endTimeUnixNano: (time + BigInt(first + i) + 10n).toString()
    }))}]}]});
    const post = async (index: number, body: string) => {
      const start = performance.now();
      const result = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", "x-amc-lease": tokens[index]! },
        body, redirect: "error", signal: AbortSignal.timeout(10000) });
      await result.arrayBuffer();
      return { status: result.status, ms: performance.now() - start };
    };
    const ingest: number[] = [], query: number[] = [];
    const started = performance.now();
    for (const first of [1, 11, 21, 31, 41, 1]) {
      for (const index of [0, 1]) {
        const sent = await post(index, batch(first, 10));
        expect(sent.status).toBe(200); ingest.push(sent.ms);
      }
    }
    const ingestMs = performance.now() - started;
    expect((await post(0, batch(1000, TELEMETRY_BATCH_RECORDS + 1))).status).toBe(413);
    const read = (location: string, group: string) => listProjectedSpans(location, { ...config(group), traceId, limit: 100 }).spans;
    for (let repeat = 0; repeat < 3; repeat++) for (const group of groups) {
      const start = performance.now(), rows = read(workspace, group);
      query.push(performance.now() - start);
      expect(rows).toHaveLength(50);
      expect(rows.every(row => row.trafficClass === "synthetic_example" && row.projectId === group && row.agentId === config(group).agentId)).toBe(true);
    }
    const before = groups.map(group => read(workspace, group));
    const latestIncluded = Math.max(...before.flat().map(row => row.receivedMs));
    const identities = (rows: typeof before[number]) => rows.map(row => [row.eventId, row.eventHash, row.payloadSha256]);
    expect(new Set(before.flat().map(row => row.eventId)).size).toBe(100);
    const takeSample = () => {
      const ledger = openLedger(workspace, { readonly: true });
      const prefix = projectPrefix("default", config("alpha"));
      const args = [prefix, prefix + "*", 0, Date.now() + 1, 101];
      try {
        const sql = ledger.db.prepare(receiptWindowSelect);
        const timings: number[] = [];
        let ids: string[] = [];
        for (let i = 0; i < 15; i++) {
          const start = performance.now();
          ids = (sql.all(...args) as Array<{id: string}>).map(row => row.id);
          timings.push(performance.now() - start);
        }
        return {ids, ms: timing(timings), plan: ledger.db.prepare("EXPLAIN QUERY PLAN " + receiptWindowSelect)
          .all(...args).map(row => (row as {detail:string}).detail)};
      } finally { ledger.close(); }
    };
    const prior = takeSample();
    expect(prior.ids.sort()).toEqual(before[0]!.map(span => span.eventId).sort());
    const { owner } = initUsersConfig({workspace, username:"maintainer", password:"index-owner-fixture"});
    const viewer = addUser({ workspace, username:"read-only", password:"index-reader-fixture", roles:["VIEWER"] });
    const sessionFile = join(root, "index-session");
    const login = (user: typeof owner) => writeFileSync(sessionFile, createSession({workspace, user}).token, {mode:0o600});
    login(viewer);
    expect(() => rebuildProjectTraceIndex(workspace, sessionFile, 1000)).toThrow("owner");
    login(owner);
    expect(() => rebuildProjectTraceIndex(workspace, sessionFile, 1)).toThrow("row budget");
    const rebuildStart = performance.now();
    const derived = rebuildProjectTraceIndex(workspace, sessionFile, 1000);
    const rebuildMs = round(performance.now() - rebuildStart);
    expect(derived.count).toBe(100);
    expect(rebuildProjectTraceIndex(workspace, sessionFile, 1000)).toEqual(derived);
    const indexed = takeSample();
    expect(indexed.plan.join(" ")).toContain(derived.index);
    expect(indexed.ids.sort()).toEqual(prior.ids);
    for (const [index, group] of groups.entries()) expect(identities(read(workspace, group))).toEqual(identities(before[index]!));
    const backupStart = performance.now();
    await createBackupAsync({ workspace, outFile: bundle });
    const backupMs = performance.now() - backupStart;
    expect((await post(0, batch(51, 1))).status).toBe(200);
    const live = read(workspace, "alpha"); expect(live).toHaveLength(51);
    const latestLive = Math.max(...live.map(row => row.receivedMs));
    const recoverStart = performance.now(), result = await restoreBackup({ workspace, backupFile: bundle, toDir: restored, trust });
    const restoreMs = performance.now() - recoverStart;
    expect(result.ledger.ok, result.warnings.join(" ")).toBe(true);
    expect(result.trusted, result.warnings.join(" ")).toBe(true);
    for (const [index, group] of groups.entries()) expect(identities(read(restored, group))).toEqual(identities(before[index]!));
    expect(listProjectedSpans(restored, {agentId: config("bravo").agentId, projectId: "alpha", traceId, limit: 100}).spans).toHaveLength(0);
    const rto = performance.now() - recoverStart;
    if (process.env.AMC_REPORT_LOCAL_QUALIFICATION === "1") console.log(JSON.stringify({
      schema: "amc.local-trace-recovery/v1", environment: { node: process.version, os: process.platform, kernel: release(), arch: process.arch, logicalCpus: cpus().length, memoryBytes: totalmem() },
      topology: "one in-process loopback HTTP receiver, one writer, two scopes, local SQLite, serial requests",
      uniqueBeforeSnapshot: 100, offeredBeforeSnapshot: 120, duplicateSpans: 20, successfulRequests: 12, oversizeRequestsRejected: 1, oversizeSpanCount: TELEMETRY_BATCH_RECORDS + 1,
      ingestRequestMs: timing(ingest), ingestElapsedMs: round(ingestMs), uniqueRecordsPerSecond: round(100000 / ingestMs), scopeQueryMs: timing(query),
      derivedIndex: { ...derived, rebuildMs, beforePlan: prior.plan, afterPlan: indexed.plan, beforeLookupMs: prior.ms, afterLookupMs: indexed.ms },
      backupMs: round(backupMs), backupBytes: statSync(bundle).size, restoreMs: round(restoreMs), restoreAndReadbackMs: round(rto),
      liveAtRecovery: 101, restoredToCutoff: 100, lostAtOrBeforeCutoff: 0, deliberatelyAfterCutoff: 1,
      observedRecoveryPointGapMs: latestLive - latestIncluded, restoreTrials: 1
    }));
  } finally {
    if (server.listening) { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); }
    for (const dir of [workspace, restored]) closeSqlitePool("ledger:" + dir + ":" + join(dir, ".amc", "evidence.sqlite"));
    lockVault(workspace); lockVault(restored);
    rmSync(root, {recursive:true, force:true});
  }
}, 180_000);
