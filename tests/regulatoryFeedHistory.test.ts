import { Ajv2020 } from "ajv/dist/2020.js";
import type { OpenApiOperation } from "../src/studio/openapiTypes.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initUsersConfig, addUser, createSession } from "../src/auth/authApi.js";
import { nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import { DEFAULT_REGULATORY_FEEDS } from "../src/compliance/regulatory/feeds.js";
import { checkSources, readSourceHistory } from "../src/compliance/regulatory/workspaceWatch.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-regulatory-history-")));
const workspace = join(root, "workspace");
const admin = randomUUID();
const feeds = DEFAULT_REGULATORY_FEEDS.filter(f => f.enabled);
const calls: string[] = [];
const request = globalThis.fetch;
let server: Awaited<ReturnType<typeof startStudioApiServer>>;
const prefix = "/api/v1/compliance/regulatory/";
const spec = generateFullOpenApiSpec();
const schemas = new Map(["feeds", "changes", "check"].map(action => {
  const op = spec.paths[prefix + action]![action === "check" ? "post" : "get"] as OpenApiOperation;
  const ok = op.responses!["200"] as { content: Record<string, { schema: object }> };
  return [action, new Ajv2020({ strict: false, validateFormats: false }).compile({
    components: spec.components, ...ok.content["application/json"]!.schema
  })];
}));
const file = join(workspace, ".amc", "compliance", "regulatory-watch", "watch.json");
const item = (title: string, link = "https://unrelated.example/") =>
  `<item><title><![CDATA[${title}]]></title><description>News</description><link>${link}</link></item>`;
const rss = (items: string) => `<?xml version="1.0"?><rss version="2.0"><channel>${items}</channel></rss>`;
const first = item("AI framework");
const baseline = (type: string) => type === "api" ?
  JSON.stringify({ results: [{ title: "AI guidance", publication_date: "2026-09-01" }] }) : rss(first);
let reply = (feed: (typeof feeds)[number]) => new Response(baseline(feed.type));
let time = Date.now();
const day = 86_400_000;

async function open(path: string) {
  return startStudioApiServer({ workspace: path, host: "127.0.0.1", port: 0, token: admin });
}
function api(path = "changes", body?: unknown, authenticated = true) {
  return request(server.url + prefix + path, {
    headers: { ...(authenticated ? { "x-amc-admin-token": admin } : {}), "Content-Type": "application/json", "x-amc-native-intent": "task-workspace-v1" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) })
  });
}
async function read(path = "changes", body?: unknown) {
  const res = await api(path, body);
  const response = await res.json();
  expect(res.status, JSON.stringify(response).slice(0, 320)).toBe(200);
  const validate = schemas.get(path.split("?")[0]!)!;
  expect(validate(response), JSON.stringify(validate.errors)).toBe(true);
  return response.data;
}
const check = () => read("check", {});

// The bootstrap token also expires. Start a new listener for each later day.
async function nextCheck() {
  await server.close();
  time += 2 * day;
  server = await open(workspace);
}

beforeAll(async () => {
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  initUsersConfig({ workspace, username: "test-owner", password: randomUUID() });
  server = await open(workspace);
  time = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => time);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const feed = feeds.find(f => f.url === String(url));
    if (!feed) throw new Error("Unexpected destination");
    calls.push(feed.id);
    expect(init?.redirect).toBe("error");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    return reply(feed);
  });
}, 60_000);

afterAll(async () => {
  vi.restoreAllMocks();
  try { await server?.close(); } finally { vi.unstubAllEnvs(); }
});

it("makes no unrequested network call and separates an empty history from manual review", async () => {
  expect((await api("check", {}, false)).status).toBe(401);
  const implicit = await request(server.url + prefix + "check", {
    headers: { "x-amc-admin-token": admin, "Content-Type": "application/json" }, method: "POST", body: "{}"
  });
  expect(implicit.status).toBe(403);
  expect((await api("check", { url: "https://unrelated.example" })).status).toBe(400);
  for (const query of ["severity=safe", "framework=EU", "framework=GDPR&framework=EU_AI_ACT", "typo=1"]) {
    expect((await api("changes?" + query)).status, query).toBe(400);
  }
  expect((await read("feeds")).count).toBe(11);
  expect(await read()).toMatchObject({ state: "unobserved", historyHash: null, count: 0, manualCount: 5, liveCount: 6 });
  expect(await read("check", { framework: "ISO_42001" })).toMatchObject({ state: "manual-only", attempted: 0, manualCount: 1 });
  expect(calls).toEqual([]);
});

it("rejects a signed-in operator before any public request or signing", async () => {
  const user = addUser({ workspace, username: "checker", password: randomUUID(), roles: ["OPERATOR"] });
  const session = createSession({ workspace, user });
  const headers = { cookie: "amc_session=" + session.token, origin: server.url, "content-type": "application/json",
    "x-amc-native-csrf": nativeCsrfTokenForSession(session.payload), "x-amc-native-intent": "task-workspace-v1" };
  expect((await request(server.url + prefix + "changes", { headers })).status).toBe(200);
  const response = await request(server.url + prefix + "check", { method: "POST", headers, body: "{}" });
  expect(response.status).toBe(403);
  expect(calls).toHaveLength(0);
});

it("seals all six baselines including the UK, respects the interval and keeps them after restart", async () => {
  const initial = await check();
  expect(initial).toMatchObject({ state: "baseline", count: 0, attempted: 6, changes: [], historyHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(calls.sort()).toEqual(feeds.map(f => f.id).sort());
  const signed = JSON.parse(readFileSync(file, "utf8"));
  expect(signed.signature).not.toBe("unsigned");
  expect(signed.record_hash).toBe(initial.historyHash);
  await server.close();
  server = await open(workspace);
  expect(await read()).toMatchObject({ historyHash: initial.historyHash, state: "baseline" });
  expect(await check()).toMatchObject({ historyHash: initial.historyHash, attempted: 0 });
  expect(calls).toHaveLength(6);
}, 50_000);

it("compares items, reports failed sources and never turns a new review into a legal deadline", async () => {
  await nextCheck();
  reply = feed => {
    if (feed.id === "fca-ai-guidance") return new Response("PRIVATE_ERROR", { status: 503 });
    if (feed.id === "edpb-news-rss") return new Response("<html>Maintenance</html>");
    if (feed.id === "eu-ai-act-rss") return new Response(rss(first + item("They said hello") +
      item("AI standard <em>update</em>") + item("AI standard <em>update</em>")));
    if (feed.type === "api") return new Response(JSON.stringify({ results: [
      { title: "AI guidance", publication_date: "2026-09-01", effective_on: "2027-02-02" }
    ] }));
    return new Response(baseline(feed.type));
  };
  const result = await check();
  expect(result).toMatchObject({ state: "partial", count: 2, failedCount: 2, attempted: 6 });
  const eu = await read("changes?framework=EU_AI_ACT");
  expect(eu.changes).toEqual([expect.objectContaining({
    title: "AI standard update", source: feeds[0]!.url, effectiveDate: null, publishedDate: null, humanReviewed: false
  })]);
  expect((await read("changes?framework=US_FEDERAL")).changes[0].effectiveDate).toBe(Date.parse("2027-02-02"));
  expect(JSON.stringify(result)).not.toMatch(/unrelated\.example|<em>|PRIVATE_ERROR|News/);
  expect((await read("changes?severity=" + eu.changes[0].severity)).count).toBeGreaterThan(0);
  const again = await check();
  expect(again).toMatchObject({ attempted: 0, historyHash: result.historyHash, count: 2 });
});

it("keeps the last good basis through a total outage and deduplicates recovered items", async () => {
  await nextCheck();
  reply = () => new Response("Unavailable", { status: 503 });
  expect(await check()).toMatchObject({ state: "unavailable", count: 2, failedCount: 6 });
  await nextCheck();
  reply = feed => new Response(feed.id === "eu-ai-act-rss" ? rss(first + item("AI standard <em>update</em>")) : baseline(feed.type));
  expect(await check()).toMatchObject({ state: "compared", failedCount: 0, count: 2, newCount: 0 });
});

it("rechecks authority after transport and refuses a competing check without losing a previous result", async () => {
  await nextCheck();
  const before = readFileSync(file);
  let authorized = true;
  let finish!: () => void;
  const paused = new Promise<void>(resolve => { finish = resolve; });
  vi.mocked(globalThis.fetch).mockImplementationOnce(async () => {
    await paused;
    return new Response(rss(first + item("AI decision")));
  });
  const waiting = checkSources(workspace, { framework: "GDPR" }, () => authorized);
  try {
    await expect(checkSources(workspace, {})).rejects.toMatchObject({ status: 409 });
    authorized = false;
  } finally { finish(); }
  await expect(waiting).rejects.toMatchObject({ status: 403 });
  expect(readFileSync(file)).toEqual(before);
  expect(await read()).toMatchObject({ count: 2, state: "compared" });
});

it("is local to one workspace and refuses an absent latest record with a surviving anchor", () => {
  const other = join(root, "other");
  initWorkspace({ workspacePath: other, trustBoundaryMode: "isolated" });
  expect(readSourceHistory(other)).toMatchObject({ state: "unobserved", historyHash: null, count: 0 });
  const held = join(root, "held-current.json");
  renameSync(file, held);
  try {
    expect(() => readSourceHistory(workspace)).toThrow(/could not be verified/);
  } finally { renameSync(held, file); }
  expect(readSourceHistory(workspace).count).toBe(2);
}, 25_000);

it("checks the ledger even when the entire source store and head are absent", async () => {
  const folder = join(workspace, ".amc", "compliance", "regulatory-watch");
  const held = join(root, "prior-readings");
  const attempts = calls.length;
  renameSync(folder, held);
  renameSync(folder + ".head.json", held + ".head.json");
  try {
    expect((await api()).status).toBe(409);
    expect((await api("check", {})).status).toBe(409);
    expect(calls).toHaveLength(attempts);
  } finally {
    renameSync(held, folder);
    renameSync(held + ".head.json", folder + ".head.json");
  }
  expect((await read()).count).toBe(2);
});

it("refuses to serve or replace a damaged record and reports no successful check", async () => {
  const record = JSON.parse(readFileSync(file, "utf8"));
  record.changes = [];
  const bytes = JSON.stringify(record);
  writeFileSync(file, bytes);
  const previous = calls.length;
  await nextCheck();
  expect((await api()).status).toBe(409);
  expect((await api("check", {})).status).toBe(409);
  expect(readFileSync(file, "utf8")).toBe(bytes);
  expect(calls).toHaveLength(previous);
});
