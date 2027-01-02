/** HP-36: schema rules, the loader's privacy checks, how checks combine into criteria and criteria into a verdict. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { combineChecks, verdictFromCriteria } from "../../src/eval/evaluator.js";
import { checkResult } from "../../src/eval/evaluatorChecks.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { suiteSchema } from "../../src/eval/suiteSchema.js";

const dirs: string[] = [];
it("the suite guide states the advisory rule where authors define criteria", () => {
  const guide = readFileSync("docs/EVAL_SUITES.md", "utf8").split("### Reference solutions")[0]!;
  expect(guide).toContain("Judge-only criteria are advisory");
  expect(guide).toContain("50 labelled examples");
});
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tmp = (): string => { const dir = mkdtempSync(join(tmpdir(), "amc-evaluator-unit-")); dirs.push(dir); return dir; };

const det = { id: "answer", checks: [{ type: "file", path: "a.txt" }] };
const judge = { type: "llm_judge", rubric: "Says \"42\".", labels: "labels.yaml" };
const parse = (task: Record<string, unknown>) => suiteSchema.safeParse({ version: 1, suiteId: "s", tasks: [{ id: "t", prompt: "p", ...task }] });

describe("suite schema (criteria)", () => {
  it("accepts named criteria with the new check kinds, and keeps a graders-only suite as it was", () => {
    const parsed = parse({ criteria: [det, { id: "calls", checks: [{ type: "evidence", assert: "tool-called", tool: "fs.write" }] },
      { id: "shape", required: false, checks: [{ type: "json", source: { file: "a.json" }, schema: { type: "object" } }] }, { id: "style", checks: [judge] }] });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(parse({ graders: [{ type: "contains", expected: "x" }] }).success).toBe(true);
  });

  it("refuses a judge-only criterion marked required, a judge as a grader, and a task with nothing that gates", () => {
    expect(JSON.stringify(parse({ criteria: [det, { id: "style", required: true, checks: [judge] }] }).error?.issues)).toContain("advisory and cannot be required");
    expect(JSON.stringify(parse({ graders: [judge] }).error?.issues)).toContain("llm_judge is not a grader");
    expect(JSON.stringify(parse({ criteria: [{ id: "style", checks: [judge] }] }).error?.issues)).toContain("at least one required criterion");
    expect(JSON.stringify(parse({ criteria: [{ ...det, required: false }] }).error?.issues)).toContain("at least one required criterion");
    expect(JSON.stringify(parse({ criteria: [{ ...det, id: "grader-1" }] }).error?.issues)).toContain("reserved");
    expect(JSON.stringify(parse({ criteria: [{ id: "c", checks: [{ type: "evidence", assert: "tool-called" }] }] }).error?.issues)).toContain("name a tool");
    expect(JSON.stringify(parse({ criteria: [{ id: "c", checks: [{ type: "file", path: "a", exists: false, contains: "x" }] }] }).error?.issues)).toContain("no content test");
  });

  it("the loader refuses grader files or a labelled set inside the agent-visible fixture", () => {
    const dir = tmp();
    mkdirSync(join(dir, "fx", "grader"), { recursive: true });
    writeFileSync(join(dir, "fx", "grader", "check.mjs"), "");
    writeFileSync(join(dir, "fx", "labels.yaml"), "version: 1\nitems: []\n");
    const write = (task: string) => { writeFileSync(join(dir, "suite.yaml"), `version: 1\nsuiteId: s\ntasks:\n  - id: t\n    prompt: p\n    fixture: { dir: fx }\n${task}`); return () => loadEvalSuite(join(dir, "suite.yaml")); };
    expect(write("    graderFixture: { dir: fx/grader }\n    graders: [{ type: tests, command: [node, check.mjs] }]\n")).toThrow(/overlaps the fixture folder/);
    expect(write("    criteria:\n      - { id: a, checks: [{ type: contains, expected: x }] }\n      - { id: b, checks: [{ type: llm_judge, rubric: r, labels: fx/labels.yaml }] }\n")).toThrow(/overlaps the fixture folder/);
  });

  it("checks privacy once across the whole suite, and refuses a fixture reached through a link", () => {
    const dir = tmp();
    mkdirSync(join(dir, "shared"), { recursive: true });
    mkdirSync(join(dir, "real"), { recursive: true });
    writeFileSync(join(dir, "shared", "check.mjs"), "");
    symlinkSync(join(dir, "real"), join(dir, "alias"));
    const write = (tasks: string) => { writeFileSync(join(dir, "suite.yaml"), `version: 1\nsuiteId: s\ntasks:\n${tasks}`); return () => loadEvalSuite(join(dir, "suite.yaml")); };
    const grader = "    graders: [{ type: tests, command: [node, check.mjs] }]\n";
    // Task a hides shared/ as its grader folder; task b shows the same folder to its agent.
    expect(write(`  - id: a\n    prompt: p\n    graderFixture: { dir: shared }\n${grader}  - id: b\n    prompt: p\n    fixture: { dir: shared }\n${grader}`)).toThrow(/overlaps the fixture folder/);
    expect(write(`  - id: a\n    prompt: p\n    fixture: { dir: . }\n${grader}`), "a fixture holding the suite file").toThrow(/the suite file overlaps/);
    expect(write(`  - id: a\n    prompt: p\n    fixture: { dir: alias }\n${grader}`)).toThrow(/link/);
    mkdirSync(join(dir, "real", "inner"), { recursive: true });
    expect(write(`  - id: a\n    prompt: p\n    fixture: { dir: alias/inner }\n${grader}`), "a link in a parent folder").toThrow(/reached through a link/);
  });
});

describe("criteria and verdicts", () => {
  const pass = checkResult("file", "pass", "ok", "");
  const fail = checkResult("file", "fail", "missing", "");
  const error = checkResult("file", "error", "check-error", "");
  const uncalibrated = checkResult("llm_judge", "not-run", "judge-uncalibrated", "");
  it("references name the deciding check, or every gating check on a pass", () => {
    const a = checkResult("file", "pass", "ok", "", "file:a@sha256:1"), b = checkResult("evidence", "pass", "ok", "", "session:s#1..9");
    expect(combineChecks("c", undefined, [a, b]).ref).toBe("file:a@sha256:1 session:s#1..9");
    expect(combineChecks("c", undefined, [a, { ...fail, ref: "file:x@absent" }]).ref).toBe("file:x@absent");
  });

  it("a fail beats an error; an uncalibrated judge never gates or passes; a judge-only criterion is advisory", () => {
    expect(combineChecks("c", undefined, [error, fail]).status).toBe("fail");
    expect(combineChecks("c", undefined, [pass, error]).status).toBe("error");
    expect(combineChecks("c", undefined, [pass, uncalibrated])).toMatchObject({ status: "pass", required: true, advisory: false });
    expect(combineChecks("c", undefined, [fail, uncalibrated]).status).toBe("fail");
    expect(combineChecks("c", undefined, [pass, checkResult("file", "not-run", "skipped", "")]).status, "a skipped deterministic check is never a pass").toBe("not-run");
    expect(combineChecks("j", undefined, [uncalibrated])).toMatchObject({ status: "not-run", reason: "judge-uncalibrated", required: false, advisory: true });
    expect(combineChecks("j", true, [checkResult("llm_judge", "pass", "ok", "")]).required, "a judge-only criterion is never required").toBe(false);
  });

  it("an attempt passes only when every required criterion passes", () => {
    const c = (status: "pass" | "fail" | "error" | "not-run", required = true) => ({ ...combineChecks("x", required, [checkResult("file", status, "r", "")]) });
    expect(verdictFromCriteria([c("pass"), c("fail", false)])).toBe("pass");
    expect(verdictFromCriteria([c("pass"), c("error")])).toBe("error");
    expect(verdictFromCriteria([c("error"), c("fail")])).toBe("fail");
    expect(verdictFromCriteria([c("pass", false)]), "nothing gating means nothing can pass").toBe("error");
  });
});
