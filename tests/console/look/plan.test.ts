import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { no } from "./makeAnswers.js";
import { inWorld, kept, planPost, planWorlds, type Worlds } from "./planWorld.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

const wide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

pageIsThere("a4Project", "make");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the plan of an agent", { timeout: BUSY_MAC }, () => {
  let browser: Browser, worlds: Worlds;
  beforeAll(async () => {
    worlds = await kept("plan", planWorlds);
    browser = await startBrowser();
  }, 5 * BUSY_MAC);
  afterAll(() => browser?.close());

  const open = (name: string, run: (look: Look) => Promise<void>, view: BrowserContextOptions = {}, more?: Answers["instead"]) => withLook(browser, async (look) => {
    await look.page.goto(`${look.console}/a4Project?project=${worlds[name]!.id}`);
    await look.page.locator("#a4StartTitle").waitFor();
    await run(look);
  }, view, { me: worlds[name]!.me, instead: inWorld(worlds[name]!, more) });

  /** What the page sends, and the answer it gets. Everything it sends is refused, so nothing moves on. */
  const refusing = (sent: { path: string; body: Record<string, unknown> }[], page: Page) => page.on("request", (request) => {
    if (planPost(new URL(request.url()).pathname, request.method())) sent.push({ path: new URL(request.url()).pathname.replace(/^.*\/projects\/[^/]+/, ""), body: request.postDataJSON() });
  });
  const refuse: NonNullable<Answers["instead"]> = (path, method) => planPost(path, method) && no(403, "PRINCIPAL_NOT_AUTHORIZED");
  const box = (page: Page) => page.locator(".m-q");
  const title = (page: Page, name: string) => box(page).getByRole("heading", { name }).waitFor();
  const press = (page: Page, name: string) => box(page).getByRole("button", { name, exact: true }).click();

  test("before a request the reader sees both people needed to approve", async () => {
    const world = structuredClone(worlds.written!);
    const ready = world.replies[`/api/v1/a4/projects/${world.id}/readiness`]!.body.data!;
    ready.nextGate = { gate: "direction", required: 2, eligible: 2 };
    ready.deciders = { gate: "direction", gateId: null, count: 2, people: ["a4-owner", "bob"] };
    await withLook(browser, async ({ page, console: at }) => {
      await page.goto(`${at}/a4Project?project=${world.id}`);
      await page.getByRole("heading", { level: 1, name: "The plan is ready. You and a4-owner have not been asked yet." }).waitFor();
      expect(await box(page).innerText()).toContain("2 different people must say yes. a4-owner and you can decide.");
    }, {}, { me: worlds.vote!.me, instead: inWorld(world) });
  });

  for (const colorScheme of ["dark", "light"] as const) test(`three checks beside the plan, in ${colorScheme}`, () => open("checks", async ({ page, trouble }) => {
    await page.getByRole("heading", { level: 1, name: "This is how AMC understood you. Is it right?" }).waitFor();
    expect(await page.locator(".m-sheet").innerText()).toContain("Saved by you, ");
    expect(await page.locator(".m-q .btn.go").count()).toBe(1);
    expect(await page.locator("[data-lamp]").count()).toBe(1);
    expect(await wide(page)).toBe(0);
    await page.waitForTimeout(700);
    await picture(page, `plan-checks-1440-${colorScheme}`);
    await title(page, "Is the risk high?");
    await press(page, "Yes, that is right");
    await title(page, "Must someone else approve?");
    await press(page, "Yes, that is right");
    await title(page, "Where does it work?");
    await press(page, "United States");
    await page.waitForTimeout(300);
    await picture(page, `plan-place-1440-${colorScheme}`);
    expect(trouble).toEqual([]);
  }, { colorScheme }));

  test("a place goes out with the answers that hang on it, and a refusal says so and keeps the page", () => open("checks", async ({ page }) => {
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    refusing(sent, page);
    await press(page, "Yes, that is right");
    await press(page, "Yes, that is right");
    await press(page, "Save the place");
    await page.locator(".m-hint").getByText("Choose a place first.").waitFor();
    expect(sent).toEqual([]);
    await press(page, "European Union");
    await press(page, "Save the place");
    await page.locator("#a4Notice:not(:empty)").waitFor();
    expect(sent.map(({ path }) => path)).toEqual(["/stages/aspire/answers"]);
    expect(sent[0]!.body).toMatchObject({ answers: [{ questionId: "markets", value: ["EU"] }, { questionId: "stations", value: ["health"] }, { questionId: "governance", value: "regulated" }] });
    expect(sent[0]!.body.expectedHeadSeq).toBeGreaterThan(0);
    await title(page, "Where does it work?"); // the place was not saved, so it is not checked
  }, {}, refuse));

  test("a risk that the server refused is not shown as checked", () => open("checks", async ({ page }) => {
    await press(page, "Change it");
    await press(page, "Low");
    await page.locator("#a4Notice:not(:empty)").waitFor();
    await title(page, "How much could go wrong?"); // the question stays open, with the risk that the plan holds
    expect(await box(page).getByRole("button", { name: "High", exact: true }).getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator(".m-hot.m-ok").count()).toBe(0);
  }, {}, refuse));

  test("a check can stay open, a risk can change, and one press starts to ask for approval", () => open("checks", async ({ page }) => {
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    refusing(sent, page);
    await press(page, "Change it");
    await title(page, "How much could go wrong?");
    await press(page, "Go back");
    await press(page, "Yes, that is right");
    await press(page, "Yes, that is right");
    await press(page, "I do not know yet");
    await title(page, "You checked two of three");
    await box(page).getByText("The place is still open.", { exact: false }).waitFor();
    await box(page).getByText("Somebody else must read it.", { exact: false }).waitFor(); // the server does not say yet who can
    await page.getByRole("button", { name: "a country you have not named" }).click();
    await title(page, "Where does it work?");
    await press(page, "I do not know yet");
    await press(page, "Ask for approval");
    await page.locator("#a4Notice:not(:empty)").waitFor();
    expect(sent.map(({ path }) => path)).toEqual(["/stages/aspire/confirm-understanding"]);
    expect(sent[0]!.body.checked).toEqual(["riskTier", "governance"]);
  }, {}, refuse));

  test("an approval refusal lists every missing requirement and repair", () => open("written", async ({ page }) => {
    const rules = box(page).locator('[data-a4-open="approval-rules"]');
    await rules.locator("summary").click();
    expect(await rules.locator("li").count()).toBe(8);
    await press(page, "Ask for approval");
    const notice = page.locator("#a4Notice");
    await expect.poll(() => notice.innerText()).toContain("Review the tools.");
    expect(await notice.innerText()).toContain("Record the test start.");
    expect(await notice.locator("br").count()).toBe(2);
  }, {}, (path, method) => method === "POST" && path.endsWith("/request") && {
    status: 409, body: { ok: false, code: "A4_NOT_READY", error: "Not ready yet.", detail: {
      reasonCodes: ["toolset_ready", "deployment.receipt"], items: [
        { id: "toolset_ready", nextAction: { label: "Review the tools." } }, { id: "deployment.receipt", nextAction: { label: "Record the test start." } }
      ]
    } }
  }));

  test("an owner stands for what AMC cannot see, with a reason", () => open("acknowledge", async ({ page }) => {
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    refusing(sent, page);
    await title(page, "Do you know these people?");
    await press(page, "Yes, I know them");
    await page.getByText("Write a short reason first.", { exact: false }).first().waitFor();
    expect(sent).toEqual([]);
    await box(page).getByRole("textbox", { name: "How do you know that?" }).fill("I work with both of them.");
    await page.waitForTimeout(300);
    await picture(page, "plan-know-1440-dark");
    await press(page, "Yes, I know them");
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ path: "/acknowledge", body: { itemId: "sod.self_provisioned", stage: "aspire", reason: "I work with both of them." } });
  }, {}, refuse));

  test("a new person gets a first password on its own paper, once, with the link of this plan", () => open("nobody", async ({ page, trouble }) => {
    const form = box(page).locator(".a4-invite");
    await form.getByText("Somebody without an account here").click();
    await form.getByLabel("Their user name").fill("lena");
    await form.getByRole("button", { name: "Add this person" }).click();
    const slip = page.locator("#pop[open]");
    await slip.getByRole("heading", { name: "lena can say yes now" }).waitFor();
    expect(await slip.locator(".y-ticket .mono").innerText()).toBe("abcd-efgh");
    expect(await slip.getByRole("button", { name: "Copy the link of this plan" }).getAttribute("data-val")).toMatch(/a4Project\?project=a4p_[0-9a-f]{32}&stage=aspire$/);
    await picture(page, "plan-first-password-1440-dark");
    await slip.getByRole("button", { name: "I wrote it down" }).click();
    await page.locator("#pop[open]").waitFor({ state: "detached" });
    expect(await page.locator("#a4Notice").innerText()).toBe("lena is added and can decide on this plan.");
    await expect.poll(() => page.content()).not.toContain("abcd-efgh"); // the box empties itself right after it closed
    expect(trouble).toEqual([]);
  }, {}, (path, method) => method === "POST" && path.endsWith("/members/invite") && {
    status: 201, body: { ok: true, data: { memberAdded: true, firstPassword: "abcd-efgh", notes: [], user: { userId: "u9", username: "lena", created: true, workspaceRoles: ["APPROVER"] } } }
  }));

  test("people of this workspace who may decide are offered by name", () => open("nobody", async ({ page }) => {
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    refusing(sent, page);
    await title(page, "Who says yes?");
    const people = box(page).locator(".a4-people li");
    await expect.poll(() => people.count()).toBe(2);
    expect(await box(page).innerText()).toContain("Add who may decide on this plan.");
    expect(await box(page).getByLabel("Their user name").isVisible()).toBe(false);
    await picture(page, "plan-people-1440-dark");
    await box(page).getByRole("button", { name: "Add bob to the project" }).click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ path: "/members", body: { principalKey: expect.stringMatching(/^LOCAL_USER:/), projectRoles: ["approver"] } });
  }, {}, refuse));

  test("the voter sees only eligible names and earlier examples stay out of the current count", () => {
    const world = structuredClone(worlds.vote!), base = `/api/v1/a4/projects/${world.id}`;
    const data = world.replies[base]!.body.data as { revisionNo: number; headSeq: number };
    const row = { revisionNo: data.revisionNo, headSeq: data.headSeq, createdTs: Date.now(), caseId: "a".repeat(64), provider: "stub", model: "sample", sample: true, status: "unchecked" };
    return withLook(browser, async ({ page, console: at }) => {
      await page.goto(`${at}/a4Project?project=${world.id}`);
      await box(page).getByText(/still (?:has|have) to say yes: .*you/).waitFor();
      await page.locator('[data-a4-open="plan-history"] summary').press("Enter");
      await page.getByText("Made with an earlier version of this pack").waitFor();
      await page.getByText(/1 run for this step/).waitFor();
      expect(await wide(page)).toBe(0);
    }, { viewport: { width: 720, height: 450 } }, { me: world.me, instead: inWorld(world, path => path.endsWith("/trial/results") && {
      status: 200, body: { ok: true, data: { projectId: world.id, items: [row, { ...row, earlierPack: true }] } }
    }) });
  });

  test("a person who asked waits, and gets a message to send", () => open("asked", async ({ page }) => {
    await page.getByRole("heading", { level: 1, name: "You asked for approval. Someone else decides next." }).waitFor();
    await title(page, "Other people decide");
    await box(page).getByText(/a4Project\?project=.*&stage=aspire/).waitFor();
    expect(await box(page).getByRole("button", { name: "Yes, it is right" }).count()).toBe(0);
    await page.waitForTimeout(500);
    await picture(page, "plan-asked-1440-dark");
  }));

  test("a person who decides has the reason, yes and no beside the plan", () => open("vote", async ({ page }) => {
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    refusing(sent, page);
    await page.getByRole("heading", { level: 1, name: "It is your turn. Is this plan right?" }).waitFor();
    expect(await box(page).locator(".m-votes button").allInnerTexts()).toEqual(["Yes, it is right", "No", "Ask for a change"]);
    expect(await page.locator('[data-card="specification"]').isVisible()).toBe(true); // what AMC wrote, before a yes
    expect((await new AxeBuilder({ page }).analyze()).violations.map(({ id }) => id)).toEqual([]);
    await page.waitForTimeout(500);
    await picture(page, "plan-vote-1440-dark");
    await press(page, "No");
    await page.getByText("Write a short reason first.", { exact: false }).first().waitFor();
    expect(sent).toEqual([]);
    await box(page).getByRole("textbox", { name: "Why? One sentence is enough." }).fill("Leave out the other houses.");
    await press(page, "No");
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]!.path).toMatch(/^\/gates\/a4gate_[a-f0-9]+\/deny$/);
    expect(sent[0]!.body).toMatchObject({ reason: "Leave out the other houses.", expectedRequestDigestSha256: expect.stringMatching(/^[a-f0-9]{64}$/), expectedReadinessBindingDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    // The words stay in the field after a refusal.
    expect(await box(page).getByRole("textbox", { name: "Why? One sentence is enough." }).inputValue()).toBe("Leave out the other houses.");
  }, {}, refuse));

  test("somebody who may not decide has nothing to press", () => open("mayNot", async ({ page }) => {
    await page.getByRole("heading", { level: 1, name: "This plan waits for an answer. You do not have to do anything." }).waitFor();
    expect(await box(page).getByRole("button", { name: /Yes|No$|change|message/ }).count()).toBe(0);
    await picture(page, "plan-maynot-1440-dark");
  }));

  test("a no shows its reason as words, never as a page, and leads back to the answers", () => open("denied", async ({ page }) => {
    await page.getByRole("heading", { level: 1, name: "The answer was no. Change an answer to make a new plan." }).waitFor();
    expect(await box(page).locator("blockquote p").innerText()).toBe("It must not read the lists of other houses. <img src=x onerror=alert(1)>");
    expect(await page.locator("img[src=x]").count()).toBe(0);
    expect(await box(page).getByRole("link", { name: "Change my answers" }).getAttribute("href")).toBe(`./a4?new=1&project=${worlds.denied!.id}`);
    await page.waitForTimeout(500);
    await picture(page, "plan-denied-1440-dark");
  }));

  test("open answers are named, and the press leads to them", () => open("missing", async ({ page }) => {
    await title(page, "These answers are still missing");
    expect(await box(page).getByRole("link", { name: "Answer them" }).getAttribute("href")).toContain("./a4?new=1&project=");
  }));

  for (const [width, height] of [[1366, 768], [1920, 1080], [1024, 768], [720, 450]] as const) test(`nothing leaves the page at ${width} px`, () => open("vote", async ({ page }) => {
    expect(await wide(page)).toBe(0);
    await page.waitForTimeout(500);
    await picture(page, `plan-vote-${width}-dark`);
    if (width !== 720) return;
    const [paper, ask] = await Promise.all([page.locator(".m-sheet").boundingBox(), box(page).boundingBox()]);
    expect(ask!.y).toBeGreaterThan(paper!.y + paper!.height - 40); // one column
  }, { viewport: { width, height } }));

  test("a very long name wraps, in every direction of writing", () => {
    const world = structuredClone(worlds.checks!), base = `/api/v1/a4/projects/${world.id}`, data = world.replies[base]!.body.data as { project?: { name: string }; name: string };
    (data.project ?? data).name = `${"Terminhelferin".repeat(9)} שלום <img src=x onerror=alert(1)>`;
    return withLook(browser, async (look) => {
      await look.page.goto(`${look.console}/a4Project?project=${world.id}`);
      await look.page.locator("#a4StartTitle").waitFor();
      expect(await wide(look.page)).toBe(0);
      expect(await look.page.locator("img[src=x]").count()).toBe(0);
      await picture(look.page, "plan-long-1440-dark");
    }, {}, { me: world.me, instead: inWorld(world) });
  });

  /** The same plan with another fact about the agent itself, as the server would send it. */
  const changed = (name: string, facts: Record<string, unknown>) => {
    const world = structuredClone(worlds[name]!), data = world.replies[`/api/v1/a4/projects/${world.id}`]!.body.data as { project?: object };
    Object.assign(data.project ?? data, facts);
    return world;
  };
  test("a paused agent says why, and nobody can press on", () => {
    const world = changed("checks", { hold: true, holdReason: "The office moves." });
    return withLook(browser, async (look) => {
      await look.page.goto(`${look.console}/a4Project?project=${world.id}`);
      await look.page.getByRole("heading", { level: 1, name: "This agent is paused. The office moves." }).waitFor();
      await look.page.getByRole("heading", { name: "Paused", exact: true }).waitFor();
      expect(await look.page.locator(".m-q [data-a4-chain], .m-q [data-act]").count()).toBe(0);
      await look.page.waitForTimeout(500);
      await picture(look.page, "plan-paused-1440-dark");
    }, {}, { me: world.me, instead: inWorld(world) });
  });

  test("Pro names every answer as the file does, Simple does not show that", () => open("checks", async ({ page }) => {
    const all = page.getByRole("heading", { name: "All answers of this part" });
    expect(await all.count()).toBe(0);
    await page.evaluate(() => { document.documentElement.dataset.depth = "pro"; });
    await all.waitFor();
    expect(await page.locator(".m-pro").innerText()).toContain("riskTier");
    expect(await wide(page)).toBe(0);
    await all.scrollIntoViewIfNeeded();
    await picture(page, "plan-pro-1440-dark");
  }));

  test("a plan of somebody else says so once, and leads to the agents", () => withLook(browser, async ({ page, console: at }) => {
    const id = worlds.checks!.id;
    await page.goto(`${at}/a4Project?project=${id}`);
    await page.getByRole("heading", { level: 1, name: "This plan is not shared with you." }).waitFor();
    expect(await page.locator("#main").innerText()).not.toMatch(/A4_|Retry|Members card/);
    expect(await page.getByRole("link", { name: "See the agents" }).getAttribute("href")).toBe("./fleet");
  }, {}, { me: worlds.checks!.me, instead: inWorld(worlds.checks!, (path) => path.includes(`/projects/${worlds.checks!.id}`) && no(403, "A4_NOT_A_MEMBER")) }));

  test("without an answer the page says what to do", () => withLook(browser, async (look) => {
    await look.page.goto(`${look.console}/a4Project?project=${worlds.checks!.id}`);
    await look.page.locator("main").getByText("AMC did not answer. Check that it is running", { exact: false }).waitFor();
    expect(await look.page.locator("main").innerText()).not.toContain("Failed to fetch");
    await picture(look.page, "plan-stopped-1440-dark");
  }, {}, { me: worlds.checks!.me, instead: (path) => path.startsWith("/api/v1/a4/") ? "gone" : false }));
});
