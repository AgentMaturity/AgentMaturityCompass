import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { reachableLevel } from "../../src/diagnostic/levelSemantics.js";
import { questionBank } from "../../src/diagnostic/questionBank.js";

/**
 * The lowest level to which src/diagnostic/runner.ts lowers each question because of a recorded finding or a missing test.
 * Not here: unsigned settings hold every question at 3, and that one can act, because AMC-5.29 can be higher.
 */
const CAPS: Record<string, number> = {
  "AMC-1.5": 2, "AMC-1.7": 2, "AMC-1.8": 3, "AMC-2.3": 3, "AMC-2.5": 2, "AMC-3.2.4": 3, "AMC-3.2.5": 3, "AMC-3.3.1": 2, "AMC-4.6": 3,
  "AMC-SCI-1": 3, "AMC-SCI-2": 3, "AMC-SCI-3": 3, "AMC-VOICE-1": 2
};

test("no question with a cap can reach a level above the cap, and the guides promise no cap", () => {
  const above = Object.entries(CAPS).filter(([id, cap]) => {
    const question = questionBank.find((row) => row.id === id);
    if (!question) throw new Error(`${id} is not in the question bank`);
    return reachableLevel(question) > cap;
  });
  // When this fails, a cap has begun to act: write its effect into docs/SECURITY.md again, with a test of that effect.
  expect(above).toEqual([]);
  const security = readFileSync("docs/SECURITY.md", "utf8");
  expect(security).toContain("cannot change a level");
  for (const file of ["docs/SECURITY.md", "docs/POLICY_EXPORT.md", "docs/TICKETS.md", "docs/BUDGETS.md", "docs/RECEIPTS.md", "src/exports/policyExport.ts"]) {
    expect(readFileSync(file, "utf8"), file).not.toMatch(/\|\s*Caps |cap honesty|can cap maturity|diagnostic caps|maturity caps/);
  }
});
