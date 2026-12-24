import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Browser } from "@playwright/test";
import { BUSY_MAC, OWNER, pageIsThere, startBrowser, withLook } from "./standIn.js";
import { allowedHere, allowedSteps, endHere, loadAllowed } from "../../../src/console/assets/chat/allowed.js";
import { decide, requests } from "../../../src/console/assets/chat/requests.js";
import { turnsOf } from "../../../src/console/assets/chat/turns.js";
import { steps } from "../../../src/console/assets/chat/workView.js";
import { decisionView } from "../../../src/console/assets/approvals/decision.js";
import { listView } from "../../../src/console/assets/approvals/list.js";

/** "Yes, for this chat" on the page: the button, what stands above the message bar, and the same list on Approvals. */
pageIsThere("chat");
afterEach(() => vi.unstubAllGlobals());

const HOUR = 3_600_000, at = (hour: number, minute = 0): number => new Date(2026, 11, 24, hour, minute).getTime();
const ID = "syes_" + "a".repeat(24);
const allowed = (over = {}) => ({ id: ID, sessionId: "s1", agentId: "default", agentName: "Clinic", command: "npm test", folder: ".", givenBy: "ada", mine: true,
  from: new Date(Date.now() - 1000).toISOString(), until: new Date(Date.now() + 8 * HOUR).toISOString(), ...over });

function question() {
  const now = Date.now(), expiresTs = now + 600_000;
  const p = { approvalRequestId: "apprreq_one", toolName: "bash", actionClass: "WRITE_HIGH", riskTier: "high", status: "PENDING", required: 1, received: 0, expiresTs,
    rolesAllowed: ["OWNER"], requestDigestSha256: "b".repeat(64) };
  const q = { ...p, id: p.approvalRequestId, kind: "call", agentId: "default", agentName: "Clinic", createdTs: now, you: "decide", askedBy: { username: "Sam", you: false }, stopped: false, afterYes: "runs" };
  const me = { ...OWNER, nativeCsrfToken: "visit" }, valid = { valid: true };
  const record = { status: "PENDING", request: { ...q, intentId: "apr_1", requiredApprovals: 1, initiator: "sam" }, requestIntegrity: valid, chainIntegrity: valid, contextIntegrity: valid,
    requestDigestSha256: p.requestDigestSha256, requestBindingDigestSha256: "a".repeat(64), quorum: { required: 1, received: 0 }, decisions: [] as object[], afterYes: "runs", chatYes: true,
    call: { title: "Run npm test", folder: ".", lines: ["Command: npm test"], complete: true, approveHere: true, digest: "e".repeat(64) } };
  const waiting = { person: me, items: [q], evaluatedAt: new Date(now).toISOString() };
  return { p, screen: { me, waiting, record, q, screen: "call", id: q.id, now, offset: 0, kill: { active: false, kills: [] } } };
}

test("the button stands there only where AMC says that one yes may cover the whole chat", () => {
  const { p, screen } = question();
  const task: Record<string, unknown> = { agentId: "default", taskId: "t", revision: 1, approvals: [p] };
  const show = (over = {}) => String(requests({ task, stale: false, decisions: { [screen.id]: { taskId: "t", revision: 1, id: screen.id, screen, ...over } } }));
  expect(show().replace(/\s+/g, " ")).toContain("this same command in this folder runs without a question until this chat ends, 8 hours at most.");
  expect(show()).toContain("Yes, for this chat");
  expect(show({ screen: { ...screen, record: { ...screen.record, chatYes: undefined } } })).not.toContain("for this chat");
  task.queue = { state: "RUNNING" };
  expect(show()).not.toContain("for this chat");
});

test.each([["kept", { until: new Date(at(22, 2)).toISOString() }, "runs without a question in this chat until 22:02."],
  ["not kept", { until: null }, "so it asks again next time."], ["refused", null, "AMC cannot read this command whole"]])("a yes for the chat that AMC has %s", async (_, forChat, words) => {
  const { p, screen } = question();
  const task = { agentId: "default", taskId: "abcdefgh", revision: 1, approvals: [p] };
  const state = { open: task.taskId, chat: { task }, decisions: { [screen.id]: { id: screen.id, taskId: task.taskId, revision: 1, screen } } };
  const set = (patch: object) => Object.assign(state, patch), api = { me: screen.me, state, set, draw: set }, sent: object[] = [], after = { ...screen.record, status: "QUORUM_MET", sentence: "It can run now." };
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/auth/me")) return Response.json(screen.me);
    if (!url.endsWith("/decide")) return url.endsWith(screen.id) ? Response.json(sent.length && forChat ? after : screen.record) : Response.json({ ok: true, data: screen.waiting });
    sent.push(JSON.parse(String(init.body)) as object);
    return forChat ? Response.json({ approval: { approvalRequestId: screen.id, status: "QUORUM_MET" }, sentence: "It can run now.", forChat })
      : Response.json({ code: "CHAT_YES_REFUSED", error: "AMC cannot read this command whole, so it asks each time." }, { status: 409 });
  });
  await (await import("../../../src/console/assets/api.js")).whoami();
  vi.stubGlobal("document", { querySelectorAll: () => [], getElementById: () => null });
  await decide("yes", { isConnected: true, dataset: { lasts: "chat", request: screen.id, binding: screen.record.requestBindingDigestSha256 } }, api);
  expect(sent).toEqual([{ decision: "APPROVE_EXECUTE", lasts: "chat", expectedRequestDigestSha256: screen.record.requestBindingDigestSha256 }]);
  const shown = String(requests({ task, decisions: state.decisions, stale: false }));
  expect(shown).toContain(words);
  // A refusal leaves the yes for this once.
  expect(shown.includes("Yes, once")).toBe(!forChat);
  expect(shown).not.toContain("Yes, for this chat");
});

test("the list says what runs, who allowed it, where and until when, and leaves out what is over", () => {
  const two = String(allowedSteps([allowed(), allowed({ command: "<b>make</b>", folder: "app", mine: false })], true));
  expect(two).toContain("2 steps run without a question in this chat.");
  expect(two).toMatch(/In the main folder\. You allowed it at \d\d:\d\d\. It ends with the chat, or at \d\d:\d\d\./);
  expect(two).toContain("In app. ada allowed it at");
  expect(two).toContain("&lt;b&gt;make&lt;/b&gt;");
  expect(two.match(/data-act="allowed-end"/g)).toHaveLength(2);
  expect(String(allowedSteps([allowed({ until: new Date(Date.now() - 1).toISOString() })]))).toBe("");
  const lists = { me: OWNER, waiting: { items: [], person: OWNER }, now: Date.now(), tab: "you", allowed: [allowed()] };
  expect(String(listView(lists))).toContain("1 step runs without a question.");
  expect(String(listView(lists))).toContain("Clinic. In the main folder.");
  expect(String(listView({ ...lists, tab: "decided" }))).not.toContain("without a question");
});

test("the chat reads its list once, and End it now asks AMC and reads it again", async () => {
  let held = [allowed()];
  const seen: string[] = [], told: string[] = [];
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.endsWith("/auth/me")) return Response.json({ ...OWNER, nativeCsrfToken: "visit" });
    seen.push(`${init.method ?? "GET"} ${url.slice(url.indexOf("/api/"))}`);
    if (init.method === "POST") held = [];
    return Response.json({ ok: true, data: init.method === "POST" ? { ended: true, signed: true } : { steps: held } });
  });
  await (await import("../../../src/console/assets/api.js")).whoami();
  vi.stubGlobal("document", { hidden: false });
  const state: Record<string, unknown> = { chat: { task: { sessionId: "s1", state: "ready", tools: "workspace" } } }, set = (patch: object) => Object.assign(state, patch);
  const api = { state, set, draw: set, toast: (words: string) => { told.push(words); } }, here = () => String(allowedHere({ task: { sessionId: "s1" }, allowed: state.allowed as never }));
  loadAllowed(api); loadAllowed(api);
  await vi.waitFor(() => expect(here()).toContain("1 step runs without a question in this chat."));
  expect(seen).toEqual(["GET /api/v1/approvals/standing?sessionId=s1"]);
  expect(String(allowedHere({ task: { sessionId: "s2" }, allowed: state.allowed as never }))).toBe("");
  await endHere(ID, { disabled: false }, api);
  expect(seen).toContain(`POST /api/v1/approvals/standing/${ID}/end`);
  expect(here()).toBe("");
  expect(told).toEqual(["AMC asks again before this step."]);
});

test("a step that ran on it, and its answer on record, name the yes and its time", () => {
  const [turn] = turnsOf([{ kind: "user", text: "Go" }, { kind: "tool", text: "bash npm test", toolCallId: "a", status: "pending" },
    { kind: "tool-update", text: "ok", toolCallId: "a", status: "completed", allowed: { by: "ada", since: at(14, 2) } }], {});
  expect(String(steps(turn.steps))).toContain("Ran without a question. ada allowed it at 14:02.");
  const { screen } = question();
  const vote = { approvalDecisionId: "d1", username: "ada", userId: "ada", decision: "APPROVE_EXECUTE", reason: "The same step has a yes for this chat.", decisionTs: at(15), standing: { record: ID, since: at(14, 2) } };
  const shown = String(decisionView({ ...screen, record: { ...screen.record, status: "QUORUM_MET", decisions: [vote] } }));
  expect(shown).toContain("On the yes of ada from 14:02, for this chat");
  expect(shown).not.toContain("ada said yes");
});

describe.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("in a browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); }, BUSY_MAC);
  afterAll(() => browser?.close());

  test("one press allows the command for the chat, and one press ends it", () => withLook(browser, async ({ page, answers, console: base }) => {
    const { p, screen } = question();
    let held: object[] = [];
    answers.chat.folder = true;
    const chat = answers.chat.add(["Test it"], { tools: "workspace", provider: "stub", toolsDigest: "f".repeat(64), state: "running", sessionId: "s1", approvals: [p] });
    answers.instead = path => path.endsWith("/waiting") ? { status: 200, body: { ok: true, data: screen.waiting } }
      : path.includes("/approvals/standing") ? { status: 200, body: { ok: true, data: { steps: held } } }
      : path.endsWith(screen.id) ? { status: 200, body: screen.record } : false;
    await page.route("**/decide", async route => {
      held = [allowed()];
      await route.fulfill({ json: { approval: { approvalRequestId: screen.id, status: "QUORUM_MET" }, sentence: "It can run now.", forChat: { until: new Date(Date.now() + HOUR).toISOString() } } });
    });
    await page.route("**/standing/*/end", async route => { held = []; await route.fulfill({ json: { ok: true, data: { ended: true, signed: true } } }); });
    await page.goto(base + "/chat?chat=" + chat.view.taskId);
    await page.getByRole("button", { name: "Yes, for this chat" }).click();
    const list = page.getByText("1 step runs without a question in this chat.");
    await list.click();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.getByRole("button", { name: "End it now: npm test" }).click();
    await list.waitFor({ state: "detached" });
    await page.getByText("AMC asks again before this step.").waitFor();
  }));
});
