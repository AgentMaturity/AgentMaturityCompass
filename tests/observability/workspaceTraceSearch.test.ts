import { activateKillSwitch } from "../../src/runtime/killSwitch.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { addUser, createSession, initUsersConfig, revokeSessionByToken } from "../../src/auth/authApi.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../../src/leases/leaseCli.js";
import {
  searchWorkspaceTraces,
  registerWorkspaceTraceSearch,
} from "../../src/observability/workspaceTraceSearch.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
import { projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import { initWorkspace } from "../../src/workspace.js";

const root = mkdtempSync(join(tmpdir(), "amc-multistudio-")),
  scope = { agentId: "support", projectId: "support" };
const fromMs = Date.now() - 60_000,
  originalTrace = "a".repeat(32);
const running: Awaited<ReturnType<typeof startStudioApiServer>>[] = [];
async function serve(id: string, count: number) {
  const workspace = join(root, "workspaces", id),
    profile = join(root, id + ".json");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace, username: "owner", password: "fixture-user-password" });
  const user = addUser({ workspace, username: "read", password: "fixture-read-password", roles: ["VIEWER"] });
  const sessionToken = createSession({ workspace, user }).token;
  await changeProjectTraceGrant(
    workspace,
    { ...scope, action: "issue", subjectUserId: user.userId, expiresMs: Date.now() + 300000 },
    () => "owner"
  );
  ensureLeaseRevocationStore(workspace);
  const lease = issueLeaseForCli({
    workspace,
    workspaceId: id,
    agentId: scope.agentId,
    ttl: "5m",
    scopes: "hook:observe",
    models: "*",
    rpm: 100,
    tpm: 10,
    routes: "/hooks/otlp/v1/traces," + projectionLeaseRoute(scope.projectId),
  });
  const api = await startStudioApiServer({
    workspace,
    port: 0,
    host: "127.0.0.1",
    token: "private-fixture-admin",
  });
  running.push(api);
  const spans = Array.from({ length: count }, (_, i) => ({
    name: "private text",
    ...(id === "west"
      ? { parentSpanId: "000000000000001a" }
      : i === 1
      ? { parentSpanId: "0000000000000001" }
      : {}),
    traceId: originalTrace,
    spanId: (i + 1).toString(16).padStart(16, "0"),
    status: { code: 2 },
    startTimeUnixNano: String(BigInt(fromMs + i + 1) * 1000000n),
  }));
  const res = await fetch(api.url + "/v1/traces", {
    method: "POST",
    headers: { "x-amc-lease": lease.token, "content-type": "application/json" },
    body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }),
  });
  expect(res.status).toBe(200);
  await res.text();
  writeFileSync(profile, JSON.stringify({ baseUrl: api.url, workspaceId: id, ...scope, sessionToken }), {
    mode: 0o600,
  });
  return { workspace, profile, sessionToken };
}
let east: Awaited<ReturnType<typeof serve>>, west: typeof east;
beforeAll(async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-multistudio-keys");
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  east = await serve("east", 26);
  west = await serve("west", 1);
}, 90000);
afterAll(async () => {
  for (const api of running) await api.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it("reads independent authorized snapshots without coalescing identical IDs or publishing a partial search", async () => {
  const query = { fromMs, untilMs: Date.now(), traceId: originalTrace, maxPages: 2 };
  const profiles = [east.profile, west.profile];
  const report = await searchWorkspaceTraces(profiles, query);
  expect(report).toMatchObject({
    state: "complete",
    sources: [
      { count: 26, pages: 2 },
      { count: 1, pages: 1 },
    ],
  });
  expect(report.rows.filter((r) => r.spanId.endsWith("01")).map((r) => r.workspaceId)).toEqual(["east", "west"]);
  const ancestry = await searchWorkspaceTraces(profiles, { ...query, parents: true });
  expect(ancestry.parentReferences).toContainEqual(
    expect.objectContaining({
      state: "same-lease",
      source: expect.objectContaining({ workspaceId: "east" }),
      parent: expect.objectContaining({ workspaceId: "east" }),
    })
  );
  expect(ancestry.parentReferences).toContainEqual(
    expect.objectContaining({
      state: "cross-scope-identifier-match",
      source: expect.objectContaining({ workspaceId: "west" }),
      candidate: expect.objectContaining({ workspaceId: "east" }),
    })
  );
  expect(JSON.stringify(report)).not.toMatch(/private text|sessionToken|amc_session/);
  expect(await searchWorkspaceTraces(profiles, { ...query, maxPages: 1 })).toMatchObject({
    state: "budget_exhausted",
    rows: [],
    sources: [{ count: null }, { count: 1 }],
  });
  const command = new Command().exitOverride();
  registerWorkspaceTraceSearch(command);
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await command.parseAsync([
      "node",
      "amc",
      "search-workspaces",
      ...profiles,
      "--from",
      String(fromMs),
      "--until",
      String(query.untilMs),
      "--trace",
      originalTrace,
      "--max-pages",
      "2",
    ]);
    expect(JSON.parse(String(output.mock.calls[0]?.[0])).reportSha256).toBe(report.reportSha256);
  } finally {
    output.mockRestore();
  }
});
it("refuses a source identity paired with a different payload digest", async () => {
  const fetchPage = globalThis.fetch;
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (...args) => {
    const response = await fetchPage(...args);
    const page = (await response.json()) as { spans: Array<{ payloadSha256: string }> };
    page.spans[0]!.payloadSha256 = "f".repeat(64);
    return new Response(JSON.stringify(page), { status: response.status, headers: response.headers });
  });
  try {
    await expect(
      searchWorkspaceTraces([east.profile], { fromMs, untilMs: Date.now(), maxPages: 2 })
    ).rejects.toThrow("differs from its requested scope");
  } finally {
    fetchSpy.mockRestore();
  }
});
it("requires the responding workspace header on empty results and live authority for every server", async () => {
  const wrong = join(root, "wrong.json"),
    profile = JSON.parse(readFileSync(east.profile, "utf8"));
  writeFileSync(wrong, JSON.stringify({ ...profile, workspaceId: "north" }), { mode: 0o600 });
  const query = { fromMs, untilMs: Date.now(), traceId: "f".repeat(32), maxPages: 1 };
  await expect(searchWorkspaceTraces([wrong, west.profile], query)).rejects.toThrow("workspace identity");
  revokeSessionByToken({ workspace: west.workspace, token: west.sessionToken });
  await expect(searchWorkspaceTraces([east.profile, west.profile], query)).rejects.toThrow("403");
});

it("blocks federation before sending a credential when the initiating workspace stops egress", async () => {
  await activateKillSwitch({
    workspace: east.workspace,
    issuedBy: "fixture-owner",
    scope: { kind: "workspace", id: "workspace" },
    mode: "stop_all",
    reason: "test outbound read suspension",
    incidentId: null,
  });
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  try {
    await expect(
      searchWorkspaceTraces([east.profile], { fromMs, untilMs: Date.now(), maxPages: 2 }, east.workspace)
    ).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
  }
});
