import { afterEach, expect, test, vi } from "vitest";
import { view } from "../../../src/console/assets/home/view.js";
import { day, greetingName } from "../../../src/console/assets/home/facts.js";
import { read, refresh } from "../../../src/console/assets/home/read.js";
import { view as agent } from "../../../src/console/assets/agentPage/view.js";
import { scoreView } from "../../../src/console/assets/agentPage/score.js";
import { resultOfStop, stopActs } from "../../../src/console/assets/agentPage/actions.js";
import { states } from "./pageStates.js";

const me = { username: "ada", userId: "one", roles: ["OWNER"] };
const sources = { approvals: "ok", projects: "ok", memory: "ok", evidence: "ok" };
const waiting = { person: me, items: [], sources };
const s = { ...states()[0], id: "agent0", me, page: "agent", waiting, now: Date.now() };
const setup = (command: string) => ({ activation: { integrity: { valid: true }, progress: { completed: 1, total: 4 },
  milestones: [], nextAction: { command, label: "Connect" } } });
afterEach(() => { vi.unstubAllGlobals(); });

test("only complete current answers give the quiet or first day", () => {
  for (const patch of [{ busy: true }, { offline: true }, { inventory: null }, { inbox: null }, { projects: null },
    { kill: {} }, { waiting: { ...waiting, items: null } }]) {
    expect(day({ ...s, ...patch }).kind).toBe("partial");
  }
  expect(day({ ...s, page: "home", inbox: undefined }).kind).toBe("partial");
  expect(day({ ...s, waiting: { ...waiting, truncated: true } }).kind).toBe("partial");
  expect(String(view({ ...s, inventory: null, usage: { known: true } }))).toContain("Cost is not known");
});

test("incomplete activity, requests and setup data leave the rest of Home usable", async () => {
  vi.stubGlobal("window", { location: { pathname: "/console/home" } });
  const data = { tasks: { tasks: [null] }, reports: { incidents: {} }, today: { agents: [{ spans: {} }], last: [] },
    runtime: { tasks: {} }, inventory: { agents: [{ agentId: s.id, freeze: { active: true, incidentIds: [null] } }], unregistered: [] },
    waiting: { ...waiting, items: [{ kind: "constructor" }] }, setup: { activation: { progress: {}, milestones: [{}] } } };
  for (const [key, value] of Object.entries(data)) {
    vi.stubGlobal("fetch", async (path: string) => Response.json(path.startsWith("/api/") ? { ok: true, data: value } : value));
    const patch = await read(key, s);
    expect(patch).toMatchObject({ [key]: null });
    expect(String(view({ ...s, inventory: null, ...patch }))).toContain("homeGreeting");
  }
});

test("command copies stay within the selected agent and the two supported setup actions", () => {
  vi.stubGlobal("isSecureContext", true);
  const good = "amc connect --agent agent0 --mode supervise";
  expect(String(view({ ...s, setup: setup(good) }))).toContain(good);
  for (const bad of [good + "; echo OTHER", good.replace("agent0", "other"), "amc user list"]) {
    expect(String(view({ ...s, setup: setup(bad) }))).not.toContain(bad);
  }
  expect(String(agent({ ...s, freeze: { active: true, incidentIds: ["incident_x; echo OTHER"] } }))).not.toContain("echo OTHER");
});

test("a failed confirmation withholds details as well as the level", () => {
  const assessment = { state: "reported", confirmed: false, latest: { label: "unconfirmed label", level: 3,
    coverage: { matched: 40, total: 50 }, suggestions: ["unconfirmed advice"] } };
  for (const render of [scoreView, agent]) {
    expect(String(render({ ...s, assessment }))).not.toMatch(/unconfirmed label|40 of 50|unconfirmed advice/);
    const latest = { ...assessment.latest, level: null };
    expect(String(render({ ...s, assessment: { ...assessment, latest } }))).not.toContain("unconfirmed label");
    for (const coverage of [{ matched: 8, total: 4 }, { matched: 1, total: 4, areas: [null] }]) {
      const data = { state: "reported", latest: { coverage } };
      expect(String(render({ ...s, assessment: data }))).not.toContain("of 4 questions");
    }
  }
  expect(String(agent({ ...s, me: { ...me, thisComputer: true, roles: ["OPERATOR"] } }))).not.toContain('data-act="runScore"');
});

test("a malformed status or one for another agent cannot confirm a lift", async () => {
  vi.stubGlobal("window", { location: { pathname: "/console/agent" } });
  vi.stubGlobal("fetch", async () => Response.json({ ok: true, data: { agentId: "other", active: false, incidentIds: [] } }));
  expect(await read("freeze", s)).toMatchObject({ freeze: null });
  expect(resultOfStop(true, [], {}, false)).toContain("could not check");
});

test("a stop arriving while the confirmation is open is outside the decision", async () => {
  vi.stubGlobal("window", { location: { pathname: "/console/agent" } });
  vi.stubGlobal("document", { getElementById: () => ({}), querySelector: () => null, querySelectorAll: () => [] });
  const freeze = (id: string) => ({ agentId: s.id, active: true, incidentIds: [id], incidents: [], integrityProblems: [] });
  const state = { ...s, freeze: freeze("incident_first") };
  const update = (patch: object) => Object.assign(state, patch);
  const api = { state, me, set: update, draw: update, ask: vi.fn(), shut: vi.fn() };
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (options.method === "POST") writes.push(url);
    return Response.json({ ok: true, data: state.freeze });
  });
  stopActs.restart("", null, api);
  expect(api.ask).toHaveBeenCalledOnce();
  state.freeze = freeze("incident_new");
  await stopActs.lift("", { elements: { reason: { value: "Checked" } } }, api);
  expect(writes).toEqual([]);
});

test("a late response cannot undo a newer read", async () => {
  vi.stubGlobal("window", { location: { pathname: "/console/agent" } });
  vi.stubGlobal("document", { querySelector: () => null, querySelectorAll: () => [] });
  const state = { ...s, kill: { active: false, kills: [], unverifiable: 0 } };
  const update = (patch: object) => Object.assign(state, patch);
  const api = { state, me, set: update, draw: update };
  let finish = (_: Response) => {};
  vi.stubGlobal("fetch", vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockImplementationOnce(async () => Response.json({ ok: true, data: { active: true, kills: [], unverifiable: 1 } })));
  const early = refresh(api, ["kill"]);
  await refresh(api, ["kill"]);
  finish(Response.json({ ok: true, data: { active: false, kills: [], unverifiable: 0 } }));
  await early;
  expect(state.kill.unverifiable).toBe(1);
});

test("the activity link comes from the agent id alone", () => {
  const today = { agents: [{ agentId: "other&tab=score", to: "https://invalid.test/" }] };
  const html = String(view({ ...s, today, inventory: null }));
  expect(html).toMatch(/<a [^>]*href="\.\/agent\?agent=other%26tab%3Dscore"[^>]*>\s*<span[^>]*><strong>other&amp;tab=score<\/strong>/);
  expect(html).not.toContain("invalid.test");
});

test("a score cannot run under a replacement sign-in", async () => {
  const { scoreActs } = await import("../../../src/console/assets/agentPage/scoreActions.js");
  vi.stubGlobal("window", { location: { pathname: "/console/agent" } });
  const state = { ...s, me: { ...me, issuedTs: 1 } };
  const update = (patch: object) => Object.assign(state, patch);
  const api = { state, me: state.me, set: update, draw: update, toast: vi.fn(), shut: vi.fn() };
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    paths.push(url);
    return Response.json({ ...me, issuedTs: 2 });
  });
  await scoreActs.runScore("", null, api);
  expect(paths).toEqual(["/auth/me"]);
  expect(state).toMatchObject({ signedOut: true });
});

test("the starting score button gets its original icon and label back even after a sign-in change", async () => {
  const { acts } = await import("../../../src/console/assets/home/actions.js");
  const icon = {}, label = {}, children = [icon, label];
  const button = { disabled: false, childNodes: [...children], set textContent(_text: string) { this.childNodes = []; },
    replaceChildren(...nodes: object[]) { this.childNodes = nodes; } };
  const state = { signedOut: false };
  const set = (patch: object) => Object.assign(state, patch);
  vi.stubGlobal("window", { location: { pathname: "/console/home" } });
  vi.stubGlobal("fetch", async () => Response.json({ ...me, userId: "other" }));
  await acts.baseline("", button, { me, state, set, draw: set, say: vi.fn(), toast: vi.fn(), shut: vi.fn() });
  expect(button.childNodes[0]).toBe(icon);
  expect(button.childNodes[1]).toBe(label);
  expect(button.disabled).toBe(false);
});

test("the shared greeting uses the active About you name and keeps account spelling as a fallback", () => {
  const user = { ...me, username: "meera.p" };
  const note = { on: true, allowed: true, lines: [{ kind: "name", text: "Call me mEeRa.", on: true },
    { kind: "name", text: "Someone Else", on: false }] };
  expect(greetingName({ ...user, fullName: "  Ines Weber " })).toBe("Ines");
  expect(greetingName({ ...user, fullName: " " })).toBe("meera.p");
  expect(greetingName(user, note)).toBe("mEeRa");
  for (const other of [null, { ...note, allowed: false }, { ...note, on: false }, { ...note, damaged: true }]) {
    expect(greetingName(user, other)).toBe("meera.p");
  }
});
