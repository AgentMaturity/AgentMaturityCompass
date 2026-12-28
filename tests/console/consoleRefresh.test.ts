/**
 * The console views agree after a task, an approval and a refresh without a manual reload, using the refresh paths the
 * console already has: the org event stream, the task page's own reads, page load and a page restored from the
 * back-forward cache.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, test, vi } from "vitest";
import { approvalTileRefresher, reloadsWhenRestored, reloadWhenRestored } from "../../src/console/assets/consoleRefresh.js";

const app = readFileSync("src/console/assets/app.js", "utf8");
const api = readFileSync("src/console/assets/api.js", "utf8");
const native = readFileSync("src/console/assets/nativeTasks.js", "utf8");
/** A top-level declaration up to its closing brace at column `indent`. */
const bodyOf = (source: string, signature: string, indent = ""): string => {
  const start = source.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  const end = `\n${indent}}\n`;
  return source.slice(start, source.indexOf(end, start) + end.length);
};

test("a genuine outage triggers one shared probe but navigation cancellation starts none", async () => {
  vi.useFakeTimers();
  try {
    const page = new EventTarget();
    const reportNoAnswer = vi.fn();
    const context = vm.createContext({
      window: page, setTimeout, clearTimeout, reportNoAnswer, Date,
      fetch: vi.fn().mockRejectedValue(new TypeError("Load failed")),
      withBase: (path: string) => path, buildHeaders: () => ({}), startReady: null
    });
    vm.runInContext(api.slice(api.indexOf("let leaving ="), api.indexOf("const state =")) +
      bodyOf(api, "function navigationPending(") + bodyOf(api, "async function requestOnce("), context);
    const lost = () => expect(context.requestOnce("/auth/me")).rejects.toThrow("Load failed");
    await lost();
    await vi.advanceTimersByTimeAsync(10);
    page.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(500);
    expect(reportNoAnswer).not.toHaveBeenCalled();
    page.dispatchEvent(new Event("pageshow"));
    await Promise.all([lost(), lost()]);
    await vi.advanceTimersByTimeAsync(500);
    expect(reportNoAnswer).toHaveBeenCalledTimes(1);
    expect(reportNoAnswer).toHaveBeenLastCalledWith(undefined, undefined, false);
    context.fetch.mockRejectedValueOnce(new DOMException("Time up", "TimeoutError"));
    await expect(context.requestOnce("/auth/me")).rejects.toThrow("Time up");
    await vi.advanceTimersByTimeAsync(500);
    expect(reportNoAnswer).toHaveBeenLastCalledWith(undefined, undefined, true);
    reportNoAnswer.mockClear();
    // A reload can cancel API calls while the server is still preparing the next document.
    page.dispatchEvent(new Event("beforeunload"));
    await Promise.all([lost(), lost()]);
    await vi.advanceTimersByTimeAsync(480);
    expect(context.navigationPending()).toBe(true);
    expect(reportNoAnswer).not.toHaveBeenCalled();
    page.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(1800);
    expect(context.navigationPending()).toBe(true);
    expect(reportNoAnswer).not.toHaveBeenCalled();
    page.dispatchEvent(new Event("pageshow"));
    // If navigation is cancelled, connectivity checks must still recover.
    page.dispatchEvent(new Event("beforeunload"));
    await lost();
    await vi.advanceTimersByTimeAsync(2200);
    expect(context.navigationPending()).toBe(false);
    expect(reportNoAnswer).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

test("Home defers follow-up reads while leaving and resumes only if the page stays", async () => {
  vi.useFakeTimers();
  try {
    const page = new EventTarget();
    const request = vi.fn().mockResolvedValue({ data: { ok: true, data: "ready" } });
    const context = vm.createContext({ window: page, setTimeout, clearTimeout, request, Date, DOMException });
    vm.runInContext(api.slice(api.indexOf("let leaving ="), api.indexOf("const state =")) +
      bodyOf(api, "function navigationPending(") + bodyOf(api, "async function waitForPage(") +
      bodyOf(api, "async function apiGet(") + bodyOf(api, "async function apiNativeRequest("), context);
    page.dispatchEvent(new Event("beforeunload"));
    const follow = context.apiGet("/agents/default/status");
    const review = context.apiNativeRequest("/api/v1/a4/projects");
    await vi.advanceTimersByTimeAsync(400);
    expect(request).not.toHaveBeenCalled();
    // The browser stayed on this page.
    await vi.advanceTimersByTimeAsync(1200);
    await expect(follow).resolves.toEqual({ ok: true, data: "ready" });
    await expect(review).resolves.toEqual("ready");
    expect(request).toHaveBeenCalledTimes(2);
    page.dispatchEvent(new Event("beforeunload"));
    const stopped = expect(context.apiGet("/api/v1/evidence/sessions")).rejects.toMatchObject({ name: "AbortError" });
    page.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(2100);
    await stopped;
    expect(request).toHaveBeenCalledTimes(2);
    page.dispatchEvent(new Event("pageshow"));
    await expect(context.apiGet("/status")).resolves.toEqual({ ok: true, data: "ready" });
    expect(request).toHaveBeenCalledTimes(3);

    // A slow destination is still loading after the old 1.5s deadline.
    page.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const checking = context.apiGet("/auth/me");
    await vi.advanceTimersByTimeAsync(12_000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(context.navigationPending()).toBe(true);
    for (const event of ["focus", "keydown", "pointerdown"]) page.dispatchEvent(new Event(event));
    await vi.advanceTimersByTimeAsync(2000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(context.navigationPending()).toBe(true);
    page.dispatchEvent(new Event("pageshow"));
    await expect(checking).resolves.toEqual({ ok: true, data: "ready" });
    expect(request).toHaveBeenCalledTimes(4);

    // A browser prompt may leave this page active without a focus change.
    const canceled = new Event("beforeunload", { cancelable: true });
    page.addEventListener("beforeunload", event => event.preventDefault(), { once: true });
    page.dispatchEvent(canceled);
    const resumed = context.apiGet("/auth/me");
    await vi.advanceTimersByTimeAsync(1600);
    await expect(resumed).resolves.toEqual({ ok: true, data: "ready" });
    expect(request).toHaveBeenCalledTimes(5);
  } finally { vi.useRealTimers(); }
});


describe("org event stream", () => {
  function stream() {
    const listeners = new Map<string, (event: { data: string }) => void>();
    let opened = 0;
    const page = new EventTarget(), close = vi.fn();
    class FakeEventSource {
      constructor() { opened += 1; }
      close = close;
      addEventListener(type: string, fn: (event: { data: string }) => void) { listeners.set(type, fn); }
    }
    const context = vm.createContext({ EventSource: FakeEventSource, window: page, orgEventsPath: () => "/events/org" });
    const start = app.indexOf("let orgEventStream = null;");
    vm.runInContext(app.slice(start, app.indexOf("\n}\n", app.indexOf("function subscribeOrgSse(", start)) + 3), context);
    const subscribe = context.subscribeOrgSse as (fn: (event: { type: string }) => void, key?: string) => void;
    const send = (type: string) => listeners.get(type)!({ data: JSON.stringify({ type }) });
    return { context, subscribe, send, opened: () => opened, close, page, resumeOrgSse: context.resumeOrgSse as () => void };
  }

  test.each([
    ["industrypacks", true, true], ["home", true, false], ["approvals", true, false], ["industrypacks", false, false]
  ] as const)("a restored %s page waits for the session (%s) before reconnecting (%s)", async (viewName, signedIn, resume) => {
    const { subscribe, send, opened, page, close, resumeOrgSse } = stream();
    const view = vi.fn(), count = vi.fn(), reload = vi.fn();
    const win = Object.assign(page, { location: { reload }, document: { body: { style: { display: "" } } } });
    reloadWhenRestored({ page: viewName, userId: "owner", currentUser: () => ({ userId: "owner" }),
      signedIn: async () => signedIn, onResume: resumeOrgSse }, win as unknown as Window & typeof globalThis);
    subscribe(view);
    const show = () => page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    page.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
    expect(close).toHaveBeenCalledTimes(1);
    subscribe(count, "count");
    send("APPROVAL_DENIED");
    expect(view).not.toHaveBeenCalled();
    show();
    show();
    expect(opened()).toBe(1);
    expect(win.document.body.style.display).toBe("none");
    await Promise.resolve();
    expect(reload).toHaveBeenCalledTimes(resume ? 0 : 1);
    expect(opened()).toBe(resume ? 2 : 1);
    send("APPROVAL_DENIED");
    for (const update of [view, count]) expect(update).toHaveBeenCalledTimes(resume ? 1 : 0);
  });

  test("inline sign-in after restoring the sign-in form starts only the new session's updates", async () => {
    const { context, subscribe, send, opened, page } = stream();
    const old = vi.fn(), current = vi.fn();
    subscribe(old);
    page.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
    page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(opened()).toBe(1);
    Object.assign(context, { page: "home", renderPage: async () => subscribe(current, "approvalsTile") });
    await vm.runInContext(bodyOf(app, "async function afterSignIn()") + "\nafterSignIn()", context);
    expect(opened()).toBe(2);
    send("APPROVAL_DENIED");
    expect(current).toHaveBeenCalledTimes(1);
    expect(old).not.toHaveBeenCalled();
  });

  test("two subscribers on one page both receive an approval event, over one stream", () => {
    const { subscribe, send, opened } = stream();
    const page = vi.fn(), tile = vi.fn();
    subscribe(page);
    subscribe(tile, "approvalsTile");
    send("APPROVAL_QUORUM_MET");
    expect(page).toHaveBeenCalledWith({ type: "APPROVAL_QUORUM_MET" });
    expect(tile).toHaveBeenCalledWith({ type: "APPROVAL_QUORUM_MET" });
    expect(opened()).toBe(1);
  });

  test("a view that subscribes again on each redraw replaces its handler instead of adding one", () => {
    const { subscribe, send } = stream();
    const first = vi.fn(), again = vi.fn();
    subscribe(first);
    subscribe(again);
    send("APPROVAL_DENIED");
    expect(first).not.toHaveBeenCalled();
    expect(again).toHaveBeenCalledTimes(1);
  });
});

describe("Home 'Waiting for you' tile", () => {
  function counter(navigation: string) {
    const kept = JSON.stringify({ user: "owner-1", agent: "default", at: Date.now(), count: 3 });
    const context = vm.createContext({
      state: { me: { userId: "owner-1", roles: ["OWNER"] } }, APPROVER_ROLES: ["APPROVER", "OWNER", "AUDITOR"], PENDING_KEY: "amc-pending-approvals", pending: null,
      URLSearchParams, window: { location: { search: "" } }, sessionStorage: { getItem: () => kept, setItem: () => {} },
      performance: { getEntriesByType: (type: string) => (type === "navigation" ? [{ type: navigation }] : []) },
      countPending: async () => 7
    });
    vm.runInContext(bodyOf(api, "export function pendingApprovalCount()").replace("export function", "function"), context);
    return context.pendingApprovalCount as () => Promise<number | null>;
  }

  test("a reload asks Studio again instead of showing the count kept in this tab", async () => {
    expect(await counter("reload")()).toBe(7);
  });

  test("moving between pages still uses the count kept for a minute", async () => {
    expect(await counter("navigate")()).toBe(3);
  });

  test("an approval event drops the kept count and redraws the tile; other events change nothing", async () => {
    const node = { innerHTML: "old" };
    const forget = vi.fn();
    const handler = approvalTileRefresher({ forget, count: async () => 0, draw: (count: number | null) => { node.innerHTML = `waiting ${count}`; } });
    await handler({ type: "ORG_SCORECARD_UPDATED" });
    expect([forget.mock.calls.length, node.innerHTML]).toEqual([0, "old"]);
    await handler({ type: "APPROVAL_QUORUM_MET" });
    expect([forget.mock.calls.length, node.innerHTML]).toEqual([1, "waiting 0"]);
  });
});

describe("a page restored from the back-forward cache", () => {
  type Me = { userId: string; roles?: string[] } | null;
  /** A window and a session check; `signedIn` answers as Studio would, and every step is logged in order. */
  function restore(page: string, drawnFor: string | null, now: { session: boolean | "fails"; me: Me }) {
    const log: string[] = [];
    const listeners: Array<(event: { persisted: boolean }) => Promise<void> | void> = [];
    const style = { display: "" };
    const hidden: typeof listeners = [];
    const win = {
      addEventListener: (type: string, fn: (event: { persisted: boolean }) => Promise<void> | void) => (type === "pagehide" ? hidden : listeners).push(fn),
      location: { reload: vi.fn(() => log.push("reload")) },
      document: { body: { style: new Proxy(style, { set: (target, key, value) => { log.push(`display=${value}`); return Reflect.set(target, key, value); } }) } }
    };
    let me: Me = drawnFor ? { userId: drawnFor } : null;
    const signedIn = async () => {
      log.push(`session check (shown: ${style.display || "shown"})`);
      if (now.session === "fails") throw new Error("network down");
      me = now.me;
      return now.session;
    };
    const watch = () => reloadWhenRestored({ page, userId: drawnFor, signedIn, currentUser: () => me }, win as unknown as Window & typeof globalThis);
    watch();
    const fire = async (persisted: boolean) => { for (const fn of listeners) await fn({ persisted }); };
    return { log, listeners, watch, fire, style, reload: win.location.reload, hide: () => hidden.forEach(fn => fn({ persisted: true })) };
  }

  test("with no session, a restored page reloads, even one that keeps unsent input", async () => {
    for (const page of ["industrypacks", "native-tasks"]) {
      const view = restore(page, "owner-1", { session: false, me: null });
      await view.fire(true);
      expect(view.reload, page).toHaveBeenCalledTimes(1);
    }
  });

  test("a session check that fails reloads", async () => {
    const view = restore("industrypacks", "owner-1", { session: "fails", me: null });
    await view.fire(true);
    expect(view.reload).toHaveBeenCalledTimes(1);
  });

  test("the same person on a page that keeps input gets the page back as it was", async () => {
    const view = restore("industrypacks", "owner-1", { session: true, me: { userId: "owner-1" } });
    await view.fire(true);
    expect(view.reload).not.toHaveBeenCalled();
    expect(view.style.display).toBe("");
  });

  test("the same person on a view of task and approval state gets fresh data", async () => {
    const view = restore("home", "owner-1", { session: true, me: { userId: "owner-1" } });
    await view.fire(true);
    expect(view.reload).toHaveBeenCalledTimes(1);
  });

  test("a cached draft is hidden before navigation away and shown only after authentication", async () => {
    const view = restore("a4", "owner-1", { session: true, me: { userId: "owner-1" } });
    view.hide();
    expect(view.style.display).toBe("none");
    await view.fire(true);
    expect(view.style.display).toBe("");
    expect(view.reload).not.toHaveBeenCalled();
  });

  test("a missing identity or changed roles cannot recover the old draft", async () => {
    for (const view of [
      restore("a4", null, { session: true, me: null }),
      restore("a4Project", "owner-1", { session: true, me: { userId: "owner-1", roles: ["VIEWER"] } })
    ]) {
      await view.fire(true);
      expect(view.reload).toHaveBeenCalledTimes(1);
      expect(view.style.display).toBe("none");
    }
  });

  test("a different person signed in reloads a page that keeps input", async () => {
    const view = restore("industrypacks", "owner-1", { session: true, me: { userId: "someone-else" } });
    await view.fire(true);
    expect(view.reload).toHaveBeenCalledTimes(1);
  });

  test("a page shown that was not restored from the cache is left alone", async () => {
    const view = restore("industrypacks", "owner-1", { session: false, me: null });
    await view.fire(false);
    expect(view.log).toEqual([]);
  });

  test("registers one listener however often a page is drawn", () => {
    const view = restore("home", "owner-1", { session: true, me: { userId: "owner-1" } });
    view.watch();
    view.watch();
    expect(view.listeners).toHaveLength(1);
  });

  test("hides the page before it asks who is signed in", async () => {
    const view = restore("industrypacks", "owner-1", { session: false, me: null });
    await view.fire(true);
    expect(view.log).toEqual(["display=none", "session check (shown: none)", "reload"]);
  });

  test("only the views that show task and approval state reload; a page holding unsent input keeps it", () => {
    for (const page of ["home", "runtime", "evidence", "approvals", "agent", "fleet"]) expect(reloadsWhenRestored(page), page).toBe(true);
    for (const page of ["native-tasks", "industrypacks", "users", "budgets"]) expect(reloadsWhenRestored(page), page).toBe(false);
  });
});

describe("Your tasks on the task page", () => {
  test("when the selected task's run ends, the list is read once more so every row is current", () => {
    const list = vi.fn(async () => true);
    const context = vm.createContext({
      task: { taskId: "task-1", agentId: "default", state: "running", archived: false }, tasks: [], selectedAgent: "default",
      ACTIVE: new Set(["starting", "running", "cancel-requested", "releasing", "verifying"]), taskView: (view: unknown) => view,
      updateUrl: () => {}, el: () => ({ checked: false }), confirmSubmission: () => {}, project: () => {}, list, showError: () => {}
    });
    const predicate = native.split("\n").find(line => line.startsWith("const stoppedExample ="));
    expect(predicate).toBeDefined();
    vm.runInContext(predicate + "\n" + bodyOf(native, "function receive(view) {", "  "), context);
    const receive = context.receive as (view: unknown) => void;
    receive({ taskId: "task-1", agentId: "default", state: "running", archived: false });
    expect(list).not.toHaveBeenCalled();
    receive({ taskId: "task-1", agentId: "default", state: "idle", archived: false });
    expect(list).toHaveBeenCalledTimes(1);
    receive({ taskId: "task-1", agentId: "default", state: "idle", archived: false });
    expect(list).toHaveBeenCalledTimes(1);
    // The user opened another task. A late update for the old selection must not change the new one.
    context.task = null;
    const pending = { taskId: "task-2", agentId: "default", state: "starting", archived: false, trial: { approvedPlan: {} } };
    receive({ ...pending, pendingExampleStart: true });
    expect(() => receive({ ...pending, taskId: "task-1" })).toThrow(/identity changed/);
    expect(context.tasks.map((row: { taskId: string }) => row.taskId)).toContain("task-2");
    receive({ ...pending, pendingExampleStart: false, state: "closed" });
    expect(context.tasks.map((row: { taskId: string }) => row.taskId)).not.toContain("task-2");
  });
});

describe("where app.js wires the refresh paths", () => {
  test("every signed-in page checks the session when restored from the back-forward cache", () => {
    expect(bodyOf(app, "async function renderPage()")).toContain("reloadWhenRestored({ page, userId: getCurrentUser()?.userId ?? null, signedIn: ensureAuthenticated, currentUser: getCurrentUser, onResume: resumeOrgSse });");
  });

  test("Home subscribes its approvals tile to the org event stream only for a person who has a count", () => {
    const home = bodyOf(app, "async function renderHome()");
    expect(home).toMatch(/if \(firstCount !== null\) subscribeOrgSse\(approvalTileRefresher\(/);
    expect(home).toContain('"approvalsTile")');
    expect(home, "the nav Approvals badge shows the same fresh count as the tile").toMatch(/draw: \(count\) => \{[^}]*setNavBadge\(document, "\.\/approvals", count\);/);
  });
});

test("PATCH sends the resolution through the shared request and returns the envelope", async () => {
  const request = vi.fn().mockResolvedValue({ data: { ok: true, data: { state: "RESOLVED" } } });
  const ctx = vm.createContext({ request });
  vm.runInContext(bodyOf(api, "async function apiPatch("), ctx);
  const body = { resolution: "The check passed." };
  expect(await ctx.apiPatch("/api/v1/incidents/report", body)).toEqual({ ok: true, data: { state: "RESOLVED" } });
  expect(request).toHaveBeenCalledWith("/api/v1/incidents/report", expect.objectContaining({ method: "PATCH", body }));
});

test("approval badges accept only positive integer counts", async () => {
  const { setNavBadge } = await import("../../src/console/assets/shell.js");
  const insertAdjacentHTML = vi.fn();
  const doc = { querySelector: () => ({ querySelector: () => null, insertAdjacentHTML }) };
  for (const count of [null, 0, -1, "2", 1.5, ["3"]]) setNavBadge(doc, "./approvals", count);
  expect(insertAdjacentHTML).not.toHaveBeenCalled();
  setNavBadge(doc, "./approvals", 52);
  expect(insertAdjacentHTML).toHaveBeenCalledWith("beforeend", expect.stringContaining("50+"));
});
