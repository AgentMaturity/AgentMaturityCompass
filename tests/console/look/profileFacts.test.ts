import { expect, test } from "vitest";
import { identity, configured } from "../../../src/console/assets/profile/facts.js";

test("a profile describes this sign-in and only the things the role allows", () => {
  const issuedTs = new Date(2026, 11, 23, 22, 0).getTime();
  const facts = identity({ username: "<b>", roles: ["OWNER", "AUDITOR"], issuedTs, expiresTs: issuedTs + 28800000 });
  expect(facts.roles).toBe("Owner, Auditor");
  expect(facts.window).toBe("Since 23 December 2026, 22:00. Ends by itself on 24 December 2026, 06:00.");
  expect(facts.length).toBe("8 hours");
  expect(facts.name).toBe("<b>");
  expect(identity({ roles: ["VIEWER"] }).window).toBe("AMC cannot tell when this sign-in ends.");
  expect(identity({ roles: ["APPROVER"] }).may).toHaveLength(1);
  expect(identity({ roles: ["OPERATOR"] }).may).toHaveLength(0);
  expect(identity({ roles: ["AUDITOR"] }).may).toHaveLength(1);
});

test("each configured key appears once, a local server or a stub alone says nothing", () => {
  const credential = { configured: true, ref: "same" };
  expect(configured({ providers: [{ id: "openai", credential }, { id: "openai-responses", credential },
    { id: "chatgpt", plan: true }, { id: "ollama", local: true }, { id: "stub", local: true }] })).toEqual(["OpenAI", "ChatGPT plan"]);
  expect(configured({ providers: [] })).toEqual([]);
  expect(configured(null)).toBeNull();
});

import { checkView, person, states } from "./selfChecks.js";
import { view, acts } from "../../../src/console/assets/profile/view.js";

test("the badge, role links and sign-in help use account data", () => {
  for (const state of states) checkView(view({ me: person, ...state }), "profile", acts);
  const page = String(view({ me: person, ais: ["A", "B"] }));
  expect(page).toContain("&lt;b&gt;Jo");
  expect(page).toContain("How to use another phone");
  expect(page).not.toContain("Sign out everywhere");
  const operator = String(view({ me: { ...person, roles: ["OPERATOR"] }, ais: [] }));
  expect(operator).toContain("Add a second step");
  expect(operator).not.toContain("How to use another phone");
  expect(String(view({ me: person, ais: null }))).toContain("cannot read");
});

test("a signature name does not become a terminal username and all sessions can be ended", () => {
  const me = { ...person, username: "jo", fullName: "<b>Jo Kay", createdTs: 1000 };
  const sessions = Array.from({ length: 100 }, (_, i) => ({ id: String(i), since: i, until: i + 1000, here: i === 0 }));
  const page = checkView(view({ me, sessions, about: { lines: [{}] }, used: [{ chat: "one&two", at: 100, kinds: ["work"] }] }), "profile", acts);
  expect(page).toContain("&lt;b&gt;Jo Kay");
  expect(page).toContain("amc user password jo");
  expect(page.match(/data-act="endSession"/g)).toHaveLength(100);
  expect(page).toContain("End all the others");
  expect(page).toContain("./connect?what=ai");
  expect(page).toContain("1 line");
  expect(page).toContain("./chat?chat=one%26two");
  expect(page).not.toContain('data-act="name"');
  const empty = String(view({ me: { ...person, createdTs: 1 }, sessions: [], about: { lines: [] }, used: [] }));
  expect(empty).toContain('data-act="name"');
  expect(empty).not.toContain("End all the others");
  expect(empty).toContain("No saved lines");
  expect(String(view({ me, sessions: null, about: null, used: null }))).toContain("cannot read your sign-ins");
});
