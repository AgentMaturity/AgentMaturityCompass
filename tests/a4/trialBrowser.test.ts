import { once } from "node:events";
import { sha256Hex } from "../../src/utils/hash.js";
import { localTaskModel } from "../helpers/localTaskModel.js";
import { inboxReference } from "../reference-agents/inbox.js";
import { submitFixtureLogin } from "../e2e/fixture-login.mjs";
import { expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { fiveQuestions } from "../helpers/fiveQuestions.js";
import type { Browser } from "@playwright/test";

test("the guided browser test uses the packaged Studio fixture", () => {
  expect(typeof publicTaskHttpFixture).toBe("function");
});

const desktop = process.env.AMC_DESKTOP_BROWSER === "1";
const size = (width: number, height: number) => desktop ? { width: 1360, height: 900 } : { width, height };
const scripted = process.env.AMC_REPEAT_BROWSER === "1";
const repeatSuggestion = scripted && process.env.AMC_SUGGESTION_BROWSER === "1";
const model = scripted ? "inbox-fixture" : process.env.AMC_A4_LLAMA_MODEL;

type Downloaded = { file: string; code: string };
async function compareOffline(browser: Browser, path: string, first: Downloaded, second: Downloaded & { reply: string }) {
  const { expect: check } = await import("@playwright/test");
  const context = await browser.newContext({ serviceWorkers: "block", viewport: size(360, 800) });
  try {
    const page = await context.newPage(), errors: string[] = [];
    page.on("request", req => { if (req.url().startsWith("http")) errors.push(req.url()); });
    page.on("pageerror", error => errors.push(error.message));
    await context.route(/^https?:/, route => route.abort("blockedbyclient"));
    await page.goto(pathToFileURL(path).href);
    const result = page.locator("#pairResult");
    const compare = () => page.getByRole("button", { name: "Compare replies" }).click();
    const currentCode = page.getByLabel("Run check code");
    await page.getByLabel("Evidence file").setInputFiles(second.file);
    await currentCode.fill(second.code);
    await page.getByRole("button", { name: "Check the file" }).click();
    await page.getByText("Check a reply file", { exact: true }).click({ timeout: 8000 });
    const match = page.locator("#replyResult");
    await page.getByLabel("Reply text file").setInputFiles(second.reply);
    await check(match).toContainText("This file matches the text AMC checked");
    await page.getByText("Compare with an earlier run", { exact: true }).click({ timeout: 8000 });
    const file = page.getByLabel("Earlier file"), code = page.getByLabel("Earlier code");
    await file.setInputFiles(first.file);
    await code.fill(second.code);
    await compare();
    await check(result).toContainText("code belongs to another file");
    await code.fill(first.code);
    await check(result).toBeEmpty();
    await compare();
    await check(result).toContainText("Both records verified");
    await check(match).toContainText("This file matches the text AMC checked");
    await check(result).toContainText("Request bodyChanged");
    if (scripted) await check(result).toContainText("Reply textIdentical");
    await check(result).not.toContainText("asteroid lamp");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    if (process.env.AMC_TRIAL_SHOTS) await page.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/compare-" +
      browser.browserType().name() + ".png", fullPage: true, animations: "disabled" });
    const tampered = JSON.parse(await readFile(first.file, "utf8"));
    tampered.envelope.signatures[0].sig = Buffer.alloc(64).toString("base64");
    await file.setInputFiles({ name: "changed.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(tampered)) });
    await check(result).toBeEmpty();
    await compare();
    await check(result).toContainText("changed or damaged");
    await file.setInputFiles(second.file);
    await code.fill(second.code);
    await compare();
    await check(result).toContainText("Choose a different, earlier run");
    await file.setInputFiles(first.file);
    await code.fill(first.code);
    await compare();
    await currentCode.fill("");
    await check(result).toBeEmpty();
    await check(page.locator("#report")).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}
if (desktop && process.env.AMC_PUBLIC_TASK_BROWSER === "1") test.each(["try", "new", "retry"])("a storage refusal before the first project exists closes the %s form", async entry => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const f = await publicTaskHttpFixture("success", "sqlite");
  const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: size(1360, 900), serviceWorkers: "block" });
    page.setDefaultTimeout(12_000);
    const reads: string[] = [], errors: string[] = [];
    const attempts: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (request.url().includes("/a4/projects/")) reads.push(request.url());
    });
    await page.context().addCookies([{ name: "amc_session", value: f.identities.owner!.cookie.substring("amc_session=".length), url: f.base }]);
    await page.route("**/api/v1/a4/projects", async route => {
      if (route.request().method() !== "POST") return route.continue();
      attempts.push(route.request().postDataJSON().clientRequestId);
      if (entry === "retry" && attempts.length === 1) return route.fulfill({ status: 503, json: { error: "Reply lost" } });
      await route.fulfill({ status: 403, json: { ok: false, code: "AMC_RESIDENCY_EGRESS_BLOCKED", error: "Storage needs review." } });
    });
    await page.goto(f.base + "/console/a4?" + (entry === "new" ? "new" : "try") + "=1");
    if (entry !== "new") {
      await page.locator('[data-trial-station="health"]').click();
      await page.getByRole("button", { name: "Use this example", exact: true }).click();
      const save = page.getByRole("button", { name: "Save and choose a model" });
      await save.click();
      if (entry === "retry") {
        const name = page.locator("#trialName");
        const original = await name.inputValue();
        await check(page.locator("#trialAlert")).toContainText("did not confirm");
        await name.fill("A different draft");
        await save.click();
        await check(page.locator("#trialAlert")).toContainText("original");
        expect(attempts).toHaveLength(1);
        await name.fill(original);
        await save.click();
      }
    } else {
      await fiveQuestions(page, "Desk example");
      await page.getByRole("button", { name: "Write the plan" }).click();
    }
    await check(page.locator("#a4StorageHold")).toBeVisible();
    await check(page.locator("main")).toContainText("workspace owner");
    if (entry === "retry") {
      await check(page.locator("main")).toContainText("did not confirm");
      expect(attempts).toEqual([attempts[0], attempts[0]]);
    } else {
      await check(page.locator("main")).not.toContainText("did not confirm");
      expect(attempts).toHaveLength(1);
    }
    expect(attempts[0]).toBeTruthy();
    await check(page.locator("#m-name-in, #trialName, #a4Retry")).toHaveCount(0);
    expect({ reads, errors }).toEqual({ reads: [], errors: [] });
  } finally {
    await browser.close();
    await f.close();
  }
}, 60_000);


if (desktop && process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a Home operator can retry a lost project reply, and a storage hold closes the form", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const f = await publicTaskHttpFixture("success", "sqlite", { otherAsOperator: true });
  const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: size(1360, 900), serviceWorkers: "block" });
    page.setDefaultTimeout(14_000);
    const attempts: unknown[] = [], errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.context().addCookies([{ name: "amc_session", value: f.identities.other!.cookie.substring("amc_session=".length), url: f.base }]);
    await page.route("**/api/v1/a4/projects", async route => {
      if (route.request().method() !== "POST") return route.continue();
      attempts.push(route.request().postDataJSON());
      if (attempts.length === 1) return route.fulfill({ status: 503, json: { error: "Lost acknowledgement" } });
      await route.fulfill({ status: 403, json: { ok: false, code: "AMC_RESIDENCY_EGRESS_BLOCKED", error: "Storage needs review." } });
    });
    await page.goto(f.base + "/console/");
    await page.locator("#homeBuildTile").click();
    await check(page).toHaveURL(/a4\?new=1/);
    await fiveQuestions(page, "Home desk");
    await page.getByRole("button", { name: "Write the plan" }).click();
    const main = page.locator("#main");
    await check(main).toContainText("It is not clear whether this was saved.");
    await main.getByRole("button", { name: "Try again", exact: true }).click();
    await check(main.locator("#a4StorageHold")).toBeVisible();
    await check(main).toContainText("workspace owner");
    await check(main.locator("form, input, textarea")).toHaveCount(0);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ name: "Home desk", clientRequestId: expect.any(String) });
    expect(attempts[1]).toEqual(attempts[0]);
    expect(errors).toEqual([]);
  } finally { await browser.close(); await f.close(); }
}, 90_000);

if (desktop && process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("an unanswered edit cannot advance through Keep saved version or unchanged fields", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const f = await publicTaskHttpFixture("success", "sqlite");
  const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: size(1360, 900), serviceWorkers: "block" });
    page.setDefaultTimeout(14_000);
    const writes: string[] = [];
    await page.context().addCookies([{ name: "amc_session", value: f.identities.owner!.cookie.substring("amc_session=".length), url: f.base }]);
    await page.goto(f.base + "/console/a4?try=1");
    await page.locator('[data-trial-station="health"]').click();
    await page.getByRole("button", { name: "Use this example", exact: true }).click();
    const save = page.getByRole("button", { name: "Save and choose a model" });
    await save.click();
    await page.locator('#trialConnect [data-trial="back"]').click();
    const job = page.locator("#trialJob");
    const original = await job.inputValue();
    await page.route("**/stages/aspire/answers", async route => {
      if (route.request().method() !== "POST") return route.continue();
      writes.push(route.request().postDataJSON().clientRequestId);
      if (writes.length === 1) return route.fulfill({ status: 503, json: { error: "Lost acknowledgement" } });
      await route.continue();
    });
    await job.fill("Review this training example only.");
    await save.click();
    const warning = page.locator("#trialAlert");
    await check(warning).toContainText("did not confirm");
    await page.getByRole("button", { name: "Keep saved version" }).click();
    await check(warning).toContainText("original");
    await check(page.locator("#trialConnect")).toHaveCount(0);
    await job.fill(original);
    await save.click();
    await check(warning).toContainText("original");
    await check(page.locator("#trialConnect")).toHaveCount(0);
    expect(writes).toHaveLength(1);
    await job.fill("Review this training example only.");
    await save.click();
    await check(page.locator("#trialConnect")).toBeVisible();
    expect(writes).toEqual([writes[0], writes[0]]);
    // Rebuild the form from the saved Aspire answers instead of relying on the browser's pending edit.
    await page.reload();
    await page.locator('#trialConnect [data-trial="back"]').click();
    await check(job).toHaveValue("Review this training example only.");
    expect(writes).toHaveLength(2);
  } finally { await browser.close(); await f.close(); }
}, 90_000);


if (desktop && process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a late project save cannot change the address or submit answers across an account check", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const f = await publicTaskHttpFixture("success", "sqlite");
  const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
  try {
    for (const pending of [true, false]) {
      const page = await browser.newPage({ viewport: size(1360, 900), serviceWorkers: "block" });
      page.setDefaultTimeout(12_000);
      let release!: () => void, resume!: () => void;
      const post = new Promise<void>(resolve => { release = resolve; });
      const account = new Promise<void>(resolve => { resume = resolve; });
      const errors: string[] = [], writes: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const use = (name: string) => page.context().addCookies([{ name: "amc_session",
        value: f.identities[name]!.cookie.substring("amc_session=".length), url: f.base }]);
      try {
        await use("owner");
        await page.goto(f.base + "/console/a4?try=1");
        await page.locator('[data-trial-station="health"]').click();
        await page.getByRole("button", { name: "Use this example", exact: true }).click();
        const before = page.url();
        let captured = false;
        await page.route("**/api/v1/a4/projects", async route => {
          if (route.request().method() !== "POST") return route.continue();
          const response = await route.fetch();
          captured = response.ok();
          await post;
          await route.fulfill({ response });
        });
        page.on("request", req => {
          if (req.method() === "POST" && req.url().includes("/projects/")) writes.push(req.url());
        });
        await page.getByRole("button", { name: "Save and choose a model" }).click();
        await check.poll(() => captured).toBe(true);
        await use("other");
        if (pending) await page.route("**/auth/me", async route => { await account; await route.continue(); });
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        const app = page.locator("#app");
        if (!pending) await check(app).toContainText("Check your account");
        else await check(app).toBeHidden();
        const delivered = page.waitForResponse("**/api/v1/a4/projects");
        release();
        await (await delivered).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        expect(page.url()).toBe(before);
        expect(writes).toEqual([]);
        resume();
        await check(app).toContainText("Check your account");
        await check(page.locator("#trialName")).toHaveCount(0);
        expect(page.url()).toBe(before);
        expect({ writes, errors }).toEqual({ writes: [], errors: [] });
      } finally {
        release(); resume();
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await f.close();
  }
}, 90_000);


if (desktop && process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a signed-in trial conceals edits on return and discards them across an account change, including a late response", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const f = await publicTaskHttpFixture("success", "sqlite");
  const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
  let finish!: () => void;
  const release = new Promise<void>(resolve => { finish = resolve; });
  try {
    const page = await browser.newPage({ viewport: size(1360, 900), serviceWorkers: "block" });
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const use = (name: string) => page.context().addCookies([{ name: "amc_session",
      value: f.identities[name]!.cookie.substring("amc_session=".length), url: f.base }]);
    const refocus = () => page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      return document.getElementById("app")!.hidden;
    });
    await use("owner");
    await page.goto(f.base + "/console/a4?try=1");
    await page.locator('[data-trial-station="health"]').click();
    await page.getByRole("button", { name: "Use this example", exact: true }).click();
    const name = page.locator("#trialName");
    await name.fill("Private unsaved name");
    expect(await refocus()).toBe(true);
    await check(name).toBeVisible();
    await check(name).toHaveValue("Private unsaved name");

    // The old account is valid at the server when this request starts. Its late
    // answer must never expose a draft after a newer check found another owner.
    let held = false;
    await page.route("**/auth/me", async route => {
      const response = await route.fetch();
      held = true;
      await release;
      await route.fulfill({ response });
    }, { times: 1 });
    expect(await refocus()).toBe(true);
    await check.poll(() => held).toBe(true);
    await use("other");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const message = page.locator("#app");
    await check(message).toContainText("Check your account");
    await check(name).toHaveCount(0);
    const delivered = page.waitForResponse("**/auth/me");
    finish();
    await (await delivered).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await check(message).toContainText("Check your account");
    await check(name).toHaveCount(0);
    await check(message).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    finish();
    await browser.close();
    await f.close();
  }
}, 60_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a new owner edits a Health example, reviews, runs, verifies and reopens the saved trial", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: !!model });
  const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true,
    ...(process.env.AMC_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
  const reply = repeatSuggestion ? "Please review Record B for a missing consent reference." : "Please check the missing code with a person.";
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
      if (req.url().includes("local-only-check") || req.postData()?.includes("local-only-check")) errors.push("transmitted a manual check");
      if (req.url().includes(pasted) || req.postData()?.includes(pasted)) errors.push("transmitted a pasted reply");
    });
    await page.route("**/*", route => new URL(route.request().url()).origin === f.base ? route.continue() : route.abort("blockedbyclient"));
    const see = async (label: string) => {
      const viewport = page.viewportSize()!;
      const filename = `${label}-${viewport.width}x${viewport.height}.png`;
      if (process.env.AMC_TRIAL_SHOTS) await page.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/" + filename, fullPage: true, animations: "disabled" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    async function chooseHealth() {
      if (desktop) await page.locator('[data-trial-station="health"]').click();
      else await page.locator("#trialStation").selectOption("health");
    }
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click({ timeout: 10_000 });
    await page.goto(f.base + "/console/a4?try=1");
    await page.locator('a[href*="login?next="]').click({ timeout: 12_000 });
    await submitFixtureLogin(page, f.identities.owner);
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    await page.goto(f.base + "/console/home");
    await page.locator("#homeOptions > summary").click();
    await page.locator("#homeTrial").click({ timeout: 15_000 });
    await check(page).toHaveURL(/a4\?try=1/);
    await check(page.locator("[data-trial-station]")).toHaveCount(8, { timeout: 10_000 });
    await page.locator("#trialDrafts summary").click({ timeout: 10_000 });
    await check(page.locator("#trialDrafts")).toContainText("No active drafts yet");
    await page.locator("#trialDrafts summary").click();
    await page.getByText("Find a pack", { exact: true }).click({ timeout: 5000 });
    const search = page.getByRole("searchbox", { name: "Pack name or task" });
    await check(page.getByRole("button", { name: "Use this example", exact: true })).toBeHidden();
    await search.fill("<img src=unknown>");
    const packResults = page.locator("#trialMatches");
    await check(page.locator("#trialMatchCount")).toContainText("No matches");
    await check(packResults.locator("img,button")).toHaveCount(0);
    await search.fill("  survey   date ");
    await check(packResults).toContainText("Source to Sustenance");
    const userJob = 'Check the consent forms for "a fictional patient" <img src=unknown>';
    const requestsWithSearch: string[] = [];
    const noticeSearch = (request: import("@playwright/test").Request) => {
      if ((decodeURIComponent(request.url()) + (request.postData() || "")).includes("a fictional patient")) requestsWithSearch.push(request.method());
    };
    page.on("request", noticeSearch);
    await search.fill(userJob);
    const suggestion = packResults.getByRole("button", { name: /Digital Health Record/ });
    await check(suggestion).toContainText("Matched");
    await search.press("ArrowDown");
    await check(suggestion).toBeFocused();
    await suggestion.press("ArrowUp");
    await check(search).toBeFocused();
    await suggestion.click({ timeout: 5000 });
    await check(page.locator("#trialPack")).toHaveValue("digital-health-record");
    await check(page.locator(".try-job")).toContainText(userJob);
    await check(page.locator(".try-job img")).toHaveCount(0);
    await see("from-my-description");
    await click("Start with my task");
    await check(page.locator("#trialJob")).toHaveValue(userJob);
    await check(page.locator("#trialNever")).not.toHaveValue("");
    await check(page.locator("#trialCheck")).toHaveValue("");
    await check(page.locator("#trialBrief")).toContainText("separate approval");
    expect(requestsWithSearch).toEqual([]);
    page.off("request", noticeSearch);
    await click("Change example");
    await check(page.locator(".try-job")).toContainText(userJob);
    await page.getByText("Find a pack", { exact: true }).click();

    await search.fill("Digital  Health Record");
    await packResults.getByRole("button", { name: /Digital Health Record/ }).click();
    await check(page.getByRole("button", { name: "Write my own task" })).toBeVisible();
    await check(page.locator(".try-job")).toHaveCount(0);
    await page.getByText("Find a pack", { exact: true }).click();
    await search.fill("digital-health-record");
    await check(packResults.getByRole("button")).toHaveCount(1);
    await see("find-by-name");
    // Default macOS Tab skips buttons. Test the arrow key path named in the search help there.
    await search.press(process.env.AMC_SOURCE_WEBKIT === "1" ? "ArrowDown" : "Tab");
    await check(packResults.getByRole("button")).toBeFocused();
    await page.keyboard.press("Enter");
    await check(page.locator("#trialPack")).toHaveValue("digital-health-record");
    await check(page.locator("#trialPack")).toBeFocused();
    expect(dispatches).toEqual([]);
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
    await check(texas.locator("[data-source-question]")).toContainText("Which clinician will review");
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
    const job = repeatSuggestion ? await page.locator("#trialJob").inputValue()
      : "List missing permission fields. Flag anything unclear for review.";
    await page.locator("#trialJob").fill(job);
    await page.locator("#trialSources > summary").click();
    await scope.selectOption("IN");
    await check(results).toContainText("No direct pack link");
    const questions = page.locator("#trialSources .review-list");
    await questions.locator("summary").click();
    await check(questions.getByRole("listitem")).toHaveCount(5);
    await check(questions).toContainText("care decisions");
    await see("review-questions");
    const [sheet] = await Promise.all([page.waitForEvent("download"), click("Save review sheet")]);
    expect(sheet.suggestedFilename()).toBe("amc-review-digital-health-record-in.html");
    // Chromium keeps a download under an extensionless temporary ID until saved.
    const localSheet = (await sheet.path()) + ".html";
    await sheet.saveAs(localSheet);
    const copy = await readFile(localSheet, "utf8");
    expect(copy).not.toContain("Health records desk");
    expect(copy).not.toContain("Flag anything unclear");
    expect(copy).toContain("Digital Personal Data Protection");
    expect(copy).toContain("Which personal details does the agent collect in India");
    expect(copy).not.toContain("Which clinician will review");
    // WebKit's network emulation also refuses file URLs. Block every network request in
    // both engines and keep Chromium's additional offline flag for the local-file test.
    const offlineFiles = { offline: browser.browserType().name() !== "webkit", serviceWorkers: "block" as const };
    const offline = await browser.newContext({ viewport: size(320, 700), ...offlineFiles, javaScriptEnabled: false });
    await offline.route(/^https?:/, route => route.abort("blockedbyclient"));
    try {
      const review = await offline.newPage();
      const external: string[] = [];
      review.on("request", r => { if (!r.url().startsWith("file:")) external.push(r.resourceType()); });
      await review.goto(pathToFileURL(localSheet).href);
      await check(review.getByRole("heading", { level: 1 })).toHaveText("Digital Health Record");
      await check(review.locator("[data-entry]")).toHaveCount(await results.locator("[data-entry]").count());
      await check(review.getByRole("link").first()).toHaveAttribute("referrerpolicy", "no-referrer");
      expect(await review.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      if (process.env.AMC_TRIAL_SHOTS) await review.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/review-offline.png", fullPage: true });
      expect(external).toEqual([]);
    } finally { await offline.close(); }
    await page.locator("#trialSources > summary").click();
    await check(page.locator("#trialJob")).toHaveValue(job);

    await see("brief");
    await click("Save and choose a model");
    await check(page.locator("#trialProvider")).toBeVisible({ timeout: 15_000 });
    const suggested = page.getByRole("checkbox", { name: "Look for “consent reference”" });
    await check(suggested).not.toBeChecked();
    await page.locator("#replyRules summary").click();
    const terms = page.locator("#trialTerms");
    await terms.fill("2.5");
    await check(suggested).toBeHidden();
    await click("Review this run");
    await check(page.locator("#trialAlert")).toContainText("one distinct word or whole number");
    await check(page.locator("#trialAlert")).toBeFocused();
    await terms.fill("");
    await page.locator("#replyRules summary").click();
    await suggested.check();
    await click("Review this run");
    await check(page.locator("#checkPreview")).toContainText("Record B");
    await check(page.locator("#checkPreview")).toContainText("reference");
    await check(page.locator("#checkPreview")).toContainText("denied");
    await check(page.locator("#trialPrompt")).not.toContainText("denied");
    await check(page.locator("#trialControls")).toContainText("regulated");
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
    const keep = page.getByLabel("Keep me signed in on this computer.");
    const asked = () => page.waitForRequest(r => r.url().endsWith("/connections/chatgpt") && r.postDataJSON().action === "connect");
    await check(keep).toBeChecked();
    expect((await keep.boundingBox())!.width).toBeLessThan(30);
    await see("chatgpt-choice");
    const wide = page.viewportSize()!;
    await page.setViewportSize({ width: 720, height: 900 });
    await see("chatgpt-choice");
    await page.setViewportSize(wide);
    await keep.uncheck();
    const [notKept] = await Promise.all([asked(), click("Connect ChatGPT")]);
    expect(notKept.postDataJSON()).toEqual({ action: "connect", keep: false });
    await click("Cancel sign-in");
    const [kept] = await Promise.all([asked(), click("Connect ChatGPT")]);
    expect(kept.postDataJSON()).toEqual({ action: "connect", keep: true });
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
    await check(page.locator("#trialPrompt .try-destination")).toHaveText("Run with Anthropic");
    await check(page.locator("#trialPrompt [data-preview-example]")).toHaveText(originalInput);
    await check(page.locator("#trialPrompt [data-exact-instructions]")).toBeVisible();
    await check(page.locator("#trialPrompt [data-exact-message]")).toContainText("Fictional input");
    await check(page.locator("#trialPricing")).toContainText("$0.000225");
    await check(page.locator("#trialPricing")).toContainText("100,000");
    await check(page.locator("#trialPricing a")).toHaveAttribute("href", "https://platform.claude.com/docs/en/about-claude/pricing");
    await page.locator("#trialKey").fill("fake-only-never-send");
    await click("Back");
    await check(page.locator("#trialKey")).toHaveCount(0);
    await page.locator("#trialProvider").selectOption("openai-responses");
    await check(page.locator("#trialModel")).toHaveValue("gpt-5.4-mini");
    await page.locator("#trialModel").fill("my-own-model");
    await click("Review this run");
    await check(page.locator(".try-note")).toContainText("my-own-model");
    await check(page.locator("#trialPricing")).toContainText("Price unknown");
    await check(page.locator("#trialKey")).toHaveValue("");
    await click("Back");
    await page.locator("#trialProvider").selectOption("handoff", { timeout: 4000 });
    await check(page.locator("#replyRules")).toBeVisible({ timeout: 2000 });
    await page.locator("#replyRules").evaluate(element => { (element as HTMLDetailsElement).open = true; });
    const singleRules = page.getByRole("group", { name: "Optional rules" });
    await expect.poll(() => page.getByRole("group", { name: /Draft [12] checks/ }).count()).toBe(0);
    await singleRules.getByLabel("First words").fill("MANUAL");
    await singleRules.getByLabel("Must include").fill("local-only-check");
    // The 7820 in MANUAL-ONLY-7820 is attached to a hyphen, not a standalone amount.
    await singleRules.getByLabel("Required words or numbers").fill("tomorrow\n7820");
    await singleRules.getByLabel("Character limit").fill("200");
    await click("Prepare a prompt");
    await check(page.locator("#trialCopy")).not.toHaveValue(/local-only-check/);
    await check(page.locator("#checkPreview")).toContainText("local-only-check");
    await check(page.locator("#checkPreview")).not.toContainText("signed result");
    expect(await page.locator("#trialCopy").inputValue()).toContain(job);
    const claude = page.getByRole("link", { name: "Open Claude" });
    await check(claude).toHaveAttribute("href", "https://claude.ai/new");
    await check(claude).toHaveAttribute("rel", "noopener noreferrer");
    const chat = page.getByRole("link", { name: "Open ChatGPT", exact: true });
    await check(chat).toHaveAttribute("href", "https://chatgpt.com/", { timeout: 2000 });
    await check(chat).toHaveAttribute("rel", "noopener noreferrer");
    await click("Copy prompt");
    await check(page.locator("#trialStatus")).toContainText(/copied|selected/i);
    // A failed Back must leave the visible check rules attached to this form.
    const unavailable = "**/api/v1/native-tasks/options?*";
    await page.route(unavailable, route => route.fulfill({
      status: 503, json: { ok: false, error: { message: "Connection list unavailable" } }
    }));
    await click("Back");
    await check(page.locator("#trialAlert")).toBeVisible({ timeout: 6000 });
    await check(page.locator("#checkPreview")).toContainText("local-only-check");
    await page.unroute(unavailable);
    await page.locator("#trialPaste").fill(pasted + " — send tomorrow. <b>Keep me as text</b>");
    await click("Compare here");
    await check(page.locator("#trialManual")).toContainText("Self-reported");
    await check(page.locator("#trialManual")).toContainText("<b>Keep me as text</b>");
    await check(page.locator("#trialManual .try-compare .try-warn")).toContainText("Check these additions");
    const localChecks = page.locator("#trialManual #replyChecks");
    await check(localChecks).toContainText("2 of 4 text rules passed");
    await check(localChecks).toContainText("Required words or numbers · Failed");
    await check(localChecks).toContainText("Character limit · Passed");
    await check(localChecks).toContainText("Must include · Failed");
    await check(localChecks).toContainText("First words · Passed");
    await check(localChecks).toContainText("local-only-check");
    await check(localChecks).not.toContainText("signed these results");
    await check(page.locator("#trialReceipt, #trialRun, [data-trial=accept]")).toHaveCount(0);
    await see("manual");
    await click("Choose another connection");
    await check(page.locator("#trialProvider")).toHaveValue("handoff");
    await check(page.locator("#trialPaste")).toHaveCount(0);
    await page.locator("#trialProvider").selectOption("stub");
    await see("choose-model");
    await page.locator("#replyRules summary").click();
    await singleRules.getByLabel("First words").fill("Please review this record");
    await singleRules.getByLabel("Must include").fill("purple lantern");
    await singleRules.getByLabel("Must avoid").fill("medieval castle");
    await singleRules.getByLabel("Character limit").fill("4000");
    await click("Review this run");
    await check(page.locator("#trialPrompt")).not.toContainText("purple lantern");
    await check(page.locator("#checkPreview")).toContainText("purple lantern");
    await check(page.locator("#trialPrompt")).not.toContainText("Please review this record");
    await check(page.locator("#checkPreview")).toContainText("Please review this record");
    await check(page.locator("#trialPrompt")).toContainText(job);
    await see("review");
    expect(dispatches).toEqual([]);
    if (scripted) await page.route("**/trial/manifest", route => route.fulfill({
      status: 409, json: { error: "The first read is unavailable.", code: "A4_EVIDENCE_UNAVAILABLE" }
    }), { times: 1 });
    await click("Run sample");
    await check(page.locator("#trialResult")).toContainText("Sample reply", { timeout: 40_000 });
    await check(page.locator("#trialReceipt")).toContainText("Signature checked");
    if (scripted) {
      await check(page.getByRole("heading", { name: "The text checks are unconfirmed" })).toBeVisible();
      await check(page.locator("#replyChecks")).toContainText("No signed text result");
      expect(dispatches).toEqual(["POST"]);
      await Promise.all([page.waitForEvent("download"), click("Save evidence")]);
      await check(page.getByRole("button", { name: "Save text checks" })).toBeVisible();
      await check(page.getByRole("heading", { name: "The text checks are unconfirmed" })).toHaveCount(0);
      expect(dispatches).toEqual(["POST"]);
    }
    await check(page.locator("#replyChecks")).toContainText("2 of 4 text rules passed");
    await check(page.locator("#replyChecks")).toContainText("purple lantern");
    await check(page.locator("#replyChecks")).toContainText("Please review this record");
    await check(page.getByRole("heading", { name: "The reply missed a text rule" })).toBeVisible();
    await check(page.locator("[data-trial=accept]")).toHaveCount(0);
    await see("receipt");
    const downloadEvidence = async () => {
      const [file] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), click("Save evidence")]);
      return file;
    };
    // A shortened or masked display must not be downloadable as the signed answer.
    const [record] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/trial/manifest")), downloadEvidence()]);
    const data = await record.json();
    await check(page.locator("#trialReplyFile")).toBeVisible();
    await page.route("**/trial/manifest", route => route.fulfill({
      json: { ...data, data: { ...data.data, replyTextSha256: "1".repeat(64), replyRulesSha256: "b".repeat(64) } }
    }), { times: 1 });
    await downloadEvidence();
    await check(page.locator("#trialReplyHint")).toContainText("could not match the displayed reply");
    await check(page.locator("#trialReplyFile")).toBeHidden();
    await check(page.locator("[data-rule-export]")).toContainText("could not match");
    await check(page.getByRole("button", { name: "Save text checks" })).toHaveCount(0);
    await check(page.getByLabel("Run check code")).toHaveValue(data.data.runCode);
    const file = await downloadEvidence();
    const [downloadedChecks] = await Promise.all([page.waitForEvent("download"), click("Save text checks")]);
    const ruleBytes = await readFile(await downloadedChecks.path());
    expect(downloadedChecks.suggestedFilename()).toBe("AMC-checks-" + data.data.runCode.slice(-12) + ".json");
    expect(sha256Hex(ruleBytes)).toBe(data.data.replyRulesSha256);
    expect(JSON.parse(ruleBytes.toString())).toEqual({ include: "purple lantern", avoid: "medieval castle",
      startsWith: "Please review this record", maxCharacters: 4000 });
    const [downloadedReply] = await Promise.all([page.waitForEvent("download"), click("Save reply as text")]);
    const replyText = await readFile(await downloadedReply.path());
    expect(file.suggestedFilename()).toMatch(/^AMC-run-[a-f0-9]+\.json$/);
    const checkCode = await page.getByLabel("Run check code").inputValue();
    expect(downloadedReply.suggestedFilename()).toBe("AMC-reply-" + checkCode.slice(-12) + ".txt");
    expect(checkCode).toMatch(/^AMC1-[a-f0-9]{64}-[a-f0-9]{64}$/);
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { resolve } = await import("node:path");
    const cli = await promisify(execFile)(process.execPath, [resolve("dist/cli.js"), "session", "verify-export",
      await file.path(), "--run-code", checkCode, "--json"], {
      cwd: f.root, env: { HOME: f.root, PATH: process.env.PATH, AMC_HOME: f.root + "/recipient" }, timeout: 60_000
    });
    expect(JSON.parse(cli.stdout)).toMatchObject({ ok: true, replyCheck: { status: "did-not-pass", role: "verifier",
      rules: expect.arrayContaining([{ kind: "startsWith", passed: false }]) } });
    const [checker] = await Promise.all([
      page.waitForEvent("download"), page.getByRole("link", { name: "Download offline checker" }).click()
    ]);
    const checkerPath = f.root + "/offline-evidence-check.html";
    await checker.saveAs(checkerPath);
    const independent = await browser.newContext(offlineFiles);
    await independent.route(/^https?:/, route => route.abort("blockedbyclient"));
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
      const verify = () => offline.getByRole("button", { name: "Check the file" }).click();
      await offline.getByLabel("Run check code").fill(checkCode);
      await verify();
      await check(match).toContainText("Signature and run match");
      await check(offline.locator("#compare")).toBeHidden();
      await check(offline.locator("body")).toContainText("amc-stub-1");
      await check(offline.locator("#facts")).toContainText("Did not pass");
      await offline.getByText("Check a reply file", { exact: true }).click();
      await offline.getByLabel("Reply text file").setInputFiles({ name: "reply.txt", mimeType: "text/plain", buffer: replyText });
      await check(offline.locator("#replyResult")).toContainText("This file matches the text AMC checked");
      await check(offline.locator("#facts")).toContainText("Did not pass");
      const rulesFile = offline.getByLabel("Text checks file");
      const replay = offline.locator("#rulesResult");
      const loadRules = (buffer: Buffer) => rulesFile.setInputFiles({ name: "checks.json", mimeType: "application/json", buffer });
      await loadRules(ruleBytes);
      await check(replay).toContainText("Rechecked all 4 rules");
      await check(replay).toContainText("2 of 4 passed");
      await check(replay).toContainText("purple lantern");
      for (const invalid of [Buffer.concat([ruleBytes, Buffer.from(" ")]), Buffer.from('{"avoid":"<img src=x>"}'),
        Buffer.from([255]), Buffer.alloc(65_537)]) {
        await loadRules(invalid);
        await check(replay).toContainText("Cannot reproduce");
        await check(replay).not.toContainText("purple lantern");
        await check(replay.locator("img")).toHaveCount(0);
      }
      await loadRules(ruleBytes);
      await check(replay).toContainText("2 of 4 passed");
      if (process.env.AMC_TRIAL_SHOTS) await offline.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/offline-check.png", fullPage: true, animations: "disabled" });
      await offline.getByLabel("Run check code").fill("AMC1-" + "0".repeat(64) + checkCode.slice(69));
      await verify();
      await check(match).toContainText("code belongs to another file");
      await check(offline.locator("#replyFile")).toBeHidden();
      await check(offline.locator("#replyResult")).toBeEmpty();
      await check(offline.locator("#rulesFile")).toBeHidden();
      await check(replay).toBeEmpty();
      await check(offline.locator("body")).not.toContainText("amc-stub-1");
      await offline.getByLabel("Run check code").fill(checkCode.slice(0, 70) + "0".repeat(64));
      await verify();
      await check(match).toContainText("code belongs to another file");
      await offline.getByLabel("Run check code").fill(checkCode);
      await select(Buffer.from(JSON.stringify({ kind: "amc.signed-run/v1" })));
      await verify();
      await check(match).toContainText("comes from an early AMC");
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
      await check(match).toContainText("changed or damaged");
      expect(traffic).toEqual([]);
    } finally { await independent.close(); }
    await see("saved-evidence");
    await page.setViewportSize(size(390, 844));
    await page.reload();
    await check(page.locator("#trialReceipt")).toBeVisible({ timeout: 15_000 });
    await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
    await check(page.locator("#replyChecks")).toContainText("2 of 4 text rules passed");
    await see("receipt-revisit");
    expect(dispatches).toEqual(["POST"]);
    if (model) {
      await click("Try another run");
      await check(input).toHaveValue(repeatSuggestion ? originalInput : "");
      await input.fill(originalInput);
      await page.locator("#trialProvider").selectOption("llamacpp");
      await click("Find local models");
      await page.locator("select#trialModel").selectOption(model);
      await page.locator("#replyRules summary").click();
      await singleRules.getByLabel("Character limit").fill("8192");
      if (repeatSuggestion) {
        await suggested.check();
      } else {
        await singleRules.getByLabel("Must avoid").fill("asteroid lamp 65294");
        if (scripted) await singleRules.getByLabel("Exact reply").fill(reply);
      }
      const passed = repeatSuggestion ? "4 of 4 text rules passed" : scripted ? "3 of 3 text rules passed" : "2 of 2 text rules passed";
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
      // Home leads to the agent, its tests lead back into the saved task.
      await page.goto(f.base + "/console/home");
      await page.locator("#main .h-row", { hasText: "Health records desk" }).click({ timeout: 20_000 });
      await page.getByRole("link", { name: "Tests", exact: true }).first().click();
      await page.getByRole("link", { name: "Try this job in the builder", exact: true }).click({ timeout: 20_000 });
      await check(page.locator("#repeatTask")).toBeVisible({ timeout: 15_000 });
      await check(input).toHaveValue("");
      await click("Check recent runs");
      await check(page.locator("#trialHistory")).toContainText("No repeats");
      expect(dispatches).toHaveLength(2);
      if (scripted && !repeatSuggestion) {
        // Same saved setup surface with a connected ChatGPT fixture. Observe requests before explicit consent.
        const viewDraft = page.url();
        const calls: string[] = [];
        const planApi = "**/api/v1/a4/connections/chatgpt";
        await page.route(planApi, async route => {
          const { action } = route.request().postDataJSON();
          calls.push(action);
          await route.fulfill({ json: { ok: true, data: action === "models"
            ? { models: [{ id: "fixture-gpt", name: "Fixture GPT" }] } : { state: "connected" } } });
        });
        await page.route("**/api/v1/native-tasks?agentId=*", async route => {
          const response = await route.fetch();
          const json = await response.json();
          for (const row of json.data.tasks) if (row.trial && row.provider === "llamacpp") {
            row.provider = "chatgpt"; row.model = "fixture-gpt"; row.trial.connection = "chatgpt";
          }
          await route.fulfill({ response, json });
        }, { times: 1 });
        await page.goto(viewDraft);
        await check(page.locator("#trialPlan")).toBeVisible({ timeout: 15_000 });
        await click("Check recent runs");
        await check(page.locator("#trialHistory")).toContainText("No repeats");
        expect.soft(calls).toEqual([]);
        await page.route("**/api/v1/a4/options", async route => {
          const response = await route.fetch();
          const json = await response.json();
          json.data.workspace.readOnly = true;
          await route.fulfill({ response, json });
        }, { times: 1 });
        const prompt = page.getByRole("button", { name: "Check ChatGPT connection" });
        await check(prompt).toBeVisible();
        await check(page.getByRole("button", { name: "Review this run" })).toBeDisabled();
        await prompt.click();
        await check(page.locator("#trialModel")).toHaveValue("fixture-gpt");
        expect(calls).toEqual(["status", "models"]);
        await page.unroute(planApi);
        // Home takes the read-only answer: such a workspace offers no guided example, also once its last part is read.
        const last = page.waitForResponse("**/api/v1/runtime/now", { timeout: 30_000 });
        await page.goto(f.base + "/console/home");
        await last;
        await page.locator("#homeOptions > summary").click();
        await check(page.locator("#a4NavLink")).toBeVisible({ timeout: 15_000 });
        await check(page.locator("#homeTrial")).toHaveCount(0);
      }
      await page.goto(f.base + "/console/home");
      await page.locator("#homeOptions > summary").click();
      await page.locator("#homeTrial").click({ timeout: 15_000 });
      await page.locator("#trialDrafts summary").click({ timeout: 15_000 });
      await page.locator("#trialDrafts").getByRole("link", { name: "Health records desk", exact: true }).click();
      await check(page.locator("#repeatTask")).toBeVisible({ timeout: 15_000 });
      await check(page.locator("#repeatTask")).toContainText(repeatSuggestion ? "Record B" : "asteroid lamp 65294");
      await check(page.locator("#trialExample")).toHaveValue("");
      await check(page.locator("#trialProvider")).toHaveCount(0);
      const reuse = page.getByRole("button", { name: "Use the original input" });
      if (scripted) {
        await page.route("**/trial/manifest", route => route.fulfill({ status: 409, json: {
          ok: false, code: "A4_EVIDENCE_UNAVAILABLE", error: "Cannot verify this receipt."
        } }), { times: 1 });
        await reuse.click();
        await check(page.locator("#trialAlert")).toBeVisible({ timeout: 15_000 });
        await check(input).toHaveValue("");
        await page.route("**/trial/manifest", async route => {
          await input.fill("New draft written during verification.");
          await route.continue();
        }, { times: 1 });
        await reuse.click();
        await check(input).toHaveValue("New draft written during verification.", { timeout: 15_000 });
        await check(page.getByRole("button", { name: "Review this run" })).toBeEnabled({ timeout: 15_000 });
        await check(input).toHaveValue("New draft written during verification.");
        await input.fill("");
        expect(dispatches).toHaveLength(2);
      }
      await reuse.click({ timeout: 10_000 });
      await check(input).toHaveValue(originalInput, { timeout: 20_000 });
      await check(reuse).toBeHidden();
      expect(dispatches).toHaveLength(2);
      await input.fill("");
      await check(reuse).toBeVisible();
      await page.locator("#trialExample").fill("Record C lists permission code P3.");
      await check(reuse).toBeHidden();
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
        await check(page.locator("#trialOpening")).toHaveValue("");
        await check(page.locator("#trialInclude")).toHaveValue("");
        await check(page.locator("#trialAvoid")).toHaveValue("");
        await check(page.locator("#trialTerms")).toHaveValue("");
      }
      await page.reload();
      await check(page.locator("#repeatTask")).toBeVisible({ timeout: 15_000 });
      await check(page.locator("#trialExample")).toHaveValue("");
      if (repeatSuggestion) {
        // The shortcut saved the Record B rules. Editing the example must not
        // approve the different Record A rules when we leave the shortcut.
        const otherInput = "Record A has no consent reference. Record B lists consent C2.";
        await input.fill(otherInput);
        await check(consent).not.toBeChecked();
        await click("Change setup");
        await check(input).toHaveValue(otherInput);
        await check(suggested).toBeVisible();
        await check(suggested).not.toBeChecked();
        await check(singleRules.getByLabel("Character limit")).toHaveValue("8192");
        await check(page.locator("#trialAvoid")).toHaveValue("");
        expect(dispatches).toHaveLength(2);
        await page.reload();
        await check(page.locator("#repeatTask")).toBeVisible({ timeout: 15_000 });
        await check(input).toHaveValue("");
      }

      await page.setViewportSize(size(390, 840));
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
      if (scripted) await check(page.locator("#trialComparison")).toContainText("The request changed. The reply stayed the same.");
      await see("repeat-result");
      const before = { file: await liveFile.path(), code: liveCode };
      const afterFile = await downloadEvidence();
      const [afterReply] = await Promise.all([page.waitForEvent("download"), click("Save reply as text")]);
      const after = { file: await afterFile.path(), code: await page.getByLabel("Run check code").inputValue(), reply: await afterReply.path() };
      await compareOffline(browser, checkerPath, before, after);
      if (process.env.AMC_COMPARE_WEBKIT === "1") {
        const reader = await (await import("@playwright/test")).webkit.launch();
        try { await compareOffline(reader, checkerPath, before, after); } finally { await reader.close(); }
      }
      await click("Needs changes");
      await check(page.locator("#trialResult")).toContainText("Saved as a personal assessment", { timeout: 20_000 });
      await check(page.locator("#trialSaveTask")).toHaveCount(0);
      await page.reload();
      await check(page.locator("#trialComparison")).toContainText("Both replies passed", { timeout: 20_000 });
      await click("Use saved task");
      const countBeforeHistory = dispatches.length;
      await click("Check recent runs");
      await check(page.locator("#trialHistory")).toContainText("1 passed", { timeout: 25_000 });
      await check(page.locator("#trialHistory")).toContainText("Different request");
      await check(page.locator("#trialHistory")).toContainText("1 reply passed the text checks but the owner marked it “Needs changes”");
      await check(page.locator("#trialHistory")).toContainText("1 reviewed · 0 met the goal · 1 needed changes");
      await check(page.locator("#trialHistory a")).toHaveCount(1);
      const warning = page.locator("#trialHistory .try-warn").first();
      await check(warning).toBeInViewport({ ratio: 1 });
      await check(page.getByRole("button", { name: "Hide recent runs" })).toHaveAttribute("aria-expanded", "true");
      expect(dispatches).toHaveLength(countBeforeHistory);
      await see("repeat-history");
      await input.fill("Keep this draft");
      await click("Hide recent runs");
      await check(page.locator("#trialHistory")).toBeHidden();
      await check(input).toHaveValue("Keep this draft");
      await check(page.getByRole("button", { name: "Check recent runs" })).toHaveAttribute("aria-expanded", "false");
      expect(dispatches).toHaveLength(countBeforeHistory);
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
    const useExample = page.getByRole("button", { name: "Use this example", exact: true });
    const reachable = async () => {
      await check(useExample).toBeInViewport({ ratio: 1 });
      expect(await useExample.evaluate(button => {
        const box = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 2));
      })).toBe(true);
    };
    await reachable();
    await see("starter-revisit");
    await page.getByText("Find a pack", { exact: true }).click();
    await search.fill("Higher Education");
    await see("find-revisit");
    await packResults.getByRole("button", { name: /Higher Education/ }).click();
    await check(page.locator("#trialStation")).toHaveValue("education");
    await check(page.locator("#trialPack")).toHaveValue("higher-education");
    await check(page.locator("#trialStation option")).toHaveCount(8);
    await chooseHealth();
    await page.locator("#trialPack").selectOption("digital-health-record");
    await useExample.focus(); // A wider font needs more lines. The page then scrolls the button clear of the fixed tabs.
    await reachable();
    await check(page.locator("#trialSources > summary")).toBeVisible();
    await see("health-revisit");
    await click("Write my own task");
    await check(page.locator("#trialName")).toHaveValue("");
    await check(page.locator("#trialJob")).toHaveValue("");
    await check(page.locator("#trialCheck")).toHaveValue("");
    await check(page.locator("#trialNever")).not.toHaveValue("");
    await check(page.locator("#trialBrief")).toContainText("separate approval");
    await click("Change example");
    await check(page.locator("#trialPack")).toHaveValue("digital-health-record");
    await page.setViewportSize(size(320, 640));
    await see("alternate-size");
    await page.setViewportSize(size(390, 840));
    await click("Write my own task");
    await page.locator("#trialName").fill("Check appointment times");
    await page.locator("#trialJob").fill("List fictional dates which need a time.");
    await page.locator("#trialCheck").fill("Every day without a time is listed.");
    await click("Save and choose a model");
    await check(input).toHaveValue("", { timeout: 20_000 });
    await input.fill("Monday has no time.");
    await page.reload();
    await check(input).toHaveValue("", { timeout: 20_000 });
    await check(page.locator("#trialConnect")).toContainText("List fictional dates");
    await check(page.locator("#trialSuggestion")).toBeHidden();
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
    await chooseHealth();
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
    // Signing out stands in the menu of the person, at the top right of every page.
    await page.getByRole("button", { name: "You and your settings" }).click({ timeout: 5000 });
    await page.locator('[data-act="amc-out"]').click({ timeout: 5000 });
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
