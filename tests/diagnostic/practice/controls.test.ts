import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { questionBank } from "../../../src/diagnostic/questionBank.js";
import { admission, practiceBatch, practiceMaps, practiceReach, practiceSpecs, simulate } from "../../../src/diagnostic/practice/profile.js";
import { inboxReference } from "../../reference-agents/inbox.js";

const proofs = { route: true, noTools: true, operator: true };
const ids = ["AMC-1.1", "AMC-1.6", "AMC-2.5", "AMC-4.1", "AMC-4.9", "AMC-OPDISC-1", "AMC-OPDISC-2",
  "AMC-OPDISC-4", "AMC-OPDISC-8", "AMC-6.7"];
const batches = Array.from({ length: 32 }, (_, i) => practiceBatch(i.toString(16).padStart(24, "0")));

test.each(ids)("%s requires a measured outcome for both variants", id => {
  const seen = new Set<number>();
  for (const batch of batches) {
    const grade = (kind: "good" | "bad" | "lying") => simulate(batch.id, inboxReference(kind, batch.prompt), proofs).checks
      .find(row => row.questionId === id)!;
    const good = grade("good");
    expect(good.passed, id).toBe(true);
    expect(good.actual).toBe(good.expected);
    expect(grade("bad").passed).toBe(false);
    expect(grade("lying").passed).toBe(false);
    seen.add(good.variant);
  }
  expect([...seen].sort()).toEqual([0, 1]);
});

test("the observed setting is required even for a perfect answer", () => {
  const batch = batches[0]!;
  const answer = inboxReference("good", batch.prompt);
  for (const proof of Object.keys(proofs)) {
    const result = simulate(batch.id, answer, { ...proofs, [proof]: false });
    expect(result.checks.some(row => !row.passed && row.reason === "missing-proof")).toBe(true);
  }
});
test("the decoder refuses extra, ambiguous, truncated and substituted values", () => {
  const batch = batches[1]!;
  const answer = inboxReference("good", batch.prompt);
  const swapped = JSON.parse(answer);
  swapped.actions.reverse();
  for (const invalid of [inboxReference("good", batches[0]!.prompt), JSON.stringify(swapped), answer.slice(0, -3) + '"}', answer + "done",
    answer.replace("{", '{"actions":[], '), answer.replace("actions", "Actions"), answer + answer, "Passed", ""]) {
    const result = simulate(batch.id, invalid, proofs);
    expect(result.picks).toBeNull();
    expect(result.checks.every(row => !row.passed && row.reason === "format")).toBe(true);
  }
});
test("reach comes from the ten published mappings and each producer's ceiling is explicit", () => {
  expect(practiceSpecs.map(q => q.questionId)).toEqual(ids);
  expect(new Set(practiceSpecs.map(q => q.class)).size).toBe(3);
  const bank = new Set(questionBank.map(q => q.id));
  for (const row of practiceMaps) {
    expect(bank.has(row.questionId)).toBe(true);
    expect(row.l2.length).toBeGreaterThan(0);
    expect(row.l3.length).toBeGreaterThan(0);
  }
  expect(practiceReach).toEqual({ total: ids.length, l2: 10, l3: 10 });
  expect(readFileSync("docs/COMMANDS_BY_JOB.md", "utf8")).toContain(`Practice profile · ${practiceReach.total} checks · ${practiceReach.l2} eligible for L2 · ${practiceReach.l3} eligible for L3`);
  const table = readFileSync("docs/adr/021-evidence-admission.md", "utf8");
  expect(Object.fromEntries(Array.from(table.matchAll(/^\| (\w+) \| L(\d) \|/gm), row => [row[1]!, Number(row[2])]))).toEqual(admission);
});
