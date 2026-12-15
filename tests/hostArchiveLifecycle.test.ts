import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runStudioForeground } from "../src/studio/studioSupervisor.js";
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

it("waits for work after client disconnect before closing the ToolHub journal", async () => {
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
  let ended = false;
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
    closing = api.close().then(() => { ended = true; });
    await new Promise(done => setTimeout(done, 200));
    expect(ended).toBe(false);
    expect(closeTool).not.toHaveBeenCalled();
  } finally {
    finish(); controller.abort();
    await (closing ?? api.close());
  }
  expect(closeTool).toHaveBeenCalledOnce();
}, 60000);
