import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { cleanupGovernanceFixtures } from "../../governor/governanceFixture.js";
import { Journey } from "../../a4/a4Journey.js";
import { studioProject } from "../../a4/studioProject.js";
import { inWorld, kept, partWorlds, type Worlds } from "./planWorld.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser, withLook, type Look } from "./standIn.js";
import { no, ok } from "./makeAnswers.js";

pageIsThere("a4", "make");

const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).press("Enter");
const next = (page: Page) => press(page, "Next");
const own = (page: Page) => page.getByRole("textbox", { name: "Add your own answer" });
const setup = async (page: Page) => {
  await press(page, "faster replies");
  await next(page);
  await press(page, /^It only answers/);
  await next(page);
  await press(page, /^Practice AI/);
  await next(page);
  expect(await page.getByRole("button", { name: "AMC, on this computer" }).getAttribute("aria-pressed")).toBe("true");
  await next(page);
};
const rules = async (page: Page) => {
  await press(page, "support staff");
  await next(page);
  await press(page, "English");
  await next(page);
  await press(page, "None of these");
  await next(page);
  for (let i = 0; i < 7 && await page.locator('[data-act="later"]').count(); i++) await press(page, "I do not know yet");
};
const live = async (page: Page) => {
  await press(page, /^On one computer/);
  await next(page);
  const field = page.getByLabel("Host name and port");
  await field.fill("https://host/path");
  await next(page);
  await page.getByText(/Use a lowercase host/).waitFor();
  await field.fill("amc.example.internal:443");
  await page.reload();
  expect(await field.inputValue()).toBe("amc.example.internal:443");
  await next(page);
  await page.getByText(/practice AI has no route/).waitFor();
  await own(page).fill("sample");
  await page.getByLabel(/Test routes/).fill("/openai");
  await page.getByLabel(/Live routes/).fill("/openai");
  await next(page);
  await next(page);
  await press(page, /^Normal:/);
  await next(page);
};
const expected = {
  setup: { capabilities: ["faster replies"], autonomy: "advise", providers: "stub", path: "native" },
  rules: { audiences: ["support staff"], languages: ["en"], useCases: ["none"] },
  live: { target: "compose", destinationRef: "amc.example.internal:443", modelAllowlist: ["sample"], stagingRoutes: ["/openai"],
    productionRoutes: ["/openai"], leaseScopes: ["gateway:llm"], budgetRequestsPerMinute: "30", budgetTokensPerMinute: "60000" }
};
const stage = { setup: "assemble", rules: "adapt", live: "activate" };
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("short questions for each part", { timeout: BUSY_MAC }, () => {
  let worlds: Worlds, browser: Browser;
  beforeAll(async () => {
    worlds = await kept("partQuestions", partWorlds);
    browser = await startBrowser();
  }, 8 * BUSY_MAC);
  afterAll(async () => { await browser?.close(); cleanupGovernanceFixtures(); });

  function open(name: string, run: (look: Look) => Promise<void>, width = 1440, colorScheme: "light" | "dark" = "dark", refuse = false) {
    const world = worlds[name]!;
    return withLook(browser, async look => {
      await look.page.goto(`${look.console}/a4Project?project=${world.id}`);
      await look.page.locator(".m-q").waitFor();
      await run(look);
    }, { viewport: { width, height: 900 }, colorScheme }, { me: world.me, instead: inWorld(world, (path, method) => {
      if (path === "/api/v1/native-tasks/options") return ok({ providers: [{ id: "stub", local: true, model: "fixed" }], scope: { ready: true, tools: [] } });
      if (method === "POST" && path.endsWith("/answers")) return refuse ? no(400, "SECRET_IN_INPUT") : ok({ seq: 100 }, 201);
      if (method === "POST" && path.endsWith("/understand")) return no(409, "A4_NOT_READY");
      if (method === "POST" && path.endsWith("/acknowledge")) return ok({ seq: 100 }, 200);
      return false;
    }) });
  }

  test("Setup shows LM Studio at the owner's address as a choice", async () => {
    const world = worlds.setup!;
    const providers = [{ id: "lmstudio", local: true, address: "127.0.0.1:19992", credential: null }];
    await withLook(browser, async ({ page, console: at }) => {
      await page.goto(`${at}/a4?new=1&project=${world.id}&part=setup`);
      await press(page, "faster replies");
      await next(page);
      await press(page, /^It only answers/);
      await next(page);
      await page.getByRole("button", { name: /^LM Studio/ }).waitFor();
      expect(await page.locator(".m-part").innerText()).not.toMatch(/No AI is connected yet|Connect one/);
    }, {}, { me: world.me, instead: inWorld(world, path => path === "/api/v1/native-tasks/options" && ok({ providers })) });
  });

  test("an owner can invite the second person on the finished Setup page", async () => {
    const world = structuredClone(worlds.setup!), base = `/api/v1/a4/projects/${world.id}`;
    const project = world.replies[base]!.body.data!, ready = world.replies[base + "/readiness"]!.body.data!;
    Object.assign(project, { step: "built", worksHere: true });
    ready.nextGate = { gate: "completion", required: 2, eligible: 1 };
    ready.allowed = { ...ready.allowed as object, review: { allowed: true, reasonCodes: [] } };
    await withLook(browser, async ({ page, console: at }) => {
      await page.goto(`${at}/a4Project?project=${world.id}`);
      const box = page.locator(".m-q");
      await box.getByText("Invite someone", { exact: true }).click();
      await box.getByLabel("Their user name").waitFor();
      expect(await box.getByRole("link", { name: "Open People" }).getAttribute("href")).toBe("./users");
    }, {}, { me: world.me, instead: inWorld(world) });
  });

  for (const part of ["setup", "rules", "live"] as const) for (const theme of ["dark", "light"] as const) for (const width of [1440, 720]) {
    test(`${part} at ${width}, ${theme}, keyboard only`, () => open(part, async ({ page }) => {
      const world = worlds[part]!, base = "/api/v1/a4/projects/" + world.id;
      await page.getByRole("link", { name: "Answer them" }).press("Enter");
      await page.locator(".m-part").waitFor();
      await page.waitForTimeout(700); // the page turns
      await picture(page, `questions-${part}-${width}-${theme}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      await ({ setup, rules, live })[part](page);
      await page.getByText(part === "rules" ? "AMC can go on with this." : "That is all AMC needs.").waitFor();
      await page.waitForTimeout(700); // the last paper slides in
      await picture(page, `papers-${part}-${width}-${theme}`);
      const posted = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith(`${base}/stages/${stage[part]}/answers`));
      const written = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith(`${base}/stages/${stage[part]}/understand`));
      await press(page, "Write the plan");
      expect((await written).postDataJSON()).toEqual({ expectedHeadSeq: 100, clientRequestId: expect.any(String) });
      const body = (await posted).postDataJSON() as { answers: { questionId: string; value: unknown }[] };
      expect(body).toEqual({ expectedHeadSeq: world.replies[base]!.body.data!.headSeq, clientRequestId: expect.any(String), answers: expect.any(Array) });
      expect(Object.fromEntries(body.answers.map(a => [a.questionId, a.value]))).toEqual(expected[part]);
      await page.waitForURL(`**/a4Project?project=${world.id}&stage=${stage[part]}`);
    }, width, theme));
  }

  test("a refusal keeps the papers editable", () => open("setup", async ({ page }) => {
    await page.getByRole("link", { name: "Answer them" }).click();
    await setup(page);
    await press(page, "Write the plan");
    await page.getByText(/An answer looks like/).waitFor();
    await page.reload();
    await press(page, "Change an answer");
    await page.getByRole("button", { name: "Change: The work" }).press("Enter");
    expect(await page.getByRole("button", { name: "faster replies" }).getAttribute("aria-pressed")).toBe("true");
  }, 1440, "light", true));

  test("the missing facts link is narrow and the owner's reason uses the same request", () => open("unresolved", async ({ page }) => {
    const panel = page.locator(".m-q");
    const link = await panel.getByRole("link", { name: "Answer", exact: true }).getAttribute("href");
    expect(link).toMatch(/part=rules&ask=.*useCases/);
    await panel.getByText("Go on without the answer").press("Enter");
    await panel.getByLabel("Why is that all right here?").fill("The test has no users.");
    const posted = page.waitForRequest(r => r.url().endsWith("/acknowledge"));
    await press(page, "Go on without it");
    expect((await posted).postDataJSON()).toMatchObject({ itemId: "plan_unresolved", stage: "adapt", reason: "The test has no users." });
    await page.goto(new URL(link!, page.url()).href);
    await page.locator(".m-part").waitFor();
    expect(await page.locator(".m-file").innerText()).not.toContain("Languages");
  }));

  test("an auditor reads the saved papers", () => open("reader", async ({ page, console: at }) => {
    await page.goto(`${at}/a4?new=1&project=${worlds.reader!.id}&part=rules`);
    await page.getByText(/You can read them here/).waitFor();
    expect(await page.locator(".m-part button").count()).toBe(0);
    expect(await page.locator(".m-file").innerText()).toContain("support staff");
  }));
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("real Studio saves Setup and reopens the finished papers", async () => {
  try {
    const j = await Journey.start();
    await j.throughAspire();
    await j.p.ok(j.t.alice, "/stages/assemble/understand");
    await studioProject(j, null, async (page, check) => {
      await page.getByRole("link", { name: "Answer them" }).click();
      await setup(page);
      const saved = page.waitForResponse(r => r.url().endsWith("/stages/assemble/answers"));
      const written = page.waitForResponse(r => r.url().endsWith("/stages/assemble/understand"));
      await press(page, "Write the plan");
      expect((await saved).status()).toBe(201);
      expect((await written).ok()).toBe(true);
      await page.locator(".m-q").getByRole("button", { name: "Ask for approval" }).waitFor();
      await page.locator(".m-q").getByRole("link", { name: "Change my answers" }).click();
      await check(page.locator("h1")).toContainText("Do you want to change one?");
      await page.getByRole("link", { name: "More answers (optional)" }).click();
      await check(page.locator('details[data-a4-open="optional"]')).toHaveAttribute("open", "", { timeout: BUSY_MAC });
    });
  } finally { cleanupGovernanceFixtures(); }
}, 3 * BUSY_MAC);
