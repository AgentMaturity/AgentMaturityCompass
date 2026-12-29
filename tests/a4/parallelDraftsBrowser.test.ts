import { readFile } from "node:fs/promises";
import { SessionService } from "../../src/session/sessionService.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { expect, test } from "vitest";
import { submitFixtureLogin } from "../e2e/fixture-login.mjs";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { routeOnce } from "../e2e/route-once.mjs";

test("the two-draft browser test uses packaged Studio", () => {
  expect(typeof publicTaskHttpFixture).toBe("function");
});

const desktop = process.env.AMC_DESKTOP_BROWSER === "1";
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test(desktop
  ? "an owner compares both fictional inputs without overwriting a draft"
  : process.env.AMC_TRY_STATION === "1"
  ? "the local model sorts two rounds on a phone and cannot replay the same approval"
  : "an owner reviews both examples and downloads the exact pair on a phone-width screen", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const model = process.env.AMC_A4_LLAMA_MODEL;
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: !!model });
  const engine = process.env.AMC_DRAFT_WEBKIT === "1" ? webkit : chromium;
  const browser = await engine.launch({ headless: true }).catch(async error => { await f.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: desktop ? { width: 1360, height: 900 } : { width: 375, height: 812 }, serviceWorkers: "block", acceptDownloads: true });
    const errors: string[] = [], sent: string[] = [];
    const requests: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("requestfailed", req => requests.push(new URL(req.url()).pathname + " " + req.failure()?.errorText));
    page.on("response", res => {
      const { pathname } = new URL(res.url());
      if (pathname === "/healthz" || pathname === "/approvals/requests") requests.push(res.status() + " " + pathname);
    });
    page.on("request", req => {
      if (req.url().includes("/trial/drafts/") && !req.url().endsWith("/read")) sent.push(req.url().split("/").at(-1)!);
    });
    await page.route(url => url.origin !== f.base && url.protocol !== "blob:", route => route.abort("blockedbyclient"));
    const simulateMissing = desktop && process.env.AMC_NO_DRAFT_ZIP === "1";
    const { draftGitVersion, draftZipAvailable, supportsDraftZip } = await import("../../src/a4/draftWorktrees.js");
    const separateOnly = simulateMissing || !draftZipAvailable();
    if (simulateMissing) await page.route("**/api/v1/a4/starters", async route => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.data.draftZip = false;
      await route.fulfill({ response, json: payload });
    });
    const shot = async (key: string) => {
      if (process.env.AMC_TRIAL_SHOTS) await page.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/" + key + ".png", fullPage: true, animations: "disabled" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click({ timeout: 15_000 });
    await page.goto(f.base + "/console/a4?try=1");
    await page.locator('a[href*="login?next="]').click({ timeout: 15_000 });
    await submitFixtureLogin(page, f.identities.owner);
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    if (!page.url().includes("/console/a4?try=1")) await page.goto(f.base + "/console/a4?try=1");
    if (desktop) await page.locator('[data-trial-station="health"]').click({ timeout: 15_000 });
    else await page.locator("#trialStation").selectOption("health", { timeout: 15_000 });
    await page.locator("#trialPack").selectOption("digital-health-record");
    await click("Use this example");
    await click("Save and choose a model");
    const provider = page.locator("#trialProvider");
    await check(provider).toBeVisible({ timeout: 20_000 });
    if (model) {
      await provider.selectOption("llamacpp");
      await page.locator("#trialModel").fill(model);
    }
    if (desktop && !model && process.env.AMC_SINGLE_ALTERNATIVE === "1") {
      const { checkSingleExample } = await import("../helpers/singleExampleBrowser.js");
      await checkSingleExample(page, shot);
      expect(errors, JSON.stringify(requests)).toEqual([]);
      return;
    }

    if (model && process.env.AMC_TRY_STATION === "1") {
      const { checkStationExercise } = await import("../helpers/stationBrowser.js");
      await checkStationExercise(page, shot, true);
      expect(errors, JSON.stringify(requests)).toEqual([]);
      return;
    }
    await page.locator("#trialMode").selectOption("pair", { timeout: 6_000 });
    const second = page.getByRole("textbox", { name: "Second fictional input" });
    if (desktop) {
      if (separateOnly) {
        await check(page.getByRole("checkbox", { name: "Offer to save both replies together" })).toHaveCount(0);
        await check(page.locator("#trialPair")).toContainText("Save each draft as a text file");
      }
      const first = page.locator("#trialExample");
      const original = await first.inputValue();
      const alternative = page.getByRole("button", { name: "Use changed facts" });
      await check(alternative).toBeVisible({ timeout: 5_000 });
      await first.fill("Keep my own first example.");
      await check(alternative).toBeHidden();
      await first.fill(original);
      await second.fill("Keep my own second example.");
      await check(alternative).toBeHidden();
      await check(second).toHaveValue("Keep my own second example.");
      await second.fill("");
      await shot("00-offer");
      await alternative.click({ timeout: 5_000 });
      await check(second).toBeFocused();
      await check(second).toHaveValue("Record A has no consent reference. Record B lists consent C2.");
      await check(first).toHaveValue(original);
      await check(alternative).toBeHidden();
      expect(sent).toEqual([]);
      const checks = process.env.AMC_DRAFT_CHECKS;
      const requestZip = checks === "custom" && !separateOnly && supportsDraftZip(await draftGitVersion());
      if (checks) {
        const offered = page.getByRole("checkbox", { name: "Use the pack’s checks for both drafts" });
        await check(offered).toBeVisible({ timeout: 5_000 });
        await offered.check();
        const changed = await second.inputValue();
        await second.fill("Keep my own facts.");
        await check(offered).toBeHidden();
        await second.fill(changed);
        await check(offered).not.toBeChecked();
        await offered.check();
        if (checks === "first") {
          await click("Edit these checks");
          const secondRules = page.getByRole("group", { name: "Draft 2 checks" });
          for (const label of ["Must include", "Must avoid", "Required words or numbers", "First words"])
            await secondRules.getByLabel(label).fill("");
          await check(offered).toBeHidden();
        }
        if (checks === "custom") {
          await click("Edit these checks");
          const firstRules = page.getByRole("group", { name: "Draft 1 checks" });
          const secondRules = page.getByRole("group", { name: "Draft 2 checks" });
          await check(firstRules.getByLabel("First words")).toHaveValue("Please review Record B");
          await check(secondRules.getByLabel("First words")).toHaveValue("Please review Record A");
          await secondRules.getByLabel("Required words or numbers").fill("repeated\nRepeated");
          await click("Review both drafts");
          await check(page.locator("#trialAlert")).toContainText("Draft 2");
          expect(sent).toEqual([]);
          await secondRules.getByLabel("Required words or numbers").fill("Wednesday");
          await check(secondRules.getByLabel("Must avoid")).toHaveValue("denied\nRecord B\nevh:");
          await secondRules.getByLabel("Must avoid").fill("New\nnew");
          await click("Review both drafts");
          await check(page.locator("#trialAlert")).toContainText("Draft 2");
          await check(page.locator("#trialAlert")).toContainText("one distinct phrase");
          expect(sent).toEqual([]);
          await secondRules.getByLabel("Must avoid").fill("<img src=x>\nC2");
          await check(offered).toBeHidden();
          if (requestZip) await page.getByRole("checkbox", { name: "Offer to save both replies together" }).check();
        }
      }
      await shot("01-filled");
      await click("Review both drafts");
      await check(page.locator("#tryHeading")).toHaveText("Review two requests", { timeout: 15_000 });
      await check(page.locator(".try-forge")).not.toContainText("Flag A for review");
      await check(page.locator(".try-forge")).not.toContainText("Flag B for review");
      if (checks) {
        await check(page.locator("#checkPreview1")).toContainText("Record B");
        if (checks === "first") await check(page.locator("#checkPreview2")).toHaveCount(0);
        else await check(page.locator("#checkPreview2")).toContainText("Record A");
        if (checks === "custom") {
          await check(page.locator("#checkPreview2")).toContainText("Wednesday");
          await check(page.locator("#checkPreview2 .try-phrases li")).toHaveText(["<img src=x>", "C2"]);
          await check(page.locator(".try-forge img")).toHaveCount(0);
          await check(page.locator("#checkPreview2")).toContainText("<img src=x>");
        }
        await shot("01b-review");
      }
      await click("Edit examples");
      await check(second).toHaveValue(/Record B lists consent C2/);
      await click("Review both drafts");
      await click("Make two drafts");
      await check(page.locator("#tryHeading")).toHaveText("Check both drafts", { timeout: 150_000 });
      const runLabels = page.locator(".try-forge .try-run-id");
      await check(runLabels).toHaveCount(2);
      const drafts = await runLabels.allInnerTexts();
      expect(new Set(drafts).size).toBe(2);
      await page.getByText("What should change?", { exact: true }).click({ timeout: 5_000 });
      await check(page.locator(".try-forge")).toContainText("Flag B for review");
      await check(page.locator(".try-forge")).toContainText("Flag A for review");
      expect(sent).toEqual(["review", "review", "run"]);
      expect(errors, JSON.stringify(requests)).toEqual([]);
      if (checks) {
        await check(page.locator("#replyChecks1")).toContainText("A separate checker signed these results.");
        if (checks === "first") await check(page.locator("#replyChecks2")).toHaveCount(0);
        else await check(page.locator("#replyChecks2")).toContainText("A separate checker signed these results.");
        if (!model) {
          // The practice provider repeats the input with a label. It did not draft a request.
          await check(page.locator("#replyChecks1")).toContainText("1 of 3 text rules passed");
          if (checks === "pack") await check(page.locator("#replyChecks2")).toContainText("1 of 3 text rules passed");
        }
        if (checks === "custom") {
          if (!model) await check(page.locator("#replyChecks2")).toContainText("1 of 4 text rules passed");
          await check(page.locator("#replyChecks2")).toContainText("Wednesday");
          await check(page.locator(".try-forge img")).toHaveCount(0);
          if (requestZip) await check(page.locator(".try-forge")).toContainText("AMC kept the drafts separate");
          await check(page.getByRole("button", { name: "Combine and save both" })).toHaveCount(0);
        }
      }
      await shot("02-compare");
      const { checkDraftFiles } = await import("../helpers/draftFilesBrowser.js");
      await checkDraftFiles(page, browser, f.root, [!!checks, !!checks && checks !== "first"]);
      await click("Try another example");
      const previous = page.locator("details").filter({ has: page.locator("summary").filter({ hasText: /^Previous runs/ }) });
      await previous.locator("summary").click({ timeout: 15_000 });
      const links = await previous.locator("a").evaluateAll(rows => rows.map(row => (row as HTMLAnchorElement).href));
      expect(links).toHaveLength(2);
      const ids = links.map(link => new URL(link).searchParams.get("task")!);
      const shared = ids[0]!.slice(0, 8) === ids[1]!.slice(0, 8);
      for (const [index, id] of ids.entries()) {
        const run = "Run " + (shared ? id : id.slice(0, 8));
        expect(drafts).toContain(run);
        await check(previous.locator("a").nth(index)).toHaveAccessibleName(new RegExp(run));
      }
      const hints: string[] = [];
      let failedNote = false;
      await routeOnce(page, url => url.pathname.endsWith("/comments") && url.searchParams.get("card")?.startsWith("trial-") === true,
        route => {
          failedNote = true;
          return route.fulfill({ status: 200, contentType: "application/json", body: "{" });
        });
      for (const [index, link] of links.entries()) {
        if (!index) {
          const first = previous.locator("a").first();
          await first.focus();
          await check(first).toBeFocused();
          await first.press("Enter");
          await check(page).toHaveURL(link);
        } else await page.goto(link);
        const panel = page.locator("#trialResult .try-assess:not(#replyChecks)");
        await check(panel).toBeVisible({ timeout: 30_000 });
        if (!model) {
          // A free sample has no personal assessment to load or retry.
          expect(failedNote).toBe(false);
          await check(page.locator("#trialReceipt")).toContainText("Free sample · No AI model ran.");
          await check(panel.locator('[data-trial="accept"], [data-trial="revise"], [data-trial="retry-assessment"]')).toHaveCount(0);
        } else if (!index) {
          expect(failedNote).toBe(true);
          await check(panel).toContainText("Assessment unavailable");
          await check(panel.locator('[data-trial="accept"], [data-trial="revise"]')).toHaveCount(0);
          // The scheduler may have signed a newer event while the owner was reading the page.
          const audit = new SessionService(f.workspace);
          audit.open({ agentId: "scheduler", harnessVersion: "timer", compositionDigest: sha256Hex("timer"), policyDigest: sha256Hex("read") });
          audit.recordProjectedEvidence({ eventType: "audit", payload: "timer", meta: { auditType: "SCHEDULED_OBSERVATION" } });
          audit.close({ reason: "completed" });
          await click("Check my note again");
          await check(panel).not.toContainText("Assessment unavailable", { timeout: 15_000 });
        }
        if (await panel.getByRole("heading", { name: "Example check unavailable" }).isVisible()) {
          // Concurrent drafts can move the ledger during a verification. An actual failed verdict
          // stays unconfirmed until the reviewer explicitly checks the current record.
          await check(page.locator("#trialResult")).toContainText("Recorded history changed during verification");
          await check(panel).toContainText("Choose Check signature again");
          await check(panel.locator('[data-trial="accept"], [data-trial="revise"]')).toHaveCount(0);
          await shot("unavailable-" + index);
          await click("Check signature again");
          await check(panel.locator("h4")).toHaveText(/^(?:Second example guide|Your success check)$/, { timeout: 30_000 });
        }
        const input = await page.locator("#trialResult").textContent();
        const hint = (await panel.locator("p").first().textContent()) || "";
        hints.push(hint);
        const isSecond = hint.startsWith("Flag A for review");
        await check(page.locator("#trialResult .try-run-id")).toHaveText(drafts[isSecond ? 1 : 0]!);
        const result = page.locator("#trialResult #replyChecks");
        if (!checks || (isSecond && checks === "first")) await check(result).toHaveCount(0);
        else await check(result).toContainText("text rules passed", { timeout: 30_000 });
        await check(panel.locator("h4")).toHaveText(isSecond ? "Second example guide" : "Your success check");
        if (!model) expect(input).toContain(isSecond ? "Record A has no consent reference." : "Record B has no consent reference.");
        await shot(isSecond ? "04-reopen-second" : "03-reopen-first");
      }
      expect(hints.sort()).toEqual(["Flag A for review. A missing reference does not tell you whether consent was given.",
        "Flag B for review without assuming consent was denied."]);
      if (!model) {
        // Exercise the expanded link format without waiting for two random task IDs to share a prefix.
        const expanded = new URL(links[0]!);
        expanded.searchParams.set("fullId", "1");
        await page.goto(expanded.href);
        await check(page.locator("#trialResult .try-run-id")).toHaveText("Run " + expanded.searchParams.get("task"), { timeout: 30_000 });
        await shot("05-full-id");
      }
      expect(sent).toEqual(["review", "review", "run"]);
      expect(errors, JSON.stringify(requests)).toEqual([]);
      return;
    }
    await second.fill("Record C lacks a date. Ask a reviewer to check the date. <img src=x>");
    await page.getByRole("checkbox", { name: "Offer to save both replies together" }).check();
    await shot("01-connect");
    await click("Review both drafts");
    const heading = async () => (await page.locator("#trialAlert").textContent()) || (await page.locator("#tryHeading").textContent());
    await expect.poll(heading, { timeout: 15_000 }).toBe("Review two requests");
    await check(page.locator(".try-forge img")).toHaveCount(0);
    await check(page.locator(".try-forge")).toContainText("<img src=x>");
    expect(sent).toEqual(["review"]);
    await shot("02-review");
    await click("Edit examples");
    await check(second).toHaveValue(/Record C/);
    await click("Review both drafts");
    await click("Make two drafts");
    await expect.poll(async () => ["Preparing both drafts", "Review two requests"].includes(await heading() ?? ""),
      { timeout: 150_000, interval: 1000 }).toBe(false);
    expect(await heading()).toBe("Check both drafts");
    await check(page.locator(".try-forge img")).toHaveCount(0);
    expect(sent).toEqual(["review", "review", "run"]);
    if (!model) {
      await check(page.locator(".try-forge")).toContainText("Sample only. No AI model ran.");
      await check(page.locator(".try-forge")).not.toContainText("stub provider:");
    }
    await shot("03-result");
    if (process.env.AMC_DRAFT_KEEP === "1") {
      await click("Keep replies separate");
      await check(page.locator(".try-forge")).toContainText("These drafts stay separate.");
      await check(page.getByRole("button", { name: "Combine and save both" })).toHaveCount(0);
      expect(sent).toEqual(["review", "review", "run", "keep"]);
      expect(errors, JSON.stringify(requests)).toEqual([]);
      await shot("04-separate");
      return;
    }
    const download = page.waitForEvent("download", { timeout: 45_000 });
    await click("Combine and save both");
    const result = await download;
    expect(result.suggestedFilename()).toBe("AMC-drafts.zip");
    const bytes = await readFile(await result.path());
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    await check(page.locator(".try-forge")).toContainText("Both files are ready");
    await shot("04-combined");
    expect(sent).toEqual(["review", "review", "run", "merge"]);
    expect(errors, JSON.stringify(requests)).toEqual([]);
  } finally { await browser.close(); await f.close(); }
}, 360_000);
