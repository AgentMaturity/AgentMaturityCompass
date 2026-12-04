/** HP-36: `amc eval suite run | calibrate | rank` on the shipped evaluator demo with the stub provider. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { installClaimLabelHooks } from "../../src/cli/claimLabelHooks.js";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { acceptLabelsAsPerson } from "../../src/eval/labelProvenance.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import type { EvalResults } from "../../src/eval/suiteRunner.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 300_000 });
const DEMO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "examples", "eval-suites", "evaluator-demo", "suite.yaml");
let ws: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-evaluator-cli-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-evaluator-cli-"); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(amcHome, { recursive: true, force: true }); });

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

/** What `--accept-labels` records for a person at a terminal (the terminal check itself is tested in the skills review tests). */
function personAccepts(): Promise<void> {
  const labels = [...loadEvalSuite(DEMO).labelSets.values()][0]!;
  return acceptLabelsAsPerson(labels, 50, ws, async () => null, { env: {}, amcHome });
}

describe("eval suite evaluator commands", () => {
  it("runs two variants and ranks them by criteria; an uncalibrated judge is shown as not run", async () => {
    const { run } = cli();
    const slow = join(ws, "four-steps.json"), fast = join(ws, "one-step.json");
    const first = await run("run", DEMO, "--out", slow);
    expect(process.exitCode, first.join("\n")).toBeUndefined();
    expect(first.join("\n")).toContain("style not-run: judge-uncalibrated (advisory, not counted)");
    expect(first.join("\n")).toContain("1 judge check(s) not run: no valid calibration");
    expect(first.join("\n")).toMatch(/time: model \d+ ms, tools \d+ ms, approval wait 0 ms \(not scored\)/);
    await run("run", DEMO, "--max-steps", "1", "--out", fast);
    expect((JSON.parse(readFileSync(fast, "utf8")) as EvalResults).tasks[0]!.attempts[0]!.verdict).toBe("fail");
    const ranked = await run("rank", slow, fast);
    expect(process.exitCode, ranked.join("\n")).toBeUndefined();
    expect(ranked.find((line) => line.includes(" 1. "))).toContain("four-steps.json: 2/2 attempts passed");
    expect(ranked.find((line) => line.includes(" 2. "))).toContain("one-step.json: 1/2 attempts passed");
    const json = JSON.parse((await run("rank", slow, fast, "--json")).join("\n")) as { status: string; ranking: Array<{ id: string }>; timeBasis: string };
    expect(json).toMatchObject({ status: "ranked", timeBasis: "model+tool" });
    expect(json.ranking.map((variant) => variant.id)).toEqual(["four-steps.json", "one-step.json"]);
  });

});

describe("eval suite run with a judge route (HL-45)", () => {
  it("records the judge route, says when a judge may share the subject's family, and names the judge route in the calibrate hint", async () => {
    const { run } = cli();
    const out = join(ws, "judged.json");
    const lines = (await run("run", DEMO, "--tasks", "say-answer", "--judge-provider", "stub", "--out", out)).join("\n");
    expect(process.exitCode, lines).toBeUndefined();
    const results = JSON.parse(readFileSync(out, "utf8")) as EvalResults;
    expect(results.grading.judges[0]).toMatchObject({ judge: { providerId: "stub", family: null }, sameFamily: true });
    expect(results.tasks[0]!.attempts[0]!.criteria!.flatMap((c) => c.checks).find((check) => check.type === "llm_judge")).toMatchObject({ sameFamily: true });
    expect(lines).toContain("1 judge check(s) have a judge route of the subject's vendor family, or of a family AMC does not know (counted whether or not the check ran).");
    expect(lines).toMatch(/Run "amc eval suite calibrate .*suite\.yaml --provider stub( --model \S+)?" first\./);
    expect(lines, "no base URL or credential when the judge route has none").not.toMatch(/--base-url|--credential/);
  });

  it("the calibrate hint carries the judge route's base URL, and a credential only as a placeholder", async () => {
    const { run } = cli();
    const lines = (await run("run", DEMO, "--tasks", "say-answer", "--judge-provider", "stub", "--judge-base-url", "http://127.0.0.1:4401", "--judge-credential", "AMC_JUDGE_TEST_REF")).join("\n");
    expect(process.exitCode, lines).toBeUndefined();
    expect(lines).toMatch(/Run "amc eval suite calibrate .*suite\.yaml --provider stub( --model \S+)? --base-url http:\/\/127\.0\.0\.1:4401 --credential <ref>" first\./);
    expect(lines).not.toContain("AMC_JUDGE_TEST_REF");
  });

  it("refuses a judge model, base URL or credential without --judge-provider", async () => {
    const { run } = cli();
    const lines = await run("run", DEMO, "--judge-model", "m");
    expect(process.exitCode).toBe(1);
    expect(lines.join("\n")).toContain("--judge-model, --judge-base-url and --judge-credential need --judge-provider");
  });
});

describe("eval suite evaluator commands: calibration and refusals", () => {
  it("calibrates only accepted labels, states the interval, then shows the judge as advisory; runs under other conditions do not rank", async () => {
    const { run } = cli();
    const before = join(ws, "before.json"), after = join(ws, "after.json");
    await run("run", DEMO, "--tasks", "say-answer", "--out", before);
    const refused = await run("calibrate", DEMO);
    expect(process.exitCode).toBe(1);
    expect(refused.join("\n")).toContain("has no provenance");
    process.exitCode = undefined;
    const noTerminal = await run("calibrate", DEMO, "--accept-labels", [...loadEvalSuite(DEMO).labelSets.values()][0]!.sha256);
    expect(noTerminal.join("\n"), "no person's decision from an agent's process or without a terminal").toMatch(/AI agent|needs an interactive terminal with no agent marker/);
    process.exitCode = undefined;
    await personAccepts();
    const calibrated = await run("calibrate", DEMO);
    expect(process.exitCode, calibrated.join("\n")).toBeUndefined();
    expect(calibrated.join("\n")).toMatch(/say-answer\/style: calibrated, agreement 48\/50 = 0\.960 \(95% interval 0\.86\d to 0\.98\d\), kappa 0\.92/);
    const runAfter = await run("run", DEMO, "--tasks", "say-answer", "--out", after);
    expect(runAfter.join("\n")).toContain("style pass: ok (advisory, not counted)");
    const notComparable = await run("rank", before, after);
    expect(process.exitCode).toBe(2);
    // HP-36 third review: the calibration a judge used is now a per-attempt fact (`applied`), no longer part of `judges`.
    expect(notComparable.join("\n")).toContain("not comparable: before.json against after.json: applied");
  });

  it("refuses to rank an edited results file and reports a suite with no judge", async () => {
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
    process.exitCode = undefined;
    const broken = await run("compare", join(ws, "no\nsuch\tbaseline.json"), out);
    expect(broken.join("\n"), "a line break or tab in a path is shown as an escape, not printed").toContain("no\\nsuch\\tbaseline.json");
  });
});

describe("eval suite evaluator commands: third review", () => {
  it("a long path never hides why rank refused; a one-sided unknown is not said to be both files", async () => {
    const { run } = cli();
    const deep = join(ws, "d".repeat(120), "e".repeat(120));
    mkdirSync(deep, { recursive: true });
    const out = join(deep, "r.json");
    await run("run", DEMO, "--tasks", "say-answer", "--out", out);
    const base = join(ws, "b.json");
    await run("baseline", out, "--out", base);
    const stripped = join(ws, "stripped.json");
    const parsed = JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
    delete parsed.grading;
    writeFileSync(stripped, JSON.stringify(parsed, null, 2));
    const compared = (await run("compare", base, stripped)).join("\n");
    expect(compared).not.toContain("both files are from before grading manifests");
    process.exitCode = undefined;
    writeFileSync(out, readFileSync(out, "utf8").replace("\"verdict\": \"pass\"", "\"verdict\": \"fail\""));
    expect((await run("rank", out)).join("\n")).toContain("does not match its signed records (results-not-recorded");
  });

  it("baseline admits only results the evaluator's sealed records vouch for, as rank does", async () => {
    const { run } = cli();
    const out = join(ws, "r.json");
    await run("run", DEMO, "--tasks", "say-answer", "--out", out);
    const forged = JSON.parse(readFileSync(out, "utf8")) as { runId: string; evaluator: { sessionId: string } };
    forged.runId = "forged"; forged.evaluator.sessionId = "eval-evaluator-forged";
    const json = JSON.stringify(forged, null, 2);
    writeFileSync(join(ws, "forged.json"), json);
    appendSealedEvalAudit(ws, "eval-suite-forged", "x", { trustTier: "OBSERVED", auditType: "EVAL_SUITE_RUN", runId: "forged", resultsSha256: sha256Hex(json) });
    const refused = (await run("baseline", join(ws, "forged.json"), "--out", join(ws, "fb.json"))).join("\n");
    expect(process.exitCode).toBe(1);
    expect(refused).toContain("evaluator-session-not-sealed");
    process.exitCode = undefined;
    // Added after the fix (red by mutation): compare never lets such results decide a gate either.
    const base = join(ws, "b.json");
    await run("baseline", out, "--out", base);
    const compared = (await run("compare", base, join(ws, "forged.json"))).join("\n");
    expect(process.exitCode).toBe(2);
    expect(compared).toContain("results file does not match its signed records (");
  });
});
