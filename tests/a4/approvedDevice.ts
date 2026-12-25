/** Opt-in test against the installed Mac package. No endpoint, account, project or credential comes from the user's active Studio. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { SignedControlJournalError } from "../../src/lifecycle/signedControlJournal.js";
import { activeControlPlan, activeControlSnapshot } from "../../src/catalog/compiler/activate.js";
import { loadDestinationRegistrySnapshot } from "../../src/residency/destinationRegistry.js";
import { verifyReplyCheck, verifyRunCode } from "../../src/attest/runManifestVerification.js";
import { ON_DEVICE_MODEL } from "../../src/llm/providers/onDevice.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { fixtureSessionCookie } from "../helpers/ownerFactor.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { invoiceRequest } from "./invoiceRequest.js";
import type { Journey } from "./a4Journey.js";

export async function packagedStudio(app: string, workspace: string) {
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
  const closed = once(child, "exit");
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

export async function installedExample(app: string, j: Journey, agent: string) {
  const { chromium, webkit, expect: playwrightExpect } = await import("@playwright/test");
  const check = playwrightExpect.configure({ timeout: 18_000 });
  const { workspace } = j.t;
  const useWebKit = process.env.AMC_PREVIEW_WEBKIT === "1";
  const narrow = useWebKit && process.env.AMC_DESKTOP_BROWSER !== "1";
  // The governance fixture opens its own unrelated session. The workspace must be sealed before cold verification.
  const ledger = (await import("../../src/ledger/ledger.js")).openLedger(workspace);
  try { ledger.sealSession(j.t.sessionId); } finally { ledger.close(); }
  const server = await packagedStudio(app, workspace);
  const errors: string[] = [];
  const preview = async () => {
    const browser = await (useWebKit ? webkit : chromium).launch({ headless: true });
    const open = async (login: "alice" | "bob" | "a4-owner") => {
      const cookie = await fixtureSessionCookie(workspace, server.url, login, `p235-${login.replace("a4-", "")}-password`);
      const page = await browser.newPage({ viewport: { width: narrow ? 320 : 1280, height: 850 }, serviceWorkers: "block" });
      // Optional local diagnostics for navigation races in WebKit. Record timing
      // and route names only. Exclude bodies, headers, query values and credentials.
      const destination = process.env.AMC_PREVIEW_TRACE && process.env.AMC_PREVIEW_SHOTS;
      const trace = (kind: string, source: string) => {
        if (!destination) return;
        // Keep the failing endpoint and source locations. Drop identifiers and query strings.
        const locations = [...source.matchAll(/https?:\/\/[^\s)]+/gu)].flatMap(match => {
          try {
            const path = new URL(match[0]).pathname.replace(/[a-z0-9_-]{20,}/giu, "_");
            const line = match[0].match(/:\d+:\d+$/u)?.[0] ?? "";
            return [path.split(":")[0] + line];
          } catch { return []; }
        });
        appendFileSync(join(destination, "request-events.jsonl"),
          JSON.stringify({ ms: Date.now(), login, kind, locations }) + "\n", { mode: 0o600 });
      };
      if (destination) {
        page.on("requestfailed", request => trace("failed", request.url()));
        page.on("response", response => { if (response.status() >= 400) trace("status-"+response.status(), response.url()); });
        page.on("framenavigated", frame => trace("navigation", frame.url()));
        page.on("close", () => trace("closed", ""));
      }
      page.on("pageerror", error => {
        errors.push(error.name);
        trace("error", [error.name, error.message, error.stack].join(" "));
      });

      page.setDefaultTimeout(18_000);
      await page.context().addCookies([{ name: "amc_session", value: cookie.slice(cookie.indexOf("=") + 1), url: server.url }]);
      await page.goto(server.url + "/console/a4Project?project=" + j.p.projectId + "&stage=adapt&card=activation");
      const card = page.locator('section[data-card="activation"]');
      await check(card).toBeVisible({ timeout: 18_000 });
      if (login === "alice" && process.env.AMC_PREVIEW_SHOTS) await page.screenshot({ path: join(process.env.AMC_PREVIEW_SHOTS, "00-storage.png"), fullPage: true });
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
      const sent = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/stages/adapt/storage"));
      await card.getByRole("button", { name: "Review local storage" }).click();
      expect((await sent).postDataJSON()).toMatchObject({ action: "inspect", allowDeviceExample: true, jurisdiction: "US" });
      await check(card).toContainText(ON_DEVICE_MODEL);
      await check(page.locator(".a4-start")).toContainText("Switch these rules on?");
      expect(await card.innerText()).not.toMatch(/customer_financial|switched on/);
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
        await reviewer.page.locator('[data-m-approvals] [name="engine-reason"]').fill("I reviewed the local model and storage for this example.");
        const vote = reviewer.page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/approve"));
        await reviewer.page.locator('[data-m-approvals] [data-a4-action="decide-engine"][data-verb="approve"]').click();
        expect((await vote).status()).toBe(201);
        await reviewer.page.close();
      }
      await page.reload();
      const finish = page.locator('[data-a4-action="complete"]').first();
      await check(finish).toBeEnabled({ timeout: 20_000 });
      await check(finish).toHaveText("Switch the rules on for every agent");
      await snap("01b-apply");
      const completion = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/stages/adapt/complete"));
      await finish.click();
      expect((await completion).status()).toBeLessThan(300);
      await check.poll(() => {
        try { return !!activeControlPlan(workspace); }
        catch (error) {
          // This separate process can observe the pending marker between the writer's two publications.
          if (error instanceof SignedControlJournalError && error.message.includes("publication is pending authenticated recovery")) return false;
          throw error;
        }
      }, { timeout: 20_000 }).toBe(true);
      await page.goto(server.url + "/console/a4Project?project=" + j.p.projectId);
      const link = page.getByRole("link", { name: "Try an example under this plan" });
      await check(link).toBeVisible({ timeout: 18_000 });
      await snap("02-activated");
      await link.click();
      const example = page.locator("#trialExample");
      await check(example).toBeVisible({ timeout: 15_000 });
      await check(page.locator("select#trialProvider,#trialKey")).toHaveCount(0);
      const invoice = "Fictional invoice D42 lists a binder twice.";
      await example.fill(invoice);
      await page.locator("#replyRules summary").first().click();
      await page.locator("#trialOpening").fill("Please check");
      await page.locator("#trialTerms").fill("D42\nbinder");
      await page.locator("#trialLength").fill("300");
      await snap("03-example");
      await page.getByRole("button", { name: "Review this run" }).click();
      await check(page.locator("#trialRun")).toContainText(ON_DEVICE_MODEL);
      await check(page.locator("#trialPrompt .try-destination")).toHaveText("Run with Qwen3 on this Mac");
      await check(page.locator("#trialPrompt [data-preview-example]")).toHaveText(invoice);
      const instructions = page.locator("#trialPrompt [data-exact-instructions]");
      await check(instructions).toBeHidden();
      await page.locator("#trialPrompt summary").click();
      await check(instructions).toBeVisible();
      await check(page.locator("#trialPrompt [data-exact-message]")).toContainText("D42");
      await check(page.locator("#trialPrompt [data-exact-message]")).toContainText(agent);
      await page.locator("#trialPrompt summary").click();
      await snap("04-review");
      const originalRun = page.waitForResponse(r => r.url().endsWith("/trial/run") && r.request().method() === "POST", { timeout: 65_000 });
      await page.getByRole("button", { name: "Run on this Mac" }).click();
      const admitted = await originalRun;
      const submitted = (await admitted.json()).data?.task;
      expect(admitted.status()).toBe(200);
      const { nativeTaskSchemas } = await import("../../src/studio/nativeTaskOpenapi.js");
      const { Ajv2020 } = await import("ajv/dist/2020.js");
      const schemas = nativeTaskSchemas();
      const validate = new Ajv2020({ strict: false, validateFormats: false, allErrors: true })
        .compile({ components: { schemas }, $ref: "#/components/schemas/NativeTask" });
      expect(validate(submitted), JSON.stringify(validate.errors)).toBe(true);
      expect(submitted?.trial?.approvedPlan?.model).toBe(ON_DEVICE_MODEL);
      expect(JSON.stringify(submitted)).not.toContain("dispatchSession");
      await check(page.locator("#trialResult")).toContainText("Model reply", { timeout: 145_000 });
      const originalReply = page.locator("#trialResult [data-exact-reply]");
      await check(originalReply).toHaveCount(1);
      const exact = (await originalReply.textContent()) ?? "";
      expect(exact.trim().length).toBeGreaterThan(0);
      // This test only generates a fictional reply in its own offline workspace.
      if (process.env.AMC_PREVIEW_SHOTS)
        writeFileSync(join(process.env.AMC_PREVIEW_SHOTS, "model-reply.txt"), exact, { flag: "wx", mode: 0o600 });
      await snap("05-reply");
      // Process receipts alone cannot establish usefulness. Require the work product for this one fixture.
      expect(invoiceRequest(exact), "The draft must ask someone to check the duplicate binder on invoice D42.").toBe(true);
      await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
      await check(page.locator("#trialReceipt")).toContainText("Matches the current approved plan");
      const [file] = await Promise.all([page.waitForEvent("download", { timeout: 35_000 }),
        page.getByRole("button", { name: "Save evidence" }).click()]);
      const code = await page.getByLabel("Run check code").inputValue();
      const raw = readFileSync(await file.path(), "utf8");
      const { run: saved, key } = verifyRunCode(JSON.parse(raw), code);
      expect(verifyReplyCheck(saved, key)).toMatchObject({ status: "passed", role: "verifier",
        rules: [{ kind: "maxCharacters", passed: true }, { kind: "requiredTerms", passed: true },
          { kind: "startsWith", passed: true }] });
      const active = activeControlPlan(workspace)!;
      const record = activeControlSnapshot(workspace)!;
      const registry = loadDestinationRegistrySnapshot(workspace);
      if (registry.state !== "verified") throw new Error("Missing signed storage registry");
      const approved = submitted.trial.approvedPlan;
      expect(approved).toMatchObject({ planDigest: active.digest, registrySha256: registry.digestSha256,
        approvalRequestId: record.signed.approvalRequestId, entrySha256: record.entrySha256 });
      expect(saved.trial?.approval).toEqual({ planDigest: active.digest, registrySha256: registry.digestSha256,
        entrySha256: record.entrySha256, approvalRequestSha256: sha256Hex(record.signed.approvalRequestId) });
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
