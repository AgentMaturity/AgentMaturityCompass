import type { Browser, Page, Route } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { draftPlan, planBody, type PlanCard, type PlanInput } from "../../../src/studio/scheduleDesk.js";
import { StepRefusal } from "../../../src/studio/localOwner.js";
import { bodyOf, choices, fieldsOf, promise, whenWords } from "../../../src/console/assets/schedules/facts.js";
import { cutOff, faint, outOfReach, tooSmall } from "./measure.js";
import { BUSY_MAC, OWNER, picture, pageIsThere, startBrowser, withLook, type Look } from "./standIn.js";

const HOUR = 3_600_000, DAY = 24 * HOUR, DIGEST = "d".repeat(64);
const plan = (more: Partial<PlanCard> = {}): PlanCard => ({
  id: "plan-aaaaaaaaaaaa", question: "Give me three ideas for lunch.", agentId: "default", ownerUserId: OWNER.userId, provider: "openai", model: "gpt-made-up", when: { kind: "days", days: [1, 2, 3, 4, 5], hour: 8, minute: 5 },
  timeZone: "Europe/Berlin", until: Date.now() + 20 * DAY, times: 20, maxTokens: 4096, reads: null, state: "on", next: Date.now() + DAY, why: null, runs: [], editable: true, signed: "id: plan-aaaaaaaaaaaa\n", fingerprint: "f".repeat(64), ...more
});

pageIsThere("schedules");

describe("a plan in words and in the fields of the form", () => {
  test("the times are said as a person says them, with the place only when it is another one", () => {
    vi.stubEnv("TZ", "Europe/Berlin");
    try {
      const at = Date.parse("2026-12-25T14:00:00Z"), said = (when: PlanCard["when"], timeZone: string | null = "Europe/Berlin") => whenWords({ when, timeZone });
      expect(said({ kind: "once", at })).toBe("Once, on Friday 25 December 2026 at 15:00");
      expect(said({ kind: "days", days: [0, 1, 2, 3, 4, 5, 6], hour: 8, minute: 0 })).toBe("Every day at 08:00");
      expect(said({ kind: "days", days: [1, 2, 3, 4, 5], hour: 8, minute: 5 }, "Asia/Tokyo")).toBe("Every working day at 08:05 (Asia/Tokyo)");
      expect(said({ kind: "days", days: [1, 3], hour: 7, minute: 30 })).toBe("Every Monday, Wednesday at 07:30");
      expect([said({ kind: "every", ms: HOUR }, null), said({ kind: "every", ms: 6 * HOUR }, null), said({ kind: "every", ms: 60_000 }, null)]).toEqual(["Every hour", "Every 6 hours", "Every minute"]);
    } finally { vi.unstubAllEnvs(); }
  });

  test("what a person opens to change comes back unchanged", () => {
    for (const when of [{ kind: "once", at: Math.ceil(Date.now() / 60_000 + 5000) * 60_000 }, { kind: "days", days: [2], hour: 9, minute: 15 }, { kind: "days", days: [1, 3], hour: 9, minute: 15 }, { kind: "every", ms: 5 * HOUR }] satisfies PlanCard["when"][]) {
      const card = plan({ when, timeZone: when.kind === "every" ? null : "Asia/Tokyo" }), fields = fieldsOf(card), data = new FormData();
      for (const [name, value] of Object.entries(fields)) if (value !== null && value !== false && !["id", "days"].includes(name)) data.set(name, String(value));
      data.set("ai", "0");
      const body = planBody.parse({ ...(bodyOf(data, { fields, ais: [card], digest: DIGEST }) as object), password: "" }), draft = draftPlan(body, OWNER.userId);
      expect(draft).toMatchObject({ id: card.id, goal: card.question, dispatch: { provider: "openai", model: "gpt-made-up", maxTokens: 4096 } });
      if (when.kind === "every") expect(draft.everyMs).toBe(when.ms);
      else expect(draft.calendar).toMatchObject({ timeZone: "Asia/Tokyo", ...(when.kind === "once" ? { kind: "at", at: new Date(when.at).toISOString() } : { hour: 9, minute: 15 }) });
      expect(promise(body)).not.toMatch(/undefined|Invalid|null/);
    }
  });

  test("a plan that is over offers a new day, and only an AI that can answer alone stands in the list", () => {
    const old = fieldsOf(plan({ when: { kind: "once", at: Date.now() - DAY }, until: Date.now() - HOUR }));
    expect(Date.parse(old.day)).toBeGreaterThan(Date.now() - HOUR);
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify([{ provider: "chatgpt", model: "x", name: "ChatGPT" }, { provider: "stub", model: null, name: "" }, { provider: "openai", model: "gpt-made-up", name: "Made-up GPT" }]) });
    try { expect(choices([{ id: "openai", models: [] }, { id: "stub", models: [] }], null).map((ai: { name: string }) => ai.name)).toEqual(["Made-up GPT"]); } finally { vi.unstubAllGlobals(); }
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the page Schedules", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  interface Server { plans: PlanCard[]; off: string | null; sent: { path: string; body: Record<string, unknown> }[] }
  /** The real check of the form stands behind the page. Only the signature and the clock are a stand-in. */
  const open = async (address: string, server: Server, run: (look: Look & { page: Page }) => Promise<void>, { width = 1440, roles = ["OWNER"] } = {}) => {
    const answer = async (route: Route) => {
      const request = route.request(), path = new URL(request.url()).pathname, body = request.postDataJSON() as Record<string, unknown> | null;
      const list = () => ({ digest: DIGEST, plans: server.plans, off: server.off, mostTimes: 32, mostTokens: 16384, files: { folder: "shop", why: null, usualSteps: 24, mostSteps: 64 }, ais: [{ id: "openai", needsModel: true, models: [], usualTokens: 4096 }] });
      if (request.method() === "GET" && path === "/api/v1/schedules/all") {
        return route.fulfill({ json: { ok: true, data: { studio: [], online: [], tests: { damaged: false, seen: "", plans: [] } } } });
      }
      if (!body) return route.fulfill({ json: { ok: true, data: list() } });
      server.sent.push({ path, body });
      const refuse = (status: number, code: string, error: string) => route.fulfill({ status, json: { ok: false, code, error } });
      const starts = body["what"] === "start", takes = starts || body["what"] === "pause" || body["what"] === "remove";
      try { if (path.endsWith("/schedules")) draftPlan(planBody.parse(body) satisfies PlanInput, OWNER.userId); } catch (error) { if (error instanceof StepRefusal) return refuse(error.status, error.code, error.message); throw error; }
      if (!takes && !body["password"]) return refuse(400, "PASSWORD_NEEDED", "Type your password, so that AMC knows who signs this plan.");
      if (!takes && body["password"] !== "right") return refuse(403, "PASSWORD_WRONG", "That is not your password. Nothing changed.");
      if (body["what"] === "pause") server.plans = server.plans.map(one => ({ ...one, state: "paused" }));
      if (body["what"] === "remove") server.plans = [];
      if (path.endsWith("/schedules") || body["what"] === "go-on") server.plans = [plan({ question: String(body["question"] ?? server.plans[0]?.question) })];
      return route.fulfill({ json: { ok: true, data: starts ? { taskId: "task-00000001" } : { ...list(), id: "plan-aaaaaaaaaaaa" } } });
    };
    await withLook(browser, async look => {
      look.answers.instead = path => path === "/api/v1/a4/options" ? { status: 200, body: { ok: true, data: { workspace: { readOnly: false } } } } : false;
      await look.page.addInitScript(() => localStorage.setItem("amc-chat-ais", JSON.stringify([{ provider: "openai", model: "gpt-made-up", name: "Made-up GPT", leaves: null, pictures: null }])));
      await look.page.route("**/api/v1/schedules**", answer);
      await look.page.goto(`${look.console}/${address}`);
      await look.page.locator("main h1").waitFor();
      await run(look);
    }, { locale: "en-GB", viewport: { width, height: width < 500 ? 844 : 900 }, colorScheme: width < 500 ? "light" : "dark" }, { me: { ...OWNER, roles } });
  };
  const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).first().click();
  /** Measured when the page has come in: until then its parts still move. */
  const fits = async (page: Page) => { await page.waitForTimeout(500); for (const measure of [cutOff, outOfReach, tooSmall, faint]) expect(await measure(page)).toEqual([]); };

  test("the form: AMC says what is wrong before it asks for the password, the words stay, and then the plan stands in the list", async () => {
    const server: Server = { plans: [], off: null, sent: [] };
    await open("schedules?new=1", server, async ({ page }) => {
      await page.getByLabel("What should AMC ask?").fill("Give me three ideas for lunch.");
      await page.getByText("Your words go to OpenAI.").waitFor();
      await page.getByText("Each answer can cost money.").waitFor();
      expect([await page.getByLabel("Day", { exact: true }).isVisible(), await page.getByLabel("Longest answer, in tokens").isVisible()]).toEqual([false, false]);
      await page.getByText("Working days", { exact: true }).click();
      await page.getByLabel("Time", { exact: true }).fill("08:05");
      await page.getByLabel("Last day").fill("2020-01-01");
      await press(page, "Look at it and sign");
      await page.locator("#p-problem").getByText("The last day is over. Choose a later one.").waitFor();
      const last = new Date(Date.now() + 20 * DAY).toISOString().slice(0, 10);
      await page.getByLabel("Last day").fill(last);
      await page.getByLabel("How many times at most").fill("20");
      await fits(page);
      await picture(page, "schedules-form-390-light");
      await press(page, "Look at it and sign");
      const box = page.getByRole("dialog");
      await box.getByText(/^Every working day at 08:05\. At most 20 times, until /).waitFor();
      await box.getByText("Each answer can cost money.").waitFor();
      await box.getByLabel("Your password").fill("wrong");
      await page.keyboard.press("Enter");
      await box.getByText("That is not your password. Nothing changed.").waitFor();
      await box.getByLabel("Your password").fill("right");
      await box.getByRole("button", { name: "Sign and switch on" }).click();
      await page.getByText("AMC signed the plan and switched it on.").waitFor();
      await page.getByRole("heading", { name: "Give me three ideas for lunch." }).waitFor();
      expect(new URL(page.url()).search).toBe("");
      expect(server.sent.at(-1)!.body).toMatchObject({ digest: DIGEST, question: "Give me three ideas for lunch.", provider: "openai", model: "gpt-made-up", agentId: "default", when: { kind: "days", days: [1, 2, 3, 4, 5], time: "08:05" }, until: last, times: 20 });
    }, { width: 390 });
  });

  test("the list: each answer leads to its chat; pause, go on, start and remove do what they say", async () => {
    const runs = Array.from({ length: 5 }, (_, at) => ({ taskId: `task-0000000${at}`, at: Date.now() - (at + 1) * DAY, result: at === 1 ? "failed" as const : "answered" as const }));
    const server: Server = { plans: [plan({ runs })], off: null, sent: [] };
    await open("schedules", server, async ({ page }) => {
      await page.getByText("Asked 5 of 20 times.").waitFor();
      await page.getByText("AMC must be running at that time.").waitFor();
      expect(await page.getByRole("link", { name: /^Open the chat/ }).first().getAttribute("href")).toBe("./chat?agent=default&chat=task-00000000");
      await page.getByText("2 more").click();
      expect(await page.getByRole("link", { name: /^Open the chat/ }).count()).toBe(5);
      await fits(page);
      await picture(page, "schedules-list-1440-dark");
      await press(page, /^Start now/);
      await page.getByText("AMC asks now. The answer comes as a chat.").waitFor();
      await press(page, /^Pause/);
      await page.getByText("Paused. It asks nothing until you press Go on.").waitFor();
      expect(await page.getByRole("button", { name: /^Start now/ }).count()).toBe(0);
      await press(page, /^Go on/);
      await page.getByLabel("Your password").fill("right");
      await page.keyboard.press("Enter");
      await page.getByText("The plan goes on.").waitFor();
      await press(page, /^Remove/);
      await page.getByRole("dialog").getByText("The chats that it made stay.").waitFor();
      await press(page, "Remove it");
      await page.getByText("Removed. The chats that it made stay.").waitFor();
      await page.getByText("Let AMC ask an AI every morning.").waitFor();
      expect(server.sent.map(({ body }) => body["what"])).toEqual(["start", "pause", "go-on", "go-on", "remove"]);
    });
  });

  test("where no plan can run the page says why, and no button promises one; a person who is no owner reads who can", async () => {
    await open("schedules", { plans: [plan()], off: "AMC cannot check the record of an answer yet. In a terminal in this folder, type amc trust pin-monitor.", sent: [] }, async ({ page }) => {
      await page.getByText("No plan runs here now.").waitFor();
      await page.getByRole("button", { name: "Confirm the key…" }).waitFor();
      expect(await page.locator(".p-off code").textContent()).toBe("amc trust pin-monitor");
      expect(await page.getByText(/^(Plan a question|Start now|Change)$/).count()).toBe(0);
      expect(await page.getByRole("button", { name: /^(Pause|Remove)/ }).count()).toBe(2);
      await fits(page);
    });
    await open("schedules", { plans: [plan()], off: null, sent: [] }, async ({ page }) => {
      await page.getByText("An owner with an account sets this up.").waitFor();
      expect(await page.locator(".p-plan").count()).toBe(0);
    }, { roles: ["OPERATOR"] });
  });
});

import { formView, listView } from "../../../src/console/assets/schedules/view.js";

test("the first plan keeps the question through key confirmation", () => {
  const card = plan(), form = { fields: fieldsOf(card), ais: [card] }, files = { why: "No folder" };
  const before = String(formView({ form, files, off: "Confirm the key. In a terminal in this folder, type amc trust pin-monitor." }));
  expect(before).toContain("Three steps to the first plan.");
  expect(before).toContain("Your question waits here");
  expect(before).toContain(card.question);
  expect(String(formView({ form, files }))).toContain(card.question + "</textarea>");
});

test.each([{ off: "The folder is closed." }, { readOnly: true }])("an unavailable schedule explains why signing must wait (%s)", state => {
  const page = String(formView({ form: { fields: {} }, ...state }));
  expect(page).toContain("No plan can be signed here now.");
  expect(page).not.toContain("Three steps");
});

test.each([true, false])("a plan names its agent in the form and list when the directory is readable (%s)", readable => {
  const card = plan({ agentId: "desk" }), state = { plans: [card], files: { why: "No folder" }, form: { fields: fieldsOf(card), ais: [card] },
    agents: readable ? [{ agentId: "desk", agentName: "Notebook" }] : [] };
  const label = readable ? "Notebook" : "desk";
  expect(String(formView(state))).toContain(`This plan asks your agent <strong>${label}</strong>`);
  expect(String(listView(state))).toContain(`<span>${label} · `);
});
