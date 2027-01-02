import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Browser } from "@playwright/test";
import { BUSY_MAC, OWNER, pageIsThere, startBrowser, withLook } from "./standIn.js";
import { decide, permission, requests } from "../../../src/console/assets/chat/requests.js";
import { whynot } from "../../../src/console/assets/chat/no.js";
import { checks, plans, steps } from "../../../src/console/assets/chat/workView.js";
import { list } from "../../../src/console/assets/chat/list.js";
import { stepLine } from "../../../src/console/assets/chat/workFacts.js";
import { record, controls } from "../../../src/console/assets/chat/record.js";
import { folderOptions, setupProblem } from "../../../src/console/assets/chat/setup.js";
import { steer } from "../../../src/console/assets/chat/steer.js";
import { afterEach, vi } from "vitest";

pageIsThere("chat");
afterEach(() => vi.unstubAllGlobals());

const digest = "f".repeat(64);
const history = { status: "authenticated" };
function request(required = 1) {
  const now = Date.now(), expiresTs = now + 600000;
  const p = { approvalRequestId: "apprreq_one", toolName: "fs.write", actionClass: "WRITE_LOW", riskTier: "high",
    status: "PENDING", required, received: 0, expiresTs, rolesAllowed: ["OWNER"], requestDigestSha256: "b".repeat(64) };
  const q = { ...p, id: p.approvalRequestId, kind: "call", agentId: "default", agentName: "Clinic", createdTs: now,
    you: "decide", askedBy: { username: "Sam", you: false }, stopped: false, afterYes: "runs" };
  const me = { ...OWNER, nativeCsrfToken: "visit" };
  const waiting = { person: me, items: [q], evaluatedAt: new Date(now).toISOString() };
  const valid = { valid: true };
  const record = { status: "PENDING", request: { ...q, intentId: "apr_1", requiredApprovals: required, initiator: "sam" },
    requestIntegrity: valid, chainIntegrity: valid, contextIntegrity: valid, requestDigestSha256: p.requestDigestSha256,
    requestBindingDigestSha256: "a".repeat(64), quorum: { required, received: 0 }, decisions: [], afterYes: "runs",
    call: { title: "Write report.md", folder: ".", lines: ["File report.md", "<b>summary</b>"], complete: true,
      approveHere: true, digest: "e".repeat(64) } };
  const screen = { me, waiting, record, q, screen: "call", id: q.id, now, offset: 0, kill: { active: false, kills: [] } };
  return { p, screen };
}

test("only a complete single decision matching this task, role, person and request has inline buttons", () => {
  const { p, screen } = request();
  const task = { agentId: "default", taskId: "t", revision: 1, approvals: [p] };
  const show = (s: object) => String(requests({ task, stale: false, decisions: { [screen.id]: { ...task, id: screen.id, screen: s } } }));
  expect(show(screen)).toContain("Yes, once");
  expect(show(screen)).toContain("&lt;b&gt;summary");
  for (const altered of [{ q: { ...screen.q, needsSignature: true } }, { q: { ...screen.q, you: "only_no" } },
    { q: { ...screen.q, askedBy: { you: true } } }, { record: { ...screen.record, requestDigestSha256: digest } },
    { record: { ...screen.record, chainIntegrity: { valid: false } } }, { kill: null }, { now: p.expiresTs },
    { record: { ...screen.record, call: { ...screen.record.call, complete: false } } }]) {
    expect(show({ ...screen, ...altered })).not.toContain('data-act="decide"');
  }
  const two = request(2);
  expect(permission(two.screen, two.p, "default").reason).toContain("2 people");
  expect(permission(screen, p, "different").reason).toContain("changed");
});

function shownRequest(toolName: string, lines: string[], options: {
  folder?: string; required?: number; available?: number; roles?: string[]; stops?: number; sentence?: string
} = {}) {
  const { p, screen } = request(options.required);
  const pointer = { ...p, toolName };
  const record = { ...screen.record, request: { ...screen.record.request, toolName }, sentence: options.sentence,
    call: { ...screen.record.call, title: `Call the tool "${toolName}"`, folder: options.folder ?? ".", lines } };
  const task = { agentId: "default", taskId: "t", revision: 1, approvals: [pointer], runtimeStopsAt: options.stops };
  const read = { ...screen, me: { ...screen.me, roles: options.roles ?? ["OWNER"] },
    q: { ...screen.q, toolName, canDecide: options.available }, record };
  return String(requests({ task, stale: false, decisions: { [screen.id]: { ...task, id: screen.id, screen: read } } }));
}

test("a web request names the site only when AMC supplies it", () => {
  expect(shownRequest("web_fetch", ["Host: clinic.example"])).toContain("Open a web page of clinic.example");
  const unnamed = shownRequest("web_fetch", ["URL: https://clinic.example/"]);
  expect(unnamed).toContain("Open a web page");
  expect(unnamed).not.toContain("Open a web page of");
});

test("the request describes the action, names the folder and uses one local deadline", () => {
  const list = shownRequest("ls", ["path: ."]);
  expect(list).toContain("List the files in the folder");
  expect(list).toContain("Local workspace");
  expect(list).not.toMatch(/Call the tool|approval-folder">\.|expires |[AP]M\b/);
  expect(list.match(/\b\d{2}:\d{2}\b/g)).toHaveLength(1);
  const write = shownRequest("fs.write", ["New file: notes/today.md", "+ draft"], { folder: "Clinic" });
  expect(write).toContain("Write the file notes/today.md");
  expect(write).toContain("+ draft");
  expect(write).toContain("Clinic");
  const run = shownRequest("bash", ["Command: echo hi", "Folder:  . (this workspace)"], { stops: Date.now() + 60000 });
  expect(run).toContain("Run the command echo hi");
  expect(run).toContain("This chat waits until");
  expect(run.match(/\b\d{2}:\d{2}\b/g)).toHaveLength(1);
  const unknown = shownRequest("custom<tool>", ["target: <notes>"]);
  expect(unknown).toContain("custom&lt;tool&gt;");
  expect(unknown).toContain("target: &lt;notes&gt;");
  expect(unknown).not.toContain("Call the tool");
});

test("only a shortfall offers owners one way out that does not decide the request", () => {
  const show = (available?: number, roles = ["OWNER"], sentence = "") =>
    shownRequest("ls", ["path: ."], { required: 2, available, roles, sentence });
  const owner = show(1);
  expect(owner).toContain('href="./users"');
  expect(owner).toContain("Invite someone");
  expect(owner).toContain("Invite someone, or say no and write what the AI shall do instead.");
  expect(owner).not.toMatch(/house-rules|one yes be enough/);
  expect(owner).toContain("Your yes counts here.");
  expect(owner).not.toContain('data-act="decide"');
  expect(show(undefined, ["OWNER"], "Too few people here may say yes, so it cannot run yet. Invite someone."))
    .toContain("say no and write what the AI shall do instead");
  expect(show(0, ["OPERATOR"])).toContain("Ask an owner");
  for (const other of [show(0, ["OPERATOR"]), show(2), show()]) {
    expect(other).not.toMatch(/Let one yes|href="\.\/users"/);
  }
});

test.each(["yes", "no"])("a slow %s takes one vote and displays the server receipt", async step => {
  const { p, screen } = request();
  const slot = { id: screen.id, taskId: "abcdefgh", revision: 1, screen };
  const task = { agentId: "default", taskId: slot.taskId, revision: 1, state: "running", approvals: [p] };
  const state = { open: slot.taskId, chat: { task }, decisions: { [screen.id]: slot } };
  const set = (patch: object) => Object.assign(state, patch);
  const api = { me: screen.me, state, set, draw: set };
  const button = { isConnected: true, dataset: { request: screen.id, binding: screen.record.requestBindingDigestSha256 } };
  const sent: unknown[] = [];
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/auth/me")) return Response.json(screen.me);
    if (url.endsWith("/decide")) {
      sent.push(JSON.parse(String(init.body)));
      await pending;
      return Response.json({ approval: { approvalRequestId: screen.id, status: step === "yes" ? "APPROVED" : "DENIED" },
        sentence: "Server receipt" });
    }
    if (url.endsWith(screen.id)) return Response.json(screen.record);
    return Response.json({ ok: true, data: screen.waiting });
  });
  const { whoami } = await import("../../../src/console/assets/api.js");
  await whoami();
  vi.stubGlobal("document", { querySelectorAll: () => [], getElementById: () => null });
  const first = decide(step, button, api);
  await decide(step, button, api);
  expect(String(requests({ task, decisions: state.decisions, stale: false }))).toContain("Recording your answer");
  finish();
  await first;
  await decide(step, button, api);
  expect(sent).toEqual([{ decision: step === "yes" ? "APPROVE_EXECUTE" : "DENY",
    expectedRequestDigestSha256: screen.record.requestBindingDigestSha256 }]);
  const outcome = String(requests({ task, decisions: state.decisions, stale: false }));
  expect(outcome).toContain("Server receipt");
  expect(outcome).not.toContain('data-act="decide"');
});

test("a no takes words for the AI, and keeps the field when AMC does not take them", async () => {
  const { p, screen } = request();
  const slot = { id: screen.id, taskId: "abcdefgh", revision: 1, screen };
  const task: Record<string, unknown> = { agentId: "default", taskId: slot.taskId, revision: 1, state: "running", approvals: [p] };
  const state = { open: slot.taskId, chat: { task }, decisions: { [screen.id]: slot } as Record<string, object> };
  const set = (patch: object) => Object.assign(state, patch);
  const api = { me: screen.me, state, set, draw: set };
  const shown = () => String(requests({ task, decisions: state.decisions, stale: false }));
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("CSS", { escape: String });
  vi.stubGlobal("document", { querySelectorAll: () => [], getElementById: () => null, querySelector: () => null });
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/auth/me")) return Response.json(screen.me);
    if (!url.endsWith("/decide")) return url.endsWith(screen.id) ? Response.json(screen.record) : Response.json({ ok: true, data: screen.waiting });
    sent.push(JSON.parse(String(init.body)).reason);
    return sent.length === 1 ? Response.json({ code: "REASON_LOOKS_SECRET", error: "words" }, { status: 400 })
      : Response.json({ approval: { approvalRequestId: screen.id, status: "DENIED" }, sentence: "It did not run." });
  });
  await (await import("../../../src/console/assets/api.js")).whoami();
  expect(shown()).toContain("No, because …");
  whynot(screen.id, null, api);
  expect(shown()).toContain("Why not, or what instead? The AI reads this.");
  expect(shown()).not.toContain("Yes, once");
  const form = (value: string) => ({ isConnected: true, elements: { reason: { value } },
    dataset: { request: screen.id, binding: screen.record.requestBindingDigestSha256 } });
  await decide("no", form(" Use <this> key "), api);
  expect(shown()).toContain("This looks like a password or a key.");
  expect(shown()).toContain('value="Use &lt;this&gt; key"');
  await decide("no", form("Use pnpm here, not npm."), api);
  expect(sent).toEqual(["Use <this> key", "Use pnpm here, not npm."]);
  expect(shown()).toContain("“Use pnpm here, not npm.”");
  expect(shown()).not.toContain("This work stops here.");
  task.state = "completed";
  expect(shown().trim()).toBe("");
  task.queue = { state: "RUNNING" };
  expect(shown()).toContain("This work stops here. Your words stand in the record.");
  state.decisions = { [screen.id]: { ...slot, saying: true } };
  expect(shown()).not.toContain("The AI reads this.");
});

test("steps, plans and outputs are escaped, unavailable results and interrupted checks never pass", () => {
  const name = "<b>" + "x".repeat(1000);
  const lines = Array.from({ length: 100 }, () => ({ text: name, output: name, status: "unknown" }));
  expect(String(steps(lines, true))).toContain("100 steps");
  expect(String(steps(lines))).not.toContain("<b>");
  expect(String(plans({ history, plans: [{ text: "[pending] " + name }] }))).toContain("Step 1 of 1");
  const validation = { status: "failed", checks: [{ id: "x", outputEventId: "a", title: name, status: "failed", exitCode: 1 }] };
  const validationOutputs = [{ checkId: "x", outputEventId: "a", text: name, status: "available", redacted: true }];
  const output = String(checks({ validation, validationOutputs, history }));
  expect(output).toContain("Failed · Exit 1");
  expect(output).toContain("Private values hidden");
  expect(output).not.toMatch(/<b>|undefined|NaN|Passed/);
  expect(String(checks({ validation, validationOutputs }))).not.toContain("summary");
  expect(String(checks({ history, validation: { status: "passed", checks: [] } }))).not.toContain("Passed");
});

test("settings stay pinned, read-only tests and stale views have no controls", () => {
  const can = { providers: [], limits: {}, scope: { ready: true, digest, tools: [{ name: "fs.read" }] },
    validation: { ready: true, configSha256: digest, checks: [{ id: "x", title: "File", requiredTool: "fs.read" }] } };
  const task = { tools: "workspace", history, sessionId: "s", state: "idle", toolsDigest: digest };
  expect(String(folderOptions({ can, ai: null, task: null, files: [] }))).toContain("Check the work with");
  expect(setupProblem({ can, ai: null, changing: false, chat: null, files: [], pending: null, readOnly: false, stale: false, folder: digest, settings: { validation: { configSha256: "old" } } })).toContain("checks changed");
  const menu = (toolsDigest: string) => controls({ task: { ...task, toolsDigest }, folder: true, can }).map((row: string[]) => row[0]);
  expect(menu(digest)).toEqual(["verify", "release", "fork"]);
  expect(menu("changed")).toEqual(["verify", "release"]);
  for (const view of [{ task: { ...task, trial: {} } }, { task, stale: true }, { task, readOnly: true }])
    expect(controls(view)).toEqual([]);
});

test.each(["consumed", "pending", "not-consumed", "refused"])("steer %s sends once and only clears accepted words", async status => {
  const input = { value: "Use this", focus() {} };
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("CSS", { supports: () => true });
  const send = vi.fn(async () => Response.json({ ok: true, data: { status } }));
  vi.stubGlobal("fetch", send);
  const { whoami } = await import("../../../src/console/assets/api.js");
  send.mockResolvedValueOnce(Response.json({ ...OWNER, nativeCsrfToken: "visit" }));
  await whoami();
  vi.stubGlobal("document", { getElementById: () => input });
  const { options } = await import("../../../src/console/assets/chat/server.js");
  send.mockResolvedValueOnce(Response.json({ ok: true, data: { nativeCsrfToken: "visit" } }));
  await options();
  send.mockClear();
  const state = { open: "abcdefgh", chat: { task: { state: "running", taskId: "abcdefgh", revision: 2 } }, files: [] };
  const set = (patch: object) => Object.assign(state, patch);
  const api = { state, set, draw: set };
  await Promise.all([steer(api), steer(api)]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(input.value).toBe(["consumed", "pending"].includes(status) ? "" : "Use this");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Folder work in Chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser?.close(); });

  for (const step of ["yes", "no", "two"]) test("one running task · " + step, () => withLook(browser, async ({ page, answers, console: base }) => {
    const { p, screen } = request(step === "two" ? 2 : 1);
    answers.chat.folder = true;
    const chat = answers.chat.add(["Compare"], { tools: "workspace", provider: "stub", toolsDigest: digest, state: "running",
      approvals: [p], plans: [{ kind: "plan", revision: 1, text: "[completed] Read\n[in_progress] Compare", recordSha256: digest,
        evidence: "committed", scope: "current-record" }] });
    chat.events.push({ kind: "tool", cursor: 2, toolCallId: "r", text: "fs.read", status: "completed", evidence: "committed" });
    chat.view = { ...chat.view, nextCursor: 2 };
    answers.instead = path => path.endsWith("/waiting") ? { status: 200, body: { ok: true, data: screen.waiting } }
      : path.endsWith(screen.id) ? { status: 200, body: screen.record } : false;
    let votes = 0;
    await page.route("**/decide", async route => {
      votes++;
      expect(route.request().postDataJSON()).toEqual({ decision: step === "yes" ? "APPROVE_EXECUTE" : "DENY",
        expectedRequestDigestSha256: screen.record.requestBindingDigestSha256 });
      await route.fulfill({ json: { approval: { approvalRequestId: screen.id, status: step === "yes" ? "APPROVED" : "DENIED" },
        sentence: step === "yes" ? "It can run." : "The action was refused." } });
    });
    await page.goto(base + "/native-tasks?agent=default&task=" + chat.view.taskId);
    await page.waitForURL("**/chat?agent=default&chat=" + chat.view.taskId);
    await page.getByText("Read a file", { exact: true }).waitFor();
    await page.getByText("1 of 2 done · Now: Compare", { exact: true }).click();
    await page.locator('#c-plan li[data-is="now"]').getByText("Compare").waitFor();
    await page.locator(".approval-call-lines").waitFor();
    for (const width of [1440, 1366, 1024, 1920, 720]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.route("**/steer?*", route => route.fulfill({ json: { ok: true, data: { status: "consumed", turn: 1 } } }));
    await page.locator("#c-in").fill("Use December");
    await page.getByRole("button", { name: "Send it now" }).click();
    await page.getByText("The AI took your words into this answer.").waitFor();
    if (step === "two") {
      expect(await page.locator('[data-act="decide"]').count()).toBe(0);
      expect(await page.locator(".c-request a").last().getAttribute("href")).toContain(screen.id);
    } else {
      await page.locator(`[data-act="decide"][data-val="${step}"]`).evaluate(b => { if (b instanceof HTMLButtonElement) { b.click(); b.click(); } });
      await page.getByText(step === "yes" ? "You said yes." : "You said no.").waitFor();
      expect(votes).toBe(1);
    }
  }, { colorScheme: step === "yes" ? "dark" : "light" }));

  test("No, because opens a field that keeps its words over a redraw, and Enter sends them", () => withLook(browser, async ({ page, answers, console: base }) => {
    const { p, screen } = request();
    answers.chat.folder = true;
    const chat = answers.chat.add(["Install it"], { tools: "workspace", provider: "stub", toolsDigest: digest, state: "running", approvals: [p] });
    answers.instead = path => path.endsWith("/waiting") ? { status: 200, body: { ok: true, data: screen.waiting } }
      : path.endsWith(screen.id) ? { status: 200, body: screen.record } : false;
    const sent: unknown[] = [];
    await page.route("**/decide", async route => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { approval: { approvalRequestId: screen.id, status: "DENIED" }, sentence: "It did not run." } });
    });
    await page.goto(base + "/chat?chat=" + chat.view.taskId);
    await page.getByRole("button", { name: "No, because …" }).click();
    const field = page.getByLabel("Why not, or what instead? The AI reads this.");
    expect(await field.evaluate(input => input === document.activeElement)).toBe(true);
    await field.fill("Use pnpm here, not npm");
    chat.events.push({ kind: "tool", cursor: 2, toolCallId: "r", text: "fs.read", status: "completed", evidence: "committed" });
    chat.view = { ...chat.view, nextCursor: 2, updatedAt: chat.view.updatedAt + 1 };
    await page.getByText("Read a file", { exact: true }).waitFor();
    expect(await field.inputValue()).toBe("Use pnpm here, not npm");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await field.press("Enter");
    await page.getByText("You said no.").waitFor();
    expect(sent).toEqual([{ decision: "DENY", reason: "Use pnpm here, not npm", expectedRequestDigestSha256: screen.record.requestBindingDigestSha256 }]);
  }));

  test("a folder starts in Simple with real agent names and no second AI picker", () =>
    withLook(browser, async ({ page, answers, console: base }) => {
      answers.instead = path => path.endsWith("/fleet/inventory") ? { status: 200, body: { ok: true, data: {
        agents: [{ agentId: "default", agentName: "Clinic" }, { agentId: "notes", agentName: "Notes" }], unregistered: []
      } } } : false;
      const url = base + "/chat?chat=new&folder=1";
      await page.goto(url);
      await page.getByRole("link", { name: "Review working rules" }).waitFor();
      expect(await page.locator(".c-start").innerText()).not.toContain("firewall enable");
      answers.chat.folder = true;
      await page.reload();
      await page.locator("#nativeTaskSettingsMore summary").click();
      await page.locator("#c-agent").waitFor();
      expect(await page.locator("#c-agent option").allTextContents()).toEqual(["Clinic", "Notes"]);
      expect(await page.locator("#nativeTaskProvider").isVisible()).toBe(false);
      expect(await page.locator("#nativeTaskSettingsMore").innerText()).not.toMatch(/Check setup|WRITE_HIGH/);
      await page.getByRole("button", { name: "What is in this folder?" }).click();
      expect(await page.locator("#c-in").inputValue()).toContain("List the files");
      await page.locator('[data-act="may"]').click();
      expect(await page.locator("#c-maxTokens").isVisible()).toBe(false);
      expect(await page.getByRole("button", { name: "Use these settings" }).isVisible()).toBe(false);
    }, { colorScheme: "light" }));

  for (const [width, height] of [[1440, 900], [1366, 768], [1024, 768], [1920, 1080], [720, 768]] as const)
    test(`dark folder question at ${width} × ${height} stays above the message box`, () =>
      withLook(browser, async ({ page, answers, console: base }) => {
        await page.setViewportSize({ width, height });
        answers.chat.folder = true;
        const { p, screen } = request();
        const chat = answers.chat.add(["Read the notes. ".repeat(100)], { tools: "workspace", provider: "stub",
          toolsDigest: digest, state: "running", approvals: [p] });
        answers.instead = path => path.endsWith("/waiting") ? { status: 200, body: { ok: true, data: screen.waiting } }
          : path.endsWith(screen.id) ? { status: 200, body: screen.record } : false;
        await page.goto(base + "/chat?chat=" + chat.view.taskId);
        const card = page.locator(".c-request");
        await card.locator(".approval-call-lines").waitFor();
        expect(await card.innerText()).not.toMatch(/high risk|Working folder \./);
        const clear = (selector: string) => page.locator(selector).evaluate(element => {
          const rect = element.getBoundingClientRect();
          const scroll = document.querySelector(".c-scroll")!.getBoundingClientRect();
          const dock = document.querySelector(".c-dock")!.getBoundingClientRect();
          return rect.top >= Math.max(0, scroll.top) && rect.bottom <= Math.min(innerHeight, scroll.bottom, dock.top)
            && rect.left >= 0 && rect.right <= innerWidth;
        });
        await expect.poll(() => clear(".c-request .paper")).toBe(true);
        await expect.poll(() => clear("#main .c-request [data-val=yes]")).toBe(true);
        await card.focus();
        // The lines of the call come first, so that the keyboard can scroll them before it answers.
        for (const name of [/^File report\.md/, /^Yes, once$/, /^No$/]) {
          await page.keyboard.press("Tab");
          expect(await page.locator(":focus").innerText()).toMatch(name);
          await expect.poll(() => clear(":focus")).toBe(true);
        }
        await card.locator(".approval-call-lines code").evaluate(code => { code.textContent = "One more line.\n".repeat(120); });
        await card.evaluate(el => el.scrollIntoView({ block: "start" }));
        await expect.poll(() => clear("#main .c-request [data-val=yes]")).toBe(true);
        await expect.poll(() => clear("#main .c-request [data-val=no]")).toBe(true);
      }, { colorScheme: "dark" }));

  for (const scale of [1, 1.25]) for (const long of [false, true]) {
    test(`the ${long ? "long" : "short"} request starts above the answers at text size ${scale}`, () =>
      withLook(browser, async ({ page, answers, console: base }) => {
        await page.addInitScript(size => {
          document.addEventListener("DOMContentLoaded", () => {
            const style = document.createElement("style");
            style.textContent = ":root { --text: " + size + " !important; }";
            document.head.append(style);
          });
        }, scale);
        answers.chat.folder = true;
        const { p, screen } = request();
        const chat = answers.chat.add(["Read the notes. ".repeat(100)], { tools: "workspace", provider: "stub",
          toolsDigest: digest, state: "running", approvals: [p] });
        const call = { ...screen.record.call, lines: ["New file: notes.md", ...(long ? Array(160).fill("+ Another line") : ["+ Hello."])] };
        answers.instead = path => path.endsWith("/waiting") ? { status: 200, body: { ok: true, data: screen.waiting } }
          : path.endsWith(screen.id) ? { status: 200, body: { ...screen.record, call } } : false;
        await page.goto(base + "/chat?chat=" + chat.view.taskId);
        await page.locator(".c-request .approval-call-lines").waitFor();
        await expect.poll(() => page.evaluate(tall => {
          const at = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          const paper = at(".c-request .paper"), votes = at(".c-vote"), area = at(".c-scroll");
          return paper.top >= area.top - 1 && paper.top < votes.top && votes.bottom <= at(".c-dock").top + 1
            && (tall ? paper.top <= area.top + 50 : paper.bottom <= votes.top + 1);
        }, long)).toBe(true);
        await page.evaluate('import("./assets/look/boxes.js").then(({ toast }) => toast("The file was saved."))');
        await page.locator("#toast").waitFor();
        const note = (await page.locator("#toast").boundingBox())!;
        expect(note.y).toBeCloseTo(88 * scale, 0);
        for (const part of [".c-vote", ".c-bar"]) {
          const box = (await page.locator(part).boundingBox())!;
          expect(note.y + note.height <= box.y || box.y + box.height <= note.y ||
            note.x + note.width <= box.x || box.x + box.width <= note.x).toBe(true);
        }
      }, { viewport: { width: 1440, height: 900 } }));
  }

  test("a rule in Chat has a borderless group and a twenty pixel choice", () =>
    withLook(browser, async ({ page, console: base }) => {
      await page.goto(base + "/chat?chat=new");
      await page.locator("#c-in").waitFor();
      await page.evaluate(`Promise.all([import("./assets/look/boxes.js"), import("./assets/aiRules/view.js")])
        .then(([{ show }, { pagesForm }]) => show(pagesForm("example.org", { on: false, refusal: null }), { label: "Open web pages", look: "c-rule" }))`);
      const group = page.locator(".y-invite fieldset");
      expect(await group.evaluate(el => getComputedStyle(el).borderWidth)).toBe("0px");
      expect(await group.getByRole("checkbox").evaluate(el => [getComputedStyle(el).width, getComputedStyle(el).height])).toEqual(["20px", "20px"]);
    }, { viewport: { width: 1440, height: 900 } }));

  test("a failed check, then an ordinary chat", () => withLook(browser, async ({ page, answers, console: base }) => {
    const chat = answers.chat.add(["Check", "Answer"], { provider: "stub", state: "idle", tools: "workspace", toolsDigest: digest,
      validation: { status: "failed", turn: 1, configSha256: digest, checks: [{ id: "f", status: "failed", title: "Check file",
        callId: null, timedOut: false, exitCode: 1, reason: null, outputEventId: "a" }] },
      validationOutputs: [{ checkId: "f", outputEventId: "a", status: "available", payloadSha256: digest, text: "Missing total",
        redacted: false, truncated: false, bytes: 13 }] });
    await page.goto(base + "/chat?chat=" + chat.view.taskId);
    await page.getByText(/Failed · Exit 1/).waitFor();
    expect(await page.locator("#nativeTaskRefresh").isVisible()).toBe(false);
    await page.getByText("Check output").click();
    await page.getByText("Missing total").waitFor();
    const plain = answers.chat.add(["Hello", "Hello there"]);
    await page.goto(base + "/chat?chat=" + plain.view.taskId);
    await page.getByText("Hello there").waitFor();
    expect(await page.locator(".c-work,.c-plan,.c-request,#nativeTaskRecord").count()).toBe(0);
  }));

  test("the old example needs one explicit yes, no model and no real decision", () => withLook(browser, async ({ page, console: base }) => {
    const writes: [string, string | null][] = [];
    page.on("request", r => { if (r.method() === "POST") writes.push([r.url(), r.postData()]); });
    await page.goto(base + "/native-tasks?agent=clinic&sample=1");
    await page.getByText(/Made-up data. No AI ran/).waitFor();
    await page.getByRole("button", { name: "Yes, once" }).click();
    await page.getByRole("status").filter({ hasText: "You said yes once." }).waitFor();
    await page.getByRole("button", { name: "Start again" }).click();
    await page.getByRole("button", { name: "No", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "You said no. The example shows that no file was created." }).waitFor();
    expect(writes).toEqual([[new URL("/auth/here", base).href, "{}"]]);
  }));
});

test("an eligible starter can review the bound small change while distinct or unavailable starters cannot", () => {
  const { p, screen } = request();
  const q = { ...screen.q, askedBy: { you: true, username: screen.me.username }, canDecide: [screen.me.username] };
  const record = { ...screen.record, request: { ...screen.record.request, initiator: screen.me.userId, requireDistinctUsers: false } };
  const read = { ...screen, q, record };
  const task = { agentId: "default", taskId: "t", revision: 1, approvals: [p] };
  const show = (s: object) => String(requests({ task, stale: false, decisions: { [screen.id]: { ...task, id: screen.id, screen: s } } }));
  expect(show(read)).toContain("Yes, once");
  expect(show(read).match(/can decide\./g)).toHaveLength(1);
  expect(show(read)).toContain("You can decide.");
  expect(show(read)).toContain("A small change. It needs one yes.");
  const paper = { kind: "file", path: "report.md", text: "summary" };
  const preview = (complete: boolean) => show({ ...read, record: { ...record, call: { ...record.call, complete, paper } } });
  expect(preview(true)).toMatch(/<details><summary>The exact call<\/summary>.*&lt;b&gt;summary.*<\/details>/s);
  expect(preview(false)).not.toContain("The exact call");
  expect(show({ ...read, record: { ...record, call: { ...record.call, paper: { kind: "file" } } } })).not.toContain("The exact call");
  expect(show({ ...read, q: { ...q, canDecide: ["someone else"] } })).not.toContain("Yes, once");
  expect(show({ ...read, record: { ...record, request: { ...record.request, requireDistinctUsers: true } } })).not.toContain("Yes, once");
  const high = request(2);
  const highTask = { ...task, approvals: [high.p] };
  const solo = { ...high.screen, q: { ...high.screen.q, askedBy: q.askedBy, you: "only_no", canDecide: [] },
    record: { ...high.screen.record, request: { ...high.screen.record.request, requireDistinctUsers: true } } };
  const soloView = String(requests({ task: highTask, stale: false, decisions: { [solo.id]: { ...highTask, id: solo.id, screen: solo } } }));
  expect(soloView).toContain("Two other people must say yes. Invite someone, or say no and write what the AI shall do instead.");
  expect(soloView).not.toContain("Your yes counts");
  expect(permission(read, { ...p, actionClass: "WRITE_HIGH" }, "default").reason).toContain("changed");
});

test("current eligibility wins over an old shortage and a stale file is visible outside the folded result", () => {
  const stale = "Too few people here may say yes, so it cannot run yet. Invite someone.";
  const enough = shownRequest("apply_patch", ["Delete: x"], { required: 2, available: 2, sentence: stale });
  expect(enough).not.toMatch(/Invite someone|Too few/);
  expect(enough).toMatch(/two people can decide/i);
  const result = String(steps([{ id: "one", text: "apply_patch", status: "failed", output: "The file changed. Ask again." }], true));
  expect(result).toMatch(/role="status">The file changed. Ask again\.<\/p>/);
});

test("the chat list and outcome call attention to pending requests and failures", () => {
  const { p, screen } = request();
  const task = { taskId: "t", agentId: "default", provider: "stub", revision: 1, tools: "workspace", history,
    updatedAt: Date.now(), state: "idle", verification: "not-verified", turnEndReason: "complete" };
  const row = (patch: object, decisions = {}) => String(list({ chats: [{ ...task, ...patch }], names: {}, decisions, open: "t", work: true, archived: false }));
  expect(row({})).not.toContain("Ready for another turn");
  expect(row({ state: "released" })).not.toContain("Ready to continue");
  const waiting = { state: "running", approvals: [p] };
  expect(row(waiting)).toContain("waits for a yes");
  expect(row(waiting, { [screen.id]: { ...task, screen } })).toContain("waits for your yes");
  const shown = (patch: object) => String(record({ task: { ...task, ...patch }, turns: [{}] }));
  const inDetails = /<details class="c-work pro" id="c-record">(?:(?!<\/details>)[\s\S])*<p id="nativeTaskOutcome"/;
  expect(shown({})).toMatch(inDetails);
  for (const issue of [{ verification: "failed" }, { validation: { status: "pending" } }, { state: "failed" }]) {
    expect(shown(issue)).not.toMatch(inDetails);
    expect(shown(issue).split("<details")[0]).toContain('id="nativeTaskOutcome"');
  }
  expect(stepLine({ text: "ls", status: "failed" })).toBe("List files · failed");
  expect(stepLine({ text: "fs.read notes.txt", status: "failed" })).toBe("Read notes.txt · failed");
  expect(stepLine({ text: "bash npm test", status: "cancelled" })).toBe("Run npm test · stopped");
  expect(stepLine({ text: "foo_tool", status: "in_progress" })).toBe("Use foo_tool · in progress");
});

import * as accountApi from "../../../src/console/assets/api.js";
import * as reads from "../../../src/console/assets/hpKit.js";
import { neededActs } from "../../../src/console/assets/chat/needed.js";
import { bringQuestion, questionCard } from "../../../src/console/assets/chat/question.js";

test("only an owner at the last answer can open a site that the fence closed", () => {
  const me = vi.spyOn(accountApi as { getCurrentUser: () => typeof OWNER | null }, "getCurrentUser").mockReturnValue(OWNER);
  const show = (again: boolean, result: string) => String(steps([{ text: "bash npm test", status: "failed",
    output: "amc: blocked a network connection to docs.example.org" + result }], true, "", null, again));
  try {
    expect(show(true, ".")).toContain("Open the site…");
    expect(show(false, ".")).not.toContain("reach-open");
    expect(show(true, " did not resolve.")).not.toContain("c-reach");
    me.mockReturnValue({ ...OWNER, roles: ["OPERATOR"] });
    expect(show(true, ".")).toContain("See which one");
    expect(show(true, ".")).not.toContain("reach-open");
  } finally { me.mockRestore(); }
});

test.each([true, false])("the site list explains why it has no names (checked %s)", async checked => {
  const read = vi.spyOn(reads, "readApi").mockResolvedValue({ checked, sentence: "The signed list does not check out.", wanted: [] });
  const toast = vi.fn(), show = vi.fn(), button = { disabled: false };
  try {
    await neededActs["reach-open"]("", button, { toast, show, me: OWNER, state: { open: "a", chat: { task: { sessionId: "one", revision: 2 } } } });
    expect(read).toHaveBeenCalledWith("/api/v1/fence/reached?session=one");
    expect(toast).toHaveBeenCalledWith(checked ? "There is nothing to open. The site is open already, or AMC keeps addresses like it closed." : "The signed list does not check out.", { stay: true });
    expect(show).not.toHaveBeenCalled();
    expect(button.disabled).toBe(false);
  } finally { read.mockRestore(); }
});

test("a question comes into view once per turn and a reader keeps their place", () => {
  const scrollIntoView = vi.fn(), card = { scrollIntoView, offsetHeight: 40, closest: () => ({ clientHeight: 80 }) };
  const querySelector = vi.fn();
  vi.stubGlobal("document", { querySelector });
  const show = (turn: number, readOnly = false) => {
    const task = { handed: { kind: "question", turn, questions: [{ question: "Which?" }] } };
    const html = String(questionCard({ task, readOnly }));
    querySelector.mockReturnValue(html.includes("c-asks") ? card : null);
    bringQuestion({ open: "notes", chat: { task } });
  };
  show(1, true);
  expect(scrollIntoView).not.toHaveBeenCalled();
  show(1); show(1);
  expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
  card.offsetHeight = 120;
  show(2); show(2);
  expect(scrollIntoView).toHaveBeenCalledTimes(2);
  expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "start" });
  show(2, true);
});

test("Refresh status belongs to the pending message until AMC knows its outcome", async () => {
  const { retryBox } = await import("../../../src/console/assets/chat/admission.js");
  const task = { taskId: "notes", agentId: "default", tools: "workspace", state: "idle", history, turnEndReason: "complete", verification: "not-verified" };
  for (const pending of [true, false]) {
    const inside = String(record({ task, turns: [{}], pending }));
    const outside = String(retryBox({ pending, checking: false, retryReady: false, admissionError: "" }));
    expect((outside + inside).match(/>Refresh status</g)).toHaveLength(1);
    expect(inside.includes('data-act="recheck"')).toBe(!pending);
    expect(outside.includes('data-act="reconcile"')).toBe(pending);
  }
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a short note stands above the message field when no decision waits", async () => {
  const browser = await startBrowser();
  try {
    await withLook(browser, async ({ page, answers, console: base }) => {
      const chat = answers.chat.add(["Compare", "Done."]);
      await page.goto(base + "/chat?chat=" + chat.view.taskId);
      await page.locator("#c-in").waitFor();
      await page.evaluate('import("./assets/look/boxes.js").then(({ toast }) => toast("The file was saved.", { stay: true }))');
      await page.locator("#toast").waitFor();
      await expect.poll(() => page.evaluate(() => {
        const note = document.querySelector("#toast")!.getBoundingClientRect(), top = document.querySelector(".c-dock")!.getBoundingClientRect().top;
        return note.bottom <= top && top - note.bottom <= 16;
      })).toBe(true);
    }, { viewport: { width: 1440, height: 900 } });
  } finally { await browser.close(); }
}, BUSY_MAC);

test.each(["MacIntel", "Linux x86_64"])("the step shortcut on %s toggles the last group and yields to an open dialog", async platform => {
  vi.resetModules();
  vi.stubGlobal("navigator", { platform });
  const { pressed } = await import("../../../src/console/assets/look/keys.js");
  const { workActs } = await import("../../../src/console/assets/chat/workSeen.js");
  const first = { open: false }, last = { open: false, firstElementChild: { scrollIntoView: vi.fn() } };
  let dialog = false;
  vi.stubGlobal("document", { body: { dataset: { page: "chat" } }, createElement: () => ({ dataset: {} }),
    querySelector: (selector: string) => selector === "dialog[open]" ? dialog : selector.startsWith("details.c-work") ? last : null,
    querySelectorAll: () => [first, last] });
  const event = { key: "o", ctrlKey: true, altKey: platform !== "MacIntel", preventDefault: vi.fn() };
  const say = vi.fn();
  for (const opened of [true, false]) {
    expect(pressed(event)?.dataset.act).toBe("show-work");
    workActs["show-work"]("", null, { say });
    expect(last.open).toBe(opened);
    expect(first.open).toBe(false);
    expect(say).toHaveBeenLastCalledWith(opened ? "The steps are open." : "The steps are closed.");
  }
  dialog = true;
  expect(pressed(event)).toBeNull();
  expect(last.firstElementChild.scrollIntoView).toHaveBeenCalledTimes(2);
});

describe("the evidence in a chat record", () => {
  const state = { verification: "failed" as const, verificationStoreHead: "first", pinOnlyMessage: "Confirm the signing key.", error: null };
  const show = (notice: object, readOnly = false) => {
    const task = { taskId: "t", agentId: "default", provider: "stub", revision: 1, tools: "workspace", history,
      sessionId: "s", updatedAt: 1, state: "closed", verification: state.verification, turnEndReason: "complete", ...notice };
    return String(record({ task, turns: [{}], readOnly }));
  };

  test.each([true, false])("a newer record offers another check only to someone who can run it, read only %s", async readOnly => {
    const { verificationNotice } = await import("../../../src/studio/nativeTaskVerdict.js");
    const text = show(verificationNotice(state, "second"), readOnly);
    expect(text).toContain("Newer records came after the last check.");
    expect(text.includes("Choose “Verify evidence” in the menu of this chat to check again.")).toBe(!readOnly);
  });

  test("a second reason stays beside the request to check again", async () => {
    const { verificationNotice } = await import("../../../src/studio/nativeTaskVerdict.js");
    const text = show(verificationNotice({ ...state, error: "The record is incomplete." }, "second"));
    expect(text).toContain("The record is incomplete. Refresh the record and verify it again before trusting the signing key.");
    expect(text).not.toContain("Newer records came after the last check.");
  });

  test("the record explains when the signing key alone needs confirmation", async () => {
    const { verificationNotice } = await import("../../../src/studio/nativeTaskVerdict.js");
    const notice = verificationNotice(state, "first");
    expect(notice.verificationReason).toBe("MONITOR_PIN_REQUIRED");
    expect(show(notice)).toContain("Nobody has confirmed whose key signed it.");
    expect(show(notice)).toContain(state.pinOnlyMessage);
  });
});

test("the step, chat list and matching search result name the folder the agent read", async () => {
  const { turnsOf } = await import("../../../src/console/assets/chat/turns.js");
  const task = { taskId: "one", agentId: "default", provider: "stub", revision: 1, tools: "workspace", history,
    updatedAt: Date.now(), state: "idle", title: "First", turnEndReason: "complete" };
  const events = [{ kind: "user", text: "Look" }, { kind: "tool", toolCallId: "look", text: "folder_read" },
    { kind: "tool-update", toolCallId: "look", text: "another folder", status: "completed", readFolder: "<Prices>" }];
  const line = turnsOf(events, task)[0].steps[0];
  expect(stepLine(line)).toBe("Read in <Prices>");
  expect(String(steps([line], true))).toContain("<bdi data-named>Read in &lt;Prices&gt;</bdi>");
  expect(stepLine({ ...line, readFolder: undefined })).toBe("Read in another folder");
  const hit = { number: "one", name: "First", at: task.updatedAt, line: "Look" };
  const state = { agent: "default", open: "one", chat: { task, events }, names: {}, chats: [task], decisions: {}, work: true, archived: false,
    said: { words: "Look", hits: [{ ...hit, readFolder: "<Prices>" }, { ...hit, number: "two" }, { ...hit, agentId: "another" }] } };
  const page = String(list(state));
  expect(page.match(/<small>Read in <bdi data-named>&lt;Prices&gt;<\/bdi><\/small>/g)).toHaveLength(2);
  expect(page).not.toContain("<Prices>");
  expect(String(list({ ...state, chat: null, said: { hits: [hit] } }))).not.toContain("Prices");
  const other = { ...state, open: "new", chat: null, readFolders: { one: "Garden" },
    said: { words: "Look", hits: [{ ...hit, readFolder: "Garden" }, { ...hit, number: "two" }] } };
  expect(String(list(other)).match(/<bdi data-named>Garden<\/bdi>/g)).toHaveLength(2);
});
