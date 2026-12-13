import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { initUsersConfig, usersConfigSigPath, listUsers, verifyUsersConfigSignature } from "../src/auth/authApi.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

async function fresh(run: (ctx: { workspace: string; base: string; code: string; token: string }) => Promise<void>, terminal = true) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-owner-")));
  const workspace = join(dir, "ws"), token = randomUUID();
  let code = "";
  vi.stubEnv("AMC_HOME", join(dir, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(dir, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  let server: Awaited<ReturnType<typeof startStudioApiServer>> | undefined;
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    server = await startStudioApiServer({ workspace, token, host: "127.0.0.1", port: 0,
      ...(terminal ? { firstOwnerTerminal: (value: string) => { code = value; } } : {}) });
    await run({ workspace, base: server.url, code, token });
  } finally {
    await server?.close();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}

const status = (base: string) => fetch(base + "/auth/first-owner").then(r => r.json());
const claim = (base: string, code: string, username = "first", headers = {}) => fetch(base + "/auth/first-owner", {
  method: "POST", headers: { origin: base, "content-type": "application/json", ...headers },
  body: JSON.stringify({ code, username, password: randomUUID() })
});

test("only a local first owner can consume the terminal code, once", async () => {
  await fresh(async ({ workspace, base, code, token }) => {
    expect(code).toMatch(/^[\w-]{32}$/);
    expect(await status(base)).toEqual({ setup: "terminal-code" });
    for (const route of ["/cli/exec", "/cli/batch", "/cli/validate", "/cli/commands", "/auth/me", "/health"]) {
      const post = ["/cli/exec", "/cli/batch", "/cli/validate"].includes(route);
      const command = { command: "--version" };
      const reply = await fetch(base + route, { headers: { "x-amc-admin-token": token, "content-type": "application/json" },
        ...(post ? {method: "POST", body: JSON.stringify(route === "/cli/batch" ? {commands: [command]} : command)} : {}) });
      expect(reply.status, route).toBe(200);
      expect(await reply.text()).not.toContain(code);
    }
    expect((await claim(base, token)).status).toBe(403);
    expect((await claim(base, code, "first", { origin: "https://other.invalid" })).status).toBe(403);
    expect((await claim(base, code, "first", { "x-forwarded-for": "127.0.0.1" })).status).toBe(403);
    const results = await Promise.all([claim(base, code), claim(base, code, "other")]);
    expect(results.map(r => r.status).sort()).toEqual([201, 403]);
    expect((await claim(base, code)).status).toBe(403);
    expect(await status(base)).toEqual({ setup: "closed" });
    expect(verifyUsersConfigSignature(workspace).valid).toBe(true);
    const users = listUsers(workspace);
    expect(users).toHaveLength(1);
    expect(users[0]?.roles).toEqual(["OWNER"]);
  });
}, 45000);

test("an existing account or partial signature closes first-owner setup", async () => {
  await fresh(async ({ workspace, base, code }) => {
    initUsersConfig({ workspace, username: "initial", password: randomUUID() });
    expect((await claim(base, code)).status).toBe(403);
    expect(listUsers(workspace).map(user => user.username)).toEqual(["initial"]);
  });
  await fresh(async ({ workspace, base, code }) => {
    writeFileSync(usersConfigSigPath(workspace), "broken");
    expect((await claim(base, code)).status).toBe(403);
    expect(await status(base)).toEqual({ setup: "closed" });
  });
}, 45000);

test("no interactive terminal offers only the copyable local command", async () => {
  await fresh(async ({ base, code }) => {
    expect(code).toBe("");
    expect(await status(base)).toEqual({ setup: "command" });
    expect((await claim(base, randomUUID())).status).toBe(403);
    if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
      const { chromium } = await import("@playwright/test");
      const browser = await chromium.launch({ executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
      try {
        const page = await browser.newPage();
        await page.goto(base + "/console/login");
        await page.locator("#loginForm").waitFor({ timeout: 7000 });
        const card = page.locator(".auth-card");
        expect(await card.innerText()).toContain("amc user init --username owner");
        expect(await card.innerText()).not.toContain("Ask an OWNER");
        expect(await page.locator("#firstOwnerCode").count()).toBe(0);
      } finally { await browser.close(); }
    }
  }, false);
}, 30000);

test("an expired setup code cannot create an account", async () => {
  await fresh(async ({ base, code }) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601_000);
    try {
      expect((await claim(base, code)).status).toBe(403);
      expect(await status(base)).toEqual({ setup: "command" });
    } finally { clock.mockRestore(); }
  });
}, 30000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("the new owner signs in without leaving the first account form", async () => {
  await fresh(async ({ base, code }) => {
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({ executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
    try {
      const page = await browser.newPage();
      await page.goto(base + "/console/login");
      await page.locator("#firstOwnerCode").fill(code, {timeout: 7000});
      await page.locator("#loginUser").fill("first");
      await page.locator("#loginPass").fill(randomUUID());
      await page.locator("#loginBtn").click();
      await page.waitForURL(base + "/console/home", { timeout: 12000 });
      const me = await page.request.get(base + "/auth/me");
      expect((await me.json()).roles).toEqual(["OWNER"]);
      expect((await claim(base, code)).status).toBe(403);
      const sample = page.locator("#homeStart .picture-grid a").first();
      await page.locator("#homeRunTile").filter({ hasText: "Try a sample task" }).waitFor({ timeout: 12000 });
      expect(await sample.getAttribute("id")).toBe("homeRunTile");
      await sample.click();
      await page.waitForFunction(() => (document.querySelector("#nativeTaskPrompt") as HTMLTextAreaElement | null)?.value,
        undefined, { timeout: 12000 });
      expect(await page.locator("#nativeTaskProvider").inputValue()).toBe("stub");
      expect(await page.locator("#nativeTaskTools").inputValue()).toBe("none");
    } finally { await browser.close(); }
  });
}, 60000);
