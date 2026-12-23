import { expect, test } from "vitest";
import { population, signInName, password, where } from "../../../src/console/assets/people/facts.js";
import { person, checkView, states } from "./selfChecks.js";
import { view } from "../../../src/console/assets/people/view.js";
import { acts } from "../../../src/console/assets/people/acts.js";
import { invite, ticket, reset, editRoles, instructions } from "../../../src/console/assets/people/forms.js";

const users = Array.from({ length: 100 }, (_, i) => ({ ...person, username: "person" + i, status: "ACTIVE" }));
test("count active accounts only, and never infer zero from missing data", () => {
  expect(population(null, null)).toBe("AMC cannot say how many people can sign in.");
  expect(population(null, 2)).toBe("Two people.");
  expect(population([])).toBe("No active accounts.");
  expect(population([{ status: "REVOKED" }, users[0]])).toBe("You are alone here.");
  expect(population(users)).toBe("100 people.");
  expect(signInName("Rósa Lind")).toBe("rosa.lind");
  expect(where("127.0.0.1")).toContain("this computer");
  expect(where("0.0.0.0")).toContain("address");
  expect(where(null)).toContain("cannot tell");
});
test("a suggested password uses four groups without look-alikes", () => {
  expect(password()).toMatch(/^[a-hjkmnp-z2-9]{5}(-[a-hjkmnp-z2-9]{5}){3}$/);
});

test("people, including withdrawn accounts, cannot add markup or acquire actions through a name", () => {
  for (const state of states) checkView(view({ me: person, users, ...state }), "users", acts);
  const solo = checkView(view({ me: person, users: [{ ...person, status: "ACTIVE" }] }), "users", acts);
  expect(solo.match(/class="y-chair y-free/g)).toHaveLength(2);
  expect(solo).toContain("&lt;b&gt;");
  expect(solo).not.toContain("New password");
  for (const roles of [["VIEWER"], ["APPROVER"], ["AUDITOR"], ["OPERATOR"]]) {
    const text = String(view({ me: { ...person, roles }, users }));
    expect(text).not.toMatch(/person99|Set roles|Revoke|Invite someone/);
    expect(text).toContain("An owner can see who is here.");
  }
  expect(String(view({ me: person, readOnly: true, users }))).not.toMatch(/Set roles|Revoke|Invite someone/);
  expect(String(view({ me: person, users: null }))).toContain("cannot read");
  expect(String(view({ me: person, users: [{ ...person, status: "REVOKED" }] }))).toContain("Taken out");
});

test("the invitation, ticket, role and password steps escape data", () => {
  const notes = ["No second copy", "<b>"];
  const result = ticket({ user: person, notes, firstPassword: "<b>" }, "127.0.0.1", "address");
  for (const form of [invite(), result, reset(person.username), editRoles(person)]) {
    const text = String(form);
    expect(text).not.toMatch(/undefined|null|<b>|NaN/);
    for (const [field] of text.matchAll(/<input\b[^>]*>/g)) expect(field).toMatch(/id="[^"]+".*name="[^"]+"/);
    for (const [, act] of text.matchAll(/data-act="([^"]+)"/g)) expect(act!.startsWith("amc-") || Object.hasOwn(acts, act!)).toBe(true);
  }
  expect(String(result)).toContain("No second copy");
  expect(String(result)).toContain("&lt;b&gt;");
});

test("only a reachable host offers the address, including when the address check finishes late", () => {
  const address = "http://desk/console/login";
  expect(String(instructions(undefined, address))).toContain("Checking the address");
  expect(String(instructions(null, address))).not.toContain(address);
  expect(String(instructions("::1", address))).not.toContain(address);
  expect(String(instructions("0.0.0.0", address))).toContain(address);
});
