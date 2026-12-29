import { expect, test } from "vitest";
import { endedBadly, failCard } from "../../../src/console/assets/chat/fails.js";
import { setupProblem } from "../../../src/console/assets/chat/setup.js";
import { helperGroup } from "../../../src/console/assets/chat/programView.js";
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

test("under a signed list the sheet names what the rules allow and offers only ways that can end in an answer", () => {
  const all = [{ id: "stub", local: true }, { id: "anthropic", credential: { configured: false } }, { id: "openrouter", credential: { configured: false } },
    { id: "ollama", local: true }, { id: "lmstudio", local: true }];
  const refusedBut = (...ids: string[]) => ({ owner: true, providers: all.map(p => (ids.includes(p.id) ? p : { ...p, refused: "rules" })) });
  const sheet = (can: object) => String(draw({ can, mine: true, plan: "disconnected", helpers: helperGroup({ can } as never), step: "", title: "Which AI should answer?" } as never));

  const local = sheet(refusedBut("stub", "ollama"));
  expect(local).toContain("The rules here allow Ollama.");
  expect(local).toContain("Change the list");
  expect(local).toContain("Use an AI on this computer");
  expect(local).toContain("do not let your words go to a helper");
  // Nobody here ever used LM Studio, so the sheet does not list it as refused.
  for (const way of ["LM Studio ·", "Continue with ChatGPT", "Paste a key", "Connect OpenRouter"]) expect(local).not.toContain(way);

  const key = sheet(refusedBut("anthropic"));
  expect(key).toContain("Paste a key");
  for (const way of ["Use an AI on this computer", "Connect OpenRouter", "Look first"]) expect(key).not.toContain(way);

  const open = sheet({ owner: true, providers: all });
  expect(open).not.toContain("The rules here");
  for (const way of ["Continue with ChatGPT", "Paste a key", "Use an AI on this computer", "Connect OpenRouter", "Look first"]) expect(open).toContain(way);
});

import { vi } from "vitest";
import { acts } from "../../../src/console/assets/aiRules/acts.js";
import { neededActs } from "../../../src/console/assets/chat/needed.js";
import * as session from "../../../src/console/assets/self/reads.js";
import * as rules from "../../../src/console/assets/aiRules/ownYes.js";

test.each(["chat", "rules"])("the %s form explains the missing own yes before sending anything", async place => {
  const fields = new FormData();
  fields.set("looking", "on");
  vi.stubGlobal("FormData", class { constructor() { return fields; } });
  const here = vi.spyOn(session, "stillHere").mockResolvedValue(true), ask = vi.spyOn(rules, "ask").mockRejectedValue(new Error("Unexpected write"));
  const toast = vi.fn(), api = { set: vi.fn(), toast, state: { needCurrent: () => true } };
  try {
    await (place === "chat" ? neededActs : acts).askCommands("", { elements: { ownYes: {} } }, api);
    expect(toast).toHaveBeenCalledExactlyOnceWith("Looking around without asking needs your own yes. Tick that too, or take this tick away.");
    expect(ask).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); here.mockRestore(); ask.mockRestore(); }
});
