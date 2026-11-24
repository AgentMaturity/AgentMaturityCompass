/** HP-37: `amc evolve run | show` wiring: a spent test split ends before any run; show verifies the signed receipt. */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerEvolveCommands } from "../../src/cli-evolve-commands.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { claimTest } from "../../src/evolve/evolveSpent.js";
import { drawSplits } from "../../src/evolve/evolveSplit.js";
import { receiptPath } from "../../src/evolve/evolveReceipt.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 300_000 });
const DIR = resolve("examples/eval-suites/evolve-stub");
const cwd = process.cwd();
let ws: string;
let out: string[];
let err: string[];
beforeEach(() => {
  ws = stubWorkspace("amc-evolve-cli-");
  out = []; err = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { err.push(args.join(" ")); });
  process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); removeWorkspace(ws); });

async function amc(...args: string[]): Promise<void> {
  const program = new Command().exitOverride();
  registerEvolveCommands(program);
  await program.parseAsync(["node", "amc", ...args]);
}
const run = (...extra: string[]) => amc("evolve", "run", "--suite", join(DIR, "suite.yaml"), "--safety-suite", join(DIR, "safety.yaml"), ...extra);

describe("amc evolve", () => {
  it("run ends with TEST_SPENT before any run when the test cases were claimed; show verifies the receipt and refuses an edited one", async () => {
    claimTest(ws, { loopId: "earlier", winnerPersonaDigest: "w", baselinePersonaDigest: "b", route: { providerId: "stub", model: null }, attemptSettings: {},
      testDigests: drawSplits(loadEvalSuite(join(DIR, "suite.yaml"))).digests.test });
    await run("--persona-file", join(DIR, "baseline-persona.txt"), "--loop-id", "cli");
    expect(process.exitCode).toBeUndefined();
    expect(out.join("\n")).toContain("verdict: TEST_SPENT");
    expect(out.join("\n")).toContain("Only stub workflows are verified; no real improvement has been measured.");
    out = [];
    await amc("evolve", "show", "cli", "--json");
    expect(JSON.parse(out.join("\n"))).toMatchObject({ verdict: "TEST_SPENT", isolation: "same-user", claimKind: "synthetic_example" });
    const path = receiptPath(ws, "cli");
    writeFileSync(path, readFileSync(path, "utf8").replace("TEST_SPENT", "IMPROVED"));
    await amc("evolve", "show", "cli");
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toMatch(/does not verify/);
  });

  it("refuses an effort setting and an ambiguous baseline", async () => {
    await expect(run("--persona-file", "p.txt", "--effort", "high")).rejects.toThrow(/unknown option '--effort'/);
    await run("--persona-file", "p.txt", "--preset", "x");
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toMatch(/exactly one of --persona-file/);
  });
});
