import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as delivery from "../src/integrations/integrationDispatcher.js";
import { studioLogsDir } from "../src/studio/studioState.js";
import { runStudioForeground, startStudioDaemon } from "../src/studio/studioSupervisor.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { issueLeaseToken } from "../src/leases/leaseSigner.js";
import { initUsersConfig } from "../src/auth/authApi.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import { withLegalHoldLock } from "../src/residency/legalHoldRegistry.js";
import { createWorkspaceRecord, getWorkspaceRecord, initHostDb, openHostDb } from "../src/workspaces/hostDb.js";
import { hostWorkspaceDeleteCli, hostWorkspacePurgeCli } from "../src/workspaces/hostCli.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { WorkspaceRuntimeClosingError, WorkspaceRuntimeRegistry } from "../src/workspaces/workspaceRuntimeRegistry.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import { initWorkspace } from "../src/workspace.js";

let host: string;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "isolated-archive-runtime-fixture");
  host = realpathSync(mkdtempSync(join(tmpdir(), "amc-archive-lifecycle-")));
  initHostDb(host);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(host, { recursive: true, force: true });
});

function seed() {
  const workspaceId = "books";
  createWorkspaceRecord({ hostDir: host, workspaceId, name: workspaceId });
  const dir = hostWorkspaceDir(host, workspaceId);
  mkdirSync(join(dir, ".amc"), { recursive: true });
  return dir;
}

it("refuses to run standalone Studio inside a hosted workspace, including an alias or a retained copy", async () => {
  const workspace = seed();
  const alias = join(host, "alias");
  symlinkSync(workspace, alias, "dir");
  for (const dir of [workspace, alias]) {
    await expect(runStudioForeground({ workspace: dir })).rejects.toThrow(/hosted workspace/);
    await expect(startStudioDaemon(dir)).rejects.toThrow(/hosted workspace/);
    await expect(startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: 0, token: "local-only" }))
      .rejects.toThrow(/hosted workspace/);
  }
  const retained = hostWorkspaceDeleteCli(host, "books");
  for (const dir of [workspace, retained]) {
    await expect(runStudioForeground({ workspace: dir })).rejects.toThrow(/hosted workspace/);
  }
  expect(existsSync(workspace)).toBe(false);
});

it("holds a nested demo before preparing credentials or a database in the retained workspace", async () => {
  seed();
  const workspace = hostWorkspaceDeleteCli(host, "books");
  const hostDir = join(workspace, ".amc", "demo-host");
  const log = join(studioLogsDir(workspace), "retained.log");
  mkdirSync(studioLogsDir(workspace), { recursive: true });
  writeFileSync(log, "retained");
  utimesSync(log, 1, 1);
  await expect(startStudioDaemon(workspace, { hostDir, defaultWorkspaceId: "demo", allowLocalDemoWorkspace: true }))
    .rejects.toThrow(/hosted workspace/);
  expect(existsSync(log)).toBe(true);
  await expect(runStudioForeground({ workspace, hostDir, defaultWorkspaceId: "demo", allowLocalDemoWorkspace: true }))
    .rejects.toThrow(/hosted workspace/);
  expect(existsSync(hostDir)).toBe(false);
});

it("does not start scheduled deliveries on a failed bind and closes the journal before retry", async () => {
  const workspace = join(host, "independent");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const occupied = createServer();
  await new Promise<void>(done => occupied.listen(0, "127.0.0.1", done));
  const address = occupied.address();
  if (!address || typeof address === "string") throw new Error("No port");
  const options = { workspace, host: "127.0.0.1", port: address.port, token: "local-start-fixture" };
  const closeTool = vi.spyOn(ToolHubService.prototype, "close");
  const queue = vi.spyOn(delivery, "drainDueIntegrationDeliveriesWithAuthority");
  try {
    await expect(startStudioApiServer(options)).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(queue).not.toHaveBeenCalled();
    expect(closeTool).toHaveBeenCalledTimes(1);
  } finally { await new Promise<void>(done => occupied.close(() => done())); }
  const api = await startStudioApiServer(options);
  try {
    // The first drain follows asynchronous notice reconciliation after bind.
    await vi.waitFor(() => expect(queue).toHaveBeenCalledTimes(1));
  } finally { await api.close(); }
  expect(queue).toHaveBeenCalledTimes(1);
  expect(closeTool).toHaveBeenCalledTimes(2);
}, 60000);

it("holds the workspace in place for a concurrent hold writer", () => {
  const source = seed();
  withLegalHoldLock(source, () => {
    expect(() => hostWorkspaceDeleteCli(host, "books")).toThrow();
    expect(getWorkspaceRecord(host, "books")?.status).toBe("ACTIVE");
    expect(existsSync(source)).toBe(true);
  });
  expect(existsSync(hostWorkspaceDeleteCli(host, "books"))).toBe(true);
});

it("requires offline access for CLI archive, resume and purge while the host owns these workspaces", async () => {
  const source = seed();
  const live = await startWorkspaceRouter({ hostDir: host, host: "127.0.0.1", port: 0 });
  try {
    const idle = await fetch("http://127.0.0.1:" + live.port + "/host/api/owner-check");
    expect([idle.status, await idle.json()]).toEqual([200, {}]);
    expect(() => hostWorkspaceDeleteCli(host, "books", { resume: true })).toThrow(/busy|stop the host/i);
    expect(() => hostWorkspacePurgeCli(host, "books")).toThrow(/busy|stop the host/i);
    expect(() => hostWorkspaceDeleteCli(host, "books")).toThrow(/busy|stop the host/i);
    expect(existsSync(source)).toBe(true);
  } finally { await live.close(); }
  expect(existsSync(hostWorkspaceDeleteCli(host, "books"))).toBe(true);
});

it.each(["SUSPENDED", "DELETED"])("keeps a %s default workspace absent after a host restart", async status => {
  const source = seed();
  const handle = openHostDb(host);
  try {
    if (status === "SUSPENDED") handle.db.exec(`CREATE TRIGGER fixture_stop BEFORE INSERT ON host_audit
      WHEN NEW.event_type = 'WORKSPACE_DELETED' BEGIN SELECT RAISE(ABORT, 'fixture stop'); END;`);
  } finally { handle.close(); }
  if (status === "SUSPENDED") expect(() => hostWorkspaceDeleteCli(host, "books")).toThrow(/incomplete/i);
  else hostWorkspaceDeleteCli(host, "books");
  expect(existsSync(source)).toBe(false);
  const port = createServer();
  await new Promise<void>(done => port.listen(0, "127.0.0.1", done));
  const address = port.address();
  await new Promise<void>(done => port.close(() => done()));
  if (!address || typeof address === "string") throw new Error("No port");
  const runtime = await runStudioForeground({ workspace: host, hostDir: host, defaultWorkspaceId: "books",
    apiHost: "127.0.0.1", apiPort: address.port });
  try {
    expect(getWorkspaceRecord(host, "books")?.status).toBe(status);
    expect(existsSync(source)).toBe(false);
  } finally { await runtime.stop(); }
  if (status === "SUSPENDED") {
    const db = openHostDb(host);
    try { db.db.exec("DROP TRIGGER fixture_stop"); } finally { db.close(); }
    expect(existsSync(hostWorkspaceDeleteCli(host, "books", { resume: true }))).toBe(true);
  }
}, 60000);

it("closes admission for session writes and waits for the active signer without stopping another workspace", async () => {
  const registry = new WorkspaceRuntimeRegistry<{ close(): Promise<void> }>();
  let finish!: () => void;
  const signing = new Promise<void>(resolve => { finish = resolve; });
  const write = registry.withSessionWrite("books", () => signing);
  const publish = vi.fn();
  const stop = registry.withStoppedWorkspace("books", publish);
  try {
    await expect(registry.withSessionWrite("books", async () => true)).rejects.toBeInstanceOf(WorkspaceRuntimeClosingError);
    await expect(registry.withSessionWrite("other", async () => true)).resolves.toBe(true);
    expect(publish).not.toHaveBeenCalled();
  } finally { finish(); await write; await stop; await registry.close(); }
  expect(publish).toHaveBeenCalledTimes(1);
});

it.each([false, true])("drains a disconnected writer before closing the journal, deadline exceeded %s", async exceeded => {
  const workspace = join(host, "isolated");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace, username: "trial", password: "delayed-intent-fixture" });
  const token = "test-delayed-intent-studio";
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token });
  const closeTool = vi.spyOn(ToolHubService.prototype, "close");
  const controller = new AbortController();
  let finish!: () => void;
  const wait = new Promise<void>(done => { finish = done; });
  const create = vi.spyOn(ToolHubService.prototype, "createIntentAsync").mockImplementationOnce(async () => {
    await wait;
    throw new SyntaxError("end isolated pending request");
  });
  const registry = new WorkspaceRuntimeRegistry<{ close(): Promise<void> }>();
  await registry.getOrCreate("books", async () => api);
  const publish = vi.fn();
  let closing: Promise<void> | undefined;
  try {
    const idle = await fetch(api.url + "/auth/owner-check");
    expect([idle.status, await idle.json()]).toEqual([200, {}]);
    const grant = issueLeaseToken({ workspace, workspaceId: "default", agentId: "default",
      ttlMs: 60000, scopes: ["toolhub:intent"], routeAllowlist: ["/"], modelAllowlist: ["*"],
      maxRequestsPerMinute: 10, maxTokensPerMinute: 1000, maxCostUsdPerDay: null });
    const request = fetch(api.url + "/toolhub/intent", { method: "POST", signal: controller.signal,
      headers: { "x-amc-lease": grant.token, "content-type": "application/json" },
      body: JSON.stringify({ toolName: "fixture", args: {}, requestedMode: "SIMULATE" }) }).catch(() => null);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce(), { timeout: 5000 });
    controller.abort();
    await request;
    const archive = registry.withStoppedWorkspace("books", publish);
    closing = exceeded ? expect(archive).rejects.toThrow(/writers are still running/).then(() => undefined) : archive;
    if (exceeded) {
      await closing;
      await expect(registry.withStoppedWorkspace("books", publish)).rejects.toBeInstanceOf(WorkspaceRuntimeClosingError);
    } else await new Promise(done => setTimeout(done, 200));
    expect(publish).not.toHaveBeenCalled();
    expect(closeTool).not.toHaveBeenCalled();
  } finally {
    finish(); controller.abort();
    await (closing ?? registry.close());
  }
  await vi.waitFor(() => expect(closeTool).toHaveBeenCalledOnce());
  if (exceeded) await expect(registry.close()).rejects.toThrow(/did not close cleanly/);
  else await registry.close();
  expect(publish).toHaveBeenCalledTimes(exceeded ? 0 : 1);
  expect(closeTool).toHaveBeenCalledOnce();
}, 60000);
