/** HP-36: the agent's attempt folder read as hostile input, and staging for command graders. */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileCheck, jsonCheck, MAX_CHECK_READ_BYTES, type AttemptEvidence } from "../../src/eval/evaluatorChecks.js";
import { gradeCommand, gradeText, stageGradingDir } from "../../src/eval/suiteGraders.js";
import { attemptGuard } from "../../src/eval/suiteRunner.js";
import { SandboxRunner } from "../../src/sandbox/sandboxRunner.js";
import type { ToolExecution } from "../../src/tools/toolTypes.js";
import { sha256Hex } from "../../src/utils/hash.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tmp = (): string => { const dir = mkdtempSync(join(tmpdir(), "amc-evaluator-hostile-")); dirs.push(dir); return dir; };
const evidence = (attemptDir: string, finalText: string | null = null): AttemptEvidence => ({ workspace: attemptDir, sessionId: "s", attemptDir, rows: [], finalText });
const stage = (dir: string, outputs: string[]) => stageGradingDir({ fixture: [], attemptDir: dir, outputs, allowUnconfined: false, workspace: dir });

function hostileFolder(): { dir: string; outside: string } {
  const dir = tmp(), outside = tmp();
  writeFileSync(join(outside, "secret.txt"), "outside 42\n");
  symlinkSync(outside, join(dir, "sub"));
  symlinkSync(join(outside, "secret.txt"), join(dir, "leaf.txt"));
  linkSync(join(outside, "secret.txt"), join(dir, "hard.txt"));
  expect(spawnSync("/bin/sh", ["-c", `mkfifo "${join(dir, "pipe")}"`]).status).toBe(0);
  return { dir, outside };
}

describe("file and json checks (bounded, fail closed)", () => {
  it("reads plain files, with spaces or accents in the name, and refuses links, pipes and hard links", () => {
    const { dir } = hostileFolder();
    writeFileSync(join(dir, "Final answer.txt"), "42\n");
    expect(fileCheck({ type: "file", path: "Final answer.txt", exists: true, sha256: sha256Hex("42\n"), equals: "42\n", contains: "42" }, evidence(dir))).toMatchObject({ status: "pass", ref: `file:Final answer.txt@sha256:${sha256Hex("42\n")}` });
    expect(fileCheck({ type: "file", path: "sub/secret.txt", exists: true, contains: "42" }, evidence(dir))).toMatchObject({ status: "error", reason: "link-not-followed" });
    expect(fileCheck({ type: "file", path: "sub/missing.txt", exists: false }, evidence(dir)), "an absence check under a linked parent is no pass").toMatchObject({ status: "error", reason: "link-not-followed" });
    expect(fileCheck({ type: "file", path: "leaf.txt", exists: true }, evidence(dir))).toMatchObject({ status: "error", reason: "link-not-followed" });
    expect(fileCheck({ type: "file", path: "hard.txt", exists: true, contains: "42" }, evidence(dir))).toMatchObject({ status: "error", reason: "hard-link" });
    expect(fileCheck({ type: "file", path: "pipe", exists: true }, evidence(dir))).toMatchObject({ status: "error", reason: "not-a-plain-file" });
    expect(fileCheck({ type: "file", path: "gone.txt", exists: false }, evidence(dir))).toMatchObject({ status: "pass", ref: "file:gone.txt@absent" });
    writeFileSync(join(dir, "big.txt"), Buffer.alloc(MAX_CHECK_READ_BYTES + 1));
    expect(fileCheck({ type: "file", path: "big.txt", exists: true }, evidence(dir))).toMatchObject({ status: "error", reason: "too-large" });
  });

  it("json: matches a schema; duplicate keys, deep nesting and unreadable sources are refused, never passed", () => {
    const dir = tmp();
    writeFileSync(join(dir, "a.json"), "{\"answer\":42}");
    const schema = { type: "object", required: ["answer"], properties: { answer: { type: "number" } } };
    expect(jsonCheck({ type: "json", source: { file: "a.json" }, schema }, evidence(dir)).status).toBe("pass");
    expect(jsonCheck({ type: "json", source: "final-text", schema }, evidence(dir, "{\"answer\":\"x\",\"answer\":42}")).reason, "a duplicate member name").toBe("json-ambiguous");
    expect(jsonCheck({ type: "json", source: "final-text", schema: {} }, evidence(dir, `${"[".repeat(70)}${"]".repeat(70)}`)).reason, "nesting past 64").toBe("json-ambiguous");
    expect(jsonCheck({ type: "json", source: "final-text", schema }, evidence(dir, "{\"answer\":\"42\"}")).reason).toBe("schema-mismatch");
    expect(jsonCheck({ type: "json", source: "final-text", schema }, evidence(dir, "not json")).reason).toBe("not-json");
    expect(jsonCheck({ type: "json", source: "final-text", schema }, evidence(dir, null)).status).toBe("error");
    expect(jsonCheck({ type: "json", source: "final-text", schema: { type: "no-such-type" } }, evidence(dir, "{}")).status).toBe("error");
  });
});

describe("text checks over the agent's reply", () => {
  it("stops a regular expression that backtracks badly on the reply: error, never a pass or a hang", () => {
    const started = Date.now();
    const graded = gradeText({ type: "regex", pattern: "^(a+)+$", flags: "" }, `${"a".repeat(32)}b`);
    expect(graded).toMatchObject({ status: "error", reason: "regex-timeout" });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(gradeText({ type: "regex", pattern: "^a+b$", flags: "" }, `${"a".repeat(32)}b`).status).toBe("pass");
  });
});

describe("staging for command graders", () => {
  it("uses the mode of the last source for each file only inside the private grading directory", () => {
    const dir = tmp();
    const file = (relativePath: string, mode: number) => ({ relativePath, bytes: Buffer.from("starter"), mode, sha256: "test" });
    writeFileSync(join(dir, "answer.sh"), "answer");
    chmodSync(join(dir, "answer.sh"), 0o700);
    const staged = stageGradingDir({ fixture: [file("answer.sh", 0o644), file("check", 0o700)],
      attemptDir: dir, outputs: ["answer.sh"], graderFixture: [file("check", 0o755)], allowUnconfined: false, workspace: dir });
    try {
      expect(statSync(staged.dir).mode & 0o077).toBe(0);
      expect(statSync(join(staged.dir, "answer.sh")).mode & 0o777).toBe(0o700);
      expect(statSync(join(staged.dir, "check")).mode & 0o777).toBe(0o755);
    } finally { rmSync(staged.dir, { recursive: true, force: true }); }
  });

  it("stages outputs with spaces and accents as on base, keeps their mode, and names absent ones missing", () => {
    const dir = tmp();
    for (const name of ["answer.txt", "Final answer.txt", "Résumé.txt"]) writeFileSync(join(dir, name), "OK");
    writeFileSync(join(dir, "run.sh"), "#!/bin/sh\n");
    chmodSync(join(dir, "run.sh"), 0o755); // Explicit fixture mode even when the invoking process uses umask 077.
    writeFileSync(join(dir, "big.bin"), Buffer.alloc(MAX_CHECK_READ_BYTES + 10));
    const staged = stage(dir, ["answer.txt", "Final answer.txt", "Résumé.txt", "run.sh", "big.bin", "absent.txt"]);
    try {
      expect(staged.copiedOutputs).toEqual(["answer.txt", "Final answer.txt", "Résumé.txt", "run.sh", "big.bin"]);
      expect(staged.missingOutputs).toEqual(["absent.txt"]);
      expect(staged.refusedOutputs).toEqual([]);
      expect(readFileSync(join(staged.dir, "Résumé.txt"), "utf8")).toBe("OK");
      expect(statSync(join(staged.dir, "run.sh")).mode & 0o777).toBe(0o755);
    } finally { rmSync(staged.dir, { recursive: true, force: true }); }
  });

  it("a refused output is a check error, never a 'missing' file a command could pass on", async () => {
    const { dir } = hostileFolder();
    const staged = stage(dir, ["sub/secret.txt", "hard.txt", "pipe"]);
    try {
      expect(staged.copiedOutputs).toEqual([]);
      expect(staged.refusedOutputs).toEqual(["sub/secret.txt (link-not-followed)", "hard.txt (hard-link)", "pipe (not-a-plain-file)"]);
      expect(existsSync(join(staged.dir, "sub", "secret.txt"))).toBe(false);
    } finally { rmSync(staged.dir, { recursive: true, force: true }); }
    const graded = await gradeCommand({ type: "script", command: [process.execPath, "-e", "process.exit(0)"], timeoutMs: 60_000, passExitCode: 0 },
      { fixture: [], attemptDir: dir, outputs: ["hard.txt"], allowUnconfined: true, workspace: dir, runner: new SandboxRunner({ backends: [], allowUnconfined: true }) });
    expect(graded).toMatchObject({ status: "error", reason: "output-refused" });
  });

  it("removes a partly built grading folder when staging fails", () => {
    const dir = tmp();
    writeFileSync(join(dir, "check.mjs"), "x");
    const scratch = tmp();
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = scratch; // os.tmpdir() reads it on every call, so the grading folder lands where nothing else writes
    try {
      // A grader-only file whose parent is an output file cannot be written: staging throws after making the folder.
      expect(() => stageGradingDir({ fixture: [], graderFixture: [{ relativePath: "check.mjs/inner", bytes: Buffer.from("g"), sha256: "", mode: 0o644 }], attemptDir: dir,
        outputs: ["check.mjs"], allowUnconfined: false, workspace: dir })).toThrow();
      expect(readdirSync(scratch)).toEqual([]);
    } finally { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous; }
  });
});

describe("the attempt guard", () => {
  it("checks the physical path, as the file tools open it: a link inside the attempt pointing elsewhere is refused", () => {
    const ws = tmp();
    const attempt = join(ws, "workspace", "output", "amc-eval", "r", "t", "1");
    mkdirSync(attempt, { recursive: true });
    mkdirSync(join(ws, "workspace", "other"), { recursive: true });
    symlinkSync(join(ws, "workspace", "other"), join(attempt, "alias"));
    const guard = attemptGuard(ws, attempt, "eval s/t#1");
    const call = (path: string) => guard({ name: "fs.read", arguments: { path } } as unknown as ToolExecution);
    expect(call("workspace/output/amc-eval/r/t/1/answer.txt")).toBeUndefined();
    expect(call("workspace/output/amc-eval/r/t/1/alias/secret.txt")).toContain("through a link");
  });
});
