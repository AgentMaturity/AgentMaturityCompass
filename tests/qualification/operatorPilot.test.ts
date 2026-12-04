import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const script = fileURLToPath(new URL("../../examples/operator-study/pilot.mjs", import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

test("six operator assignments are reproducible and counterbalanced per task", () => {
  const args = ["assign", "qualification", "local-A", "local-B"];
  const first = run(...args);
  expect(first.status, first.stderr).toBe(0);
  expect(run(...args).stdout).toBe(first.stdout);
  expect(run("assign", "qualification", "local-A", " local-A").status).toBe(1);
  const { trials } = JSON.parse(first.stdout) as { trials: { task: string; condition: string; sequence: number }[] };
  expect(trials).toHaveLength(72);
  for (const task of new Set(trials.map(t => t.task))) {
    expect(trials.filter(t => t.task === task && t.condition === "A" && t.sequence % 2 === 1)).toHaveLength(3);
  }
});

test("the report preserves missingness, requires retained evidence and times only correct pairs", () => {
  const root = mkdtempSync(join(tmpdir(), "operator-pilot-"));
  const sheet = join(root, "assignments"), records = join(root, "observations");
  try {
    const plan = JSON.parse(run("assign", "qualification", "local-A", "local-B").stdout);
    writeFileSync(sheet, JSON.stringify(plan));
    const evidence = "Synthetic observer evidence for a harness test";
    const digest = createHash("sha256").update(evidence).digest("hex");
    writeFileSync(join(root, digest), evidence);
    const a = { participant: "P01", task: "connect", condition: "A", status: "completed", elapsedMs: 0,
      correct: true, interventions: 1, evidenceSha256: digest };
    const b = { ...a, condition: "B", elapsedMs: 50 };
    const rows = [a, b, { ...a, participant: "P02", correct: false }, { ...b, participant: "P02", status: "blocked", correct: null, elapsedMs: null }];
    writeFileSync(records, JSON.stringify(rows));
    const trustedSheetHash = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
    const captureHash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
    const report = (pin = captureHash(rows)) => run("report", sheet, records, root, trustedSheetHash, pin);
    const result = report();
    expect(result.status, result.stderr).toBe(0);
    const summary = JSON.parse(result.stdout);
    expect(summary).toMatchObject({ assigned: 72, observed: 4, unobserved: 68 });
    expect(summary.tasks[0]).toMatchObject({ correctPairs: 1, medianBMinusAMs: 50,
      conditions: [{ correct: 1, incorrect: 1, unobserved: 4 }, { correct: 1, blocked: 1, unobserved: 4 }] });
    expect(summary.tasks[1].medianBMinusAMs).toBeNull();
    writeFileSync(records, JSON.stringify([{ ...a, correct: false }, ...rows.slice(1)]));
    expect(report().stderr).toContain("Observations differ");
    writeFileSync(records, JSON.stringify([...rows, a]));
    expect(report(captureHash([...rows, a])).stderr).toContain("duplicate");
    writeFileSync(records, JSON.stringify(rows));
    writeFileSync(join(root, digest), "changed");
    expect(report().status).toBe(1);
    writeFileSync(join(root, digest), evidence);
    plan.trials[0].condition = "other";
    writeFileSync(sheet, JSON.stringify(plan));
    expect(report().status).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
