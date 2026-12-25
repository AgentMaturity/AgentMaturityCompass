/** The banner of the pages in the old frame shows a stop whatever else the page could or could not read. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { observeStops } from "../../src/console/assets/look/stops.js";

const app = readFileSync(join(process.cwd(), "src/console/assets/app.js"), "utf8");
const source = app.slice(app.indexOf('let stopLine = "";'), app.indexOf("async function ensureAuthenticated()"));
const clear = { active: false, kills: [], unverifiable: 0 };
const stopped = { ...clear, active: true, kills: [{ scope: { kind: "workspace", id: "workspace" }, mode: "stop_all",
  reason: "review <b>invoices</b>", issuedBy: "Ann", issuedTs: 0, signature: "signed" }] };

/** innerHTML is enough of a page here: the banner only ever writes it and looks for its own first line. */
function banner() {
  let html = "", line = "";
  return { hidden: true,
    get innerHTML() { return html.replace(/<div id="stopLine">.*?<\/div>(?=\s*<strong|\s*<p|\s*$)/s, `<div id="stopLine">${line}</div>`); },
    set innerHTML(value: string) { html = value; line = /<div id="stopLine">(.*?)<\/div>(?=\s*<strong|\s*<p|\s*$)/s.exec(value)?.[1] ?? ""; },
    querySelector: () => html.includes('id="stopLine"') ? {
      get textContent() { return line.replace(/<[^>]*>/g, ""); }, set innerHTML(value: string) { line = value; } } : null };
}

function page(read: (path: string) => Promise<unknown>) {
  const bannerEl = banner(), events: ((event: { type: string }) => void)[] = [];
  const context = vm.createContext({ bannerEl, observeStops, apiGet: read, navigationPending: () => false, waitForPage: async () => true,
    subscribeOrgSse: (handler: (event: { type: string }) => void) => { events.push(handler); },
    withConsolePath: (path: string) => path, htmlEscape: (text: string) => text.replace(/</g, "&lt;"),
    fetch: async () => ({ json: async () => ({ studio: { running: true, currentAgent: "default" } }) }) });
  vm.runInContext(source, context);
  return { bannerEl, change: () => { for (const tell of events) tell({ type: "KILL_SWITCH_RELEASED" }); },
    watch: context.watchStops as (agent: string) => void, refresh: context.refreshUnifiedBanner as () => Promise<void> };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

test("a stop stays in sight when every other read of the banner fails", async () => {
  let kills: unknown = stopped;
  const p = page(async path => {
    if (path === "/api/v1/runtime/kill-switch") return { data: kills };
    if (path.startsWith("/api/v1/fleet/freeze/status")) return { data: { agentId: "default", incidents: [], incidentIds: [] } };
    throw new Error("the signed log does not check out");
  });
  p.watch("default");
  await vi.advanceTimersByTimeAsync(0);
  expect(p.bannerEl.innerHTML).toContain("Everything that AMC controls is stopped. Ann did this");
  expect(p.bannerEl.hidden).toBe(false);
  await p.refresh();
  expect(p.bannerEl.innerHTML).toContain("Offline Snapshot");
  expect(p.bannerEl.innerHTML).toContain("Everything that AMC controls is stopped. Ann did this");
  expect(p.bannerEl.innerHTML).toContain("review &lt;b>invoices");
  kills = clear;
  p.change();
  await vi.advanceTimersByTimeAsync(0);
  expect(p.bannerEl.innerHTML).toContain("Offline Snapshot");
  expect(p.bannerEl.innerHTML).not.toContain("is stopped");
});

test("a slow older paint of the banner never puts a calm answer over a newer stop", async () => {
  let release!: () => void, kills: unknown = clear;
  const slow = new Promise<void>(done => { release = done; });
  const p = page(async path => {
    if (path === "/api/v1/runtime/kill-switch") return { data: kills };
    if (path.startsWith("/api/v1/fleet/freeze/status")) return { data: { agentId: "default", incidents: [], incidentIds: [] } };
    await slow;
    throw new Error("offline");
  });
  p.watch("default");
  const older = p.refresh();
  await vi.advanceTimersByTimeAsync(0);
  kills = stopped;
  p.change();
  await vi.advanceTimersByTimeAsync(0);
  release();
  await older;
  expect(p.bannerEl.innerHTML).toContain("Everything that AMC controls is stopped.");
});
