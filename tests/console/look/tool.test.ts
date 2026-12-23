/// <reference types="node" />
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { banner, facts, freeze, names, tools } from "./toolData.js";
import { FakeDocument, FakeElement } from "../fakeDom.js";
// Only the DOM operations missing from the console stand-in. Layout is covered by toolBrowser.
class ToolElement extends FakeElement {
  get parentNode() { return this.parent; }
  get parentElement() { return this.parent; }
  get firstChild() { return this.children[0] ?? null; }
  get value() { return this.getAttribute("value") ?? this.textContent; }
  set value(value: string) { this.setAttribute("value", value); }
  getClientRects() { return []; }
  before(node: FakeElement) { this.parent!.insertBefore(node, this); }
  prepend(node: FakeElement) { this.insertBefore(node, this.firstChild); }
  append(...nodes: (string | FakeElement)[]) {
    for (const node of nodes) this.appendChild(typeof node === "string" ? this.ownerDocument.createText(node) : node);
  }
  replaceChildren(...nodes: FakeElement[]) { this.textContent = ""; this.append(...nodes); }
  close() { this.open = false; }
  closest(selector: string): FakeElement | null {
    return selector.split(",").some(s => this.matches(s)) ? this : (this.parent as ToolElement | null)?.closest(selector) ?? null;
  }
  override insertAdjacentHTML(position: "beforeend" | "afterbegin" | "beforebegin", html: string) {
    if (position === "beforeend") return super.insertAdjacentHTML(position, html);
    const fragment = this.ownerDocument.el("div");
    fragment.innerHTML = html;
    for (const child of [...fragment.children]) {
      if (position === "afterbegin") this.prepend(child);
      else this.before(child);
    }
  }
  override setAttribute(key: string, value: string) {
    super.setAttribute(key, value);
    if (key.startsWith("data-")) this.dataset[key.slice(5)] = value;
  }
  override matches(selector: string): boolean {
    if (selector.includes(",")) return selector.split(",").some(s => this.matches(s));
    const attr = /\[([\w-]+)="([^"]+)"\]/.exec(selector);
    if (attr) return this.getAttribute(attr[1]!) === attr[2] && super.matches(selector.replace(attr[0], ""));
    const negative = /:not\(\[([\w-]+)\]\)/.exec(selector);
    if (negative) return !this.hasAttribute(negative[1]!) && super.matches(selector.replace(negative[0], ""));
    return super.matches(selector);
  }
}
class ToolDocument extends FakeDocument {
  override createText(text: string) { return this.el("#text", {}, text); }
  override createElement(tag: string) { return new ToolElement(this, tag); }
  createElementNS(_ns: string, tag: string) { return this.createElement(tag); }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function open(page: string, me: object | null = { userId: "reader", username: "Reader", roles: ["VIEWER"] }) {
  vi.resetModules();
  vi.useFakeTimers();
  const doc = new ToolDocument();
  const events = new EventTarget();
  const location = new URL("http://localhost/console/" + page);
  const asked: string[] = [];
  Object.assign(doc.body.dataset, { page, look: "new" });
  Object.assign(doc, { head: doc.el("head"), documentElement: doc.el("html"), location, addEventListener: events.addEventListener.bind(events) });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", Object.assign(events, { location }));
  vi.stubGlobal("location", location);
  vi.stubGlobal("navigator", { platform: "Mac", onLine: true });
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  vi.stubGlobal("matchMedia", () => ({ addEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal("reportError", (error: Error) => { throw error; });
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    return Response.json(path === "/auth/me" ? me ?? { error: "missing or invalid token" } : facts[path.split("?")[0]!] ?? {},
      { status: me ? 200 : 401 });
  });
  return { doc, events, asked };
}

test("the frame keeps the tool's own elements through sign-in and removes them when the visit ends", async () => {
  const { doc, events, asked } = open("ops");
  doc.body.innerHTML = '<main id="main"><div class="page"><div id="app">Private</div></div></main>';
  const app = doc.getElementById("app");
  const { start } = await import("../../../src/console/assets/look/frame.js");
  const load = vi.fn(async () => ({}));
  await start({ page: "ops", title: "Maintenance", keep: true, load, mount: undefined, render: undefined, subscribe: undefined });
  expect(load).toHaveBeenCalledOnce();
  expect(asked.filter(path => path === "/auth/me")).toHaveLength(1);
  expect(doc.getElementById("app")).toBe(app);
  events.dispatchEvent(new Event("amc-session-ended"));
  expect(doc.body.textContent).not.toContain("Private");
  expect(doc.getElementById("shellNotice")?.textContent).toContain("signed out");
});

test.each(names)("%s opens in place with one sign-in and only its own reads and the shared checks", async page => {
  const { doc, events, asked } = open(page);
  const file = readFileSync(`src/console/pages/${page}.html`, "utf8");
  expect(file).toContain(`data-look="new" data-page="${page}"`);
  expect(file).not.toMatch(/<nav|stylesheet" href="(?!\.\/assets\/look\/)/);
  doc.body.innerHTML = file.split(/<body[^>]*>/)[1]!.split("</body>")[0]!;
  const app = doc.getElementById("app")!;
  const ids = vi.spyOn(doc, "getElementById");
  const script = file.match(/type="module" src="\.\/assets\/(\w+)\.js"/)![1]!;
  await import(`../../../src/console/assets/${script}.js`);
  events.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => {
    expect(app.querySelector(".card")).toBeTruthy();
    expect(app.querySelector("[aria-busy]")).toBeNull();
    expect(app.textContent).not.toMatch(/undefined|NaN|\[object Object\]/);
    expect(doc.querySelector(".back")?.textContent).toBe("All tools");
  }, { timeout: 3000 });
  expect(doc.getElementById("app")).toBe(app);
  expect(doc.querySelectorAll("h1")).toHaveLength(1);
  expect(doc.querySelector("h1")!.textContent).toContain(file.match(/<title>(.*?) · AMC/)![1]);
  expect(doc.querySelector(".back")!.getAttribute("href")).toBe("./toolbox");
  expect(doc.querySelector(".nav")!.querySelectorAll("[data-place]").map(el => el.dataset.place))
    .toEqual(["home", "chat", "agents", "approvals", "evidence", "connections"]);
  // These are presence checks for optional notices, or a credential that exists only after granting access.
  const optional = ["claimStrip", "offlineBanner", "ownerNotices", "roleGateNote", "leaseToken"];
  const missing = ids.mock.calls.flatMap(([id], i) => !ids.mock.results[i]?.value && !optional.includes(id) ? [id] : []);
  expect(missing).toEqual([]);
  expect(asked).toEqual(["/auth/me", "/api/v1/runtime/kill-switch", freeze, ...(script === "app" ? banner : []), ...tools[page]]);
  events.dispatchEvent(new Event("amc-session-ended"));
  expect(doc.getElementById("app")).toBeNull();
});

test.each([null, { thisComputer: true, roles: [] }])("a private tool waits for an account (%j)", async me => {
  const { doc, asked } = open("ops", me);
  doc.body.innerHTML = '<main id="main"><div class="page"><div id="app">Private</div></div></main>';
  const { start } = await import("../../../src/console/assets/look/frame.js");
  const load = vi.fn(async () => ({}));
  await start({ page: "ops", title: "Maintenance", keep: true, load, mount: undefined, render: undefined, subscribe: undefined });
  expect(load).not.toHaveBeenCalled();
  expect(asked).toEqual(["/auth/me"]);
  expect(doc.getElementById("app")).toBeNull();
  expect(doc.body.textContent).toMatch(/signed out|needs an account/);
});
