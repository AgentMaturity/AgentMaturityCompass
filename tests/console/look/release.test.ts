import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { inWorld, kept, planPost, releaseWorlds, type Worlds } from "./planWorld.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

const wide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

pageIsThere("a4Project", "make");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the way of an agent to live work", { timeout: BUSY_MAC }, () => {
  let browser: Browser, worlds: Worlds;
  beforeAll(async () => {
    worlds = await kept("release", releaseWorlds);
    browser = await startBrowser();
  }, 8 * BUSY_MAC);
  afterAll(() => browser?.close());

  const open = (name: string, run: (look: Look) => Promise<void>, view: BrowserContextOptions = {}, more?: Answers["instead"]) => withLook(browser, async (look) => {
    await look.page.goto(`${look.console}/a4Project?project=${worlds[name]!.id}`);
    await look.page.locator("#a4StartTitle").waitFor();
    await run(look);
  }, view, { me: worlds[name]!.me, instead: inWorld(worlds[name]!, more) });

  const box = (page: Page) => page.locator(".m-q");
  const says = (page: Page, name: string) => page.getByRole("heading", { level: 1, name }).waitFor();
  /** What a press sends, without the page's own sign of life. */
  const posts = (page: Page): string[] => {
    const sent: string[] = [];
    page.on("request", (request) => { if (planPost(new URL(request.url()).pathname, request.method())) sent.push(new URL(request.url()).pathname); });
    return sent;
  };
  const reached = (page: Page) => page.locator(".m-place.on h2").allInnerTexts().then((names) => names.map((name) => name.split("\n")[0]!.replace(/, reached$/, "")));

  // What the page says at every point of the way, and which places count as reached.
  test.each([["ready", "Go live starts with questions. Some answers are still missing.", ["Ready"]],
    ["yesOnce", "They said yes to the plan. Now it needs their yes again.", ["Ready"]],
    ["askedTwice", "The second question is open. They must say yes again.", ["Ready"]],
    ["yesTwice", "They said yes again. AMC can pack it.", ["Ready"]],
    ["packed", "The pack is ready. Someone starts it on your server.", ["Ready"]],
    ["testPlace", "It runs in the test place. Look at it yourself, then ask.", ["Ready", "Test place"]],
    ["signedOff", "Everybody signed off. Now make it live.", ["Ready", "Test place"]],
    ["liveKey", "The live key is made. Write down when it runs for real.", ["Ready", "Test place"]],
    ["live", "Visit Helper is live. Its records go on here.", ["Ready", "Test place", "Live"]]] as const)("at %s", (name, words, places) => open(name, async ({ page, trouble }) => {
    await says(page, words);
    expect(await reached(page)).toEqual(places);
    if (name === "live") {
      expect(await box(page).locator(":is(.btn.go, .a4-primary)").allInnerTexts()).toEqual(["Talk to it", "See its records"]);
      expect(await box(page).locator(".btn.go").allInnerTexts()).toEqual(["Talk to it"]);
      expect(await box(page).getByRole("link", { name: "Talk to it" }).getAttribute("href")).toMatch(/^\.\/chat\?agent=.+&chat=new$/);
      expect(await box(page).getByRole("button", { name: "See its records" }).getAttribute("data-a4-go")).toBe("[data-card=release] [data-a4-action=load-views]");
    } else {
      expect(await page.locator(".m-q :is(.btn.go, .a4-primary)").count()).toBeLessThanOrEqual(1);
    }
    expect(await wide(page)).toBe(0);
    await page.waitForTimeout(700);
    await picture(page, `release-${name}-1440-dark`);
    expect(trouble).toEqual([]);
  }));

  test("the agent test and the release records explain what was tested", () => open("packed", async ({ page }) => {
    await page.locator(".m-top").getByText(/Unsafe tools test: .*Passed/).waitFor();
    await box(page).getByRole("button", { name: "Write down that it started" }).click();
    const card = page.locator('[data-card="release"]');
    await card.locator('[data-a4-open="release-tests"] > summary').click();
    expect(await card.locator('[data-a4-open="release-tests"] li').first().innerText()).toContain("Unsafe tools test:");
    expect(await card.innerText()).toContain("This tests the agent. It does not test this package.");
  }));

  // The one press of each step works its own control of the Release card, and sends what that control sends.
  test.each([["yesOnce", "Ask them again", /\/stages\/activate\/effects\/[^/]+\/open$/], ["yesTwice", "Pack it", /\/releases$/], ["signedOff", "Make it live", /\/stages\/activate\/complete$/]] as const)("the press at %s", (name, label, path) => open(name, async ({ page }) => {
    const sent = posts(page);
    await box(page).getByRole("button", { name: label, exact: true }).click();
    await expect.poll(() => sent).toEqual([expect.stringMatching(path)]);
  }));

  test("the button for the next step is the green one", () => open("ready", async ({ page }) => {
    const press = box(page).getByRole("link", { name: "Answer them" });
    const green = await page.evaluate(() => {
      const probe = Object.assign(document.createElement("i"), { style: "background:var(--lume)" });
      document.body.append(probe);
      return getComputedStyle(probe).backgroundColor;
    });
    await expect.poll(() => press.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe(green);
  }));

  test("a person who said yes to the plan is asked once more, for the pack", () => open("voteTwice", async ({ page }) => {
    await box(page).getByRole("heading", { name: "Say yes a second time" }).waitFor();
    expect(await box(page).locator(".m-votes button").allInnerTexts()).toEqual(["Yes, pack it", "No"]);
    await box(page).getByRole("textbox", { name: "Why? One sentence is enough." }).fill("The pack holds what the plan says.");
    await picture(page, "release-voteTwice-1440-dark");
  }));

  test.each([["packed", "staging"], ["liveKey", "production"]] as const)("the start at %s is written down in the form for it, which opens under the way", (name, environment) => open(name, async ({ page }) => {
    await box(page).getByRole("button", { name: "Write down that it started" }).click();
    const form = page.locator('[data-card="deploy"]');
    await form.locator('[name="receipt-restarted"]').waitFor();
    expect(await form.locator('[name="receipt-environment"]').inputValue()).toBe(environment);
    expect(await form.locator('[name="receipt-package"]').inputValue()).toMatch(/^[a-f0-9]{64}$/);
    expect(await form.locator('[name="receipt-leases"]').inputValue()).not.toBe("");
    await expect.poll(() => form.locator('[name="receipt-overlay"]').evaluate((field) => field === document.activeElement)).toBe(true);
    await page.waitForTimeout(500);
    await picture(page, `release-receipt-${name}-1440-dark`);
  }));

  test("finishing Setup opens the next part automatically", async () => {
    let completed = false;
    const next = inWorld(worlds.rules!);
    await open("finishSetup", async ({ page }) => {
      const navigation = page.waitForEvent("framenavigated", frame => completed && frame === page.mainFrame());
      await box(page).getByRole("button", { name: /^Finish / }).click();
      await navigation;
      expect(new URL(page.url()).searchParams.get("project")).toBe(worlds.rules!.id);
      expect(new URL(page.url()).searchParams.has("stage")).toBe(false);
    }, {}, (path, method) => {
      if (method === "POST" && path.endsWith("/stages/assemble/complete")) {
        completed = true;
        return { status: 200, body: { ok: true, data: {} } };
      }
      return completed && next(path, method);
    });
  });

  test("after the sign-off of Setup, the owner asks the same people once more", () => open("setupAsk", async ({ page }) => {
    const sent = posts(page);
    await says(page, "The work is signed off. It needs one more yes.");
    await box(page).getByRole("heading", { name: "Ask them once more" }).waitFor();
    expect(await box(page).innerText()).toContain("That yes puts the setup in place.");
    const paper = await page.locator(".m-rows").innerText();
    expect(paper).toContain("Give advice only");
    expect(paper).toContain("Made-up answers. No AI runs.");
    await picture(page, "plan-setupAsk-1440-dark");
    await box(page).getByRole("button", { name: "Ask them once more", exact: true }).click();
    await expect.poll(() => sent).toEqual([expect.stringMatching(/\/stages\/assemble\/effects\/a4\.assemble\.apply\/open$/)]);
  }));

  test("the owner who asked twice waits, and gets the message to send", () => open("setupWait", async ({ page }) => {
    await box(page).getByRole("heading", { name: "They decide once more" }).waitFor();
    await box(page).getByRole("button", { name: "Copy the message" }).waitFor();
    expect(await box(page).innerText()).not.toMatch(/card|PENDING|effect/);
    await picture(page, "plan-setupWait-1440-dark");
  }));

  /** One world, with an engine request that changes while the page stands open. */
  const asked = (name: string, detail: () => unknown, run: (look: Look) => Promise<void>) => open(name, run, {},
    (path) => /^\/approvals\/requests\/[^/]+\/view$/.test(path) && { status: 200, body: detail() });
  const second = (status: string, names: string[]) => ({ status, quorum: { required: 2, received: names.length }, request: { rolesAllowed: ["APPROVER", "OWNER"] },
    decisions: names.map((username) => ({ username, decision: "APPROVE_EXECUTE", authentication: "authenticated" })) });

  test("the page of the owner turns by itself when the others have answered", () => {
    let names: string[] = [];
    return asked("setupWait", () => second(names.length === 2 ? "QUORUM_MET" : "PENDING", names), async ({ page }) => {
      const reads: string[] = [];
      await box(page).getByRole("heading", { name: "They decide once more" }).waitFor();
      page.on("request", (request) => { if (request.url().includes("/readiness")) reads.push(request.url()); });
      names = ["bob"];
      await box(page).locator(".a4-people-row, .a4-second-people").getByText("bob").first().waitFor();
      expect(reads).toEqual([]); // one answer changes the names, and the page stays as it is
      names = ["bob", "a4-owner"];
      await expect.poll(() => reads.length, { timeout: 15_000 }).toBeGreaterThan(0);
    });
  });

  test("an answer given in another browser is known here", () => asked("setupVote", () => second("PENDING", ["bob"]), async ({ page }) => {
    await box(page).getByRole("heading", { name: "You have answered" }).waitFor();
    expect(await box(page).locator(".m-votes button").count()).toBe(0);
  }));

  test("a person answers the second question beside the plan, with a reason", () => open("setupVote", async ({ page }) => {
    const sent = posts(page);
    await box(page).getByRole("heading", { name: "Say yes once more" }).waitFor();
    expect(await box(page).locator(".m-votes button").allInnerTexts()).toEqual(["Yes, put it in place", "No"]);
    await box(page).getByRole("button", { name: "No", exact: true }).click();
    await page.getByText("Write a decision reason first.", { exact: false }).first().waitFor();
    expect(sent).toEqual([]);
    await box(page).getByRole("textbox", { name: "Why? One sentence is enough." }).fill("It is what the plan said.");
    await picture(page, "plan-setupVote-1440-dark");
    await box(page).getByRole("button", { name: "Yes, put it in place" }).click();
    await expect.poll(() => sent).toEqual([expect.stringMatching(/\/approvals\/apprreq_[a-f0-9]+\/approve$/)]);
  }));

  /** Setup while the AI run of its build stands open. */
  const running = () => {
    const world = structuredClone(worlds.setupAsk!), base = `/api/v1/a4/projects/${world.id}`, run = "f".repeat(64);
    const data = (path: string) => world.replies[path]!.body.data as Record<string, any>;
    const project = data(base).project ?? data(base), revision = data(`${base}/revisions/${project.revisionNo}/resolved`);
    project.step = "built";
    (revision.revision ?? revision).spec.build = { sessions: [{ taskId: run, ownerUsername: "alice", start: { agentId: "visit-helper" } }] };
    const ready = data(`${base}/readiness`).readiness ?? data(`${base}/readiness`);
    ready.allowed.review = { allowed: false, reasonCodes: ["BUILD_SESSION_OPEN"] };
    return { world, run };
  };
  test("the AI run of Setup is read in Chat and closed here with one press", () => {
    const { world, run } = running(), closed: string[] = [];
    return withLook(browser, async ({ page, console: at }) => {
      await page.goto(`${at}/a4Project?project=${world.id}`);
      await says(page, "The AI has finished. Read it, then close it.");
      expect(await box(page).getByRole("link", { name: "Read what it wrote" }).getAttribute("href")).toContain(`task=${run}`);
      await picture(page, "plan-setupRun-1440-dark");
      await box(page).getByRole("button", { name: "Close the run" }).click();
      await expect.poll(() => closed).toEqual(["GET", "POST verify", "GET", "GET"]);
      expect(await page.getByText("could not close").count()).toBe(0);
    }, {}, { me: world.me, instead: inWorld(world, (path, method) => {
      if (!path.startsWith(`/api/v1/native-tasks/${run}`)) return false;
      closed.push(method === "GET" ? "GET" : `POST ${path.split("/").at(-1)}`);
      return { status: 200, body: { ok: true, data: { task: { taskId: run, revision: 7, canResume: false, state: closed.length < 2 ? "idle" : closed.length < 4 ? "verifying" : "closed" } } } };
    }) });
  });

  test("a run that does not close says so, and the way to read it stays", () => {
    const { world, run } = running();
    return withLook(browser, async ({ page, console: at }) => {
      await page.goto(`${at}/a4Project?project=${world.id}`);
      await box(page).getByRole("button", { name: "Close the run" }).click();
      await page.getByText("AMC could not close this run. Read what it wrote, and close it there.").first().waitFor();
      expect(await box(page).getByRole("link", { name: "Read what it wrote" }).isVisible()).toBe(true);
    }, {}, { me: world.me, instead: inWorld(world, (path) => path.startsWith(`/api/v1/native-tasks/${run}`) && {
      status: 200, body: { ok: true, data: { task: { taskId: run, revision: 7, canResume: false, state: "idle" } } } }) });
  });

  for (const name of ["setup", "rules"]) test(`${name} is a paper too`, () => open(name, async ({ page }) => {
    await says(page, `${name === "setup" ? "Setup" : "Rules"} comes next. Start with what AMC knows.`);
    expect(await box(page).getByRole("button", { name: "Take over what AMC knows" }).count()).toBe(1);
    await page.waitForTimeout(500);
    await picture(page, `plan-${name}-1440-dark`);
  }));

  test("on a computer that is no server the page says so, and nothing can be sent", () => {
    const world = structuredClone(worlds.ready!), given = world.replies["/api/v1/a4/options"]!.body.data as { workspace: { start: { deployFromHere: boolean; deployNote: string } } };
    Object.assign(given.workspace.start, { deployFromHere: false, deployNote: "Set up AMC on a server that you reach." });
    return withLook(browser, async ({ page, console: at }) => {
      await page.goto(`${at}/a4Project?project=${world.id}`);
      await says(page, "Job, Setup and Rules work here. Live work needs a server.");
      expect(await reached(page)).toEqual(["Ready"]);
      await page.waitForTimeout(700);
      await picture(page, "release-no-server-1440-dark");
      await box(page).getByRole("button", { name: "Read the steps" }).click();
      await page.getByRole("dialog", { name: "What a server needs" }).waitFor();
      await picture(page, "release-server-steps-1440-dark");
    }, {}, { me: world.me, instead: inWorld(world) });
  });

  test("an agent of AMC itself works on such a computer: the first press opens a chat with it", () => {
    const world = structuredClone(worlds.ready!), at = (path: string) => world.replies[path]!.body.data as Record<string, any>;
    at("/api/v1/a4/options").workspace.start.deployFromHere = false;
    const project = at(`/api/v1/a4/projects/${world.id}`);
    project.worksHere = true;
    return withLook(browser, async ({ page, console: where }) => {
      await page.goto(`${where}/a4Project?project=${world.id}`);
      await says(page, `${project.name} works here. Live work needs a server.`);
      const press = box(page).getByRole("link", { name: "Open a chat with it" });
      expect(await press.getAttribute("href")).toBe(`./chat?agent=${project.agentId}&chat=new`);
      await page.waitForTimeout(700);
      await picture(page, "release-works-here-1440-dark");
      await box(page).getByRole("button", { name: "Read the steps" }).click();
      await page.getByRole("dialog", { name: "What a server needs" }).waitFor();
    }, {}, { me: world.me, instead: inWorld(world) });
  });

  for (const [width, height, colorScheme] of [[1440, 900, "light"], [1366, 768, "dark"], [1920, 1080, "dark"], [1024, 768, "dark"], [720, 450, "dark"]] as const) test(`nothing leaves the page at ${width} px in ${colorScheme}`, () => open("testPlace", async ({ page }) => {
    expect(await wide(page)).toBe(0);
    await page.waitForTimeout(700);
    await picture(page, `release-testPlace-${width}-${colorScheme}`);
    if (width !== 720) return;
    const [live, ready] = await Promise.all([page.locator(".m-place").last().boundingBox(), page.locator(".m-place").first().boundingBox()]);
    expect(live!.y).toBeLessThan(ready!.y); // Live is on top
  }, { viewport: { width, height }, colorScheme }));
});
