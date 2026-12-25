import { expect, test } from "vitest";
import { LEVEL_SEMANTICS } from "../../../src/diagnostic/levelSemantics.js";
import { scoreView } from "../../../src/console/assets/agentPage/score.js";
import { levelNames, scoreFacts } from "../../../src/console/assets/agentPage/scoreFacts.js";
import { stopActs } from "../../../src/console/assets/agentPage/actions.js";
import { scoreActs, result } from "../../../src/console/assets/agentPage/scoreActions.js";
import { checkPage, states } from "./pageStates.js";

const latest = { level: 0, runId: "one", ts: 99, evidenceStatus: "READY", claimKind: "observed", questions: "new",
  statusDimensions: { result: "pass", evidence: "sufficient" }, coverage: { matched: 2, total: 3,
    areas: [{ layerName: "Job", total: 3, seen: 1, reported: 1 }], examples: [{ id: "a", title: "What <b>?" }],
    gap: { id: "b", title: "Next?", hint: "Check this" } } };
const reported = { state: "reported", latest };
const render = (s: object): string => {
  const page = String(scoreView({ ...states()[0], ...s }));
  checkPage(page, { ...stopActs, ...scoreActs });
  return page;
};
test("empty, unavailable, untrusted, held and real zero are different", () => {
  for (const s of states()) render(s);
  for (const [state, text] of [["setup", "not set up"], ["empty", "Nobody has run"], ["untrusted", "could not check"]]) {
    expect(render({ assessment: { state } })).toContain(text);
  }
  expect(render({ assessment: null })).toContain("could not read");
  expect(render({ assessment: { ...reported, confirmed: false } })).not.toContain("0.00 / 5");
  expect(render({ assessment: { ...reported, latest: { ...latest, level: null } } })).toContain("No level yet.");
  expect(levelNames).toEqual(LEVEL_SEMANTICS.map(l => l.name));
  for (const level of [0, 1, 2.35, 3, 4, 5]) {
    const assessment = { ...reported, latest: { ...latest, level } };
    expect(render({ assessment })).toContain(level.toFixed(2) + " / 5");
    expect(scoreFacts({ assessment }).level).toBe(level);
  }
  expect(render({ example: true })).toContain("Made-up data. No AI ran.");
  expect(render({ example: true })).not.toContain('data-act="runScore"');
});
test("coverage and changes are restricted to this run and question set", () => {
  const sets = { questionSets: [{ version: "new", questionCount: 5, levelReach: { canReach: { L2: 3 } } }] };
  const comparison = { kind: "comparable", previousLevel: 1, delta: -1, areas: [{ name: "Job", previous: 1, current: 0 }] };
  const page = render({ assessment: { ...reported, comparison }, sets });
  for (const part of ["2 of 3 questions", "1 recorded", "1 reported", "1 open", "What &lt;b&gt;?", "Check this", "3 of 5", "1.00 → 0.00"]) {
    expect(page).toContain(part);
  }
  const hidden = render({ assessment: { ...reported, latest: { ...latest, questions: "old", level: null }, comparison }, sets });
  expect(hidden).not.toContain("3 of 5");
  expect(hidden).not.toContain("1.00 → 0.00");
});
test("a successful response can still be unsigned", () => {
  expect(result({ ok: true, structured: { signed: false } })).toContain("could not sign");
  expect(result({ ok: true, structured: { signed: true } })).toBe("Assessment finished.");
  expect(result({ ok: false })).not.toContain("finished");
});

test("a watched program can have a score but cannot be stopped from AMC", () => {
  const inventory = { agents: [{ agentId: "agent0", hooks: [{ provider: "Codex", controlVerified: false }] }] };
  expect(render({ inventory })).toContain("AMC only watches");
  const page = render({ inventory, assessment: reported });
  expect(page).toContain("0.00 / 5");
  expect(page).not.toMatch(/data-act="(?:pause|runScore)"/);
  expect(render({ inventory, assessment: { state: "untrusted" } })).toContain("could not check the records");
});
