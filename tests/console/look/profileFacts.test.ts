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
  expect(String(view({ me: { ...person, roles: ["OPERATOR"] }, ais: [] }))).not.toContain("phone");
  expect(String(view({ me: person, ais: null }))).toContain("cannot read");
});
