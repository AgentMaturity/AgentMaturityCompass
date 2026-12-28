import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Browser } from "@playwright/test";
import { BUSY_MAC, OWNER, pageIsThere, startBrowser, withLook } from "./standIn.js";
import { allowedHere, allowedSteps, endHere, endWide, loadAllowed } from "../../../src/console/assets/chat/allowed.js";
import { allsmall, decide, requests } from "../../../src/console/assets/chat/requests.js";
import { turnsOf } from "../../../src/console/assets/chat/turns.js";
import { steps } from "../../../src/console/assets/chat/workView.js";
import { decisionView } from "../../../src/console/assets/approvals/decision.js";
import { listView } from "../../../src/console/assets/approvals/list.js";
import { smallChangesPart } from "../../../src/console/assets/approvals/smallChanges.js";
import { acts as houseActs } from "../../../src/console/assets/houseRules/acts.js";

/** "Yes, for this chat" and "small changes" on the page: the button, what stands above the message bar, and the same list on Approvals. */
pageIsThere("chat");
afterEach(() => vi.unstubAllGlobals());

const HOUR = 3_600_000, at = (hour: number, minute = 0): number => new Date(2026, 11, 24, hour, minute).getTime();
const ID = "syes_" + "a".repeat(24);
const allowed = (over = {}) => ({ id: ID, sessionId: "s1", agentId: "default", agentName: "Clinic", command: "npm test", folder: ".", givenBy: "ada", mine: true,
  from: new Date(Date.now() - 1000).toISOString(), until: new Date(Date.now() + 8 * HOUR).toISOString(), ...over });

function question(step = { toolName: "bash", actionClass: "WRITE_HIGH" }) {
  const now = Date.now(), expiresTs = now + 600_000;
  const p = { approvalRequestId: "apprreq_one", ...step, riskTier: "high", status: "PENDING", required: 1, received: 0, expiresTs,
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

test("a Git step that needs the parent folder explains where to start AMC and offers one yes", () => {
  const { p, screen } = question();
  const task = { agentId: "default", taskId: "t", revision: 1, approvals: [p] };
  const call = { ...screen.record.call, title: "Run git status", lines: ["Command: git status"] };
  const show = (permission: { gitAbove: true } | { chatYes: true }) => {
    const record = { ...screen.record, call, chatYes: undefined, ...permission };
    return String(requests({ task, stale: false, decisions: { [screen.id]: { ...task, id: screen.id, screen: { ...screen, record } } } }));
  };
  const here = show({ chatYes: true }), above = show({ gitAbove: true });
  expect(here).not.toContain("Git begins");
  expect(here).toContain("Yes, for this chat");
  expect(above).toContain("Git begins in a folder above this one. Commands here reach only this folder, so this step would fail. To let an AI use Git, start AMC in that folder.");
  expect(above).toContain("Yes, once");
  expect(above).not.toContain("Yes, for this chat");
  expect(above).not.toContain('data-lasts="chat"');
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
  expect(told).toEqual(["AMC asks again."]);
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

const change = (smallChanges?: "yes" | "owner") => {
  const { p, screen } = question({ toolName: "fs.write", actionClass: "WRITE_LOW" });
  return { p, screen: { ...screen, record: { ...screen.record, chatYes: undefined, smallChanges } } };
};
const SMALL = "Yes, and all small changes in this chat";

test("small changes: a button for everybody once an owner allowed it, and before that a paper with a tick for the owner", async () => {
  const show = (kind?: "yes" | "owner", over = {}, queue?: object) => {
    const { p, screen } = change(kind);
    return String(requests({ task: { agentId: "default", taskId: "t", revision: 1, approvals: [p], queue }, stale: false, decisions: { [screen.id]: { taskId: "t", revision: 1, id: screen.id, screen, ...over } } })).replace(/\s+/g, " ");
  };
  expect(show()).not.toContain(SMALL);
  expect(show("yes", {}, { state: "RUNNING" })).not.toContain(SMALL);
  expect(show("yes")).toContain('data-lasts="small-changes"');
  expect(show("yes")).toContain("Commands, sending, deleting and moving still ask.");
  expect(show("owner")).toContain('data-act="allsmall"');
  expect(show("owner")).not.toContain('data-lasts="small-changes"');
  const paper = show("owner", { saying: "small" });
  for (const words of ["From now on the AI changes files in this folder without asking you, in this chat.", "People may do this in this folder.", "Yes, make it weaker", "the AI can change a test and run it without asking", 'required type="checkbox"', "Go back"])
    expect(paper).toContain(words);
  expect(paper).not.toContain("Yes, once");

  // Without the tick nothing is sent. With it the yes says so.
  const { p, screen } = change("owner"), task = { agentId: "default", taskId: "abcdefgh", revision: 1, approvals: [p] };
  const state = { open: task.taskId, chat: { task }, decisions: { [screen.id]: { id: screen.id, taskId: task.taskId, revision: 1, screen } as Record<string, unknown> } };
  const set = (patch: object) => Object.assign(state, patch), api = { me: screen.me, state, set, draw: set }, sent: object[] = [];
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("document", { hidden: true, querySelectorAll: () => [], getElementById: () => null, querySelector: () => null });
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/auth/me")) return Response.json(screen.me);
    if (!url.endsWith("/decide")) return url.endsWith(screen.id) ? Response.json(sent.length ? { ...screen.record, status: "QUORUM_MET", sentence: "It can run now." } : screen.record) : Response.json({ ok: true, data: screen.waiting });
    sent.push(JSON.parse(String(init.body)) as object);
    return Response.json({ approval: { approvalRequestId: screen.id, status: "QUORUM_MET" }, sentence: "It can run now.", forChat: { until: new Date(at(22, 2)).toISOString() } });
  });
  await (await import("../../../src/console/assets/api.js")).whoami();
  allsmall(screen.id, null, api);
  expect(state.decisions[screen.id]!.saying).toBe("small");
  const form = (checked: boolean) => ({ isConnected: true, elements: { weaker: { checked } }, dataset: { lasts: "small-changes", request: screen.id, binding: screen.record.requestBindingDigestSha256 } });
  await decide("yes", form(false), api);
  expect(sent).toEqual([]);
  await decide("yes", form(true), api);
  expect(sent).toEqual([{ decision: "APPROVE_EXECUTE", lasts: "small-changes", weaker: true, expectedRequestDigestSha256: screen.record.requestBindingDigestSha256 }]);
  expect(String(requests({ task, decisions: state.decisions, stale: false }))).toContain("Small changes run without a question in this chat until 22:02.");
});

test("above the message bar stands that small changes run, with Ask me again beside it", () => {
  const both = String(allowedSteps([allowed({ covers: "small-changes", command: null }), allowed({ id: "syes_" + "b".repeat(24), covers: "step" })], true));
  expect(both).toContain("Small changes run without a question.");
  expect(both).toContain("1 step runs without a question in this chat.");
  expect(both).toMatch(new RegExp(`data-val="${ID}">Ask me again<`));
  expect(both).not.toContain("cannot show");
  expect(String(allowedSteps([allowed({ covers: "small-changes" })]))).toContain("Clinic. Small changes run without a question in a chat.");
});

test("House rules says who allowed it, and an owner allows it with a tick and ends it", async () => {
  const given = { id: "sper_" + "c".repeat(24), givenBy: "<b>ada", from: new Date(at(14, 2)).toISOString() };
  const part = (small: object | null, edits: boolean) => String(smallChangesPart(small, edits));
  expect(part(null, true)).toContain("AMC cannot read this now.");
  expect(part({ given }, false)).toContain("Allowed by &lt;b&gt;ada, ");
  expect(part({ given }, false)).not.toContain("End it");
  expect(part({ given }, true)).toContain("End it");
  expect(part({ given: null }, false)).toContain("An owner can allow this here.");
  expect(part({ given: null }, false)).not.toContain("<form");
  expect(part({ given: null }, true)).toContain("People may do this in this folder.");

  let held: object | null = null;
  const sent: [string, unknown][] = [], me = { ...OWNER, userId: "ada", issuedTs: 1, nativeCsrfToken: "visit" };
  vi.stubGlobal("window", { location: { pathname: "/console/house-rules" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.endsWith("/auth/me")) return Response.json(me);
    if (init.method === "POST") { sent.push([url.slice(url.indexOf("/api/")), JSON.parse(String(init.body))]); held = held ? null : given; return Response.json({ ok: true, data: { ended: true, signed: false } }); }
    return Response.json({ ok: true, data: url.includes("/standing") ? { smallChanges: held, steps: [] } : { workspace: { readOnly: false } } });
  });
  await (await import("../../../src/console/assets/api.js")).whoami();
  const state: Record<string, unknown> = { me }, set = (patch: object) => Object.assign(state, patch);
  const api = { state, me, set, draw: set, shut: () => undefined, toast: () => undefined };
  await houseActs.allowSmall("", { isConnected: true, elements: { weaker: { checked: false } } } as never, api as never);
  expect(sent).toEqual([]);
  await houseActs.allowSmall("", { isConnected: true, elements: { weaker: { checked: true } } } as never, api as never);
  expect(sent).toEqual([["/api/v1/approvals/standing/small-changes", { weaker: true }]]);
  expect(state).toMatchObject({ small: { given }, message: "People can now allow small changes for a chat in this folder." });
  await houseActs.endSmall(given.id, { isConnected: true } as never, api as never);
  expect(sent[1]![0]).toBe(`/api/v1/approvals/standing/${given.id}/end`);
  expect(state.small).toEqual({ given: null });
  expect(state.message).toContain("could not sign the end");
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
    await page.locator("#toast").getByText("AMC asks again.").waitFor();
  }));

  test("an owner ticks the paper with the keyboard, and Ask me again ends it", () => withLook(browser, async ({ page, answers, console: base }) => {
    const { p, screen } = change("owner");
    let held: object[] = [], body: unknown;
    answers.chat.folder = true;
    const chat = answers.chat.add(["Change it"], { tools: "workspace", provider: "stub", toolsDigest: "f".repeat(64), state: "running", sessionId: "s1", approvals: [p] });
    answers.instead = path => path.endsWith("/waiting") ? { status: 200, body: { ok: true, data: screen.waiting } }
      : path.includes("/approvals/standing") ? { status: 200, body: { ok: true, data: { smallChanges: null, steps: held } } }
      : path.endsWith(screen.id) ? { status: 200, body: screen.record } : false;
    await page.route("**/decide", async route => {
      body = route.request().postDataJSON();
      held = [allowed({ covers: "small-changes", command: null })];
      await route.fulfill({ json: { approval: { approvalRequestId: screen.id, status: "QUORUM_MET" }, sentence: "It can run now.", forChat: { until: new Date(Date.now() + HOUR).toISOString() } } });
    });
    await page.route("**/standing/*/end", async route => { held = []; await route.fulfill({ json: { ok: true, data: { ended: true, signed: true } } }); });
    await page.goto(base + "/chat?chat=" + chat.view.taskId);
    await page.getByRole("button", { name: SMALL }).press("Enter");
    const tick = page.getByRole("checkbox");
    expect(await tick.evaluate(box => box === document.activeElement)).toBe(true);
    // Without the tick the browser keeps the form.
    await page.getByRole("button", { name: "Allow small changes" }).press("Enter");
    expect(body).toBeUndefined();
    await tick.press("Space");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    expect(await tick.isChecked()).toBe(true);
    await page.getByRole("button", { name: "Allow small changes" }).press("Enter");
    const line = page.getByText("Small changes run without a question."), asks = page.getByRole("button", { name: "Way of working: Ask as usual" });
    await line.waitFor();
    await page.getByRole("button", { name: "Way of working: Small changes without a question" }).waitFor();
    expect(await asks.count()).toBe(0);
    expect(body).toMatchObject({ lasts: "small-changes", weaker: true });
    await page.getByRole("button", { name: "Ask me again" }).click();
    await line.waitFor({ state: "detached" });
    await page.locator("#toast").getByText("AMC asks again.", { exact: true }).waitFor();
    await asks.waitFor();
    expect(held).toEqual([]);
  }));
});

test("the list names a tool, commands, small changes and the rule that covers all chats", () => {
  const words = "Runs without a question in every chat here, because a signed rule says so: commands that only look. An owner takes one out under What an AI may do.";
  const html = String(allowedSteps([allowed({ tool: "add_note of notes", command: null, folder: null, covers: "step" }),
    allowed({ covers: "commands", command: null, folder: null }), allowed({ covers: "small-changes", command: null, folder: null }), { id: null, covers: "rule", until: null, words }], true));
  for (const text of ["add_note of notes", "Commands run without a question", "Small changes run without a question", "Ask me again", "End it now", words, "Open the rules"]) expect(html).toContain(text);
  expect(html.match(/It ends with the chat/g)).toHaveLength(3);
  expect(html).not.toContain("npm test");
});

test("a command permission needs the second press and sends the reviewed binding", async () => {
  const { p, screen } = question(), task = { agentId: "default", taskId: "t", revision: 1, approvals: [p] };
  const record = { ...screen.record, chatCommands: true }, slot = { taskId: "t", revision: 1, id: screen.id, screen: { ...screen, record } };
  const state = { open: "t", chat: { task }, decisions: { [screen.id]: slot } };
  const view = (patch = {}) => String(requests({ task, stale: false, decisions: { [screen.id]: { ...slot, ...patch } } }));
  expect(view()).toContain("Yes, and commands without asking in this chat");
  expect(view({ saying: "commands" })).toContain("Let commands run");
  const set = (patch: object) => Object.assign(state, patch), sent: object[] = [];
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/auth/me")) return Response.json(screen.me);
    if (!url.endsWith("/decide")) return url.endsWith(screen.id) ? Response.json(record) : Response.json({ ok: true, data: screen.waiting });
    sent.push(JSON.parse(String(init.body)) as object);
    return Response.json({ approval: { approvalRequestId: screen.id, status: "QUORUM_MET" }, forChat: { until: new Date(Date.now() + HOUR).toISOString() } });
  });
  await (await import("../../../src/console/assets/api.js")).whoami();
  vi.stubGlobal("document", { querySelectorAll: () => [], getElementById: () => null });
  await decide("yes", { isConnected: true, dataset: { lasts: "commands", request: screen.id, binding: record.requestBindingDigestSha256 } }, { me: screen.me, state, set, draw: set });
  expect(sent).toEqual([{ decision: "APPROVE_EXECUTE", lasts: "commands", expectedRequestDigestSha256: record.requestBindingDigestSha256 }]);
});

test("Ask as usual ends commands and small changes and keeps a single step", async () => {
  const commands = "syes_" + "b".repeat(24), small = "syes_" + "c".repeat(24);
  let held = [allowed({ id: commands, covers: "commands" }), allowed(), allowed({ id: small, covers: "small-changes" })];
  const ended: string[] = [];
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.endsWith("/auth/me")) return Response.json({ ...OWNER, nativeCsrfToken: "visit" });
    if (init.method === "POST") {
      const id = url.split("/").at(-2)!;
      ended.push(id);
      held = held.filter(step => step.id !== id);
      return Response.json({ ok: true, data: { ended: true, signed: true } });
    }
    return Response.json({ ok: true, data: { steps: held } });
  });
  await (await import("../../../src/console/assets/api.js")).whoami();
  vi.stubGlobal("document", { hidden: false });
  const task = { sessionId: "s1", state: "ready", tools: "workspace" };
  const state = { chat: { task }, allowed: { sessionId: "s1", steps: held } };
  const set = (patch: object) => Object.assign(state, patch);
  await endWide({ disabled: false }, { state, set, draw: set, toast: vi.fn() });
  expect(ended).toEqual([commands, small]);
  expect(state.allowed.steps.map(row => row.id)).toEqual([ID]);
});
