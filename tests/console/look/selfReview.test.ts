import { afterEach, expect, test, vi } from "vitest";
import { view as profile } from "../../../src/console/assets/profile/view.js";
import { view as settings } from "../../../src/console/assets/preferences/view.js";
import { checks } from "../../../src/console/assets/preferences/facts.js";
import { refresh, acts } from "../../../src/console/assets/people/acts.js";
import { load, acts as rules } from "../../../src/console/assets/houseRules/acts.js";
import { lastSet } from "../../../src/console/assets/houseRules/facts.js";
import { settingsView } from "../../../src/settings/settingsView.js";
import { person } from "./selfChecks.js";

const me = { ...person, username: "ada", issuedTs: 1 };
function page() {
  vi.stubGlobal("window", { location: { pathname: "/console/users" } });
  const state: Record<string, unknown> = { me, at: 10, users: [{ ...me, status: "ACTIVE" }] };
  const update = (patch: object) => Object.assign(state, patch);
  return { me, state, set: update, draw: update, toast: vi.fn(), shut: vi.fn() };
}
afterEach(() => { vi.unstubAllGlobals(); });

test("a chat link has no account controls and a name cannot supply a command option", () => {
  expect(String(profile({ me: { ...me, thisComputer: true, account: false } }))).not.toMatch(/Your password|amc user password/);
  expect(String(profile({ me: { ...me, username: "--help" } }))).not.toContain("password --help");
});

test("without an account Settings offers what this browser can keep and nothing that the server refuses", () => {
  const all = (person: object) => ["look", "chat", "records", "computer", "workspace"].filter((part) => !("thisComputer" in person) || ["look", "chat"].includes(part))
    .map((part) => String(settings({ me: person, view: settingsView(null), here: {}, at: { part, one: "" } }))).join("");
  const own = all({ ...me, username: "this-computer", roles: ["OPERATOR"], thisComputer: true, account: false });
  for (const text of ["How much you see", "See-through panels", "Pictures may move", "Keep my work"]) expect(own).toContain(text);
  expect(own).not.toMatch(/Check this AMC|Measure space|Copies of the records|The workspace<|amc doctor|>TC</);
  const named = all({ ...me, roles: ["OWNER"] });
  for (const text of ["Check this AMC", "Measure space", "Copies", "The workspace<"]) expect(named).toContain(text);
});
test("an incomplete check or comparison cannot give an all-clear", () => {
  for (const data of [[{}], [null], [{ status: "PASS" }, { status: "unknown" }]]) {
    expect(checks(data)).toBe("The check did not finish.");
  }
  expect(lastSet(null)).toContain("cannot identify a previous rule set");
});

test("access must be explicit even after an incomplete reply", async () => {
  const api = page();
  vi.stubGlobal("fetch", async () => Response.json({ ok: true, data: {}, users: api.state.users }));
  await refresh(api);
  expect(api.state.readOnly).toBe(true);
  expect((await load(api)).readOnly).toBe(true);
});

test.each([401, 403])("a refused roster (%i) hides the previous names and closes the dialog", async status => {
  const api = page();
  vi.stubGlobal("fetch", async () => Response.json({ error: "refused" }, { status }));
  await refresh(api);
  expect(api.state.users).toBeNull();
  expect(api.state.readOnly).toBe(true);
  expect(api.shut).toHaveBeenCalled();
});

test("account changes stop both people and rules writes", async () => {
  const api = page(), paths: string[] = [];
  vi.stubGlobal("fetch", async (path: string) => {
    paths.push(path);
    return Response.json({ ...me, issuedTs: 2 });
  });
  await acts.remove("other", null, api);
  expect(paths).toEqual(["/auth/me"]);
  expect(api.state.signedOut).toBe(true);
  await rules.init("", null, page());
  expect(paths).toEqual(["/auth/me", "/auth/me"]);
});

test("a password refusal never repeats the server text", async () => {
  const api = page();
  vi.stubGlobal("fetch", async (path: string) => path === "/auth/me" ? Response.json(me)
    : Response.json({ error: "private details" }, { status: 400 }));
  const fields = { "#phoneStep": { hidden: false }, "#newPassword": { value: crypto.randomUUID() }, "#phoneCode": { value: "0".repeat(6) } };
  await acts.savePassword("other", { querySelector: (key: keyof typeof fields) => fields[key] }, api);
  expect(fields["#newPassword"].value.length + fields["#phoneCode"].value.length).toBe(0);
  expect(api.toast.mock.calls[0]?.[0]).not.toContain("private details");
});
