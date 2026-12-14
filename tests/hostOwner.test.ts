import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createHostUser, createWorkspaceRecord, grantMembership, initHostDb } from "../src/workspaces/hostDb.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import { initWorkspace } from "../src/workspace.js";
import { initHostVault } from "../src/identity/hostVault.js";
import { authenticatorCode } from "../src/auth/totp.js";
import { issueOwnerLink } from "../src/auth/ownerLink.js";

async function company<T>(run: (base: string, hostDir: string, ownerSetup: string) => Promise<T>) {
  const hostDir = mkdtempSync(join(tmpdir(), "amc-company-"));
  let router: Awaited<ReturnType<typeof startWorkspaceRouter>> | null = null;
  try {
    initHostDb(hostDir);
    initHostVault(hostDir);
    const owner = createHostUser({ hostDir, username: "team", password: "company-owner-password", isHostAdmin: false });
    createHostUser({ hostDir, username: "admin", password: "company-admin-password", isHostAdmin: true });
    createHostUser({ hostDir, username: "reader", password: "company-reader-password", isHostAdmin: false });
    createWorkspaceRecord({ hostDir, workspaceId: "team-a", name: "School office" });
    initWorkspace({ workspacePath: hostWorkspaceDir(hostDir, "team-a"), trustBoundaryMode: "isolated" });
    for (const username of ["team", "reader"])
      grantMembership({ hostDir, username, workspaceId: "team-a", role: username === "team" ? "OWNER" : "VIEWER" });
    const code = issueOwnerLink({ root: hostDir, kind: "host", userId: owner.userId, username: owner.username });
    router = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0, defaultWorkspaceId: "team-a" });
    return await run("http://127.0.0.1:" + router.port, hostDir, code);
  } finally {
    await router?.close();
    rmSync(hostDir, { recursive: true, force: true });
  }
}

test("host and workspace logins verify a current owner factor and share its revocation", async () => {
  await company(async (base, hostDir, ownerSetup) => {
    const request = (path: string, body?: unknown, cookie = "") => fetch(base + path, {
      method: body ? "POST" : "GET", redirect: "manual", body: body ? JSON.stringify(body) : undefined,
      headers: { origin: base, "content-type": "application/json", cookie }
    });
    const cookie = (r: Response, name: string) => r.headers.getSetCookie().find(c => c.startsWith(name + "="))?.split(";")[0] ?? "";
    const user = { username: "team", password: "company-owner-password" };
    expect((await request("/host/api/login", { username: "admin", password: "company-admin-password" })).status).toBe(202);
    for (const route of ["/host/api/login", "/host/api/auth/login", "/w/team-a/auth/login", "/w/team-a/login", "/w/team-a/api/login"]) {
      const res = await request(route, user);
      expect(res.status, route).toBe(202);
      expect(cookie(res, "amc_session") || cookie(res, "amc_host_session")).toBe("");
    }
    const pending = cookie(await request("/host/api/login", { ...user, ownerSetup }), "amc_owner_check");
    expect(pending.length > 24).toBe(true);
    const show = "/host/api/owner-check", ws = "/w/team-a/auth/owner-check";
    expect(await (await request(ws, undefined, pending)).json()).toEqual({});
    expect((await request("/host/api/workspaces", undefined, pending)).status).toBe(401);
    const data = await (await request(show, undefined, pending)).json();
    expect(data.step).toBe("enroll");
    const code = authenticatorCode(data.manualKey, Date.now() - 30000);
    const done = await request(show, { oneTimeCode: code }, pending);
    expect(done.status).toBe(200);
    const host = cookie(done, "amc_host_session");
    expect((await request("/host/api/workspaces", undefined, host)).status).toBe(200);
    expect((await request("/w/team-a/login", { ...user, oneTimeCode: code })).status).toBe(401);
    const issued = await request("/w/team-a/login", { ...user, oneTimeCode: authenticatorCode(data.manualKey, Date.now()) });
    expect(issued.status).toBe(200);
    const scoped = cookie(issued, "amc_session");
    expect((await request("/w/team-a/auth/me", undefined, scoped)).status).toBe(200);
    const reader = await request("/host/api/login", { username: "reader", password: "company-reader-password" });
    expect(reader.status).toBe(200);
    grantMembership({ hostDir, username: "reader", workspaceId: "team-a", role: "OWNER" });
    expect((await request("/host/api/workspaces", undefined, cookie(reader, "amc_host_session"))).status).toBe(401);
    const recover = cookie(await request("/w/team-a/auth/login", user), "amc_owner_check");
    expect((await request(ws, { recoveryCode: data.recoveryCodes[0] }, recover)).status).toBe(202);
    expect((await request("/host/api/workspaces", undefined, host)).status).toBe(401);
    expect((await request("/w/team-a/auth/me", undefined, scoped)).status).toBe(401);
  });
}, 60000);
test.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("a workspace owner signs in from the company dashboard and opens the authorized workspace", async () => {
  await company(async (base, _root, ownerSetup) => {
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({ executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
    try {
      const page = await browser.newPage({ viewport: { width: 360, height: 790 } });
      page.setDefaultTimeout(10000);
      await page.goto(base + "/host/console");
      const shot = async (name: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (process.env.AMC_TRIAL_SHOTS) await page.screenshot({ path: join(process.env.AMC_TRIAL_SHOTS, name + ".png"), fullPage: true });
      };
      await page.locator("#u").waitFor();
      await shot("company-signin");
      await page.locator("#u").fill("team");
      await page.locator("#p").fill("company-owner-password");
      await page.locator("#login").click();
      await page.locator("#ownerCode").fill(ownerSetup);
      await page.locator("#ownerContinue").click();
      await page.locator("#ownerManual").click();
      const secret = (await page.locator("#ownerManualKey").innerText()).replaceAll(" ", "");
      await page.locator("#ownerCode").fill(authenticatorCode(secret, Date.now()));
      await page.locator("#ownerContinue").click();
      await page.locator("#ownerKept").check();
      await page.locator("#ownerConfirm").click();
      await page.getByText("School office").waitFor();
      await shot("company-home");
      const href = await page.getByRole("link", { name: "Open", exact: true }).getAttribute("href");
      expect(href).toBe("/host/api/workspaces/team-a/open");
      await page.getByRole("link", { name: "Open", exact: true }).click();
      await page.waitForURL(url => url.pathname.startsWith("/w/team-a/console"));
      expect((await page.request.get(base + "/w/team-a/auth/me")).status()).toBe(200);
    } finally { await browser.close(); }
  });
}, 60000);
