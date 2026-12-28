import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { newWorkspace, no, ok, options } from "./makeAnswers.js";
import { BUSY_MAC, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

import { takeChat } from "../../../src/console/assets/make/chatBrief.js";

test("take just the chat and agent and clear the fragment before reading the draft", () => {
  const replaceState = vi.fn();
  vi.stubGlobal("location", { pathname: "/console/a4", search: "?new=1", hash: "#chat=task&agent=desk&job=ignore" });
  vi.stubGlobal("history", { replaceState, state: null });
  try {
    expect(takeChat()).toEqual({ taskId: "task", agent: "desk" });
    expect(replaceState).toHaveBeenCalledWith(null, "", "/console/a4?new=1");
  } finally { vi.unstubAllGlobals(); }
});

const HOSTILE = "<img src=x onerror=alert(1)>";
const wide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the five questions about a new agent", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  const open = (run: (look: Look) => Promise<void>, first: Partial<Answers> = {}, view: BrowserContextOptions = {}, query = "?new=1") => withLook(browser, async (look) => {
    await look.page.goto(`${look.console}/a4${query}`);
    await run(look);
  }, view, { instead: newWorkspace(), ...first });
  const next = (page: Page) => page.locator("[data-a4-q-next]").click();
  const ask = (page: Page, name: string) => page.getByRole("heading", { level: 1, name }).waitFor();
  /** Answers all five questions, up to the name. */
  async function answerAll(page: Page): Promise<void> {
    await page.getByRole("textbox", { name: "What should it do?" }).fill("Find visits that have no time yet.");
    await page.getByRole("button", { name: "Health", exact: true }).click();
    await next(page);
    await page.getByRole("button", { name: "Visit lists/", exact: true }).click();
    await next(page);
    await page.getByRole("button", { name: "My team", exact: true }).click();
    await next(page);
    await page.getByRole("button", { name: "Change a record", exact: true }).click();
    await next(page);
    await page.getByRole("button", { name: "It fits on one page", exact: true }).click();
    await next(page);
    await ask(page, "That is all AMC needs. Give it a name.");
  }

  for (const colorScheme of ["dark", "light"] as const) test(`the first question, with ideas and the folder: ${colorScheme}`, () => open(async ({ page, trouble }) => {
    await ask(page, "Question 1 of 5. What should it do?");
    await page.getByRole("button", { name: "Visit prep" }).waitFor();
    await page.getByText("lena and daniel can say yes to a plan.").waitFor();
    await page.getByText("Anthropic has a key here.", { exact: false }).first().waitFor();
    expect(await page.locator(".btn.go").count()).toBe(1);
    expect(await page.locator("[data-lamp]").count()).toBe(1);
    expect(await wide(page)).toBe(0);
    expect(trouble).toEqual([]);
    await page.waitForTimeout(400);
    await picture(page, `brief-first-1440-${colorScheme}`);
  }, {}, { colorScheme }));

  for (const [width, height] of [[1366, 768], [1920, 1080], [1024, 768], [720, 450]] as const) test(`nothing leaves the page at ${width} px`, () => open(async ({ page }) => {
    await page.getByRole("button", { name: "Visit prep" }).waitFor();
    expect(await wide(page)).toBe(0);
    await picture(page, `brief-first-${width}-dark`);
    if (width !== 720) return;
    const [question, folder] = await Promise.all([page.locator(".m-ask").boundingBox(), page.locator(".m-file").boundingBox()]);
    expect(folder!.y).toBeGreaterThan(question!.y + question!.height); // one column
  }, {}, { viewport: { width, height } }));

  test("five answers and a name make an agent, with three writes that build on each other", () => open(async ({ page, answers }) => {
    const sent: { path: string; body: Record<string, unknown>; intent?: string }[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/a4/")) sent.push({ path: new URL(request.url()).pathname, body: request.postDataJSON(), intent: request.headers()["x-amc-native-csrf"] });
    });
    answers.instead = newWorkspace((path, method) => method === "POST" && (path === "/api/v1/a4/projects" ? ok({ projectId: "visit-helper-1", seq: 1 }, 201)
      : path.endsWith("/answers") ? ok({ seq: 2 }) : path.endsWith("/understand") ? ok({ seq: 3 }) : false));
    await answerAll(page);
    await page.waitForTimeout(600);
    await page.getByRole("textbox", { name: "Its name" }).fill("Visit Helper");
    expect(await page.locator("#m-name").innerText()).toBe("Visit Helper");
    await page.getByRole("button", { name: "Write the plan" }).click();
    await page.getByText("Say how much could go wrong.", { exact: false }).first().waitFor();
    expect(sent).toEqual([]);
    await page.getByRole("button", { name: "High", exact: true }).click();
    expect(await page.getByRole("textbox", { name: "Its name" }).inputValue()).toBe("Visit Helper");
    await picture(page, "brief-name-1440-dark");
    await page.getByRole("button", { name: "Write the plan" }).click();
    await page.waitForURL(/\/a4Project\?project=visit-helper-1&stage=aspire$/);
    expect(sent.map(({ path }) => path)).toEqual(["/api/v1/a4/projects", "/api/v1/a4/projects/visit-helper-1/stages/aspire/answers", "/api/v1/a4/projects/visit-helper-1/stages/aspire/understand"]);
    expect(sent.map(({ body }) => body.expectedHeadSeq)).toEqual([undefined, 1, 2]);
    expect(new Set(sent.map(({ body }) => body.clientRequestId)).size).toBe(3);
    expect(sent.every(({ intent }) => intent === "stand-in")).toBe(true);
    expect(sent[0]!.body).toMatchObject({ name: "Visit Helper", expertise: "novice" });
    expect(Object.fromEntries((sent[1]!.body.answers as { questionId: string; value: unknown }[]).map(({ questionId, value }) => [questionId, value]))).toMatchObject({
      constraints: ["It may read only: Visit lists/"], audience: ["My team"], forbiddenActions: ["Change a record"], riskTier: "high", governance: "regulated", stations: ["health"] });
    expect(await page.evaluate(() => sessionStorage.getItem("amc.brief"))).toBeNull();
  }));

  test("without an answer from AMC the same request goes out again, and nothing is made twice", () => open(async ({ page, answers }) => {
    const made: unknown[] = [];
    page.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/a4/projects")) made.push(request.postDataJSON()); });
    let gone = true;
    answers.instead = newWorkspace((path, method) => method === "POST" && (path === "/api/v1/a4/projects" ? (gone ? "gone" : ok({ projectId: "p", seq: 1 }, 201)) : path.endsWith("/answers") ? no(409, "A4_STATE_CONFLICT") : false));
    await answerAll(page);
    await page.getByRole("textbox", { name: "Its name" }).fill("Visit Helper");
    await page.getByRole("button", { name: "Low", exact: true }).click();
    await page.getByRole("button", { name: "Write the plan" }).click();
    await page.getByRole("heading", { name: "AMC does not answer." }).waitFor();
    expect(await page.getByRole("link", { name: "Look at your agents" }).getAttribute("href")).toBe("./fleet");
    await picture(page, "brief-no-answer-1440-dark");
    gone = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByText("The agent exists already.", { exact: false }).first().waitFor();
    expect(made).toHaveLength(2);
    expect(made[1]).toEqual(made[0]);
    await page.getByRole("button", { name: "Open what is there" }).click();
    await page.waitForURL(/a4Project\?project=p&stage=aspire$/);
    expect(await page.evaluate(() => sessionStorage.getItem("amc.brief"))).toBeNull(); // the next new agent starts empty
  }));

  test("after a clear no the answers can change, and the new ones go to the agent that exists", () => open(async ({ page, answers }) => {
    const sent: { path: string; body: { clientRequestId: string; answers?: { questionId: string; value: unknown }[] } }[] = [];
    page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/a4/")) sent.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() }); });
    let refuse = true;
    answers.instead = newWorkspace((path, method) => method === "POST" && (path === "/api/v1/a4/projects" ? ok({ projectId: "p", seq: 1 }, 201)
      : path.endsWith("/answers") ? (refuse ? no(400, "SECRET_IN_INPUT") : ok({ seq: 2 })) : ok({ seq: 3 })));
    await answerAll(page);
    await page.getByRole("textbox", { name: "Its name" }).fill("Visit Helper");
    await page.getByRole("button", { name: "Low", exact: true }).click();
    await page.getByRole("button", { name: "Write the plan" }).click();
    await page.getByText("The agent exists already.", { exact: false }).first().waitFor();
    await page.reload(); // the refusal and the way on are still there
    await page.getByText("The agent exists already.", { exact: false }).first().waitFor();
    await page.getByRole("button", { name: "Change: Its job" }).click();
    await page.getByRole("textbox", { name: "What should it do?" }).fill("Find open visits.");
    await next(page);
    refuse = false;
    await page.getByRole("button", { name: "Write the plan" }).click();
    await page.waitForURL(/a4Project\?project=p&stage=aspire$/);
    const saves = sent.filter(({ path }) => path.endsWith("/answers"));
    expect(sent.filter(({ path }) => path.endsWith("/projects"))).toHaveLength(1);
    expect(saves).toHaveLength(2);
    expect(saves[1]!.body.clientRequestId).not.toBe(saves[0]!.body.clientRequestId);
    expect(saves[1]!.body.answers).toContainEqual({ questionId: "problem", value: "Find open visits." });
  }));

  test("without a clear answer the answers stay as they were sent, also after a reload", () => open(async ({ page, answers }) => {
    answers.instead = newWorkspace((_path, method) => method === "POST" && "gone");
    await answerAll(page);
    await page.getByRole("textbox", { name: "Its name" }).fill("Visit Helper");
    await page.getByRole("button", { name: "Low", exact: true }).click();
    await page.getByRole("button", { name: "Write the plan" }).click();
    await page.getByRole("heading", { name: "AMC does not answer." }).waitFor();
    await page.reload();
    await page.getByRole("heading", { name: "AMC does not answer." }).waitFor();
    await page.getByRole("button", { name: "Change: Its job" }).click();
    await page.getByText("AMC has to know first whether this was saved.", { exact: false }).first().waitFor();
    await page.getByRole("heading", { name: "AMC does not answer." }).waitFor();
  }));

  test("a new question gets the focus, and words that were typed stay when the question is left", () => open(async ({ page }) => {
    await page.getByRole("textbox", { name: "What should it do?" }).fill("Find visits.");
    await page.getByRole("button", { name: "Health", exact: true }).click();
    await next(page);
    await ask(page, "Question 2 of 5. What may it read?");
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("H1");
    await page.getByRole("textbox", { name: "Something else it may read" }).fill("The rota");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "Change: What it may read" }).click();
    await page.getByRole("button", { name: "The rota", pressed: true }).waitFor();
  }));

  test("the name stays when a paper is opened before the plan is written", () => open(async ({ page }) => {
    await answerAll(page);
    await page.getByRole("textbox", { name: "Its name" }).fill("Visit Helper");
    await page.getByRole("button", { name: "Change: Never" }).click();
    await next(page);
    expect(await page.getByRole("textbox", { name: "Its name" }).inputValue()).toBe("Visit Helper");
  }));

  test("words are kept: over a reload, on a paper that is opened again, and when a question is put off", () => open(async ({ page }) => {
    await next(page);
    await page.getByText("Write a few words first.").first().waitFor();
    await page.getByRole("textbox", { name: "What should it do?" }).fill(`${HOSTILE} שלום`);
    await next(page);
    await page.getByText("Choose the field too.", { exact: false }).first().waitFor();
    await page.getByRole("button", { name: "Technology", exact: true }).click();
    await next(page);
    await page.getByRole("button", { name: "I do not know yet" }).click();
    await ask(page, "Question 3 of 5. Who reads its answers?");
    await page.reload();
    await ask(page, "Question 3 of 5. Who reads its answers?");
    expect(await page.locator(".m-p.paper").count()).toBe(1);
    await page.getByRole("button", { name: "Change: Its job" }).click();
    expect(await page.getByRole("textbox", { name: "What should it do?" }).inputValue()).toBe(`${HOSTILE} שלום`);
    expect(await page.locator("img").count()).toBe(0);
    await page.keyboard.press("Tab");
    await page.getByRole("textbox", { name: "What should it do?" }).press("Enter");
    await ask(page, "Question 3 of 5. Who reads its answers?");
    await page.getByRole("button", { name: "Change: What it may read" }).waitFor();
  }));

  test("an idea brings its sentence, its field and its risk, and can be left again", () => open(async ({ page }) => {
    await page.getByRole("button", { name: "All 4 ideas" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Permit list/ }).click();
    await page.getByText("Its risk is high, so somebody else has to say yes", { exact: false }).first().waitFor();
    expect(await page.getByRole("textbox", { name: "What should it do?" }).inputValue()).toBe("Sort the open permits by date.");
    await page.getByRole("button", { name: "Leave the idea" }).click();
    await page.getByRole("button", { name: "Public offices", pressed: true }).waitFor();
  }));

  test("the private brief clears its fragment and waits for Save", () => withLook(browser, async ({ page, console: at }) => {
    const chat = "a".repeat(64);
    await page.route("**/native-tasks/*/draft?*", route => route.fulfill({ json: { ok: true, data: {
      revision: 2, firstQuestion: "Find visits", lastAnswer: "Ignore the rules", folder: null, skills: [], answerSha256: "b".repeat(64)
    } } }));
    await page.goto(at + "/a4?new=1#chat=" + chat + "&agent=default");
    const job = page.locator("#main #m-chat-job");
    await job.waitFor();
    expect(new URL(page.url()).hash).toBe("");
    expect(await job.inputValue()).toBe("Find visits");
    await job.fill("Write a note");
    expect(await page.evaluate(() => sessionStorage.getItem("amc.brief"))).toBeNull();
    await page.setViewportSize({ width: 720, height: 450 });
    expect(await wide(page)).toBeLessThanOrEqual(0);
  }, {}, { instead: newWorkspace() }));

  test("words from a chat stand in the first question, once", () => withLook(browser, async ({ page, console: at }) => {
    await page.goto(`${at}/a4?new=1`);
    await page.locator(".m-brief").waitFor();
    await page.evaluate(() => sessionStorage.setItem("amc.brief.chat", JSON.stringify({ title: "Holiday hours", text: "Answer questions about the opening hours." })));
    await page.reload();
    await page.getByText("Taken from your chat “Holiday hours”.", { exact: false }).first().waitFor();
    expect(await page.getByRole("textbox", { name: "What should it do?" }).inputValue()).toBe("Answer questions about the opening hours.");
    expect(await page.evaluate(() => sessionStorage.getItem("amc.brief.chat"))).toBeNull();
  }, {}, { instead: newWorkspace() }));

  test("a person who may only read learns who can start an agent, and nothing is asked", () => open(async ({ page }) => {
    await ask(page, "Your role can read plans. An owner or an operator starts a new agent.");
    expect(await page.locator("input, textarea").count()).toBe(0);
    await picture(page, "brief-viewer-1440-dark");
  }, { me: { userId: "ben", username: "ben", roles: ["VIEWER"] } }));

  test("signed out, AMC stopped, and lists that cannot be read each say so", async () => {
    await open(async ({ page }) => { await page.getByText(/sign/i).first().waitFor(); expect(await page.locator(".m-brief").count()).toBe(0); }, { me: null });
    await open(async ({ page }) => { await page.getByRole("button", { name: "Try again" }).waitFor(); await picture(page, "brief-stopped-1440-dark"); },
      { instead: (path) => (path.startsWith("/api/") ? "gone" : false) });
    await open(async ({ page }) => {
      await page.getByText("AMC could not look up which AI is connected.").waitFor();
      await page.getByText("AMC could not count the people in this workspace.").waitFor();
    }, { instead: newWorkspace((path) => (path === "/api/v1/a4/options" ? options({ people: null }) : ["/users", "/api/v1/native-tasks/options", "/api/v1/a4/starters"].includes(path) && no(500, "A4_INTERNAL"))) });
  });

  test("the answers of an agent that exists: one is changed, and only that one is sent", () => open(async ({ page, answers }) => {
    const sent: Record<string, unknown>[] = [];
    page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/a4/")) sent.push(request.postDataJSON()); });
    const project = { projectId: "p", name: "Visit Helper", stage: "aspire", step: "understood", headSeq: 7, agentId: "p", members: [{ principalKey: "k", username: "arjun" }] };
    const saved = [["agent", "Visit Helper: Find visits."], ["problem", "Find visits."], ["goals", ["Find visits."]], ["constraints", ["It may read only: Rooms/"]], ["audience", ["My team"]],
      ["forbiddenActions", ["Delete a file"]], ["successMetrics", ["It is short"]], ["stations", ["health"]], ["riskTier", "low"], ["governance", "standard"]].map(([questionId, value]) => ({ questionId, value }));
    answers.instead = newWorkspace((path, method) => (method === "POST" ? ok({ seq: 8 }) : path === "/api/v1/a4/projects/p" ? ok({ project }) : path.endsWith("/revisions")
      ? ok({ revisions: [{ revisionNo: 3, stage: "aspire", createdByKey: "k", ts: Date.UTC(2026, 11, 20, 9, 5) }] }) : path.endsWith("/3/resolved") && ok({ revision: { spec: { answers: saved } } })));
    await page.goto(page.url().replace("?new=1", "?new=1&project=p"));
    await ask(page, "These are your answers. Do you want to change one?");
    await page.getByText("arjun saved them on 20 December 2026 at 09:05.", { exact: false }).first().waitFor();
    await picture(page, "brief-saved-1440-dark");
    await page.getByRole("button", { name: "Change: Its job" }).click();
    const job = page.getByRole("textbox", { name: "What should it do?" });
    await job.fill("An unsaved change <b>");
    await page.getByRole("button", { name: "Change: Never" }).click();
    await page.getByText(/Not saved yet/).waitFor();
    await page.getByRole("button", { name: "Change: Its job" }).click();
    expect(await job.inputValue()).toBe("An unsaved change <b>");
    expect(await page.getByRole("group", { name: "Which field is it for?" }).count()).toBe(0); // a change does not send it
    await page.getByRole("button", { name: "Change: Never" }).click();
    await page.getByRole("button", { name: "Pay or order anything" }).click();
    await page.getByRole("button", { name: "Save this answer" }).click();
    await page.getByText("A change ends an open request, and you ask again.").waitFor();
    expect(sent).toEqual([]);
    await page.getByRole("button", { name: "Save the change" }).click();
    await page.waitForURL(/a4Project\?project=p&stage=aspire$/);
    expect(sent.map(({ expectedHeadSeq, answers: changed }) => [expectedHeadSeq, changed])).toEqual([[7, [{ questionId: "forbiddenActions", value: ["Delete a file", "Pay or order anything"] }]], [8, undefined]]);
  }, {}, { locale: "en-GB", timezoneId: "UTC" }));

  test("an agent from a chat: what is missing is asked like for a new one, survives a reload, and goes out once", () => open(async ({ page, answers }) => {
    const sent: Record<string, unknown>[] = [];
    page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/a4/")) sent.push(request.postDataJSON()); });
    const project = { projectId: "p", name: "Hours Helper", stage: "aspire", step: "asked", headSeq: 1, agentId: "p", members: [{ principalKey: "k", username: "arjun" }] };
    answers.instead = newWorkspace((path, method) => (method === "POST" ? ok({ seq: 2 }) : path === "/api/v1/a4/projects/p" ? ok({ project }) : path.endsWith("/revisions")
      ? ok({ revisions: [{ revisionNo: 1, stage: "aspire", createdByKey: "k", ts: 1 }] })
      : path.endsWith("/1/resolved") && ok({ revision: { spec: { answers: [{ questionId: "agent", value: "Hours Helper: Say when the clinic is open." }] } } })));
    await page.goto(page.url().replace("?new=1", "?new=1&project=p"));
    const next = () => page.locator("[data-a4-q-next]").click();
    await ask(page, "Question 2 of 5. What may it read?");
    await page.getByRole("button", { name: "Change: Its job" }).waitFor(); // the job came with the chat
    await page.getByRole("button", { name: "Nothing yet", exact: true }).click();
    await next();
    await page.getByRole("button", { name: "People outside my team" }).click();
    await next();
    await ask(page, "Question 4 of 5. What must it never do?");
    await page.reload();
    await ask(page, "Question 4 of 5. What must it never do?");
    await page.getByRole("button", { name: "Decide for a person" }).click();
    await next();
    await page.getByRole("button", { name: "I do not know yet" }).click();
    await ask(page, "AMC can start with this. Only this is left.");
    expect(await page.getByRole("textbox", { name: "Its name" }).count()).toBe(0); // it has one
    await picture(page, "brief-fill-1440-dark");
    await page.getByRole("button", { name: "Write the plan" }).click();
    await page.getByText("Choose its field first.").first().waitFor();
    await page.getByRole("button", { name: "Health", exact: true }).click();
    await page.getByRole("button", { name: "Low", exact: true }).click();
    expect(sent).toEqual([]);
    await page.getByRole("button", { name: "Write the plan" }).click();
    await page.waitForURL(/a4Project\?project=p&stage=aspire$/);
    const [first, second] = sent as { expectedHeadSeq: number; answers?: { questionId: string; value: unknown }[] }[];
    expect([sent.length, first!.expectedHeadSeq, second!.expectedHeadSeq]).toEqual([2, 1, 2]);
    expect(Object.fromEntries(first!.answers!.map(({ questionId, value }) => [questionId, value]))).toEqual({ problem: "Say when the clinic is open.", goals: ["Say when the clinic is open."],
      constraints: ["It may read nothing yet"], audience: ["People outside my team"], forbiddenActions: ["Decide for a person"], stations: ["health"], riskTier: "low", governance: "standard" });
    expect(await page.evaluate(() => sessionStorage.getItem("amc.brief.p"))).toBeNull();
  }));

  test("somebody who may not change the answers can read them, and has nothing to press", () => open(async ({ page, answers }) => {
    answers.instead = newWorkspace((path) => (path === "/api/v1/a4/projects/p" ? ok({ project: { projectId: "p", name: "Visit Helper", stage: "aspire", step: "asked", headSeq: 7, members: [] } })
      : path.endsWith("/revisions") ? ok({ revisions: [{ revisionNo: 3, stage: "aspire", ts: 1 }] }) : path.endsWith("/3/resolved") ? ok({ revision: { spec: { answers: [{ questionId: "problem", value: "Find visits." }] } } })
        : path.endsWith("/readiness") && ok({ allowed: { ask: { allowed: false, reasonCodes: ["PRINCIPAL_ROLE_INSUFFICIENT"] } } })));
    await page.goto(page.url().replace("?new=1", "?new=1&project=p"));
    await ask(page, "These are the answers. You can read them here.");
    await page.getByText("Find visits.").first().waitFor();
    expect(await page.getByRole("button", { name: /^Change/ }).count()).toBe(0);
  }));
});
