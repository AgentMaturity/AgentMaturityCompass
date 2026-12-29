/// <reference types="node" />
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { banner, facts, freeze, names, tools } from "./toolData.js";
import { checkPageMarkup } from "../pageAccessibility.js";
import { FakeDocument, FakeElement } from "../fakeDom.js";
// Only the DOM operations missing from the console stand-in. Layout is covered by toolBrowser.
class ToolElement extends FakeElement {
  get parentNode() { return this.parent; }
  get parentElement() { return this.parent; }
  get elements() {
    return Object.fromEntries(this.querySelectorAll("input[name]").map(input => [input.getAttribute("name")!, input]));
  }
  get firstChild() { return this.children[0] ?? null; }
  get value() { return this.getAttribute("value") ?? this.textContent; }
  set value(value: string) { this.setAttribute("value", value); }
  contains(node: FakeElement | null): boolean { return this === node || Boolean(node?.parent && this.contains(node.parent)); }
  getContext() { return null; }
  focus() { this.setAttribute("data-focused", "true"); }
  after(node: FakeElement) {
    const parent = this.parent!;
    parent.insertBefore(node, parent.children[parent.children.indexOf(this) + 1] ?? null);
  }
  override querySelector(selector: string): FakeElement | null {
    if (selector.startsWith(":scope > ")) return this.children.find(child => child.matches(selector.slice(9))) ?? null;
    return super.querySelector(selector);
  }
  getClientRects() { return []; }
  before(node: FakeElement) { this.parent!.insertBefore(node, this); }
  prepend(node: FakeElement) { this.insertBefore(node, this.firstChild); }
  append(...nodes: (string | FakeElement)[]) {
    for (const node of nodes) this.appendChild(typeof node === "string" ? this.ownerDocument.createText(node) : node);
  }
  replaceChildren(...nodes: (string | FakeElement)[]) { this.textContent = ""; this.append(...nodes); }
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
    const descendant = /^(\.[\w-]+)\s+(\.[\w-]+)$/.exec(selector.trim());
    if (descendant) return this.matches(descendant[2]!) && Boolean((this.parent as ToolElement | null)?.closest(descendant[1]!));
    const attr = /\[([\w-]+)="([^"]+)"\]/.exec(selector);
    if (attr) return this.getAttribute(attr[1]!) === attr[2] && super.matches(selector.replace(attr[0], ""));
    const negative = /:not\(\[([\w-]+)\]\)/.exec(selector);
    if (negative) return !this.hasAttribute(negative[1]!) && super.matches(selector.replace(negative[0], ""));
    return super.matches(selector);
  }
}
class ToolDocument extends FakeDocument {
  title = "";
  hasFocus() { return true; }
  override createText(text: string) { return this.el("#text", {}, text); }
  override createElement(tag: string) { return new ToolElement(this, tag); }
  createElementNS(_ns: string, tag: string) { return this.createElement(tag); }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function open(page: string, me: object | null = { userId: "reader", username: "Reader", roles: ["VIEWER"] }, replies = facts) {
  vi.resetModules();
  vi.useFakeTimers();
  const doc = new ToolDocument();
  const events = new EventTarget();
  const location = new URL("http://localhost/console/" + page);
  const asked: string[] = [];
  Object.assign(doc.body.dataset, { page, look: "new" });
  Object.assign(doc, { head: doc.el("head"), documentElement: doc.el("html"), location, addEventListener: events.addEventListener.bind(events) });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("window", Object.assign(events, { location }));
  vi.stubGlobal("location", location);
  vi.stubGlobal("navigator", { platform: "Mac", onLine: true });
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  vi.stubGlobal("removeEventListener", events.removeEventListener.bind(events));
  vi.stubGlobal("BroadcastChannel", class extends EventTarget { close() {} postMessage() {} });
  vi.stubGlobal("matchMedia", () => ({ addEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollY", 0);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal("reportError", (error: Error) => { throw error; });
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    return Response.json(path === "/auth/me" ? me ?? { error: "missing or invalid token" } : replies[path.split("?")[0]!] ?? {},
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
  const mounted = page === "plugins" || page === "trust";
  const app = doc.getElementById(mounted ? "main" : "app")!;
  const ids = vi.spyOn(doc, "getElementById");
  const scripts = [...file.matchAll(/type="module" src="\.\/assets\/(\w+)\.js"/g)].map(match => match[1]!);
  for (const script of scripts) await import(`../../../src/console/assets/${script}.js`);
  events.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => {
    expect(app.querySelector(mounted ? ".lede" : ".card")).toBeTruthy();
    expect(asked.length).toBe(3 + (scripts.includes("app") ? banner.length : 0) + tools[page].length);
    if (mounted) expect(app.textContent).not.toContain("Signed in as");
    else expect(doc.getElementById("status")?.textContent).not.toContain("Signed in as");
    expect(app.textContent).not.toMatch(/Cannot read properties|is not a function|unsupported selector/);
    expect(app.querySelector("[aria-busy]")).toBeNull();
    expect(app.textContent).not.toMatch(/undefined|NaN|\[object Object\]/);
    if (!mounted) expect(doc.querySelector(".back")?.textContent).toBe("All tools");
  }, { timeout: 3000 });
  expect(doc.getElementById(mounted ? "main" : "app")).toBe(app);
  if (page === "assurance") {
    expect(app.textContent).toContain("An owner or operator can open Shield in Chat, choose an AI and start a test.");
    expect(app.querySelector(".empty-state > a")?.getAttribute("href")).toBe("./chat?agent=default&surface=shield&ask=ai");
  }
  if (page === "harness") {
    const compare = app.querySelector('form[aria-label="Compare two harness records"]')!;
    expect(compare.querySelectorAll("select").map(select => select.querySelector("option")?.textContent)).toEqual(["No record yet", "No record yet"]);
    expect(compare.querySelectorAll("input[name]").map(input => input.getAttribute("name"))).toEqual(["a", "b"]);
  }
  checkPageMarkup(doc.querySelector("main")!);
  expect(doc.querySelectorAll("h1")).toHaveLength(1);
  const title = file.match(/<title>(.*?) · AMC/)![1];
  if (page === "trust") {
    expect(title).toBe("Keys for signing");
    expect(doc.title).toBe(title + " · AMC");
    expect(app.textContent).toContain("An owner or an auditor sees them here.");
  }
  expect(doc.querySelector("h1")!.textContent).toContain(page === "trust" ? "AMC signs the records." : title);
  if (!mounted) expect(doc.querySelector(".back")!.getAttribute("href")).toBe("./toolbox");
  expect(doc.querySelector(".nav")!.querySelectorAll("[data-place]").map(el => el.dataset.place))
    .toEqual(["home", "chat", "agents", "approvals", "evidence", "connections"]);
  // These are presence checks for optional notices, or a credential that exists only after granting access.
  expect(doc.getElementById("cover-sign")).toBeTruthy();
  const optional = ["cover-sign", "claimStrip", "offlineBanner", "ownerNotices", "roleGateNote", "leaseToken"];
  const missing = ids.mock.calls.flatMap(([id], i) => !ids.mock.results[i]?.value && !optional.includes(id) ? [id] : []);
  expect(missing).toEqual([]);
  expect(asked).toEqual(["/auth/me", "/api/v1/runtime/kill-switch", freeze, ...(scripts.includes("app") ? banner : []), ...tools[page]]);
  events.dispatchEvent(new Event("amc-session-ended"));
  if (mounted) expect(app.querySelector(".lede")).toBeNull();
  else expect(doc.getElementById("app")).toBeNull();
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

test("integrity belongs to the latest score, and a measured zero is a real value", async () => {
  const { latestIntegrity } = await import("../../../src/console/assets/pageKit.js");
  const reading = (ts: number, value: number | null) => latestIntegrity({
    maturityOverall: { points: [{ ts: 1 }, { ts: 2 }] }, integrityIndex: { points: [{ ts, value }] }
  });
  expect(latestIntegrity({})).toBeNull();
  expect(latestIntegrity({ integrityIndex: { points: [{ ts: 2, value: 1 }] } })).toBeNull();
  expect(reading(1, 0.8)).toBeNull();
  expect(reading(2, null)).toBeNull();
  expect(reading(2, 0)).toBe(0);
  expect(reading(2, 0.4)).toBe(0.4);
});

test("missing measurements and an ambiguous agent have a next step in plain words", async () => {
  const { plainCode, plainErrorText } = await import("../../../src/console/assets/plainError.js");
  const { renderScoreGauge } = await import("../../../src/console/assets/components/scoreGauge.js");
  expect(plainErrorText({ code: "AGENT_NOT_NAMED" })).toBe("Choose an agent first.");
  expect(plainErrorText("This folder has 2 agents: a, b")).toBe("Choose an agent first.");
  expect(plainErrorText("Error: INTEGRITY_NOT_MEASURED: missing")).toBe("Not measured yet");
  expect(plainCode("INTEGRITY_NOT_MEASURED")).toBe("Not measured yet");
  expect(renderScoreGauge({ score: null })).toContain("Not measured yet");
  expect(renderScoreGauge({ score: 0 })).toContain("0.0/100");
});

test("a tool explains an unverified score quietly and never promotes an unknown claim kind", async () => {
  const { CLAIM_PAGES, toolClaim, uncheckedAssessment } = await import("../../../src/console/assets/components/claimBadge.js");
  for (const page of ["budgets", "leases", "audit", "standard", "trust"]) expect(CLAIM_PAGES.has(page)).toBe(false);
  for (const page of ["compass", "assurance", "diagnosticView", "forecast"]) expect(CLAIM_PAGES.has(page)).toBe(true);
  const note = uncheckedAssessment("<b>Missing</b>");
  expect(note).toContain("Not checked yet");
  expect(note).toContain("Why");
  expect(note).toContain("&lt;b&gt;Missing&lt;/b&gt;");
  expect(note).not.toMatch(/status-bad|<details open/);
  expect(toolClaim({ claimKind: "__proto__" })).toContain("Not checked yet");
  expect(toolClaim({ claimKind: '"><b>' })).not.toContain("<b>");
  expect(toolClaim({ claimKind: "self_reported" })).toContain("AMC has no evidence of its own for this yet. An agent or a person may have said so.");
  expect(toolClaim({ claimKind: "observed", statusDimensions: { result: "fail" } })).toContain("failed");
});

test.each(["budgets", "leases", "audit", "assurance"])("%s keeps assessment notices with the score they describe", async page => {
  const { doc, events } = open(page, undefined, {
    ...facts,
    "/agents/default/status": {
      agentId: "default", latestRun: { runId: "one", sealVerified: true },
      claimKind: "self_reported", statusDimensions: { result: "not_evaluated" }, claimLabel: "Self-reported <b>untrusted text</b>"
    }
  });
  const file = readFileSync("src/console/pages/" + page + ".html", "utf8");
  doc.body.innerHTML = file.split(/<body[^>]*>/)[1]!.split("</body>")[0]!;
  await import("../../../src/console/assets/app.js");
  events.dispatchEvent(new Event("DOMContentLoaded"));
  await vi.waitFor(() => expect(doc.getElementById("app")?.querySelector(".card")).toBeTruthy());
  const banner = doc.getElementById("ucBanner")!;
  expect(banner.querySelector(".status-bad")).toBeNull();
  if (page === "assurance") {
    expect(banner.querySelector("summary")?.textContent).toContain("Not checked yet");
    const strip = doc.getElementById("claimStrip")!;
    expect(strip.querySelectorAll(".claim-note")).toHaveLength(1);
    expect(strip.textContent).toContain("Tests do not raise the score.");
    const legend = doc.getElementById("claim-legend")!;
    expect(legend.open).toBe(false);
    expect(legend.querySelector("b")).toBeNull();
    const order = legend.parent!.children;
    expect(order.indexOf(legend)).toBeGreaterThan(order.indexOf(doc.getElementById("app")!));
  } else {
    expect(banner.hidden).toBe(true);
    expect(doc.getElementById("claimStrip")).toBeNull();
    expect(doc.getElementById("claim-legend")).toBeNull();
  }
});

async function expert(page: string, replies: Record<string, unknown>) {
  const { doc, events } = open(page, { userId: "owner", username: "Owner", roles: ["OWNER"] }, { ...facts, ...replies });
  const file = readFileSync("src/console/pages/" + page + ".html", "utf8");
  doc.body.innerHTML = file.split(/<body[^>]*>/)[1]!.split("</body>")[0]!;
  if (page === "equalizer") await import("../../../src/console/assets/equalizer.js");
  else await import("../../../src/console/assets/app.js");
  events.dispatchEvent(new Event("DOMContentLoaded"));
  const app = doc.getElementById("app")!;
  await vi.waitFor(() => expect(app.querySelector(".card")).toBeTruthy());
  return app;
}

test("shared risks groups its questions under the team score", async () => {
  const app = await expert("systemic", { "/org/scorecards/latest": { summary: { enterpriseRollup: { name: "Example", nodeId: "team" } } } });
  expect(app.textContent).toContain("Questions behind these risks");
  checkPageMarkup(app.ownerDocument.body);
});

const insufficient = { status: "INSUFFICIENT_EVIDENCE", reasons: ["OBSERVED_RUNS_BELOW_MIN:0<4"],
  series: { maturityOverall: { points: [{ ts: 1, value: 0 }] }, indices: { RiskAssuranceRisk: { points: [{ ts: 1, value: 100 }] } } },
  etaToTarget: { status: "OK", expectedDays: 0, optimisticDays: 0, conservativeDays: 0 } };

test("a forecast without enough evidence explains the missing date and omits empty charts", async () => {
  const app = await expert("forecast", { "/forecast/latest": insufficient, "/advisories": { advisories: [] } });
  expect(app.querySelector("#forecastEta")?.textContent).toContain("Not known yet");
  expect(app.querySelector("#forecastEta")?.textContent).toContain("Not enough evidence yet");
  expect(app.textContent).not.toContain("0.00 days");
  expect(app.querySelector("canvas")).toBeNull();
});

test("Compass separates a measured zero from unknown questions and unavailable forecasts", async () => {
  const app = await expert("compass", { "/forecast/latest": insufficient,
    "/diagnostic/auto-answer": { measuredScores: { a: 0, b: 0 }, unknownReasons: [{ questionId: "b" }] },
    "/diagnostic/render": { questions: [{ qId: "a", dimensionId: 1 }, { qId: "b", dimensionId: 2 }, { qId: "c", dimensionId: 3 }] } });
  expect(app.textContent).not.toContain("100.0");
  expect(app.textContent).toContain("MaturityNot measured yet");
  expect(app.textContent).toContain("Dimension 10.00");
  expect(app.textContent).toContain("Dimension 2Not measured yet");
  expect(app.textContent).toContain("Dimension 3Not measured yet");
});

test("add-on fields have visible labels and firewall status names what is off", async () => {
  const { doc: plugins, asked } = open("plugins?add=1", { userId: "owner", roles: ["OWNER"], nativeCsrfToken: "fixture" }, {
    ...facts, "/api/v1/addons": { ok: true, data: { plugins: [] } }, "/api/v1/a4/options": { ok: true, data: { workspace: { readOnly: false } } }
  });
  plugins.body.innerHTML = '<main id="main"></main>';
  await import("../../../src/console/assets/pluginsPage.js");
  await vi.waitFor(() => expect(plugins.querySelectorAll("label > input").map(input => input.id)).toEqual(["p-address", "p-version"]));
  expect(asked).toEqual(["/auth/me", "/api/v1/console/waiting", "/api/v1/runtime/kill-switch", freeze, "/api/v1/addons", "/api/v1/a4/options"]);
  expect(plugins.querySelectorAll("label > span").map(label => label.textContent)).toEqual(["Address", "Version"]);
  const firewall = await expert("firewall", { "/api/v1/firewall/status": { ok: true, data: { enabled: false } } });
  expect(firewall.querySelector(".pill")?.textContent).toBe("Firewall off");
  expect(firewall.querySelectorAll("h2").map(h => h.textContent)).not.toContain("Firewall");
});

test("target levels open in groups of 25", async () => {
  const targets = Object.fromEntries(Array.from({ length: 51 }, (_, i) => ["q" + i, 3]));
  const app = await expert("equalizer", { "/mechanic/targets": { targets: { mechanicTargets: { targets } } } });
  expect(app.querySelectorAll("[data-qid]")).toHaveLength(25);
  expect(app.querySelector("#targetsMore")?.textContent).toBe("Show more");
  app.querySelector("#targetsMore")!.click();
  expect(app.querySelectorAll("[data-qid]")).toHaveLength(50);
  expect(app.querySelector("[data-focused]")).toBe(app.querySelectorAll("[data-qid]")[25]);
  app.querySelector("#targetsMore")!.click();
  expect(app.querySelectorAll("[data-qid]")).toHaveLength(51);
});

test("a measured zero stays visible when the forecast only lacks history", async () => {
  const series = { ...insufficient.series, integrityIndex: { points: [{ ts: 1, value: 0 }] } };
  const app = await expert("compass", { "/forecast/latest": { ...insufficient, series },
    "/diagnostic/auto-answer": { measuredScores: {}, unknownReasons: [] }, "/diagnostic/render": { questions: [] } });
  expect(app.textContent).toContain("Maturity0.00");
  expect(app.textContent).toContain("Integrity0.000");
});

test("a supported forecast keeps both charts and a real target date", async () => {
  const points = [{ ts: 1, value: 1 }, { ts: 2, value: 2 }];
  const series = { maturityOverall: { points }, integrityIndex: { points } };
  const app = await expert("forecast", { "/forecast/latest": { status: "OK", series,
    etaToTarget: { status: "OK", optimisticDays: 1, expectedDays: 2, conservativeDays: 3 } }, "/advisories": { advisories: [] } });
  expect(app.querySelector("#forecastEta")?.textContent).toContain("2.00 days");
  expect(app.querySelectorAll("canvas")).toHaveLength(2);
});

test("Assurance explains self-reports once and keeps both original labels", async () => {
  const { doc } = open("assurance");
  doc.body.innerHTML = '<div class="page"><div id="app"></div></div>';
  const { installClaimStrip } = await import("../../../src/console/assets/components/claimBadge.js");
  const strip = installClaimStrip("assurance", undefined);
  strip!.replace(["First result", "Second result"].map(claimLabel => ({ claimLabel, claimKind: "self_reported" })));
  expect(doc.querySelectorAll(".claim-note")).toHaveLength(1);
  expect(doc.getElementById("claim-legend")!.querySelector("pre")?.textContent).toBe("First result\nSecond result");
});

async function firstTool(page: string, role: string, apiPost = vi.fn()) {
  const surface = page === "assurance" ? "shield" : "passport";
  const card = { state: "empty", says: "Ready", facts: [], steps: [{ run: surface, label: "Start" }] };
  const { doc } = open(page, { userId: "local", roles: [role] }, { ...facts, ["/api/v1/surfaces/" + surface]: { data: { card } } });
  doc.body.innerHTML = readFileSync("src/console/pages/" + page + ".html", "utf8").split(/<body[^>]*>/)[1]!.split("</body>")[0]!;
  const { whoami } = await import("../../../src/console/assets/api.js");
  await whoami();
  if (surface === "passport") {
    const { renderPassportPage } = await import("../../../src/console/assets/passport.js");
    await renderPassportPage({ currentAgent: () => "desk", root: doc.getElementById("app"), apiGet: async () => ({}), apiPost,
      card: (_label: string, html: string) => html });
  } else {
    const { firstScreen } = await import("../../../src/console/assets/chat/surfaces/first.js");
    await firstScreen(doc.getElementById("first"), surface, "desk", { after: vi.fn() });
  }
  return doc;
}

test.each(["passport", "assurance"])("%s lets an owner start work and disables the same control for a viewer", async page => {
  for (const role of ["OWNER", "VIEWER"]) {
    const doc = await firstTool(page, role);
    const controls = doc.querySelectorAll("[data-first]");
    expect(controls).toHaveLength(1);
    if (page === "passport") controls.push(doc.getElementById("passFile")!);
    for (const control of controls) expect(Boolean(Reflect.get(control, "disabled"))).toBe(role === "VIEWER");
  }
});

test.each([
  [0, {}, "This file is empty."],
  [700001, {}, "This file is too large"],
  [1, { signedHere: true }, "This folder signed this passport"],
  [1, { ok: true }, "you trust its signer"],
  [1, { errors: [{ code: "PASSPORT_REVOKED" }] }, "was taken back"],
  [1, { errors: [{ code: "PASSPORT_EXPIRED" }] }, "has run out"],
  [1, { errors: [{ code: "INVALID" }] }, "This file does not pass the check"],
  [1, { report: { issuerAdmission: { signatures: [{ status: "rejected" }] } } }, "You do not trust the signer"],
  [1, {}, "AMC does not know its signer"]
] as const)("Passport checks %i bytes with outcome %j", async (size, result, words) => {
  const data = { ...result, passport: { generatedTs: 1, maturity: { overall: null }, status: { label: "INFORMATIONAL" } } };
  const post = vi.fn();
  if ("errors" in result) post.mockRejectedValue({ status: 422, data });
  else post.mockResolvedValue(data);
  const doc = await firstTool("passport", "OWNER", post);
  const pick = doc.getElementById("passFile")!, says = doc.getElementById("passSays")!;
  Object.assign(pick, { files: [new Blob([new Uint8Array(size)])] });
  await pick.listeners.get("change")![0]!({ type: "change", preventDefault() {} });
  expect(says.textContent).toContain(words);
  if (size !== 1) expect(post).not.toHaveBeenCalled();
  else {
    expect(post).toHaveBeenCalledWith("/passport/verify", { data: "AA==" });
    if (words.startsWith("This file")) expect(says.querySelector("dl")).toBeNull();
    else expect(says.textContent).toContain("No level yet");
  }
});

test.each([
  ["Maps that AMC can check", "the signed list of rules"],
  ["Resolve and eliminate audit events", "one event that speaks against this point"],
  ["Capture records", "records linked to this point"],
  ["Verify complete agent observation", "a watch over the whole period"],
  ["Run assurance pack 'privacy' with score >= 81", "a test with at least 81 of 100 points"]
])("Compliance explains the requirement %s", async (need, words) => {
  const { complianceEvidence } = await import("../../../src/console/assets/complianceEvidence.js");
  const item = { claimKind: "self_reported", evidenceRefs: [{ eventId: "one" }], neededToSatisfy: [need] };
  const html = complianceEvidence({ family: { id: "local" } }, {}, { agentId: "desk", coverage: {}, categories: [item] }, null, "");
  expect(html).toContain(words);
  if (need.startsWith("Run")) expect(html).toContain("amc assurance run --agent desk --pack privacy");
});

test("Passport checks a picture as bytes and lets the owner choose another file", async () => {
  const post = vi.fn().mockRejectedValue({ status: 422, data: { errors: [{ code: "INVALID" }] } });
  const doc = await firstTool("passport", "OWNER", post);
  const input = doc.getElementById("passFile")!;
  const picture = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
  Object.assign(input, { files: [new Blob([Buffer.from(picture, "base64")], { type: "image/gif" })] });
  await input.listeners.get("change")![0]!({ type: "change", preventDefault() {} });
  expect(post).toHaveBeenCalledWith("/passport/verify", { data: picture });
  expect(doc.getElementById("passSays")?.textContent).toContain("This file does not pass the check.");
  expect(input).toMatchObject({ disabled: false, value: "" });
});
