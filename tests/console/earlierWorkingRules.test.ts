import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { view } from "../../src/console/assets/aiRules/view.js";
import * as api from "../../src/console/assets/api.js";
import { now } from "../../src/console/assets/chat/flow.js";
import { acts } from "../../src/console/assets/chat/menus.js";
import { folderOptions, taskSetup } from "../../src/console/assets/chat/setup.js";
import { cardActs, forgetCard } from "../../src/console/assets/chat/surfaces/card.js";
import { forgetCards } from "../../src/console/assets/chat/surfaces/cards.js";
import { talk } from "../../src/console/assets/chat/talk.js";
import { turnsOf } from "../../src/console/assets/chat/turns.js";
import { underField } from "../../src/console/assets/chat/ways.js";
import { html } from "../../src/console/assets/look/html.js";
import { overView } from "../../src/console/assets/preferences/over.js";

const digest = "f".repeat(64), review = "Review working rules", old = "rules of an earlier AMC";
const access = "The AI can read files only in ./workspace/. AMC only tries out file changes.";
const missing = "Workspace tools are unavailable: no signed runtime firewall policy, run: amc firewall enable";
const me = (owner: boolean) => ({ roles: [owner ? "OWNER" : "OPERATOR"], userId: "person", nativeCsrfToken: "visit" });
const can = { scope: { ready: true, digest, message: "", tools: [{ name: "fs.read" }, { name: "fs.write" }] },
  providers: [{ id: "ollama" }], limits: {}, owner: true, earlier: access, earlierPaths: true };
const start = { can, open: "new", agent: "clinic", chat: null, sent: null, times: [], fail: null, files: [], notice: "",
  folder: digest, ai: { provider: "ollama", model: "local" } };

beforeEach(() => { vi.stubGlobal("location", new URL("http://localhost/console/chat")); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test.each([true, false])("a new chat names the earlier rules and the owner who may review them (tools ready: %s)", ready => {
  const earlier = ready ? access : "The AI cannot use tools here.";
  const scope = { ...can.scope, ready, message: ready ? "" : missing };
  const notice = (owner: boolean) => String(now({ ...start, can: { ...can, earlier, owner, scope } }).notice);
  expect(notice(true)).toContain(old);
  expect(notice(true)).toContain(earlier);
  expect(notice(true)).toContain('href="./agent-rules?agent=clinic"');
  expect(notice(true)).toContain(review);
  expect(notice(false)).toContain("Ask an owner");
  expect(notice(false)).not.toContain("href=");
  expect(String(now({ ...start, notice: "Another notice." }).notice)).toContain("Another notice.");
  expect(now({ ...start, can: { ...can, earlier: undefined } }).notice).toBe("");
});

test("the folder choice and its settings say where a file may be read and what happens to a change", () => {
  vi.stubGlobal("document", { querySelectorAll: () => [] });
  const show = vi.fn();
  acts.may("", null, { me: me(true), state: start, show });
  const menu = String(show.mock.calls[0]![0]);
  expect(menu).toMatch(/A folder<\/strong><small>The AI can read files only in \.\/workspace\//);
  expect(menu.split(access)).toHaveLength(2);
  expect(menu).toContain(review);
  for (const text of [menu, String(folderOptions({ ...start, task: null })), String(taskSetup({ ...start, folder: true }))]) {
    expect(text).toContain("The earlier rules limit these tools.");
    expect(text).not.toMatch(/reads the files of this workspace|read and list files without asking|your yes counts/);
  }
  expect(underField(start, "the folder")).not.toContain("asks before it changes something");
  const current = { ...can, earlier: undefined };
  expect(String(folderOptions({ ...start, can: current, task: null, setup: { asking: "plan" } }))).toContain("It changes nothing. Who has to say yes stands in");
});

test.each([true, false])("the Enforce card leaves the review to the owner (owner: %s)", async owner => {
  const card = { surface: "enforce", state: "look", agentId: "default", brief: "Earlier rules", says: access,
    facts: [], page: "./ai-rules", steps: [{ label: review, page: "./agent-rules?agent=default", command: "rules update" }] };
  const aside = { isConnected: true, setAttribute: vi.fn(), contains: () => false, addEventListener: vi.fn(), remove: vi.fn(), innerHTML: "" };
  vi.stubGlobal("document", { getElementById: () => ({ focus: vi.fn(), remove: vi.fn() }), querySelector: () => ({ after: vi.fn(), remove: vi.fn() }), createElement: () => aside });
  vi.spyOn(api, "apiGet").mockResolvedValue({ data: { card } });
  try {
    cardActs.surface("enforce", undefined, { me: me(owner), state: { can: { ...can, owner }, open: "new" } });
    await vi.waitFor(() => expect(aside.innerHTML).toContain(access));
    if (owner) expect(aside.innerHTML).toContain('class="btn go" href="./agent-rules?agent=default"');
    else {
      expect(aside.innerHTML).toContain("Ask an owner");
      expect(aside.innerHTML).not.toMatch(/Review working rules|amc rules update/);
    }
  } finally { forgetCard(); forgetCards(); }
});

test("a recorded refusal at a file outside the earlier list gives one way to review it", () => {
  const task = { taskId: "chat", agentId: "clinic", tools: "workspace", toolsDigest: digest, provider: "ollama", turnEndReason: "complete" };
  const result = "[amc] guard denied: path './notes.txt' not in allowlist";
  const render = (by: string, text = result, more = {}) => String(talk({ task, writer: task, used: [], can: { ...can, ...more },
    turns: turnsOf([{ kind: "user", text: "Save notes." }, { kind: "tool", text: "fs.write", toolCallId: "one" },
      { kind: "tool-update", toolCallId: "one", text, status: "failed", refused: by && { by } },
      { kind: "assistant", text: "I did not save the file." }], task) }));
  expect(render("rule")).toMatch(/1 step · 1 not allowed[\s\S]+<\/details>[\s\S]+href="\.\/agent-rules\?agent=clinic"[\s\S]+Review working rules/);
  expect(render("rule", result, { owner: false })).toContain("Ask an owner");
  for (const page of [render("rule", result, { owner: false }), render("rule", result, { earlierPaths: false }),
    render("rule", result, { scope: { digest: "other" } }), render("rule", result.replace("not in allowlist", "blocked by denylist")),
    render("person"), render("")]) expect(page).not.toContain(review);
});

const over = (rules: object, more = {}) => String(overView({ rules, ...more },
  (rows: { title: string; text: string; control: unknown }[]) => html`${rows.map(one => html`<li>${one.title} ${one.text} ${one.control}</li>`)}`));

test("Settings puts the earlier rules first and keeps five findings even when more need attention", () => {
  const page = over({ earlier: access, closed: { open: 12 } }, { ais: {}, copy: { lastBackupTs: null }, guard: { untrustedInputGuard: "off" },
    folder: { blocks: true, items: [] }, house: { limits: { everyAgent: { dollarsPerDay: null, tokensPerDay: null } } } });
  expect(page.match(/<li>/g)).toHaveLength(5);
  expect(page.indexOf(old)).toBeGreaterThan(0);
  expect(page.indexOf(old)).toBeLessThan(page.indexOf("No AI is connected"));
  expect(page).toContain(review);
  expect(page).toContain('href="./agent-rules?agent=default"');
  expect(page).not.toContain("usually hold secrets");
});

test("Settings leads owners to Secret files when the working rules leave usual names open", () => {
  const open = over({ closed: { open: 1 } });
  expect(open).toContain("usually hold secrets");
  expect(open).toContain("Secret files");
  expect(open).toContain('href="./ai-rules"');
  expect(open).not.toContain(review);
  for (const closed of [null, { open: 0 }]) expect(over({ closed })).toContain("Nothing needs you.");
});

test("the rules page starts with a review for owners and words for other readers", () => {
  const render = (owner: boolean, earlier?: string) => String(view({ me: me(owner), rules: { rows: [], earlier } }));
  expect(render(true, access)).toContain(review);
  expect(render(true, access)).toContain(access);
  expect(render(false, access)).toContain("Ask an owner");
  expect(render(false, access)).not.toContain(review);
  expect(render(true)).not.toContain(review);
});
