import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { initWorkspace } from "../src/workspace.js";
import { initUsersConfig, usersConfigSigPath, listUsers, verifyUsersConfigSignature } from "../src/auth/authApi.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import * as ownerPairing from "../src/auth/ownerLink.js";
import { authenticatorCode } from "../src/auth/totp.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { approvalPolicyPath, verifyApprovalPolicySignature } from "../src/approvals/approvalPolicyEngine.js";

async function fresh(run: (ctx: { workspace: string; base: string; code: string; token: string; expiresAt: number }) => Promise<void>, terminal = true, consumeFirstOwnerPermit?: () => true,
  firstOwnerResult?: (created: boolean) => void) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-owner-")));
  const workspace = join(dir, "ws"), token = randomUUID();
  let code = "", expiresAt = 0;
  vi.stubEnv("AMC_HOME", join(dir, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(dir, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  let server: Awaited<ReturnType<typeof startStudioApiServer>> | undefined;
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    server = await startStudioApiServer({ workspace, token, consumeFirstOwnerPermit, firstOwnerResult, host: "127.0.0.1", port: 0,
      ...(terminal ? { firstOwnerTerminal: (value: string, deadline: number) => { code = value; expiresAt = deadline; } } : {}) });
    await run({ workspace, base: server.url, code, token, expiresAt });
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

test("a desktop owner must consume the local setup permission before the account can be written", async () => {
  const consume = vi.fn(() => { throw new Error("Local setup permission unavailable"); });
  await fresh(async ({ workspace, base, code }) => {
    expect((await claim(base, code + "x")).status).toBe(403);
    expect(consume).not.toHaveBeenCalled();
    expect((await claim(base, code)).status).toBe(403);
    expect(consume).toHaveBeenCalledTimes(1);
    expect(existsSync(join(workspace, ".amc", "users.yaml"))).toBe(false);
    expect((await claim(base, code)).status).toBe(403);
    expect(consume).toHaveBeenCalledTimes(1);
  }, true, consume);
});

test("a live one-time desktop permit creates exactly one signed owner", async () => {
  const consume = vi.fn(() => true as const);
  const recorded: boolean[] = [];
  await fresh(async ({ workspace, base, code, expiresAt }) => {
    expect(expiresAt).toBeGreaterThan(Date.now());
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 600_000);
    expect(recorded).toEqual([]);
    expect((await claim(base, code, "desk")).status).toBe(201);
    expect(recorded).toEqual([true]);
    expect(verifyUsersConfigSignature(workspace).valid).toBe(true);
    expect((await claim(base, code, "again")).status).toBe(403);
    expect(consume).toHaveBeenCalledTimes(1);
    expect(listUsers(workspace).map(user => user.username)).toEqual(["desk"]);
    expect(recorded).toEqual([true]);
  }, true, consume, value => { recorded.push(value); });
});

test("a spent setup permit cannot report a successful sign-in link when pairing failed", async () => {
  const events: string[] = [];
  const link = vi.spyOn(ownerPairing, "issueOwnerLink").mockImplementationOnce(() => {
    events.push("link");
    throw new Error("fixture unavailable");
  });
  try {
    await fresh(async ({ workspace, base, code }) => {
      expect((await claim(base, code, "desk")).status).toBe(403);
      expect(verifyUsersConfigSignature(workspace).valid).toBe(true);
      expect((await claim(base, code, "again")).status).toBe(403);
      expect(events).toEqual(["spent", "link", "closed"]);
    }, true, () => { events.push("spent"); return true; }, created => { events.push(created ? "claimed" : "closed"); });
  } finally { link.mockRestore(); }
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

test("a second desktop window shows account creation in progress until the first claim finishes", async () => {
  const accounts = await import("../src/auth/authApi.js");
  const write = accounts.initUsersConfigAsync;
  let signing!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { signing = resolve; });
  const proceed = new Promise<void>(resolve => { release = resolve; });
  const capture = vi.spyOn(accounts, "initUsersConfigAsync").mockImplementationOnce(async (...args) => {
    signing();
    await proceed;
    return write(...args);
  });
  try {
    await fresh(async ({ base, code }) => {
      const creating = claim(base, code);
      try {
        await Promise.race([started, creating.then(() => { throw new Error("Expected the first owner writer"); })]);
        expect(await status(base)).toEqual({ setup: "creating" });
        expect((await claim(base, code)).status).toBe(403);
      } finally {
        release();
        expect((await creating).status).toBe(201);
      }
      expect(await status(base)).toEqual({ setup: "closed" });
    }, true, () => true);
  } finally { release(); capture.mockRestore(); }
}, 30_000);

test("an unsupported method cannot spend a desktop permit or turn into a setup request", async () => {
  const consume = vi.fn(() => true as const);
  await fresh(async ({ base, code }) => {
    const response = await fetch(base + "/auth/first-owner", {
      method: "PUT", headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ code, username: "first", password: randomUUID() })
    });
    expect(response.status).toBe(403);
    expect(consume).not.toHaveBeenCalled();
    expect(await status(base)).toEqual({ setup: "terminal-code" });
    expect((await claim(base, code)).status).toBe(201);
    expect(consume).toHaveBeenCalledOnce();
  }, true, consume);
}, 30_000);

test("an expired desktop permit asks for restart without offering a second enrollment path", async () => {
  const consume = vi.fn(() => true as const);
  await fresh(async ({ base, code, expiresAt }) => {
    expect(await status(base)).toEqual({ setup: "terminal-code" });
    const clock = vi.spyOn(Date, "now").mockReturnValue(expiresAt);
    try {
      expect((await claim(base, code)).status).toBe(403);
      expect(await status(base)).toEqual({ setup: "desktop-restart" });
      expect(consume).not.toHaveBeenCalled();
    } finally { clock.mockRestore(); }
  }, true, consume);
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
  await fresh(async ({ base, code, workspace }) => {
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({ executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
    try {
      const page = await browser.newPage();
      // The terminal menu sends a first-time owner here before a console account exists.
      await page.goto(base + "/console/a4?try=1");
      await page.locator('a[href*="login?next="]').click({ timeout: 12_000 });
      await page.locator("#firstOwnerCode").fill(code, {timeout: 7000});
      await page.locator("#loginUser").fill("first");
      await page.locator("#loginPass").fill(randomUUID());
      await page.locator("#loginBtn").click();
      await page.locator("#ownerQr").waitFor({ timeout: 12_000 });
      const mask = [page.locator("#ownerQr"), page.locator("#ownerManualKey"), page.locator("#ownerBackup")];
      async function shot(name: string) {
        const path = process.env.AMC_TRIAL_SHOTS;
        if (path) await page.screenshot({ path: join(path, name + ".png"), fullPage: true, mask, maskColor: "#8c939b" });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await shot("setup-desktop");
      expect(await page.locator("#ownerQr").evaluate(node => {
        const image = node as HTMLCanvasElement;
        const ctx = image.getContext("2d")!;
        return image.width > 120 && ctx.getImageData(25, 25, 1, 1).data[0] === 0 && ctx.getImageData(4, 4, 1, 1).data[0] === 255;
      })).toBe(true);
      await page.setViewportSize({ width: 360, height: 780 });
      await page.locator("#ownerManual").click();
      const key = (await page.locator("#ownerManualKey").innerText()).replaceAll(" ", "");
      if (process.env.AMC_TEST_QR_DECODER) {
        const { createRequire } = await import("node:module");
        const decode = createRequire(import.meta.url)(process.env.AMC_TEST_QR_DECODER);
        const { rgba, side } = await page.locator("#ownerQr").evaluate(node => {
          const qr = node as HTMLCanvasElement, side = qr.clientWidth;
          const frame = document.createElement("canvas");
          frame.height = frame.width = side;
          const ctx = frame.getContext("2d")!;
          ctx.drawImage(qr, 0, 0, side, side);
          return { rgba: Array.from(ctx.getImageData(0, 0, side, side).data), side };
        });
        const scanned = new URL(decode(Uint8ClampedArray.from(rgba), side, side).data);
        expect(scanned.protocol === "otpauth:" && scanned.hostname === "totp" &&
          scanned.searchParams.get("secret") === key && scanned.searchParams.get("issuer") === "AMC").toBe(true);
      }
      await shot("setup-mobile");
      expect(await page.locator("nav:visible").count()).toBe(0);
      const entry = page.locator("#ownerCode");
      await entry.fill(authenticatorCode(key, Date.now()));
      await page.locator("#ownerContinue").click();
      await page.locator("#ownerBackup").waitFor({ timeout: 8000 });
      expect(await page.locator("#ownerBackup code").count()).toBe(8);
      await shot("backup-mobile");
      await page.locator("#ownerKept").check();
      await page.locator("#ownerConfirm").click();
      await page.waitForURL(base + "/console/a4?try=1", { timeout: 12000 });
      // Direct Studio setup leaves the first policy for the new owner to review.
      const saveRules = page.getByRole("button", { name: "Save these approval rules" });
      await saveRules.waitFor({ timeout: 12_000 });
      expect(existsSync(approvalPolicyPath(workspace))).toBe(false);
      expect(await page.locator("#app").innerText()).toContain("Two distinct approver accounts");
      expect(await page.locator("#trialStation").count()).toBe(0);
      await shot("setup-approval-rules");
      await saveRules.click();
      const fields = page.locator("#trialStation");
      await fields.waitFor({ timeout: 12_000 });
      expect(page.url()).toBe(base + "/console/a4?try=1");
      expect(verifyApprovalPolicySignature(workspace).valid).toBe(true);
      expect(await fields.locator("option").count()).toBe(8);
      await fields.selectOption("health");
      expect(await fields.inputValue()).toBe("health");
      await shot("setup-guided-stations");
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(base + "/console/home");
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

test("replacing a sign-in stops pending work from that browser and preserves separate sessions", async () => {
  const { addUser, createSession, verifyTrackedSessionToken } = await import("../src/auth/authApi.js");
  const { bindDispatchSession, dispatchSessionActive } = await import("../src/auth/dispatchSession.js");
  await fresh(async ({ workspace, base }) => {
    const owner = initUsersConfig({ workspace, username: "creator", password: randomUUID() }).owner;
    const password = randomUUID();
    addUser({ workspace, username: "second", password, roles: ["VIEWER"] });
    const first = createSession({ workspace, user: owner }), separate = createSession({ workspace, user: owner });
    const id = randomUUID(), creator = "LOCAL_USER:" + owner.userId;
    const cookie = "amc_session=" + first.token;
    const prev = bindDispatchSession(workspace, { headers: { cookie } } as import("node:http").IncomingMessage, creator, id)!;
    const attempt = (entry: string) => fetch(base + "/auth/login", { method: "POST",
      headers: { cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify({ username: "second", password: entry }) });
    expect(dispatchSessionActive(workspace, creator, id, prev)).toBe(true);
    expect((await attempt("wrong-password")).status).toBe(401);
    expect(dispatchSessionActive(workspace, creator, id, prev)).toBe(true);
    const signedIn = await attempt(password);
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get("set-cookie")).toContain("amc_session=");
    expect(dispatchSessionActive(workspace, creator, id, prev)).toBe(false);
    expect(verifyTrackedSessionToken({ workspace, token: first.token }).ok).toBe(false);
    expect(verifyTrackedSessionToken({ workspace, token: separate.token }).ok).toBe(true);
  });
}, 90_000);



test("a password alone grants no owner access. Pairing uses the first setup code and one-time recovery closes prior sessions", async () => {
  await fresh(async ({ base, code, workspace }) => {
    const password = "owner-passphrase-for-practice";
    const post = (path: string, body: unknown, cookie = "") => fetch(base + path, { method: "POST",
      headers: { origin: base, "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
    const cookies = (res: Response, name: string) => res.headers.getSetCookie().find(c => c.startsWith(name + "="))?.split(";")[0] ?? "";
    const enroll = await post("/auth/first-owner", { username: "first", password, code });
    expect(enroll.status).toBe(201);
    const login = (proof = {}) => post("/auth/login", { username: "first", password, ...proof });
    const me = (cookie: string) => fetch(base + "/auth/me", { headers: { cookie } });
    const check = (cookie: string) => fetch(base + "/auth/owner-check", { headers: { cookie } });
    const pending = await login();
    expect(cookies(pending, "amc_session")).toBe("");
    expect(pending.status).toBe(202);
    expect((await me(cookies(pending, "amc_owner_check"))).status).toBe(401);
    expect(await (await check(cookies(pending, "amc_owner_check"))).json()).toEqual({ step: "link", username: "first" });
    for (const recoveryCode of [" ", true, [], "x".repeat(300)]) {
      const denied = await post("/auth/owner-check", { recoveryCode }, cookies(pending, "amc_owner_check"));
      expect(denied.status).toBe(401);
    }
    const start = await login({ ownerSetup: code });
    const pairing = cookies(start, "amc_owner_check");
    expect(pairing).toBeTruthy();
    expect((await me(pairing)).status).toBe(401);
    const confirm = (token: string, body: unknown) => post("/auth/owner-check", body, token);
    expect((await fetch(base + "/auth/owner-check", { headers: { cookie: pairing, origin: "https://unrelated.invalid" } })).status).toBe(403);
    const result = await check(pairing);
    expect(result.headers.get("cache-control")).toContain("no-store");
    const data = await result.json();
    expect(data.step).toBe("enroll");
    expect(data.manualKey).toMatch(/^[A-Z2-7]{32}$/);
    expect((await confirm(pairing, { oneTimeCode: "bad" })).status).toBe(401);
    const oneTimeCode = authenticatorCode(data.manualKey, Date.now());
    const completed = await confirm(pairing, { oneTimeCode });
    const session = cookies(completed, "amc_session");
    expect(completed.status).toBe(200);
    expect((await me(session)).status).toBe(200);
    expect((await confirm(pairing, { oneTimeCode })).status).toBe(401);
    expect((await login({ oneTimeCode })).status).toBe(401);
    const again = cookies(await login({ ownerSetup: code }), "amc_owner_check");
    expect(await (await check(again)).json()).toEqual({ step: "code", username: "first" });
    const recovery = await confirm(again, { recoveryCode: data.recoveryCodes[0] });
    expect(recovery.status).toBe(202);
    expect(cookies(recovery, "amc_session")).toBe("");
    expect((await me(session)).status).toBe(401);
    const ledger = openLedger(workspace);
    try {
      const events = ledger.getAllEvents().map(event => event.meta_json ?? "");
      expect(events.some(meta => JSON.parse(meta).auditType === "OWNER_RECOVERY_STARTED")).toBe(true);
      expect(events.some(meta => meta.includes(data.recoveryCodes[0]) || meta.includes(data.manualKey))).toBe(false);
    } finally { ledger.close(); }
    const replacement = await (await check(again)).json();
    expect(replacement.manualKey).not.toBe(data.manualKey);
    const reset = await confirm(again, { oneTimeCode: authenticatorCode(replacement.manualKey, Date.now()) });
    expect(reset.status).toBe(200);
    expect((await me(cookies(reset, "amc_session"))).status).toBe(200);
    expect(verifyUsersConfigSignature(workspace).valid).toBe(true);
  });
}, 60_000);
