import { existsSync } from "node:fs";
import { expect, test } from "vitest";
import { view } from "../../../src/console/assets/mine/view.js";
import { giveActs } from "../../../src/console/assets/skills/take.js";
import { acts } from "../../../src/console/assets/mine/actions.js";

const line = { id: "a", number: 7, kind: "work", text: "<b>" + "言".repeat(1000), on: true, from: "you", at: null };
const note = { lines: [line], companies: [], hiddenFrom: [], order: [], work: {}, on: true, allowed: true, notice: true, everywhere: false,
  noticed: [{ ask: "ask", text: "Shorter", because: "Two chats." }], goesAlong: { text: "exact <b>", lines: 1, characters: 6 },
  limits: { lines: 24, lineCharacters: 160, onCharacters: 1500, textCharacters: 4000, wayNameCharacters: 40, wayCharacters: 1000 } };
function check(result: unknown, actions: object): string {
  const text = String(result);
  expect(text.match(/<h1\b/g)).toHaveLength(1);
  expect(text).not.toMatch(/undefined|null|NaN|\[object|<h\d[^>]*>\s*<\/h|<img|href="\//);
  expect(text.match(/class="btn go/g)?.length ?? 0).toBeLessThanOrEqual(1);
  for (const [, act] of text.matchAll(/data-act="(?!amc-)([^"]+)"/g)) expect(Object.hasOwn(actions, act!)).toBe(true);
  for (const [, page] of text.matchAll(/href="\.\/([\w-]+)/g)) expect(existsSync(`src/console/pages/${page}.html`), page).toBe(true);
  const ids = [...text.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  expect(new Set(ids).size).toBe(ids.length);
  for (const [field] of text.matchAll(/<(?:input|textarea|select)\b[^>]*>/g)) {
    expect(field).toContain("id=");
    expect(field).toContain("name=");
  }
  return text;
}
test("the letter shows actual words, never renders a name as markup, and closes when damaged", () => {
  const show = (patch: object) => check(view({ note, options: { providers: [] }, ...patch }), acts);
  expect(show({})).toContain("&lt;b&gt;");
  expect(show({ back: true })).toContain("exact &lt;b&gt;");
  expect(show({ note: { ...note, damaged: true, reason: "Damaged." } })).not.toContain("&lt;b&gt;");
  expect(show({ note: { ...note, allowed: false, reason: "Off here." }, edit: "a" })).not.toContain("v-in");
  expect(show({ note: { ...note, on: false } })).toContain("End the pause");
  expect(show({ note: { ...note, lines: [], noticed: [] }, first: true })).toContain("Which language?");
  expect(show({ readOnly: true })).not.toContain("v-wipe");
  for (const patch of [{ edit: "new" }, { edit: "a" }, { gone: line }, { options: null }, { stopped: true },
    { note: { ...note, lines: Array.from({ length: 100 }, (_, i) => ({ ...line, id: String(i) })) } }]) show(patch);
});

import { listView, paperView, password } from "../../../src/console/assets/skills/view.js";
import { skillActs } from "../../../src/console/assets/skills/actions.js";

const card = { state: "waiting", name: "team:note", digest: "a".repeat(64), about: "<img>", from: "Here", why: "Read it." };
const paper = { skill: card, place: "Folder", text: "one\n<img>", files: [{}, { path: "Script", text: null, kind: "binary", bytes: 5 }],
  limits: { closedTools: ["write"], onlyAfterFiles: [], onlyWhenYouAsk: true } };

test("the box groups long lists, preserves duplicate names and keeps unreadable folders visible", () => {
  const skills = Array.from({ length: 1001 }, (_, i) => ({ ...card, digest: i.toString(16).padStart(64, "0") }));
  const list = (patch: object) => check(listView({ skills, notes: ["Folder missing."], ...patch }), skillActs);
  expect(list({}).match(/class="q-row /g)).toHaveLength(50);
  expect(list({ group: 20 }).match(/class="q-row /g)).toHaveLength(1);
  expect(list({ skills: [] })).toContain("Folder missing.");
  expect(list({ skills: [], notes: [] })).toContain("No skills yet.");
  expect(list({ skills: [card] })).toContain("team%3Anote");
  expect(list({ skills: [{ ...card, digest: null, state: "changed" }] })).not.toContain("?skill=");
});
test("the owner reads numbered inert text, hidden files, limits and reasons before deciding", () => {
  const one = (patch: object) => check(paperView({ paper, ...patch }), { ...skillActs, ...giveActs });
  expect(one({})).toContain("&lt;img&gt;");
  expect(one({})).toContain("Script");
  expect(one({})).toContain("Closed for the rest");
  expect(one({ readOnly: true })).not.toContain("q-yes");
  expect(one({ paper: { ...paper, skill: { ...card, digest: null } } })).not.toContain("q-yes");
  for (const state of ["changed", "ready", "refused"]) one({ paper: { ...paper, skill: { ...card, state } } });
  expect(String(password("accept", "team:note"))).toContain('type="password"');
});

import { newView, draftActs } from "../../../src/console/assets/skillForm.js";
test("a draft can start blank, with words from one answer, or with an unreadable source", () => {
  const s = { skills: [], draft: { name: "Daily Report", about: "Write.", steps: ["<img>", "End"] }, people: [], chats: [] };
  for (const patch of [{}, { source: { say: "<img>", title: "Report" } }, { missing: true }]) {
    expect(check(newView({ ...s, ...patch }), draftActs)).toContain("&lt;img&gt;");
  }
  expect(check(newView({ ...s, readOnly: true }), draftActs)).not.toContain("q-keep");
});

import { bringView } from "../../../src/console/assets/bring/view.js";
import { bringActs } from "../../../src/console/assets/bring/actions.js";
import { pastedGroup } from "../../../src/console/assets/bring/facts.js";
test("Bring shows warnings in order, the supplied key name, and no preselected personal lines", () => {
  const item = { id: "1", kind: "tool", name: "a<b>", text: "<img>", comes: true, lines: [], files: [], leftOut: [], changed: [],
    warnings: ["Check first.", "Then read."], needsKey: [{ name: "Calendar", saveAs: "supplied-name" }] };
  const group = { from: "codex", name: "Codex", items: [item], stays: [], digest: "d" };
  const show = (patch: object) => check(bringView({ groups: [group], found: [], picked: {}, receipts: [], ...patch }), bringActs);
  const view = show({});
  expect(view).toContain("supplied-name");
  expect(view.indexOf("Check first.")).toBeLessThan(view.indexOf("Then read."));
  expect(view).toContain("&lt;img&gt;");
  expect(show({ readOnly: true })).not.toContain("n-copy");
  const pasted = pastedGroup({ lines: [{ text: "My work.", kind: "work", holds: [] }], leftOut: [] });
  expect(show({ paste: true, pasted })).not.toContain('aria-checked="true"');
  for (const patch of [{ groups: [] }, { paste: true }, { loading: true }, { errors: ["File missing."] },
    { groups: [{ ...group, items: Array(100).fill(item) }] }]) show(patch);
});
test("loading, account, role, offline and signed-out views do not draw sensitive data", () => {
  for (const patch of [{ loading: true }, { account: true }, { denied: true }, { failure: "AMC is not running." }, { signedOut: true }]) {
    for (const render of [view, listView, paperView, newView, bringView]) {
      expect(check(render({ note, paper, ...patch }), {})).not.toContain("&lt;b&gt;");
    }
  }
});

test.each(["waiting", "trusted", "empty"])("Bring explains the open folder when %s", kind => {
  const here = kind === "empty" ? {} : { trusted: kind === "trusted", helpers: 1, skills: 2, commands: 1,
    settings: kind === "waiting", hooks: kind === "trusted" ? 1 : 0, rules: kind === "trusted" ? 2 : 0 };
  const page = String(bringView({ here, groups: [], found: [], picked: {}, receipts: [] }));
  expect(page.includes("Nothing is here.")).toBe(kind === "empty");
  expect(page.includes("AMC opens them after you trust the folder.")).toBe(kind === "waiting");
  expect(page.match(/in this folder\.<\/strong>/g) ?? []).toHaveLength(kind === "trusted" ? 4 : 0);
});
