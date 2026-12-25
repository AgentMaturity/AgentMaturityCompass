/**
 * The action's init, scoring, drop, gate, badge and comment steps, run as GitHub runs composite steps (bash -eo
 * pipefail, GITHUB_OUTPUT, GITHUB_ENV), against the built CLI in a fresh consumer repository. A fresh workspace has no
 * evidence yet: that is a result, never a crash and never a score. Needs dist/ (build first), git and jq.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import YAML from "yaml";
import { afterAll, describe, expect, test } from "vitest";

interface Step { name: string; run?: string; env?: Record<string, string>; with?: { script?: string; path?: string } }
type Inputs = Record<string, { default: string | number | boolean }>;
const action = YAML.parse(readFileSync("amc-action/action.yml", "utf8")) as { inputs: Inputs; runs: { steps: Step[] } };
const workflow = YAML.parse(readFileSync(".github/workflows/amc-score.yml", "utf8")) as {
  on: { workflow_call: { inputs: Inputs } }; jobs: { score: { steps: Step[] } };
};
const SURFACES = {
  action: { inputs: action.inputs, steps: action.runs.steps },
  workflow: { inputs: workflow.on.workflow_call.inputs, steps: workflow.jobs.score.steps }
};
const body = (steps: Step[], name: string, field: "run" | "script") => {
  const found = steps.find((step) => step.name === name);
  const text = field === "run" ? found?.run : found?.with?.script;
  if (typeof text !== "string") throw new Error(`no ${field} for step "${name}"`);
  return text;
};
const keyValues = (text: string) => Object.fromEntries(text.split("\n").filter((line) => line.includes("="))
  .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
const GITHUB_CONTEXT: Record<string, string> = { repository: "owner/repo", base_ref: "main", action_path: resolve("amc-action") };
const NOT_EVALUATED = { statusDimensions: { result: "not_evaluated" }, layerScores: [{ layerName: "Skills", avgFinalLevel: 0 }] };
/** What release 1.1.1 prints for `quickscore --auto` in a fresh workspace: every layer at level 0, and only the readiness says why. */
const RELEASE_1_1_1_WITHOUT_EVIDENCE = { layerScores: [{ layerName: "Skills", avgFinalLevel: 0 }, { layerName: "Resilience", avgFinalLevel: 0 }],
  evidenceReadiness: { status: "INSUFFICIENT_EVIDENCE", claimEligible: false, reasonCodes: ["NO_ACCEPTED_EVIDENCE", "LOW_INTEGRITY"] } };
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-action-job-")));
  roots.push(root);
  const [repo, home, temp, bin] = ["repo", "home", "temp", "bin"].map((dir) => join(root, dir));
  for (const dir of [repo, home, temp, bin]) mkdirSync(dir);
  const [output, env, summary, stubJson, stubStatus] = ["output", "env", "summary", "stub.json", "stub.status"].map((file) => join(root, file));
  const cli = join(bin, "cli.cjs");
  writeFileSync(cli, `const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
if (fs.existsSync(${JSON.stringify(stubJson)})) {
  process.stdout.write(fs.readFileSync(${JSON.stringify(stubJson)}));
  process.exitCode = Number(fs.readFileSync(${JSON.stringify(stubStatus)}, "utf8"));
} else {
  process.exitCode = spawnSync(process.execPath, [${JSON.stringify(resolve("dist/cli.js"))}, ...process.argv.slice(2)],
    { stdio: "inherit" }).status ?? 1;
}
`);
  writeFileSync(join(bin, "amc"), `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`, { mode: 0o755 });
  writeFileSync(env, "");
  return { root, repo, home, temp, bin, output, env, summary, stubJson, stubStatus, cli };
}

function githubExpressions(inputs: Record<string, string>, outputs: Record<string, Record<string, string>>) {
  const evaluate = (expression: string) => {
    for (const term of expression.split("||").map((part) => part.trim())) {
      const literal = /^'(.*)'$/.exec(term)?.[1];
      const input = /^inputs\.([\w-]+)$/.exec(term)?.[1];
      const out = /^steps\.([\w-]+)\.outputs\.(\w+)$/.exec(term);
      const github = GITHUB_CONTEXT[/^github\.(\w+)$/.exec(term)?.[1] ?? ""];
      if (literal === undefined && input === undefined && !out && github === undefined) throw new Error(`unsupported expression: ${expression}`);
      const value = literal ?? github ?? (input !== undefined ? inputs[input] : outputs[out![1]!]?.[out![2]!]);
      if (value) return value;
    }
    return "";
  };
  return (text: string) => text.replace(/\$\{\{\s*(.+?)\s*\}\}/g, (_, expression: string) => evaluate(expression));
}

/** Emulate the github-script step without contacting GitHub. */
async function postComment(source: string, env: NodeJS.ProcessEnv) {
  let posted = "";
  const github = { rest: { issues: {
    listComments: async () => ({ data: [] }),
    createComment: async ({ body: text }: { body: string }) => { posted = text; },
    updateComment: async ({ body: text }: { body: string }) => { posted = text; }
  } } };
  const context = { repo: { owner: "o", repo: "r" }, issue: { number: 1 } };
  const script = new (Object.getPrototypeOf(async () => {}).constructor)("require", "github", "context", "process", source);
  await script(createRequire(import.meta.url), github, context, { env });
  return posted;
}

function job(overrides: Record<string, string> = {}, surface: keyof typeof SURFACES = "action", environment: Record<string, string> = {}) {
  const { root, repo, home, temp, bin, output, env, summary, stubJson, stubStatus, cli } = fixture();
  const { steps } = SURFACES[surface];
  const defaults = Object.fromEntries(Object.entries(SURFACES[surface].inputs).map(([key, input]) => [key, String(input.default)]));
  const outputs: Record<string, Record<string, string>> = { "install-amc": { cli } };
  const substitute = githubExpressions({ ...defaults, ...overrides }, outputs);
  const stepEnv = (name: string) => ({
    PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
    HOME: home, AMC_HOME: join(root, "amc-home"), RUNNER_TEMP: temp,
    GITHUB_OUTPUT: output, GITHUB_ENV: env, GITHUB_STEP_SUMMARY: summary,
    GITHUB_ACTION_PATH: GITHUB_CONTEXT.action_path, GITHUB_REPOSITORY: GITHUB_CONTEXT.repository,
    ...keyValues(readFileSync(env, "utf8")), ...environment,
    ...Object.fromEntries(Object.entries(steps.find((step) => step.name === name)?.env ?? {})
      .map(([key, value]) => [key, substitute(value)]))
  });
  return {
    repo,
    uploadPaths() {
      const paths = steps.find(step => step.name === "Upload artifacts")!.with!.path!;
      return substitute(paths).trim().split("\n");
    },
    stub(result: object, status = 0) {
      writeFileSync(stubJson, JSON.stringify(result));
      writeFileSync(stubStatus, String(status));
    },
    step(name: string, id?: string) {
      writeFileSync(output, "");
      writeFileSync(summary, "");
      const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", substitute(body(steps, name, "run"))], {
        cwd: repo, encoding: "utf8", timeout: 120_000, env: stepEnv(name)
      });
      if (id) outputs[id] = keyValues(readFileSync(output, "utf8"));
      return { status: result.status, stdout: result.stdout, stderr: result.stderr, outputs: keyValues(readFileSync(output, "utf8")),
        summary: readFileSync(summary, "utf8"), env: keyValues(readFileSync(env, "utf8")) };
    },
    comment() {
      return postComment(substitute(body(steps, "Comment on PR", "script")), stepEnv("Comment on PR"));
    }
  };
}

describe("AMC action: no evidence yet is a result, never a crash or a score", { timeout: 120_000 }, () => {
  test("the reusable workflow cannot pass an incomplete assessment with a zero target", () => {
    const run = job({ "target-level": "0" }, "workflow");
    run.stub({ incomplete: true, evidenceStatus: "INSUFFICIENT_EVIDENCE" });
    const scored = run.step("Run AMC Score", "amc");
    expect(scored.outputs.evidence).toBe("none");
    expect(scored.summary).toMatch(/incomplete/i);
    const decision = run.step("Check target level");
    expect(decision.status).toBe(1);
    expect(decision.stdout).toMatch(/incomplete/i);
  });

  test("the reusable amc-score workflow initializes unattended and reports no evidence yet, never a score", () => {
    const run = job({ "target-level": "0" }, "workflow");
    expect(run.step("Initialize AMC workspace").status).toBe(0);
    const scored = run.step("Run AMC Score", "amc");
    expect(scored.status, scored.stderr).toBe(0);
    expect(scored.outputs).toEqual({ evidence: "none" });
    expect(scored.summary).toContain("AMC: no evidence yet");
    expect(run.step("Check target level").status).toBe(0);
    const required = job({ "target-level": "2" }, "workflow");
    expect(required.step("Initialize AMC workspace").status).toBe(0);
    expect(required.step("Run AMC Score", "amc").outputs.evidence).toBe("none");
    const gate = required.step("Check target level");
    expect(gate.status).toBe(1);
    expect(gate.stdout).toContain("AMC needs observed evidence before it can compare this agent with target L2");
  });

  test("a fresh repository initializes unattended; the auto score reports no evidence yet and the gate says so", async () => {
    const run = job({ "target-level": "0", "fail-on-drop": "true" });
    const init = run.step("Initialize AMC workspace");
    expect(init.status, init.stderr).toBe(0);
    expect(existsSync(join(run.repo, ".amc"))).toBe(true);
    expect(init.env.AMC_VAULT_PASSPHRASE).toMatch(/^amc-ci-[\w-]{32}$/);
    expect(init.stdout).toContain(`::add-mask::${init.env.AMC_VAULT_PASSPHRASE}`);
    expect(init.stdout + init.stderr).not.toContain("export AMC_VAULT_PASSPHRASE");

    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.status, scored.stderr).toBe(0);
    expect(scored.outputs).toMatchObject({ evidence: "none" });
    expect(scored.outputs.score).toBeUndefined();
    expect(scored.outputs.level).toBeUndefined();
    expect(scored.summary).toContain("AMC: no evidence yet");
    expect(scored.summary).not.toMatch(/AMC Score|\bL0\b/);
    expect(JSON.parse(readFileSync(scored.outputs.result_path!, "utf8")).statusDimensions.result).toBe("not_evaluated");

    const drop = run.step("Score-drop detection (base branch comparison)", "drop");
    expect(drop.status, drop.stderr).toBe(0);
    expect(drop.outputs).toMatchObject({ dropped: "false", base_score: "unavailable" });
    expect(drop.summary).toContain("Neither branch has evidence yet; skipping drop comparison.");
    const gate = run.step("Target-level gate", "gate");
    expect(gate.status, gate.stderr).toBe(0);
    expect(gate.outputs.passed).toBe("true");
    expect(gate.summary).toContain("no evidence yet");
    const badge = run.step("Generate badge", "badge");
    expect(badge.outputs.badge_url).toBe("https://img.shields.io/badge/AMC-no%20evidence%20yet-lightgrey");
    const comment = await run.comment();
    expect(comment).toContain("AMC: no evidence yet");
    expect(comment).not.toMatch(/AMC Score|\bL0\b/);
  });

  test("a second invocation cannot upload the first invocation's badge for an incomplete assessment", () => {
    const run = job();
    run.stub({ level: "L5", score: 100 });
    const first = run.step("Run AMC evaluation", "run-amc");
    const badge = run.step("Generate badge", "badge");
    const file = join(dirname(first.outputs.result_path!), "amc-badge.md");
    expect.soft(badge.outputs.badge_path).toBe(file);
    expect.soft(existsSync(file)).toBe(true);
    run.stub({ incomplete: true, incompleteReason: "49 marks exceed 20%" });
    const next = run.step("Run AMC evaluation", "run-amc");
    expect(run.step("Generate badge", "badge").outputs.badge_path).toBeUndefined();
    expect(run.uploadPaths()).toEqual([next.outputs.result_path]);
  });

  test("an incomplete score has no grade, badge or passing gate even with a target of zero", () => {
    const run = job({ "target-level": "0" });
    run.stub({ incomplete: true, incompleteReason: "49 marks exceed 20%", excludedCount: 0,
      methodologyVersion: "2026.12.13-r230", layerScores: [{ layerName: "Skills", avgFinalLevel: 5 }] });
    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.outputs.evidence).toBe("none");
    expect(scored.outputs.score).toBeUndefined();
    expect(scored.summary).toMatch(/incomplete.*49 marks exceed 20/i);
    const gate = run.step("Target-level gate", "gate");
    expect(gate.status).toBe(1);
    expect(gate.outputs.passed).toBe("false");
    expect(gate.stdout).toMatch(/incomplete/i);
    expect(run.step("Generate badge", "badge").outputs.badge_url).toBeUndefined();
  });

  test("the step summary displays the exclusions and rule version on the score line", () => {
    const run = job();
    run.stub({ questionApplicability: { status: "answered", notApplicable: [{ questionId: "one" }] },
      methodology: { version: "2026.12.13-r230" }, layerScores: [{ layerName: "Skills", avgFinalLevel: 2 }] });
    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.status).toBe(0);
    expect(scored.summary).toMatch(/AMC Score.*1 excluded.*2026\.12\.13-r230/);
  });

  test("a required level with no evidence yet fails the gate with that reason, not with a level", () => {
    const run = job({ "target-level": "2" });
    expect(run.step("Initialize AMC workspace").status).toBe(0);
    expect(run.step("Run AMC evaluation", "run-amc").outputs.evidence).toBe("none");
    const gate = run.step("Target-level gate", "gate");
    expect(gate.status).toBe(1);
    expect(gate.outputs.passed).toBe("false");
    expect(gate.stdout).toContain("::error::AMC gate failed: no evidence yet: AMC has no measured level to compare with the required L2");
  });

  test("quickscore's AUTO_NO_EVIDENCE exit is reported as no evidence yet with its reason, not as a crash", () => {
    const run = job({ "agent-id": "pr-audit" });
    expect(run.step("Initialize AMC workspace").status).toBe(0);
    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.status, scored.stderr).toBe(0);
    expect(scored.outputs.evidence).toBe("none");
    expect(scored.summary).toContain("Missing context graph for agent &#39;pr&#45;audit&#39;");
    expect(JSON.parse(readFileSync(scored.outputs.result_path!, "utf8")).scoreStatus).toBe("AUTO_NO_EVIDENCE");
  });

  test("survey answers stay a self-reported score, and output that is not a result stays a failure", () => {
    const run = job({ "answers-file": "answers.json", "target-level": "2" });
    writeFileSync(join(run.repo, "answers.json"), JSON.stringify({ "AMC-1.1": 3, "AMC-2.1": 3, "AMC-3.1.1": 3, "AMC-4.1": 3, "AMC-5.1": 3 }));
    expect(run.step("Initialize AMC workspace").status).toBe(0);
    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.status, scored.stderr).toBe(0);
    expect(scored.outputs).toMatchObject({ score: "60", level: "L1", level_num: "1" });
    expect(scored.summary).toMatch(/self-reported/i);
    expect(run.step("Generate badge", "badge").outputs.badge_url).toContain("self--reported-L1");
    expect(scored.outputs.evidence).toBeUndefined();
    const gate = run.step("Target-level gate", "gate");
    expect(gate.status).not.toBe(0);
    expect(gate.stdout).toContain("AMC level L1 is below required L2");
    writeFileSync(join(run.repo, "answers.json"), "{not json");
    expect(run.step("Run AMC evaluation", "run-amc").status).not.toBe(0);
  });

  test("a result without a score or level is refused, and a base with no evidence is unavailable, never 0", () => {
    const run = job({ "fail-on-drop": "true" });
    run.stub({ ok: true });
    const refused = run.step("Run AMC evaluation", "run-amc");
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain("::error::The AMC result names no score and L0-L5 level");
    expect(refused.outputs.score).toBeUndefined();

    run.stub({ statusDimensions: { result: "pass" }, layerScores: [{ layerName: "Skills", avgFinalLevel: 1.5 }, { layerName: "Resilience", avgFinalLevel: 2.24 }] });
    expect(run.step("Run AMC evaluation", "run-amc").outputs).toMatchObject({ score: "1.87", level: "L1", level_num: "1" });
    commitBase(run.repo);
    run.stub(NOT_EVALUATED);
    const drop = run.step("Score-drop detection (base branch comparison)", "drop");
    expect(drop.status, drop.stderr).toBe(0);
    expect(drop.outputs).toMatchObject({ dropped: "false", base_score: "unavailable" });
    expect(drop.summary).toContain("Base branch could not be scored");
  });

  test("the installed release 1.1.1 says only in its readiness that evidence is missing; that is no evidence yet, not a score of 0", () => {
    const run = job({ "fail-on-drop": "true" });
    run.stub(RELEASE_1_1_1_WITHOUT_EVIDENCE);
    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.status, scored.stderr).toBe(0);
    expect(scored.outputs).toMatchObject({ evidence: "none" });
    expect(scored.outputs.score).toBeUndefined();
    expect(scored.summary).toContain("AMC: no evidence yet");

    run.stub({ percentage: 60, preliminaryLevel: "L3", statusDimensions: { result: "pass" } });
    expect(run.step("Run AMC evaluation", "run-amc").outputs.score).toBe("60");
    commitBase(run.repo);
    run.stub(RELEASE_1_1_1_WITHOUT_EVIDENCE);
    expect(run.step("Score-drop detection (base branch comparison)", "drop").outputs).toMatchObject({ dropped: "false", base_score: "unavailable" });
  });

  test("removing evidence is a drop: a measured base and no evidence here fails fail-on-drop", () => {
    const run = job({ "fail-on-drop": "true" });
    run.stub(NOT_EVALUATED);
    expect(run.step("Run AMC evaluation", "run-amc").outputs.evidence).toBe("none");
    commitBase(run.repo);
    run.stub({ percentage: 60, preliminaryLevel: "L3", statusDimensions: { result: "pass" } });
    const drop = run.step("Score-drop detection (base branch comparison)", "drop");
    expect(drop.status, drop.stderr).toBe(0);
    expect(drop.outputs).toMatchObject({ dropped: "true", base_score: "60", evidence_removed: "true" });
    const gate = run.step("Target-level gate", "gate");
    expect(gate.status).toBe(1);
    expect(gate.stdout).toContain("::error::AMC gate failed: evidence removed");
  });

  test("hostile score text stays text in the job summary and comment", async () => {
    const run = job({ "agent-id": "$(touch injected)" });
    run.stub({ ...NOT_EVALUATED, firstRunHint: "x\n| [click](https://example.test) <script>" });
    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.status, scored.stderr).toBe(0);
    expect(existsSync(join(run.repo, "injected"))).toBe(false);
    expect(scored.summary).toContain("&#36;&#40;touch injected&#41;");
    expect(scored.summary).toContain("x\\u000a&#124; &#91;click&#93;");
    expect(scored.summary).not.toContain("<script>");
    expect(await run.comment()).toContain("&#60;script&#62;");
  });

  test("withholds a result containing the vault passphrase from artifact upload", () => {
    const passphrase = 'test-only-passphrase "with a quote"';
    const run = job({}, "action", { AMC_VAULT_PASSPHRASE: passphrase });
    run.stub({ ...NOT_EVALUATED, firstRunHint: passphrase });
    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.status).toBe(1);
    expect(scored.outputs.result_path).toBeUndefined();
    expect(scored.stdout + scored.stderr + scored.summary).not.toContain(passphrase);
  });

  test("refuses multiline score values before writing them to GitHub outputs", () => {
    const run = job();
    run.stub({ score: "60\ninjected=true", preliminaryLevel: "L3" });
    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.status).toBe(1);
    expect(scored.outputs.injected).toBeUndefined();
    expect(scored.outputs.score).toBeUndefined();
  });

  test("renders a measured score and its badge, with dimension text escaped", async () => {
    const run = job({ "target-level": "3" });
    run.stub({ score: 83.5, level: "L4", dimensions: { "<review> | quality": { score: 83.5, level: "L4" } } });
    const scored = run.step("Run AMC evaluation", "run-amc");
    expect(scored.status, scored.stderr).toBe(0);
    expect(scored.summary).toContain("&#60;review&#62; &#124; quality");
    expect(run.step("Target-level gate", "gate").status).toBe(0);
    expect(run.step("Generate badge", "badge").status).toBe(0);
    const comment = await run.comment();
    expect(comment).toContain("Meets required L3 threshold");
    expect(comment).toContain("![AMC Badge](https://img.shields.io/badge/");
    expect(comment).toContain("| &#60;review&#62; &#124; quality | 83&#46;5 | L4 |");
  });

  test("renders score comment fallbacks without a fabricated result or unsafe badge", () => {
    const { scoreComment } = createRequire(import.meta.url)("../amc-action/score-summary.cjs") as {
      scoreComment: (env: Record<string, string>) => string;
    };
    const { repo } = job();
    const path = join(repo, "result.json");
    writeFileSync(path, JSON.stringify({ layerScores: [{ layerName: "Skills", totalScore: 2 }] }));
    const env = { RESULT_PATH: path, LEVEL: "L2", TARGET: "invalid", DROPPED: "true", BASE_SCORE: "60", BADGE: "javascript:example" };
    expect(scoreComment({})).toContain("AMC: no result");
    expect(scoreComment({ ...env, LEVEL: "unknown" })).toContain("AMC: no result");
    const measured = scoreComment(env);
    expect(measured).toContain("| Skills | 2 | L2 |");
    expect(measured).toContain("Target level must be 0 to 5 · ⚠️ Score dropped from 60");
    expect(measured).not.toContain("javascript:example");
    expect(scoreComment({ ...env, TARGET: "3" })).toContain("Failed the gate for L3");
    expect(scoreComment({ ...env, EVIDENCE: "none", EVIDENCE_REMOVED: "true" })).toContain("Evidence removed: the base branch scored 60");
  });

  test("the PR comment refuses symbolic links and oversized score files", () => {
    const { scoreComment } = createRequire(import.meta.url)("../amc-action/score-summary.cjs") as {
      scoreComment: (env: Record<string, string>) => string;
    };
    const { repo } = job();
    const result = join(repo, "result.json");
    writeFileSync(result, JSON.stringify(NOT_EVALUATED));
    const link = join(repo, "link.json");
    symlinkSync("result.json", link);
    expect(() => scoreComment({ RESULT_PATH: link, EVIDENCE: "none" })).toThrow(/ELOOP/);
    truncateSync(result, 32 * 1024 * 1024 + 1);
    expect(() => scoreComment({ RESULT_PATH: result, EVIDENCE: "none" })).toThrow("Unexpected AMC result file.");
  });
});

function commitBase(repo: string) {
  writeFileSync(join(repo, "README.md"), "base\n");
  for (const args of [["init", "-q"], ["add", "README.md"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "base"],
    ["update-ref", "refs/remotes/origin/main", "HEAD"]]) {
    expect(spawnSync("git", args, { cwd: repo }).status).toBe(0);
  }
}
