/** HP-36: `amc eval suite run | calibrate | rank` on the shipped evaluator demo with the stub provider. */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { installClaimLabelHooks } from "../../src/cli/claimLabelHooks.js";
import type { EvalResults } from "../../src/eval/suiteRunner.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 300_000 });
const DEMO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "examples", "eval-suites", "evaluator-demo", "suite.yaml");
let ws: string;
const cwd = process.cwd();
beforeEach(() => { ws = stubWorkspace("amc-evaluator-cli-"); process.chdir(ws); });
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); });

function cli(): { run: (...args: string[]) => Promise<string[]> } {
  const program = new Command();
  program.command("eval");
  registerEvalSuiteCommands(program);
  installClaimLabelHooks(program);
  vi.stubEnv("AMC_CLAIM_LABELS_STRICT", "1");
  const logs: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
  return { run: async (...args) => { logs.length = 0; await program.parseAsync(["eval", "suite", ...args], { from: "user" }); return [...logs]; } };
}

describe("eval suite evaluator commands", () => {
  it("runs two variants, shows an uncalibrated judge as not run, ranks by criteria, calibrates, then shows the judge as advisory", async () => {
    const { run } = cli();
    const slow = join(ws, "four-steps.json"), fast = join(ws, "one-step.json");
    const first = await run("run", DEMO, "--out", slow);
    expect(process.exitCode, first.join("\n")).toBeUndefined();
    expect(first.join("\n")).toContain("style not-run: judge-uncalibrated (advisory, not counted)");
    expect(first.join("\n")).toContain("1 judge check(s) not run: no valid calibration");
    expect(first.join("\n")).toMatch(/time: model \d+ ms, tools \d+ ms, approval wait 0 ms \(not scored\)/);
    expect(first.join("\n")).toContain("graded by evaluator session eval-evaluator-");
    await run("run", DEMO, "--max-steps", "1", "--out", fast);
    const fastResults = JSON.parse(readFileSync(fast, "utf8")) as EvalResults;
    expect(fastResults.tasks[0]!.attempts[0]!.verdict).toBe("fail");
    const ranked = await run("rank", slow, fast);
    expect(process.exitCode, ranked.join("\n")).toBeUndefined();
    expect(ranked.find((line) => line.includes(" 1. "))).toContain("four-steps.json: 2/2 attempts passed");
    expect(ranked.find((line) => line.includes(" 2. "))).toContain("one-step.json: 1/2 attempts passed");
    const json = JSON.parse((await run("rank", slow, fast, "--json")).join("\n")) as { ranking: Array<{ id: string; rank: number }>; timeBasis: string };
    expect(json.ranking.map((variant) => variant.id)).toEqual(["four-steps.json", "one-step.json"]);
    expect(json.timeBasis).toBe("model+tool");
    const calibrated = await run("calibrate", DEMO);
    expect(process.exitCode, calibrated.join("\n")).toBeUndefined();
    expect(calibrated.join("\n")).toContain("say-answer/style: calibrated, agreement 0.90, kappa 0.80 over 10 labelled item(s)");
    const after = await run("run", DEMO, "--tasks", "say-answer");
    expect(after.join("\n")).toContain("style pass: ok (advisory, not counted)");
    expect(after.join("\n")).toContain("stub judge: a fixed rule");
  });

  it("refuses to rank an edited results file and reports a bad suite", async () => {
    const { run } = cli();
    const out = join(ws, "r.json");
    await run("run", DEMO, "--tasks", "say-answer", "--out", out);
    writeFileSync(out, readFileSync(out, "utf8").replace("\"verdict\": \"pass\"", "\"verdict\": \"fail\""));
    const refused = await run("rank", out);
    expect(process.exitCode).toBe(1);
    expect(refused.join("\n")).toContain("does not match its signed records (results-not-recorded");
    process.exitCode = undefined;
    const bad = join(ws, "bad.yaml");
    writeFileSync(bad, "version: 1\nsuiteId: s\ntasks:\n  - { id: t, prompt: p, criteria: [{ id: c, checks: [{ type: contains, expected: x }] }] }\n");
    expect((await run("calibrate", bad)).join("\n")).toContain("the suite has no llm_judge checks to calibrate");
    expect(process.exitCode).toBe(1);
  });
});
