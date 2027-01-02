import { existsSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { view } from "../../../src/console/assets/home/view.js";
import { tipActs } from "../../../src/console/assets/home/tips.js";
import { acts } from "../../../src/console/assets/home/actions.js";

beforeEach(() => { vi.stubGlobal("isSecureContext", true); });
afterEach(() => { vi.unstubAllGlobals(); });

const me = { username: "<b>", userId: "one", roles: ["OWNER"] };
const waiting = { person: me, sources: { approvals: "ok", evidence: "ok", projects: "ok", memory: "ok" }, items: [] };
const base = { me, id: "default", now: 60000, waiting, kill: { active: false, kills: [], unverifiable: 0 }, projects: { projects: [] },
  options: { workspace: { readOnly: false } }, inventory: { lastSeenKnown: true, agents: [], unregistered: [] } };
const items = Array.from({ length: 100 }, (_, i) => ({ id: String(i), agentId: "notes", agentName: "<b>" + "a".repeat(1000),
  kind: "call", toolName: "save", you: "decide", required: 2, received: 1, expiresTs: 80000 }));
test("day one opens the sample and permits a new job only in writable projects", () => {
  const page = String(view({ ...base, inventory: { ...base.inventory, agents: [{ agentId: "default", lastSeenTs: 42 }] } }));
  expect(page).toContain("What do you need?");
  expect(page.match(/class="w-stand"/g)).toHaveLength(3);
  expect(page).toContain('href="./chat"');
  expect(page).not.toMatch(/No calls counted|No work recorded today/);
  expect(page).toContain('id="homeRunTile" href="./example"');
  expect(String(view({ ...base, me: { ...me, roles: ["OPERATOR"] } }))).toContain('id="homeRunTile" href="./chat?agent=default&amp;sample=1"');
  expect(page).toContain('id="homeBuildTile" href="./a4?new=1"');
  for (const roles of [["VIEWER"], ["AUDITOR"], ["APPROVER"]]) expect(String(view({ ...base, me: { ...me, roles } }))).not.toContain("homeBuildTile");
  expect(String(view({ ...base, options: null }))).not.toContain("homeBuildTile");
});
test("the earliest decision gets the only primary action, names are escaped", () => {
  const page = String(view({ ...base, waiting: { ...waiting, items } }));
  expect(page).toContain("100 things need you.");
  expect(page).toContain("approval=0");
  expect(page).toContain("approval=99");
  expect(page).toContain("&lt;b&gt;");
  expect(page).not.toContain("<b>aaa");
});
test("all day views have complete controls and valid destinations", () => {
  for (const patch of [{}, { waiting: { ...waiting, items } }, { waiting: { ...waiting, items: items.slice(0, 1) } },
    { kill: { active: true, kills: [{ scope: { kind: "workspace" } }] } }, { waiting: null }, { inventory: null },
    { loading: true }, { offline: true }, { signedOut: true }, { me: { ...me, roles: ["VIEWER"] } }]) {
    const page = String(view({ ...base, ...patch }));
    expect(page.match(/<h1\b/g)).toHaveLength(1);
    expect(page.match(/class="btn go/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(page).not.toMatch(/undefined|null|NaN|\[object|<h\d[^>]*>\s*<\/h/);
    for (const [, act] of page.matchAll(/data-act="(?!amc-)([^"]+)"/g)) expect({ ...acts, ...tipActs }).toHaveProperty(act!);
    for (const [, link] of page.matchAll(/href="\.\/([\w-]+)/g)) expect(existsSync(`src/console/pages/${link}.html`), link).toBe(true);
  }
});

test("busy, quiet and stopped days explain their records and costs", () => {
  const usage = { known: true, window: { until: "2026-10-04T08:00:00Z" }, note: "Questions of your own programs are not counted.",
    day: [], model: [], company: [], leftOut: 0, total: { requests: 2, usd: 1, unknownRequests: 1 } };
  const s = { ...base, usage, inventory: { ...base.inventory, agents: [{ agentId: "one", lastSeenTs: 1, watchedRuns: 1 }] },
    tasks: { tasks: [{ taskId: "id", updatedAt: 2, provider: "stub", agentId: "default" }] } };
  const page = String(view(s));
  expect(page).toContain("Nothing needs you.");
  expect(page).toContain('href="./chat?agent=default&amp;chat=id"');
  expect(page).toContain('href="./chat?agent=default&amp;chat=new&amp;folder=1"');
  expect(page).toContain("No AI ran.");
  expect(page).toContain("$1.00 and 1 call without a price");
  expect(page).toContain(usage.note);
  const kill = { active: true, kills: [{ scope: { kind: "workspace" }, mode: "stop_new_effects", signature: "yes", reason: "<b>", issuedBy: "user" }] };
  const stopped = String(view({ ...s, kill }));
  expect(stopped).toContain("Changes through AMC are stopped.");
  expect(stopped).toContain("&lt;b&gt;");
  expect(stopped).not.toContain("Nothing needs you.");
  const setup = { activation: { progress: { completed: 1, total: 4 },
    milestones: [{ label: "Record", status: "COMPLETE", evidence: { studioPath: "/console/evidence?agent=default", standIn: true } }] } };
  expect(String(view({ ...s, setup }))).toContain('href="./evidence?agent=default"');
});

test("demo has one field chooser with a paper preview and no second notice or setup list", () => {
  const me = { userId: "local-demo", a4Preview: true };
  const page = String(view({ ...base, me }));
  expect(page.match(/id="homeIndustry"/g)).toHaveLength(1);
  expect(page).toContain('id="homePreview"');
  expect(page).toContain('class="paper');
  expect(page).not.toMatch(/More ways to start|Workspace setup and score|roleGateNote|This is the example/);
  expect(String(view({ ...base, me: { ...me, a4Preview: false } }))).not.toContain("homeIndustry");
});

test("quiet owners see watched agents, a month without calls and one closed list", () => {
  const agent = { agentId: "one", name: "<b>", watched: true, lastSeenTs: 1, watchedRuns: 1 };
  const s = { ...base, agents: [agent], inventory: { ...base.inventory, agents: [agent] },
    today: { complete: true, agents: [] }, usage: { known: true, total: { requests: 0 }, window: {}, day: [], company: [], model: [] } };
  const page = String(view(s));
  expect(page).toContain("Only watched. Last record");
  expect(page).toContain("&lt;b&gt;");
  expect(page.match(/class="h-bar"/g)).toHaveLength(1);
  expect(page.match(/class="w-stand"/g)).toHaveLength(3);
  expect(page.match(/class="next"/g)).toHaveLength(31);
  expect(page).toContain("Nothing asked yet this month.");
  expect(page).toContain('<details id="homeOptions" class="h-extra"><summary>More</summary>');
  expect(page).toContain('id="homeTrial" href="./a4?try=1"');
  expect(page).not.toMatch(/homeIndustry|homePreview|topbar-actions|More ways to start/);
  expect(String(view({ ...s, agents: [], inventory: { ...base.inventory }, waiting: { ...waiting, items } }))).toContain("Nothing happened yet today.");
  expect(String(view({ ...s, today: { complete: false, agents: [] } }))).not.toContain("Nothing happened yet today.");
});

test("agents that wait for their maker lie on the desk before the last chats", () => {
  const maker = { ...me, username: "meera" }, members = [{ authSource: "LOCAL_USER", username: "meera", roles: ["owner"] }];
  const projects = ["one", "two", "three"].map(id => ({ projectId: id, agentId: id, name: `${id} <b>`, stage: "adapt", step: "proposed", members }));
  const tasks = { tasks: ["a", "b"].map(id => ({ taskId: id, agentId: "default", title: `Chat ${id}`, model: "small", provider: "ollama", updatedAt: 1, turnEndReason: "complete" })) };
  const s = { ...base, id: "default", me: maker, page: "home", waiting: { ...waiting, items: [], person: maker }, projects: { projects }, tasks,
    inbox: { items: projects.map(({ projectId }) => ({ projectId, step: "proposed", hold: false, gates: {}, allowed: {} })) } };
  const page = String(view(s)), cards = page.match(/class="paper h-chat"/g);
  expect(page).toContain("Three agents wait for you.");
  expect(cards).toHaveLength(3);
  expect(page).toContain('aria-label="Where you left off"');
  expect(page).toContain("one &lt;b&gt;</strong><span>Ask for approval</span><small>Rules</small>");
  expect(page).toContain("Chat a");
  expect(page).not.toContain("Chat b");
  const quiet = String(view({ ...s, projects: { projects: [] }, inbox: { items: [] } }));
  expect(quiet).toContain('aria-label="Your last chats"');
  expect(quiet).toContain("Nothing needs you.");
});

test("home uses the chosen name verbatim and draws no dot for an unpriced day", () => {
  const user = { ...me, username: "meera" };
  const usage = { known: true, window: { until: "2026-10-04T08:00:00Z" }, day: [{ key: "Monday", requests: 1, usd: null }],
    model: [], company: [], leftOut: 0, total: { requests: 1, usd: null } };
  const state = { ...base, me: user, usage, waiting: { ...waiting, person: user, items: items.slice(0, 1) } };
  const plain = String(view(state));
  expect(plain).toContain(", meera.");
  expect(plain).toContain("No price reported");
  expect(plain).not.toContain('class="bars"');
  expect(String(view({ ...state, greeting: "mEeRa <b>" }))).toContain(", mEeRa &lt;b&gt;.");
});

test("Home offers the first useful destination for the person's roles", () => {
  for (const [roles, action] of [
    [["VIEWER", "AUDITOR", "APPROVER"], "Open Approvals"], [["AUDITOR"], "Open Evidence"],
    [["VIEWER"], "Open Evidence"], [["APPROVER", "OPERATOR"], "Open Chat"]
  ] as const) {
    const page = String(view({ ...base, me: { ...me, roles } }));
    expect(page).toContain(action);
    if (action !== "Open Chat") expect(page).not.toMatch(/Ask any AI|Open Chat/);
  }
});

test("a chat with the practice AI names made-up answers on Home", () => {
  const tasks = { tasks: [{ taskId: "one", title: "A letter", updatedAt: 2, provider: "stub", agentId: "default" }] };
  const page = String(view({ ...base, me: { ...me, thisComputer: true }, tasks }));
  expect(page).toContain("A letter");
  expect(page).toContain("Made-up answers");
  expect(page).not.toContain('id="cost"');
});

test("the cost link on Home lands on the monthly total for the owner", () => {
  const tasks = { tasks: [{ taskId: "one", title: "A letter", updatedAt: 2, provider: "stub", agentId: "default" }] };
  const usage = { known: true, window: {}, day: [], model: [], company: [], total: { requests: 0 } };
  const page = String(view({ ...base, tasks, usage }));
  expect(page).toContain('id="cost"><h3>AI this month</h3>');
  expect(page).toContain("Nothing asked yet this month.");
});
