import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createHostUser, createWorkspaceRecord, grantMembership, initHostDb, openHostDb } from "../src/workspaces/hostDb.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import { initWorkspace } from "../src/workspace.js";
import { initHostVault } from "../src/identity/hostVault.js";
import { initIdentityConfig } from "../src/identity/identityConfig.js";
import { authenticatorCode } from "../src/auth/totp.js";
import { issueOwnerLink } from "../src/auth/ownerLink.js";

async function company<T>(run: (base: string, hostDir: string, ownerSetup: string) => Promise<T>, signed = false) {
  const hostDir = mkdtempSync(join(tmpdir(), "amc-company-"));
  let router: Awaited<ReturnType<typeof startWorkspaceRouter>> | null = null;
  try {
    initHostDb(hostDir);
    initHostVault(hostDir);
    if (signed) initIdentityConfig(hostDir);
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

test.each([
  { signed: false, path: "/host/api", session: "amc_host_session" },
  { signed: true, path: "/host/api", session: "amc_session" },
  { signed: false, path: "/w/team-a/auth", session: "amc_session" },
  { signed: true, path: "/w/team-a/auth", session: "amc_session" }
])("a $path challenge expires after a reader signs in, signed identity = $signed", async ({ signed, path, session }) => {
  await company(async (base, _dir, ownerSetup) => {
    const request = (suffix: string, body?: unknown, cookie = "") => fetch(base + path + "/" + suffix, {
      method: body ? "POST" : "GET", redirect: "manual", body: body ? JSON.stringify(body) : undefined,
      headers: { origin: base, "content-type": "application/json", cookie }
    });
    const credential = (response: Response, name: string) => {
      const value = response.headers.getSetCookie().find(c => c.startsWith(name + "="))?.split(";")[0] ?? "";
      expect(value.length).toBeGreaterThan(24);
      return value;
    };
    const first = await request("login", { username: "team", password: "company-owner-password", ownerSetup });
    expect(first.status).toBe(202);
    const pending = credential(first, "amc_owner_check");
    const enrollment = await (await request("owner-check", undefined, pending)).json();
    expect(enrollment.step).toBe("enroll");
    // This sign-in began in a second tab, before receiving the challenge cookie.
    const reader = await request("login", { username: "reader", password: "company-reader-password" });
    expect(reader.status).toBe(200);
    const replacement = credential(reader, session);
    const submit = () => request("owner-check", { oneTimeCode: authenticatorCode(enrollment.manualKey, Date.now()) }, pending + "; " + replacement);
    const stale = await submit();
    expect(stale.status).toBe(401);
    expect(stale.headers.has("set-cookie")).toBe(false);
    const view = await request("owner-check", undefined, pending);
    expect(await view.text()).toMatch(/^\s*\{\s*\}\s*$/);
    expect((await submit()).status).toBe(401);
  }, signed);
}, 60000);

test("a malformed pending company cookie cannot interrupt a new login", async () => {
  await company(async base => {
    const response = await fetch(base + "/host/api/login", {
      method: "POST", redirect: "manual", body: JSON.stringify({ username: "admin", password: "company-admin-password" }),
      headers: { origin: base, "content-type": "application/json", cookie: "amc_owner_check=%xx" }
    });
    expect(response.status).toBe(202);
    expect(response.headers.has("set-cookie")).toBe(true);
  });
}, 60000);


test("one failed company password produces one audit event on its own sign-in route", async () => {
  await company(async (base, hostDir) => {
    const routes = ["/host/api/login", "/w/team-a/login"];
    for (const route of routes) {
      const response = await fetch(base + route, {
        method: "POST", headers: { origin: base, "content-type": "application/json" },
        body: JSON.stringify({ username: "team", password: "invalid" })
      });
      expect(response.status).toBe(401);
    }
    const handle = openHostDb(hostDir);
    try {
      const rows = handle.db.prepare("SELECT meta_json FROM host_audit WHERE event_type='HUMAN_LOGIN_FAILED' ORDER BY rowid").all() as { meta_json: string }[];
      expect(rows.map(row => JSON.parse(row.meta_json).route)).toEqual(routes);
    } finally { handle.close(); }
  });
}, 60000);

test("a recovery code typed as the user name stays out of the company records", async () => {
  await company(async (base, hostDir) => {
    const typed = randomUUID().toUpperCase().replaceAll("-", "").match(/.{8}/g)!.join("-");
    const response = await fetch(base + "/host/api/login", {
      method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ username: typed, password: "invalid" })
    });
    expect(response.status).toBe(401);
    const handle = openHostDb(hostDir);
    try {
      const rows = JSON.stringify(handle.db.prepare("SELECT * FROM host_audit WHERE event_type='HUMAN_LOGIN_FAILED'").all());
      expect([rows.includes(typed), rows.includes("a name with the form of a recovery code")]).toEqual([false, true]);
    } finally { handle.close(); }
  });
}, 60000);

test.each([false, true])("host and workspace logins verify a current owner factor and share its revocation, signed identity = %s", async signed => {
  const hostCookie = signed ? "amc_session" : "amc_host_session";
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
    const host = cookie(done, hostCookie);
    expect((await request("/host/api/workspaces", undefined, host)).status).toBe(200);
    expect((await request("/w/team-a/login", { ...user, oneTimeCode: code })).status).toBe(401);
    const issued = await request("/w/team-a/login", { ...user, oneTimeCode: authenticatorCode(data.manualKey, Date.now()) });
    expect(issued.status).toBe(200);
    const scoped = cookie(issued, "amc_session");
    expect((await request("/w/team-a/auth/me", undefined, scoped)).status).toBe(200);
    const reader = await request("/host/api/login", { username: "reader", password: "company-reader-password" });
    expect(reader.status).toBe(200);
    grantMembership({ hostDir, username: "reader", workspaceId: "team-a", role: "OWNER" });
    expect((await request("/host/api/workspaces", undefined, cookie(reader, hostCookie))).status).toBe(401);
    const recover = cookie(await request("/w/team-a/auth/login", user), "amc_owner_check");
    expect((await request(ws, { recoveryCode: data.recoveryCodes[0] }, recover)).status).toBe(202);
    expect((await request("/host/api/workspaces", undefined, host)).status).toBe(401);
    expect((await request("/w/team-a/auth/me", undefined, scoped)).status).toBe(401);
    expect((await request("/w/team-a/readyz", undefined, scoped)).status).toBe(401);
  }, signed);
}, 60000);

test.each([false, true])("company sign-out retires a workspace opened from the dashboard, signed identity = %s", async signed => {
  await company(async base => {
    const request = (path: string, cookie = "", body?: object) => fetch(base + path, {
      method: body ? "POST" : "GET", redirect: "manual", body: body ? JSON.stringify(body) : undefined,
      headers: { origin: base, "content-type": "application/json", cookie }
    });
    const login = await request("/host/api/login", "", { username: "reader", password: "company-reader-password" });
    expect(login.status).toBe(200);
    const host = login.headers.getSetCookie()[0]!.split(";")[0]!;
    const opened = await request("/host/api/workspaces/team-a/open", host);
    expect(opened.status).toBe(302);
    const scoped = opened.headers.getSetCookie()[0]!.split(";")[0]!;
    expect((await request("/w/team-a/auth/me", scoped)).status).toBe(200);
    expect((await request("/host/api/logout", host, {})).status).toBe(200);
    expect((await request("/w/team-a/auth/me", scoped)).status).toBe(401);
    expect((await request("/host/api/workspaces", host)).status).toBe(401);
  }, signed);
}, 60000);
test("a changed signed company session no longer grants portfolio or child access", async () => {
  await company(async (base, hostDir) => {
    const login = await fetch(base + "/host/api/login", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "reader", password: "company-reader-password" }) });
    const host = login.headers.getSetCookie()[0]!.split(";")[0]!;
    const opened = await fetch(base + "/host/api/workspaces/team-a/open", { redirect: "manual", headers: { cookie: host } });
    expect(opened.status).toBe(302);
    const child = opened.headers.getSetCookie()[0]!.split(";")[0]!;
    const handle = openHostDb(hostDir);
    try { expect(handle.db.prepare("UPDATE host_sessions SET csrf_token = 'retired'").run().changes).toBe(1); }
    finally { handle.close(); }
    for (const [path, cookie] of [["/host/api/workspaces", host], ["/w/team-a/auth/me", child], ["/w/team-a/readyz", child]] as const)
      expect((await fetch(base + path, { headers: { cookie }, redirect: "manual" })).status).toBe(401);
  }, true);
}, 60000);

test.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1").each([false, true])("a company owner opens a workspace then ends the linked session, signed identity = %s", async signed => {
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
      await page.goto(base + "/host/console");
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.locator("#u").waitFor();
      expect((await page.request.get(base + "/w/team-a/auth/me")).status()).toBe(401);
    } finally { await browser.close(); }
  }, signed);
}, 60000);
