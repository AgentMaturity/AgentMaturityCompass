import { once } from "node:events";
import { localTaskModel } from "../helpers/localTaskModel.js";
import { inboxReference } from "../reference-agents/inbox.js";
import { submitFixtureLogin } from "../e2e/fixture-login.mjs";
import { expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";

test("the guided browser test uses the packaged Studio fixture", () => {
  expect(typeof publicTaskHttpFixture).toBe("function");
});

const scripted = process.env.AMC_REPEAT_BROWSER === "1";
const repeatSuggestion = scripted && process.env.AMC_SUGGESTION_BROWSER === "1";
const model = scripted ? "inbox-fixture" : process.env.AMC_A4_LLAMA_MODEL;
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a new owner edits a Health example, reviews, runs, verifies and reopens the saved trial", async () => {
  const { chromium, expect: check } = await import("@playwright/test");
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: !!model });
  const browser = await chromium.launch({ headless: true,
    ...(process.env.AMC_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
  const reply = repeatSuggestion ? "Please review the missing reference for Record B." : "Please check the missing code with a person.";
  const server = scripted && model ? localTaskModel(model, prompt =>
    prompt.includes("Batch ") ? inboxReference("good", prompt) : reply) : null;
  try {
    if (server) { server.listen(9931, "127.0.0.1"); await once(server, "listening"); }
    const page = await browser.newPage({ viewport: { width: 1360, height: 864 }, serviceWorkers: "block" });
    const errors: string[] = [], dispatches: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const pasted = "MANUAL-ONLY-7820";
    page.on("request", req => {
      if (req.url().endsWith("/trial/run")) dispatches.push(req.method());
      if (req.url().includes(pasted) || req.postData()?.includes(pasted)) errors.push("transmitted a pasted reply");
    });
    await page.route("**/*", route => new URL(route.request().url()).origin === f.base ? route.continue() : route.abort("blockedbyclient"));
    const see = async (label: string) => {
      if (process.env.AMC_TRIAL_SHOTS) await page.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/" + label + ".png", fullPage: true, animations: "disabled" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click({ timeout: 10_000 });
    await page.goto(f.base + "/console/a4?try=1");
    await page.locator('a[href*="login?next="]').click({ timeout: 12_000 });
    await submitFixtureLogin(page, f.identities.owner);
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    await page.goto(f.base + "/console/home");
    await page.locator("#homeBuildTile").click({ timeout: 15_000 });
    await check(page).toHaveURL(/a4\?try=1/);
    await check(page.locator("[data-trial-station]")).toHaveCount(8, { timeout: 10_000 });
    await page.locator("#trialDrafts summary").click({ timeout: 10_000 });
    await check(page.locator("#trialDrafts")).toContainText("No active drafts yet");
    await page.locator("#trialDrafts summary").click();
    await page.locator('[data-trial-station="health"]').click();
    await page.locator("#trialPack").selectOption("digital-health-record");
    await see("choose");
    await page.locator("#trialSources > summary").click();
    const scope = page.getByLabel("Browse official sources"), results = page.locator("#trialSourceResults");
    await check(results).toContainText("Linked to this pack");
    await check(results).toContainText("Proposal");
    await check(results).toContainText("Needs review");
    await scope.selectOption("IN");
    await check(results).toContainText("Wider register");
    await check(results).toContainText("Digital Personal Data Protection");
    await check(results).not.toContainText("Linked to this pack");
    await scope.selectOption("US-TX");
    const texas = results.locator('[data-entry="us-tx-sb1188"]');
    await texas.locator("summary").click();
    const official = texas.getByRole("link").first();
    await check(official).toHaveAttribute("href", /^https:\/\/capitol\.texas\.gov\//u);
    await check(official).toHaveAttribute("rel", "noopener noreferrer");
    await check(official).toHaveAttribute("referrerpolicy", "no-referrer");
    await check(official).toHaveAttribute("target", "_blank");
    await see("official-sources");
    await page.locator("#trialSources > summary").click();
    await check(page.locator("#trialPack")).toHaveValue("digital-health-record");
    await click("Use this example");
    await page.locator("#trialName").fill("Health records desk");
    const restore = () => page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      return document.body.style.display;
    });
    expect(await restore()).toBe("none");
    await check(page.locator("#trialName")).toBeVisible({ timeout: 10_000 });
    await check(page.locator("#trialName")).toHaveValue("Health records desk");
    await page.locator("#trialJob").fill("List missing permission fields. Flag anything unclear for review.");
    await see("brief");
    await click("Save and choose a model");
    await check(page.locator("#trialProvider")).toBeVisible({ timeout: 15_000 });
    const suggested = page.getByRole("checkbox", { name: "Look for “Record B”" });
    await check(suggested).not.toBeChecked();
    await suggested.check();
    await click("Review this run");
    await check(page.locator("#checkPreview")).toContainText("Record B");
    await page.locator("[data-trial=back]").click();
    await check(suggested).toBeChecked();
    const input = page.locator("#trialExample");
    const originalInput = await input.inputValue();
    await input.fill("A different record needs a reference.");
    await check(suggested).toBeHidden();
    await click("Review this run");
    await check(page.locator("#checkPreview")).toHaveCount(0);
    await page.locator("[data-trial=back]").click();
    await input.fill(originalInput);
    await check(suggested).not.toBeChecked();
    await suggested.check();
    await page.locator("#trialProvider").selectOption("chatgpt");
    await click("Connect ChatGPT");
    const signIn = page.getByRole("link", { name: "Continue with ChatGPT" });
    await check(signIn).toBeVisible();
    const auth = new URL((await signIn.getAttribute("href"))!);
    expect(auth.origin).toBe("https://auth.openai.com");
    await see("chatgpt");
    // Supply a cancelled sign-in locally, without opening a real provider account.
    const cancel = new URL(auth.searchParams.get("redirect_uri")!);
    cancel.search = new URLSearchParams({ state: auth.searchParams.get("state")!, error: "access_denied" }).toString();
    expect((await fetch(cancel)).ok).toBe(true);
    await check(page.locator("#trialConnectionFields")).toContainText("Sign-in was cancelled");
    await page.locator("#trialProvider").selectOption("anthropic");
    await page.getByLabel("What should the model try?").selectOption("practice");
    await check(page.locator("#trialExample")).toBeHidden();
    await check(suggested).toBeHidden();
    await click("Review this run");
    await check(page.locator("#trialPrompt")).toContainText("Batch ");
    await check(page.locator("#trialPrompt")).toContainText("10. ");
    await click("Back");
    await page.getByLabel("What should the model try?").selectOption("example");
    await check(page.locator("#trialExample")).toBeVisible();
    await check(suggested).not.toBeChecked();
    await check(page.locator("#trialModel")).toHaveValue("claude-haiku-5-5");
    await page.locator("#trialConnection").selectOption("key");
    await check(page.locator("#trialKey")).toHaveCount(0);
    await click("Review this run");
    await check(page.locator(".try-note")).toContainText("claude-haiku-5-5");
    await page.locator("#trialKey").fill("fake-only-never-send");
    await click("Back");
    await check(page.locator("#trialKey")).toHaveCount(0);
    await page.locator("#trialProvider").selectOption("openai-responses");
    await check(page.locator("#trialModel")).toHaveValue("gpt-5.4-mini");
    await page.locator("#trialModel").fill("my-own-model");
    await click("Review this run");
    await check(page.locator(".try-note")).toContainText("my-own-model");
    await check(page.locator("#trialKey")).toHaveValue("");
    await click("Back");
    await page.locator("#trialProvider").selectOption("handoff", { timeout: 4000 });
    await click("Prepare a prompt");
    await check(page.locator("#trialCopy")).toHaveValue(/List missing permission fields/);
    const claude = page.getByRole("link", { name: "Open Claude" });
    await check(claude).toHaveAttribute("href", "https://claude.ai/new");
    await check(claude).toHaveAttribute("rel", "noopener noreferrer");
    await click("Copy prompt");
    await check(page.locator("#trialStatus")).toContainText(/copied|selected/i);
    await page.locator("#trialPaste").fill(pasted + " — send tomorrow. <b>Keep me as text</b>");
    await click("Compare here");
    await check(page.locator("#trialManual")).toContainText("Self-reported");
    await check(page.locator("#trialManual")).toContainText("<b>Keep me as text</b>");
    await check(page.locator("#trialManual .try-warn")).toContainText("Check these additions");
    await check(page.locator("#trialReceipt, #trialRun, [data-trial=accept]")).toHaveCount(0);
    await see("manual");
    await click("Choose another connection");
    await check(page.locator("#trialProvider")).toHaveValue("handoff");
    await check(page.locator("#trialPaste")).toHaveCount(0);
    await page.locator("#trialProvider").selectOption("stub");
    await see("choose-model");
    await page.locator("#replyRules summary").click();
    await page.getByLabel("Must include").fill("purple lantern");
    await page.getByLabel("Must avoid").fill("medieval castle");
    await page.getByLabel("Character limit").fill("4000");
    await click("Review this run");
    await check(page.locator("#trialPrompt")).not.toContainText("purple lantern");
    await check(page.locator("#checkPreview")).toContainText("purple lantern");
    await check(page.locator("#trialPrompt")).toContainText("List missing permission fields.");
    await see("review");
    expect(dispatches).toEqual([]);
    await click("Run sample");
    await check(page.locator("#trialResult")).toContainText("Sample reply", { timeout: 40_000 });
    await check(page.locator("#trialReceipt")).toContainText("Signature checked");
    await check(page.locator("#replyChecks")).toContainText("2 of 3 text rules passed");
    await check(page.locator("#replyChecks")).toContainText("purple lantern");
    await check(page.getByRole("heading", { name: "The reply missed a text rule" })).toBeVisible();
    await check(page.locator("[data-trial=accept]")).toHaveCount(0);
    await see("receipt");
    const downloadEvidence = async () => {
      const [file] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), click("Save evidence")]);
      return file;
    };
    const file = await downloadEvidence();
    expect(file.suggestedFilename()).toMatch(/^AMC-run-[a-f0-9]+\.json$/);
    const checkCode = await page.getByLabel("Run check code").inputValue();
    expect(checkCode).toMatch(/^AMC1-[a-f0-9]{64}-[a-f0-9]{64}$/);
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { resolve } = await import("node:path");
    const cli = await promisify(execFile)(process.execPath, [resolve("dist/cli.js"), "session", "verify-export",
      await file.path(), "--run-code", checkCode, "--json"], {
      cwd: f.root, env: { HOME: f.root, PATH: process.env.PATH, AMC_HOME: f.root + "/recipient" }, timeout: 60_000
    });
    expect(JSON.parse(cli.stdout)).toMatchObject({ ok: true, replyCheck: { status: "did-not-pass", role: "verifier" } });
    const [checker] = await Promise.all([
      page.waitForEvent("download"), page.getByRole("link", { name: "Download offline checker" }).click()
    ]);
    const checkerPath = f.root + "/offline-evidence-check.html";
    await checker.saveAs(checkerPath);
    const independent = await browser.newContext({ offline: true });
    try {
      const offline = await independent.newPage();
      const traffic: string[] = [];
      offline.on("request", req => { if (req.url().startsWith("http")) traffic.push(req.url()); });
      offline.on("pageerror", error => errors.push(error.message));
      await offline.goto(pathToFileURL(checkerPath).href);
      const json = await readFile(await file.path());
      const select = (buffer: Buffer) => offline.getByLabel("Evidence file").setInputFiles({ name: "record.json", mimeType: "application/json", buffer });
      await select(Buffer.from(JSON.stringify(JSON.parse(json.toString()), null, 4).replaceAll("\n", "\r\n")));
      const match = offline.getByRole("status");
      const verify = () => offline.getByRole("button", { name: "Check this run" }).click();
      await offline.getByLabel("Run check code").fill(checkCode);
      await verify();
      await check(match).toContainText("Signature and run match");
      await check(offline.locator("body")).toContainText("amc-stub-1");
      await check(offline.locator("#facts")).toContainText("Did not pass");
      if (process.env.AMC_TRIAL_SHOTS) await offline.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/offline-check.png", fullPage: true, animations: "disabled" });
      await offline.getByLabel("Run check code").fill("AMC1-" + "0".repeat(64) + checkCode.slice(69));
      await verify();
      await check(match).toContainText("different key");
      await check(offline.locator("body")).not.toContainText("amc-stub-1");
      await offline.getByLabel("Run check code").fill(checkCode.slice(0, 70) + "0".repeat(64));
      await verify();
      await check(match).toContainText("record and code do not match");
      await offline.getByLabel("Run check code").fill(checkCode);
      await select(Buffer.from(JSON.stringify({ kind: "amc.signed-run/v1" })));
      await verify();
      await check(match).toContainText("Export a new summary");
      await check(offline.locator("#report")).toBeHidden();
      const changed = JSON.parse(json.toString());
      for (const text of [JSON.stringify({ ...changed, status: "approved" }),
        json.toString().replace("{", '{"kind":"example",')]) {
        await select(Buffer.from(text));
        await verify();
        await check(match).toContainText("could not be verified");
        await check(offline.locator("#report")).toBeHidden();
      }
      const { ed25519Signer, signDsse } = await import("../../src/attest/dsse.js");
      const { runCheckCode, verifyRunCode } = await import("../../src/attest/runManifestVerification.js");
      const { generateKeyPairSync } = await import("node:crypto");
      const signer = ed25519Signer(generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString());
      const body = JSON.parse(Buffer.from(changed.envelope.payload, "base64").toString());
      const { sessionRoot: _root, ...withoutRoot } = body;
      for (const altered of [withoutRoot, { ...body, unknown: true }, { ...body, eventCount: 0 },
        { ...body, endings: ["interrupted"] }, { ...body, endings: ["error"] }, { ...body, replies: [] },
        { ...body, replies: ["7".repeat(64)] },
        { ...body, requests: [{ ...body.requests[0], toolSchemaSha256: "1".repeat(64) }] }]) {
        const { default: jcs } = await import("canonicalize");
        const envelope = signDsse(changed.envelope.payloadType, Buffer.from(jcs(altered)!), signer);
        const record = { ...changed, envelope, publicKeyPem: signer.publicKeyPem };
        const code = runCheckCode(signer.keyid, envelope.payload);
        expect(() => verifyRunCode(record, code)).toThrow();
        await offline.getByLabel("Run check code").fill(code);
        await select(Buffer.from(JSON.stringify(record)));
        await verify();
        await check(match).toContainText("could not be verified");
        await check(offline.locator("#report")).toBeHidden();
      }
      await offline.getByLabel("Run check code").fill(checkCode);
      changed.envelope.signatures[0].sig = Buffer.alloc(64).toString("base64");
      await select(Buffer.from(JSON.stringify(changed)));
      await verify();
      await check(match).toContainText("could not be verified");
      expect(traffic).toEqual([]);
    } finally { await independent.close(); }
    await see("saved-evidence");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await check(page.locator("#trialReceipt")).toBeVisible({ timeout: 15_000 });
    await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
    await check(page.locator("#replyChecks")).toContainText("2 of 3 text rules passed");
    await see("mobile-receipt");
    expect(dispatches).toEqual(["POST"]);
    if (model) {
      await click("Try another run");
      await page.locator("#trialProvider").selectOption("llamacpp");
      await click("Find local models");
      await page.locator("select#trialModel").selectOption(model);
      await page.locator("#replyRules summary").click();
      await page.getByLabel("Character limit").fill("8192");
      if (repeatSuggestion) {
        await suggested.check();
      } else {
        await page.getByLabel("Must avoid").fill("asteroid lamp 65294");
        if (scripted) await page.getByLabel("Exact reply").fill(reply);
      }
      const passed = scripted && !repeatSuggestion ? "3 of 3 text rules passed" : "2 of 2 text rules passed";
      await click("Review this run");
      await click("Send and run once");
      await check(page.locator("#trialResult")).toContainText("Model reply", { timeout: 90_000 });
      await check(page.locator("#replyChecks")).toContainText(passed);
      await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
      await page.setViewportSize({ width: 1360, height: 900 });
      await see("live-receipt");
      const liveFile = await downloadEvidence();
      const liveCode = await page.getByLabel("Run check code").inputValue();
      expect(liveCode).not.toEqual(checkCode);
      const { verifyRunCode } = await import("../../src/attest/runManifestVerification.js");
      const { run } = verifyRunCode(JSON.parse(await readFile(await liveFile.path(), "utf8")), liveCode);
      expect(run.requests).toMatchObject([{ providerId: "llamacpp", model: model }]);
      expect(run.trial?.connection).toBe("local");
      await click("Meets my check");
      await check(page.locator("#trialResult")).toContainText("Saved as a personal assessment", { timeout: 20_000 });
      await see("save-setup");
      await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
      await check(page.locator("#replyChecks")).toContainText(passed);
      expect(dispatches).toEqual(["POST", "POST"]);
      await page.locator("#trialSaveTask summary").click();
      await check(page.locator("#trialSaveTask")).toContainText("People on this project can read the checks");
      await check(page.locator("#trialSaveTask")).toContainText("Removing a shortcut later keeps this note");
      if (scripted && !repeatSuggestion) await check(page.locator("#trialSaveTask")).toContainText("shares the full expected answer");
      await check(page.locator("#trialSaveTask")).not.toContainText("Checks saved with the task");
      await click("Save task for next time");
      await check(page.locator("#repeatTask")).toBeVisible({ timeout: 15_000 });
      await page.reload();
      await check(page.locator("#repeatTask")).toBeVisible({ timeout: 15_000 });
      await page.goto(f.base + "/console/home");
      await page.locator("#homeBuildTile").click({ timeout: 15_000 });
      await page.locator("#trialDrafts summary").click({ timeout: 15_000 });
      await page.locator("#trialDrafts").getByRole("link", { name: "Health records desk", exact: true }).click();
      await check(page.locator("#repeatTask")).toBeVisible({ timeout: 15_000 });
      await check(page.locator("#repeatTask")).toContainText(repeatSuggestion ? "Record B" : "asteroid lamp 65294");
      await check(page.locator("#trialExample")).toHaveValue("");
      await check(page.locator("#trialProvider")).toHaveCount(0);
      await page.locator("#trialExample").fill("Record C lists permission code P3.");
      const consent = page.locator("#trialConfirmPhrase");
      if (repeatSuggestion) {
        await check(consent).not.toBeChecked();
        await click("Review this run");
        await check(page.locator("#repeatTask")).toBeVisible();
        expect(dispatches).toHaveLength(2);
      } else await check(consent).toHaveCount(0);
      await click("Change setup");
      await check(page.locator("#trialProvider")).toHaveValue("llamacpp");
      await check(page.locator("#trialExample")).toHaveValue("Record C lists permission code P3.");
      if (repeatSuggestion) {
        await check(suggested).toBeHidden();
        await check(page.locator("#trialInclude")).toHaveValue("");
      }
      await page.reload();
      await check(page.locator("#repeatTask")).toBeVisible({ timeout: 15_000 });
      await check(page.locator("#trialExample")).toHaveValue("");
      await page.setViewportSize({ width: 390, height: 840 });
      await see("repeat-form");
      await page.locator("#trialExample").fill("Record C lists permission code P3. Record D has no code.");
      if (repeatSuggestion) {
        await consent.check();
        await page.locator("#trialExample").fill("Record D lists permission code P3. Record B has no code.");
        await check(consent).not.toBeChecked();
        await consent.check();
      }
      await click("Review this run");
      await check(page.locator("#trialPrompt")).toContainText("Record D");
      if (!repeatSuggestion) await check(page.locator("#trialPrompt")).not.toContainText("Record B");
      await check(page.locator("#trialPrompt")).not.toContainText("asteroid lamp");
      await check(page.locator("#trialRun")).toContainText("Matches your saved setup");
      expect(dispatches).toHaveLength(2);
      await click("Send and run once");
      await check(page.locator("#trialComparison")).toContainText("Both replies passed", { timeout: 100_000 });
      await see("repeat-result");
      await click("Needs changes");
      await check(page.locator("#trialResult")).toContainText("Saved as a personal assessment", { timeout: 20_000 });
      await check(page.locator("#trialSaveTask")).toHaveCount(0);
      await page.reload();
      await check(page.locator("#trialComparison")).toContainText("Both replies passed", { timeout: 20_000 });
      await click("Use saved task");
      await click("Remove shortcut");
      await check(page.locator("#trialProvider")).toBeVisible();
      await page.reload();
      await check(page.locator("#trialProvider")).toBeVisible();
      await check(page.locator("#repeatTask")).toHaveCount(0);
      await page.locator("#trialProvider").selectOption("llamacpp");
      await click("Find local models");
      await page.locator("select#trialModel").selectOption(model);
      await page.getByLabel("What should the model try?").selectOption("practice");
      await click("Review this run");
      await click("Send and run once");
      const summary = page.locator("#trialPracticeScore h3");
      await check(summary).toHaveText(/^(\d+ of 10 decisions matched|AMC couldn’t read these choices)$/, { timeout: 90_000 });
      const grade = await summary.innerText();
      if (grade.startsWith("AMC")) await check(page.locator("#trialPracticeScore")).toContainText("could not grade");
      await check(page.locator("#trialPracticeScore details.try-ticket")).toHaveCount(10);
      await page.locator("#trialPracticeScore .try-ticket summary").first().click();
      await see("practice-receipt");
      await page.reload();
      await check(summary).toHaveText(grade, { timeout: 20_000 });
      expect(dispatches).toEqual(["POST", "POST", "POST", "POST"]);
    }
    await page.goto(f.base + "/console/a4?try=1");
    await check(page.locator("#trialPack")).toBeVisible();
    await see("mobile-first");
    await page.goto(f.base + "/console/a4");
    await page.getByRole("link", { name: "Try this draft" }).first().click();
    await check(page.locator("#trialProvider")).toBeVisible();
    await page.goto(f.base + "/console/a4?try=1&project=a4p_" + "0".repeat(32));
    await check(page.locator("#trialAlert")).toBeVisible();
    await check(page.locator("#trialPack")).toHaveCount(0);
    await page.getByRole("link", { name: "Start a new example" }).click();
    await check(page.locator("#trialPack")).toBeVisible();
    // A page restored under a different account must discard all old edits before becoming visible.
    await page.route("**/auth/me", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), userId: "another-account" } });
    }, { times: 1 });
    await page.locator('[data-trial-station="health"]').click();
    await click("Use this example");
    await page.locator("#trialName").fill("Unsaved on the previous account");
    const fresh = page.waitForEvent("domcontentloaded", { timeout: 15_000 });
    expect(await restore()).toBe("none");
    await fresh;
    await check(page.locator("#trialPack")).toBeVisible();
    await check(page.locator("#trialName")).toHaveCount(0);
    const notices: string[] = [];
    page.on("dialog", async dialog => { notices.push(dialog.message()); await dialog.dismiss(); });
    await page.route("**/auth/logout", route => route.fulfill({ json: { ok: true, chatGPTRevoked: false } }));
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.getByRole("link", { name: /Sign out/ }).first().click({ timeout: 5000 });
    await page.waitForURL(url => url.pathname.endsWith("login"), { timeout: 5000 });
    expect(notices).toEqual([expect.stringContaining("OpenAI did not confirm revocation")]);
    expect(errors).toEqual([]);
  } finally {
    server?.closeAllConnections();
    server?.close();
    await browser.close();
    await f.close();
  }
}, model ? 420_000 : 120_000);
