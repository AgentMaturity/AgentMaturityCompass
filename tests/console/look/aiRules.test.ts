import { expect, test } from "vitest";
import { endedBadly, failCard } from "../../../src/console/assets/chat/fails.js";
import { setupProblem } from "../../../src/console/assets/chat/setup.js";
import { ais } from "../../../src/console/assets/connections/facts.js";
import { aiStatus } from "../../../src/console/assets/houseRules/facts.js";
import { draw } from "../../../src/console/assets/look/parts/waysView.js";
import { AI_RULE_WORDS } from "../../../src/residency/admissionWords.js";

test("a refused AI is visible but cannot be chosen, and a refused chat offers no retry", () => {
  const ai = { provider: "anthropic" }, can = { owner: true, providers: [{ id: ai.provider, credential: { configured: true }, refused: "rules" }] };
  expect(ais({ can })[0]?.text).toContain("Not allowed by the rules here");
  expect(setupProblem({ can, ai } as never)).toBe("Not allowed by the rules here");
  const sheet = String(draw({ can, step: "", title: "Which AI should answer?" }));
  expect(sheet).toContain("Allow it");
  expect(sheet).not.toContain("way-ready");
  const kind = endedBadly({ state: "failed", error: AI_RULE_WORDS }, null);
  expect(kind).toBe("aiRules");
  for (const owner of [true, false]) {
    const card = String(failCard({ kind: String(kind), owner, ai } as never));
    expect(card.includes("Open House rules")).toBe(owner);
    expect(card).not.toContain("Try again");
  }
  expect(aiStatus({ state: "none" })).toContain("Every connected AI");
  expect(aiStatus({ state: "byHand" })).toContain("amc residency init");
  expect(aiStatus({ state: "ready", ais: [ai] })).toContain("Only an owner");
});
