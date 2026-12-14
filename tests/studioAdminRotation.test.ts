import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { ensureAdminToken, readAdminToken } from "../src/studio/studioState.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";

test("an admin token from an older Studio has no deadline and is retired on upgrade", () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-admin-migrate-"));
  ensureAdminToken(workspace);
  const path = join(workspace, ".amc", "studio", "admin.token");
  const old = "b".repeat(64);
  writeFileSync(path, old + "\n");
  expect(() => readAdminToken(workspace)).toThrow();
  expect(ensureAdminToken(workspace)).not.toBe(old);
});

test("amc studio rotate-admin-token takes effect immediately. Expiry closes the same running server", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-admin-expiry-"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const old = ensureAdminToken(workspace);
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: old });
  const me = (token: string) => fetch(api.url + "/auth/me", { headers: { "x-amc-admin-token": token } });
  try {
    const first = await me(old);
    expect(first.status).toBe(200);
    const { issuedTs, expiresTs } = await first.json();
    expect(expiresTs - issuedTs).toBe(60 * 60_000);
    expect((await (await me(old)).json()).expiresTs).toBe(expiresTs);
    const env = { ...process.env };
    for (const name of AGENT_ENV_MARKERS) delete env[name];
    const result = spawnSync(process.execPath, [resolve("dist/cli.js"), "studio", "rotate-admin-token", "--json"], {
      cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8"
    });
    expect(result.status, result.stderr).toBe(0);
    const info = JSON.parse(result.stdout);
    expect(info.expiresTs - info.issuedTs).toBe(3600000);
    const fresh = readAdminToken(workspace);
    expect(result.stdout + result.stderr).not.toContain(fresh);
    expect(result.stdout + result.stderr).not.toContain(old);
    expect((await me(old)).status).toBe(401);
    const response = await me(fresh);
    expect(response.status).toBe(200);
    const expires = (await response.json()).expiresTs;
    expect(expires).toBeGreaterThan(expiresTs);
    vi.spyOn(Date, "now").mockReturnValue(expires);
    expect((await me(fresh)).status).toBe(401);
    expect(() => readAdminToken(workspace)).toThrow(/expired/i);
    expect(readFileSync(join(workspace, ".amc/studio/admin.token"), "utf8").trim()).toBe(fresh);
  } finally {
    vi.restoreAllMocks();
    await api.close();
  }
}, 60_000);
