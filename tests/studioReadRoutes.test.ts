import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initUsersConfig } from "../src/auth/authApi.js";

const TOKEN = "studio-read-routes-admin-token";
let root: string, runtime: Awaited<ReturnType<typeof startStudioApiServer>>;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-studio-read-routes-")));
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace: root, username: "route-owner", password: randomUUID() });
  runtime = await startStudioApiServer({ workspace: root, host: "127.0.0.1", port: 4461, token: TOKEN });
}, 60_000);
afterAll(async () => {
  await runtime?.close();
  rmSync(root, { recursive: true, force: true });
});

async function get(path: string, token: string | null = TOKEN): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${runtime.url}${path}`, { headers: token === null ? {} : { "x-amc-admin-token": token } });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe("studio read routes", () => {
  it("refuses a request without the admin token", async () => {
    expect((await get("/ops/backup/status", null)).status).toBe(401);
    expect((await get("/ops/backup/status", "wrong-token")).status).toBe(401);
  });

  it("warns when the workspace has no recorded backup", async () => {
    const { status, body } = await get("/ops/backup/status");
    expect(status).toBe(200);
    expect(body).toMatchObject({ lastBackupTs: null, backupAgeDays: null, warning: true, backupEventHash: null });
    expect(typeof body.warningThresholdDays).toBe("number");
  });

  it("returns an empty outcome history for an agent without outcome reports", async () => {
    expect(await get("/outcomes/history?agentId=default&limit=5")).toEqual({ status: 200, body: { agentId: "default", rows: [] } });
  });

  it("reads a compliance framework case-insensitively and falls back to SOC2 for an unknown one", async () => {
    const named = await get("/compliance/report?framework=gdpr");
    const unknown = await get("/compliance/report?framework=not-a-framework");
    expect(named.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(named.body.framework).toBe("GDPR");
    expect(unknown.body.framework).toBe("SOC2");
  });

  it("lists human users without credential material", async () => {
    const { status, body } = await get("/users");
    expect(status).toBe(200);
    const users = body.users as Array<Record<string, unknown>>;
    expect(users.map(user => [user.username, user.roles])).toEqual([["route-owner", ["OWNER"]]]);
    expect(Object.keys(users[0]!).sort()).toEqual(["createdTs", "roles", "status", "userId", "username"]);
  });
});

describe("studio users route without a users config", () => {
  it("answers a plain 404 that names the setup step instead of a server error", async () => {
    const bare = realpathSync(mkdtempSync(join(tmpdir(), "amc-studio-no-users-")));
    initWorkspace({ workspacePath: bare, trustBoundaryMode: "isolated" });
    const server = await startStudioApiServer({ workspace: bare, host: "127.0.0.1", port: 4462, token: TOKEN });
    try {
      const response = await fetch(`${server.url}/users`, { headers: { "x-amc-admin-token": TOKEN } });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "No console users are set up in this workspace yet. Run amc user init to create the first owner." });
    } finally {
      await server.close();
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
