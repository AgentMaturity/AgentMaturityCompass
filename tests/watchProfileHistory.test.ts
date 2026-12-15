import { sha256Hex } from "../src/utils/hash.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, statSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initUsersConfig, addUser, createSession } from "../src/auth/authApi.js";
import { nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-watch-observations-")));
const workspace = join(root, "trial"), other = join(root, "second");
const home = join(root, "home"), checkpoints = join(root, "checkpoints");
const secret = randomUUID(), admin = randomUUID();
const prefix = "/api/v1/watch/profiler/";
const agentId = "example";
const sampleDirectory = (id: string) => join(workspace, ".amc", "watch", "reported", sha256Hex(id));
let server: Awaited<ReturnType<typeof startStudioApiServer>>;
const start = (path: string) => startStudioApiServer({ workspace: path, host: "127.0.0.1", port: 0, token: admin });
const headers = { "x-amc-admin-token": admin, "content-type": "application/json", "x-amc-native-intent": "task-workspace-v1" };
const event = (body: unknown, auth: Record<string, string> = headers) =>
  fetch(server.url + prefix + "event", { method: "POST", headers: auth, body: JSON.stringify(body) });
const get = (path = "profile/" + agentId) => fetch(server.url + prefix + path, { headers });
async function data(res: Response) {
  const body = await res.json();
  expect(res.status, JSON.stringify(body).slice(0, 300)).toBe(200);
  return body.data;
}

function cli(command: string, agent: string, args: string[] = [], code = 0) {
  const result = spawnSync(process.execPath, [resolve("dist/amc.js"), "watch", "profiler-" + command, "--agent", agent, "--json", ...args], {
    cwd: workspace, encoding: "utf8", timeout: 40_000,
    env: { PATH: process.env.PATH, HOME: home, AMC_HOME: home, AMC_CONTROL_CHECKPOINT_DIR: checkpoints,
      AMC_VAULT_PASSPHRASE: secret, NO_COLOR: "1" }
  });
  expect(result.status, result.stderr.slice(0, 200)).toBe(code);
  return JSON.parse(result.stdout);
}

beforeAll(async () => {
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", checkpoints);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", secret);
  for (const path of [workspace, other]) {
    initWorkspace({ workspacePath: path, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(path);
  }
  initUsersConfig({ workspace, username: "test-owner", password: randomUUID() });
  server = await start(workspace);
}, 100_000);

afterAll(async () => {
  try { await server?.close(); } finally { vi.unstubAllEnvs(); }
});

it("retains a real event for the next reader without adding a read probe", async () => {
  const id = "first";
  const saved = await data(await event({ agentId: id, eventType: "response", latencyMs: 73 }));
  expect(saved.recorded).toBe(true);
  const profile = await data(await get("profile/" + id));
  expect(profile).toMatchObject({ agentId: id, sampleCount: 1, minimumSamples: 50, state: "collecting",
    provenance: "self_reported", profile: null, historyHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(saved.historyHash).toBe(profile.historyHash);
  expect(await data(await get("anomalies/" + id))).toMatchObject({ sampleCount: 1, anomalies: [], state: "collecting" });
  expect(await data(await get("profile/" + id))).toEqual(profile);
  expect(await data(await get("profile/second"))).toMatchObject({ sampleCount: 0, historyHash: null, state: "empty" });
});

it("requires a writable owner and an intentional request, and refuses invalid observations", async () => {
  const observation = { agentId: "refused", eventType: "response" };
  expect((await event(observation, {})).status).toBe(401);
  expect((await event(observation, { "x-amc-admin-token": admin, "content-type": "application/json" })).status).toBe(403);
  const user = addUser({ workspace, username: "reader", password: randomUUID(), roles: ["OPERATOR"] });
  const session = createSession({ workspace, user });
  const signed = { cookie: "amc_session=" + session.token, origin: server.url, "content-type": "application/json",
    "x-amc-native-csrf": nativeCsrfTokenForSession(session.payload), "x-amc-native-intent": "task-workspace-v1" };
  expect((await fetch(server.url + prefix + "profile/refused", { headers: signed })).status).toBe(200);
  expect((await event(observation, signed)).status).toBe(403);
  for (const invalid of [{ latencyMs: -1 }, { eventType: "fake" }, { timestamp: 1234 },
    { agentId: "not an id" }, { eventType: "tool_call" }, { events: [observation] }]) {
    expect((await event({ ...observation, ...invalid })).status).toBe(400);
  }
  expect((await event({ agentId: "refused", events: Array(257).fill({ eventType: "response" }) })).status).toBe(400);
  expect(await data(await get("profile/refused"))).toMatchObject({ historyHash: null });
});

it("checks the sample window in a new Studio and process, with independent histories", async () => {
  const frozen = Array.from({ length: 50 }, (_, i) => ({
    eventType: "tool_call", latencyMs: i % 2 ? 20 : 22, toolName: "list"
  }));
  const result = await data(await event({ agentId, events: frozen }));
  expect(result).toMatchObject({ sampleCount: 50, anomaliesDetected: 0, state: "ready" });
  const spike = await data(await event({ agentId, eventType: "response", latencyMs: 8_000 }));
  expect(spike.anomalies).toEqual(expect.arrayContaining([expect.objectContaining({ anomalyType: "latency_spike" })]));
  await server.close();
  server = await start(other);
  expect(await data(await get())).toMatchObject({ sampleCount: 0, historyHash: null });
  await server.close();
  server = await start(workspace);
  const status = await data(await get());
  expect(status).toMatchObject({ sampleCount: 51, historyHash: spike.historyHash,
    profile: { totalEvents: 51, toolUsageDistribution: { list: 50 } } });
  expect(status.profile.avgLatencyMs).toBeCloseTo((50 * 21 + 8_000) / 51);
  const alerts = await data(await get("anomalies/" + agentId));
  expect(alerts.anomalies).toEqual(spike.anomalies);
  expect(cli("status", agentId)).toMatchObject({ sampleCount: 51, profile: status.profile,
    historyHash: status.historyHash, provenance: "self_reported", anomalies: alerts.anomalies });
  expect(cli("anomalies", agentId, ["--limit", "1"])).toMatchObject({ sampleCount: 51, anomalies: alerts.anomalies.slice(0, 1) });
  expect(cli("start", agentId, ["--sensitivity", "high"])).toMatchObject({ sampleCount: 51, sensitivity: "high" });
  expect(await data(await get())).toMatchObject({ sampleCount: 51, sensitivity: "high" });
}, 160_000);

it("limits the one-hour view and excludes arbitrary metadata from the signed file", async () => {
  const id = "bounded", path = sampleDirectory(id);
  const hidden = randomUUID();
  await data(await event({ agentId: id, eventType: "decision", decision: "held", metadata: { hidden } }));
  const file = join(path, "samples.json");
  const first = readFileSync(file, "utf8");
  expect(first).not.toContain(hidden);
  expect(JSON.parse(first).signature).not.toBe("unsigned");
  if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
  const report = await data(await event({ agentId: id, events: Array(256).fill({ eventType: "response" }) }));
  expect(report).toMatchObject({ sampleCount: 256, latencySamples: 0, truncated: true, profile: { decisionDistribution: {} } });
  const retained = readdirSync(join(path, "revisions"));
  expect(retained).toHaveLength(1);
  if (process.platform !== "win32") expect(statSync(join(path, "revisions", retained[0]!)).mode & 0o077).toBe(0);
  expect(cli("status", id, [], 2)).toMatchObject({ truncated: true });
  const reader = addUser({ workspace, username: "late-reviewer", password: randomUUID(), roles: ["VIEWER"] });
  const now = vi.spyOn(Date, "now").mockReturnValue(report.lastSampleAt + 3_600_001);
  try {
    // Sign in at observation time. The original bootstrap credential may have expired.
    const fresh = createSession({ workspace, user: reader });
    const expired = await data(await fetch(server.url + prefix + "profile/" + id,
      { headers: { cookie: "amc_session=" + fresh.token } }));
    expect(expired).toMatchObject({ state: "expired", sampleCount: 0, truncated: false, profile: null, anomalies: [] });
  } finally { now.mockRestore(); }
}, 60_000);

it("refuses a missing or edited signed history and cannot silently reset it", async () => {
  const id = "integrity", path = sampleDirectory(id);
  const sample = { agentId: id, eventType: "decision", decision: "held" };
  await data(await event(sample));
  const file = join(path, "samples.json");
  const original = readFileSync(file, "utf8");
  const edited = JSON.parse(original);
  edited.samples[0].decision = "accepted";
  writeFileSync(file, JSON.stringify(edited));
  expect((await get("profile/" + id)).status).toBe(409);
  expect((await event(sample)).status).toBe(409);
  expect(cli("anomalies", id, [], 1)).toMatchObject({ state: "error" });
  writeFileSync(file, original);
  expect(await data(await get("profile/" + id))).toMatchObject({ sampleCount: 1 });
  renameSync(path, path + ".held");
  renameSync(path + ".head.json", path + ".held-head");
  expect((await get("anomalies/" + id)).status).toBe(409);
  expect((await event(sample)).status).toBe(409);
}, 60_000);

it("rechecks publishing authority and accounts for every concurrent accepted write", async () => {
  const { recordSamples } = await import("../src/watch/workspaceProfile.js");
  const id = "two-writers";
  const observation = { agentId: id, eventType: "response", latencyMs: 15 };
  let checks = 0;
  await expect(recordSamples(workspace, observation, () => ++checks < 3)).rejects.toMatchObject({ status: 403 });
  expect(checks).toBeGreaterThanOrEqual(3);
  expect(await data(await get("profile/" + id))).toMatchObject({ state: "empty", sampleCount: 0 });
  const results = await Promise.all([event(observation), event({ ...observation, latencyMs: 32 })]);
  const accepted = results.filter(r => r.ok).length;
  expect(accepted).toBeGreaterThanOrEqual(1);
  for (const response of results) {
    expect([200, 409]).toContain(response.status);
    await response.json();
  }
  expect(await data(await get("profile/" + id))).toMatchObject({ sampleCount: accepted });
});

it("reports an empty CLI history separately from a failed check", () => {
  expect(cli("anomalies", "empty", [], 2)).toMatchObject({ state: "empty", sampleCount: 0, anomalies: [] });
  expect(cli("start", "empty", ["--sensitivity", "unknown"], 1)).toMatchObject({ state: "error" });
  expect(cli("anomalies", "empty", ["--limit", "0"], 1)).toMatchObject({ state: "error" });
}, 135_000);
