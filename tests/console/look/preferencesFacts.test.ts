import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { backup, checks, locations } from "../../../src/console/assets/preferences/facts.js";
import { acts } from "../../../src/console/assets/preferences/change.js";
import { NEVER } from "../../../src/console/assets/preferences/never.js";
import { commitName } from "../../../src/console/assets/preferences/parts/commitName.js";
import { PARTS } from "../../../src/console/assets/preferences/parts.js";
import { view, placeAt } from "../../../src/console/assets/preferences/view.js";
import { settingsView } from "../../../src/settings/settingsView.js";
import { SETTING_GROUPS } from "../../../src/settings/settingTypes.js";
import { checkView, person, states } from "./selfChecks.js";
import { SettingsStandIn } from "./settingsStandIn.js";

beforeEach(() => { vi.stubGlobal("isSecureContext", true); });
afterEach(() => { vi.unstubAllGlobals(); });

test("a missing copy differs from an unreadable backup report", () => {
  expect(backup({ lastBackupTs: null })).toBe("There is no copy yet.");
  expect(backup(null)).toContain("cannot read");
  for (const year of [2020, 2026, 2030])
    expect(backup({ lastBackupTs: new Date(year, 11, 21, 18).getTime() })).toBe(`Last copy on 21 December ${year}, 18:00.`);
});
test("a check distinguishes warnings and failed checks from an unreadable result", () => {
  expect(checks(null)).toBe("The check did not finish.");
  expect(checks([{ status: "PASS" }])).toBe("1 check finished. None need a look.");
  expect(checks([{ status: "WARN" }])).toBe("One check needs a look.");
  expect(checks([{ status: "WARN" }, { status: "FAIL" }, { status: "INFO" }])).toBe("2 of 3 checks need a look.");
  expect(locations({ workspace: "clinic", vault: { unlocked: false } }, "address").flat()).toContain("locked");
});
test("the name from Git stands on the page as a name, so that it can be covered", async () => {
  const state: { data: Record<string, { sentence: unknown }> } = { data: {} };
  vi.stubGlobal("window", { location: { pathname: "/console/settings" } });
  vi.stubGlobal("fetch", async () => Response.json({ ok: true, data: { settings: [{ id: "code.chat-name", value: "Sam Fox <sam@example.org>" }] } }));
  await commitName.acts["commit-name-take"](null, null, { me: { ...person, nativeCsrfToken: "visit" }, state, draw: (patch: object) => Object.assign(state, patch) });
  expect(String(state.data["commit-name"]?.sentence)).toContain("commit as <bdi data-named>Sam Fox &lt;sam@example.org&gt;</bdi>.");
});
test("the controls and links of every part work without one of the reads", () => {
  const at = (part: string, state: object = {}) => ({ me: person, view: settingsView(null), kept: new SettingsStandIn().sharedView(), here: {}, at: { part, one: "" }, ...state });
  for (const part of ["look", "chat", "records", "computer", "workspace"]) {
    for (const state of states) checkView(view(at(part, state)), "settings", acts, part === "computer" ? 1 : 0);
  }
  for (const state of [{ typed: "thinks" }, { typed: "<b>nothing" }, { typed: "yolo" }, { typed: "people" }, { mine: true }, { mine: true, here: { "chat.effort": "high" } }]) {
    checkView(view(at("look", state)), "settings", acts, 0);
  }
  const page = checkView(view(at("computer", { data: { here: { version: "<b>", result: [{ status: "WARN", message: "<b>" }] } } })), "settings", acts);
  expect(page).toContain("&lt;b&gt;");
  expect(page).toContain("The check");
  expect([...page.matchAll(/<a href="(#[^"]+)"/g)].map(([, link]) => placeAt(at("look"), link!).part)).toEqual(expect.arrayContaining(["look", "chat", "ai", "rules", "records", "computer", "workspace"]));
  expect(String(view(at("records")))).toContain("Measure space");
  expect(String(view(at("records", { me: { roles: ["VIEWER"] } })))).not.toContain("Measure space");
});

test("every part stands in a group of the page, and its acts carry its name", () => {
  expect(new Set(PARTS.map(({ id }) => id)).size).toBe(PARTS.length);
  for (const { id, group, acts: own = {} } of PARTS as { id: string; group: string; acts?: object }[]) {
    expect(Object.keys(SETTING_GROUPS)).toContain(group);
    if (id === "notices") expect(Object.keys(own)).toEqual(["mac-notices"]);
    else for (const name of Object.keys(own)) expect(name).toMatch(new RegExp(`^${id}-`));
  }
});
test("an answer about a switch that AMC does not have finds the words people use for it, and promises nothing", () => {
  const found = (typed: string) => String(view({ me: person, view: settingsView(null), kept: null, here: {}, at: { part: "look", one: "" }, typed })).match(/What AMC does not have[\s\S]*?<h3>([^<]+)</)?.[1];
  for (const [typed, title] of [["yolo", "Allow everything"], ["auto approve", "An AI that says yes for you"], ["telemetry", "Tell the maker how you use AMC"], ["unsigned", "Records without a signature"],
    ["sandbox", "Commands without the fence"], ["insecure", "Ignore certificates"], ["publish", "Share a chat by link"]]) expect([typed, found(typed!)]).toEqual([typed, title]);
  for (const { title, text } of NEVER) expect(`${title} ${text}`).not.toMatch(/guarantee|tamper-proof|proven|immutable|certified|compliant|powerful|unlock|—|\bwe\b|\bour\b/i);
});
test("the list for the network people names the port of each address, and says 443 for all only where that is true", () => {
  const { more } = PARTS.find(({ id }) => id === "network") as unknown as { more: (data: object) => unknown };
  const shown = (...addresses: object[]) => String(more({ addresses }));
  const usual = { name: "Mistral", host: "api.mistral.ai", port: 443 }, own = { name: "OpenAI", host: "ai.example.org", port: 8443 };
  for (const text of ["All of them use port 443.", 'data-val="Mistral: api.mistral.ai, port 443"']) expect(shown(usual)).toContain(text);
  expect(shown(usual, own)).not.toContain("All of them");
  for (const text of ["<td>8443</td>", "Mistral: api.mistral.ai, port 443\nOpenAI: ai.example.org, port 8443"]) expect(shown(usual, own)).toContain(text);
  expect(shown()).toContain("Nothing here needs the internet yet.");
  expect(shown()).not.toMatch(/443|Copy the list|Connect an AI/);
});
test("the try of the fence has a button for people who may start it, and shows what happened", () => {
  const at = (data?: object, me: object = person) => ({ me, view: settingsView(null), kept: new SettingsStandIn().sharedView(), here: {}, at: { part: "rules", one: "" }, data: { fence: data } });
  for (const data of [undefined, { busy: true, sentence: "This takes a few seconds…", tries: [] }, { sentence: "<b>The fence holds.", tries: [{ id: "look", title: "<b>List", result: "worked", sentence: "This worked." }] }, { sentence: "There is no fence.", tries: [] }])
    checkView(view(at(data)), "settings", acts, 0);
  expect(String(view(at()))).toContain("Try the fence");
  expect(String(view(at()))).toContain("Closed for commands: Git's hooks and settings");
  expect(String(view(at({ sentence: "The fence holds.", tries: [{ id: "look", title: "List the files", result: "worked", sentence: "This worked, as it should." }] })))).toMatch(/The fence holds\.[\s\S]*List the files[\s\S]*This worked, as it should\./);
  expect(String(view(at({ busy: true, sentence: "This takes a few seconds…" })))).toMatch(/data-act="fence-try"(?![^>]*disabled)/); // the keyboard keeps its place
  expect(String(view(at(undefined, { ...person, roles: ["VIEWER"] })))).not.toContain("Try the fence");
  const reached = { sentence: "Commands and web tools reached one web site.", gaps: ["<b>One command had no network."], more: 2, allowed: [{ since: 1, sites: [] }],
    sites: [{ site: "<b>evil.example", port: 8080, what: "Stopped twice. By a command of the AI.", lastAt: 1 }] };
  const list = checkView(view(at({ reached }, { ...person, roles: ["VIEWER"] })), "settings", acts, 0);
  expect(list).toMatch(/&lt;b&gt;One command[\s\S]*&lt;b&gt;evil\.example:8080[\s\S]*Stopped twice[\s\S]*There were 2 more[\s\S]*No web site/);
  const downloads = (bytes: number, more = {}) => String(view(at({ downloads: { bytes, sentence: `Downloads take ${bytes}.` }, ...more })));
  expect(downloads(5)).toMatch(/Downloads take 5\.[\s\S]*data-act="fence-empty"/);
  expect(downloads(0)).not.toContain("fence-empty");
  expect(downloads(0, { emptied: "Emptied. That was 5 MB." })).toMatch(/Emptied\. That was 5 MB\.[\s\S]*fence-empty/); // the keyboard keeps its place
  expect(String(view(at({ downloads: null })))).toContain("AMC cannot read the size now.");
});
