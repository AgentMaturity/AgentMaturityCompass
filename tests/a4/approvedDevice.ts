/** Opt-in test against the installed Mac package. No endpoint, account, project or credential comes from the user's active Studio. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { activeControlPlan } from "../../src/catalog/compiler/activate.js";
import { verifyRunCode } from "../../src/attest/runManifestVerification.js";
import { ON_DEVICE_MODEL } from "../../src/llm/providers/onDevice.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { fixtureSessionCookie } from "../helpers/ownerFactor.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import type { Journey } from "./a4Journey.js";

async function packagedStudio(app: string, workspace: string) {
  const runtime = join(app, "Contents/Resources/runtime");
  const { HOME, AMC_HOME, AMC_VAULT_PASSPHRASE, AMC_CONTROL_CHECKPOINT_DIR } = process.env;
  if (!HOME || !AMC_HOME || !AMC_VAULT_PASSPHRASE || !AMC_CONTROL_CHECKPOINT_DIR || join(HOME, "../workspace") !== workspace)
    throw new Error("Use an isolated test workspace.");
  const child = spawn(join(runtime, "bin/node"), ["--input-type=module", "-", join(runtime, "node_modules/agent-maturity-compass/dist/studio/studioServer.js")], {
    cwd: workspace, stdio: ["pipe", "ignore", "pipe", "ipc"], env: {
      PATH: join(runtime, "bin") + ":/usr/bin:/bin:/usr/sbin:/sbin", HOME, AMC_HOME, AMC_VAULT_PASSPHRASE, AMC_CONTROL_CHECKPOINT_DIR,
      AMC_CREDENTIALS_FILE: join(AMC_HOME, "credentials.yaml"), AMC_A4_PREVIEW: "1", AMC_EXPECTED_MONITOR_FINGERPRINT: pinWorkspaceMonitor(workspace)
    }
  });
  const closed = once(child, "close");
  child.stderr!.resume();
  const started = once(child, "message", { signal: AbortSignal.timeout(45_000) });
  child.stdin!.end(`
    import { pathToFileURL } from "node:url";
    import { randomUUID } from "node:crypto";
    const { startStudioApiServer } = await import(pathToFileURL(process.argv[2]));
    const server = await startStudioApiServer({ workspace: process.cwd(), host: "127.0.0.1", port: 0, token: randomUUID() });
    process.once("disconnect", async () => { await server.close(); process.exit(0); });
    process.send(server.url);
  `);
  const close = async () => {
    if (child.connected) child.disconnect();
    const timeout = setTimeout(() => child.kill("SIGTERM"), 15_000);
    try { await closed; } finally { clearTimeout(timeout); }
  };
  try {
    const [url] = await Promise.race([started, closed]);
    if (typeof url !== "string" || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(url)) throw new Error("The installed local Studio could not start.");
    return { url, close };
  } catch (error) { await close(); throw error; }
}

export async function installedExample(app: string, j: Journey) {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const { workspace } = j.t;
  const mobile = process.env.AMC_PREVIEW_WEBKIT === "1";
  const server = await packagedStudio(app, workspace);
  const errors: string[] = [];
  const preview = async () => {
    const browser = await (mobile ? webkit : chromium).launch({ headless: true });
    const open = async (login: "alice" | "bob" | "a4-owner") => {
      const cookie = await fixtureSessionCookie(workspace, server.url, login, `p235-${login.replace("a4-", "")}-password`);
      const page = await browser.newPage({ viewport: { width: mobile ? 320 : 1280, height: 850 }, serviceWorkers: "block" });
      page.on("pageerror", error => errors.push(error.name));
      page.setDefaultTimeout(18_000);
      await page.context().addCookies([{ name: "amc_session", value: cookie.slice(cookie.indexOf("=") + 1), url: server.url }]);
      await page.goto(server.url + "/console/a4Project?project=" + j.p.projectId + "&stage=adapt&card=activation");
      const card = page.locator('[data-card="activation"]');
      await check(card).toBeVisible({ timeout: 18_000 });
      return { page, card };
    };
    try {
      const { page, card } = await open("alice");
      const snap = async (id: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), id).toBe(true);
        if (process.env.AMC_PREVIEW_SHOTS) await page.screenshot({ path: join(process.env.AMC_PREVIEW_SHOTS, id + ".png"), fullPage: true });
      };
      const choice = card.locator("[data-allow-device]");
      await check(choice).toBeVisible();
      await check(choice).not.toBeChecked();
      await card.locator('[name="evidenceLocation"]').selectOption("US");
      await choice.check();
      await card.getByRole("button", { name: "Review local storage" }).click();
      await check(card).toContainText(ON_DEVICE_MODEL);
      await snap("01-declaration");
      await card.locator("[data-storage-confirm]").check();
      await card.getByRole("button", { name: "Save local storage rule" }).click();
      await check(card.locator("[data-storage-declaration]")).toContainText(ON_DEVICE_MODEL);
      await card.locator('[data-a4-action="open-effect"]').click();
      await check(card).toContainText("These settings match the review request.", { timeout: 20_000 });
      expect(activeControlPlan(workspace)).toBeNull();
      for (const login of ["bob", "a4-owner"] as const) {
        const reviewer = await open(login);
        await check(reviewer.card.locator("[data-storage-declaration]")).toContainText(ON_DEVICE_MODEL);
        await reviewer.card.locator('[name="engine-reason"]').fill("I reviewed the local model and storage for this example.");
        const vote = reviewer.page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/approve"));
        await reviewer.card.locator('[data-a4-action="decide-engine"][data-verb="approve"]').click();
        expect((await vote).status()).toBe(201);
        await reviewer.page.close();
      }
      await page.reload();
      const finish = page.locator('[data-a4-action="complete"]').first();
      await check(finish).toBeEnabled({ timeout: 20_000 });
      const completion = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/stages/adapt/complete"));
      await finish.click();
      expect((await completion).status()).toBeLessThan(300);
      await check.poll(() => !!activeControlPlan(workspace), { timeout: 20_000 }).toBe(true);
      await page.goto(server.url + "/console/a4Project?project=" + j.p.projectId);
      const link = page.getByRole("link", { name: "Try an example under this plan" });
      await check(link).toBeVisible({ timeout: 18_000 });
      await snap("02-activated");
      await link.click();
      const example = page.locator("#trialExample");
      await check(example).toBeVisible({ timeout: 15_000 });
      await check(page.locator("select#trialProvider,#trialKey")).toHaveCount(0);
      await example.fill("Fictional invoice D42 lists a binder twice. Draft a request for a person to check.");
      await snap("03-example");
      await page.getByRole("button", { name: "Review this run" }).click();
      await check(page.locator("#trialRun")).toContainText(ON_DEVICE_MODEL);
      await check(page.locator("#trialPrompt")).toContainText("D42");
      await snap("04-review");
      await page.getByRole("button", { name: "Run on this Mac" }).click();
      await check(page.locator("#trialResult")).toContainText("Model reply", { timeout: 145_000 });
      await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
      await check(page.locator("#trialReceipt")).toContainText("Matches the current approved plan");
      await snap("05-reply");
      const [file] = await Promise.all([page.waitForEvent("download", { timeout: 35_000 }),
        page.getByRole("button", { name: "Save evidence" }).click()]);
      const code = await page.getByLabel("Run check code").inputValue();
      const raw = readFileSync(await file.path(), "utf8");
      const saved = verifyRunCode(JSON.parse(raw), code).run;
      const active = activeControlPlan(workspace)!;
      const approved = (await j.p.get(j.t.alice)).body.data!.approvedExample as { registrySha256: string; approvalRequestId: string };
      expect(saved.trial?.approval).toMatchObject({ planDigest: active.digest, registrySha256: approved.registrySha256,
        approvalRequestSha256: sha256Hex(approved.approvalRequestId) });
      expect(saved.harnesses[0]!.policy.compiled).toBe(active.runtimePolicy.policyDigest.replace(/^sha256:/, ""));
      expect(saved.requests).toMatchObject([{ providerId: "ondevice", model: ON_DEVICE_MODEL }]);
      expect(saved.endings).toEqual(["complete"]);
      expect(JSON.stringify(saved)).not.toContain("Fictional invoice D42");
      expect(JSON.stringify(saved)).not.toContain(approved.approvalRequestId);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  };
  try { await preview(); } finally { await server.close(); }
}
