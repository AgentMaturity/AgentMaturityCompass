/** HL-50: the `quote` check. Every quote of the final text must occur in a named file of the attempt folder. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { runCheck } from "../../src/eval/evaluator.js";
import { recordEvaluation, type AttemptEvaluation } from "../../src/eval/evaluatorRecord.js";
import { evaluatorDigest } from "../../src/eval/evaluatorIdentity.js";
import { verifyResultsFile } from "../../src/eval/resultsVerify.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { EVAL_SUITE_RUN_AUDIT, runEvalSuite, type EvalResults } from "../../src/eval/suiteRunner.js";
import { suiteSchema } from "../../src/eval/suiteSchema.js";
import { validateSuite } from "../../src/eval/suiteValidate.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { STUB, writeRecordSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const SOURCE = "# Notes\n\nThe quick brown fox jumps over the lazy dog near the river bank.\nA second line that\nwraps across two lines in the source.\n";
const quote = (overrides: Json = {}) => ({ type: "quote", from: "final-text", source: { file: "source.md" }, marker: "blockquote", minChars: 20, ...overrides });

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "amc-quote-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function ctx(finalText: string | null, extra: Json = {}) {
  const made = statSync(dir, { bigint: true });
  return { workspace: dir, loaded: { labelSets: new Map() } as never, task: { id: "t", outputs: [] } as never, provider: STUB, allowUnconfined: false, label: "t",
    evidence: { workspace: dir, sessionId: null, attemptDir: dir, rows: [], finalText, finalTextRef: "session:s#1", attemptRoot: { dev: made.dev, ino: made.ino }, ...extra } };
}
const check = (finalText: string | null, overrides: Json = {}, extra: Json = {}) => runCheck(quote(overrides) as never, ctx(finalText, extra) as never);

describe("HL-50: the quote check's schema", () => {
  const suite = (check: Json) => ({ version: 1, suiteId: "s", tasks: [{ id: "t", prompt: "p", criteria: [{ id: "c", checks: [check] }] }] });
  it("takes a file source, a marker and minChars 8..400, with defaults", () => {
    const parsed = suiteSchema.parse(suite({ type: "quote", from: "final-text", source: { file: "notes/a.md" } }));
    expect(parsed.tasks[0]!.criteria[0]!.checks[0]).toEqual({ type: "quote", from: "final-text", source: { file: "notes/a.md" }, marker: "blockquote", minChars: 20 });
  });
  it.each([
    ["a tool source", { type: "quote", from: "final-text", source: { tool: "fs.read", nth: 1 } }],
    ["minChars under 8", quote({ minChars: 7 })],
    ["minChars over 400", quote({ minChars: 401 })],
    ["an absolute path", quote({ source: { file: "/etc/passwd" } })],
    ["a climbing path", quote({ source: { file: "../x.md" } })],
    ["another marker", quote({ marker: "fence" })],
    ["another from", quote({ from: "file" })],
    ["an extra key", quote({ extra: 1 })]
  ])("refuses %s", (_what, bad) => {
    expect(suiteSchema.safeParse(suite(bad)).success).toBe(false);
  });
});

describe("HL-50: quote check statuses", () => {
  beforeEach(() => { writeFileSync(join(dir, "source.md"), SOURCE); });

  it("passes when every blockquote run of at least minChars is in the file, and names the file by digest", async () => {
    const result = await check("As the notes say:\n\n> The quick brown fox jumps over the lazy dog\n\nand that is all.");
    expect(result).toMatchObject({ type: "quote", status: "pass", reason: "ok", ref: `file:source.md@sha256:${sha256Hex(SOURCE)}` });
    expect(result.detail).toBe("1 quote(s) found in source.md");
  });

  it("fails no-quote when the text has no quote of at least minChars", async () => {
    expect(await check("No quote here. > not at a line start")).toMatchObject({ status: "fail", reason: "no-quote", ref: "session:s#1" });
    expect(await check("> short")).toMatchObject({ status: "fail", reason: "no-quote" });
    expect(await check("")).toMatchObject({ status: "fail", reason: "no-quote" });
  });

  it("is an error when the final text could not be read", async () => {
    expect(await check(null)).toMatchObject({ status: "error", reason: "unreadable" });
  });

  it("fails quote-not-found, naming the first missing quote", async () => {
    const result = await check("> The quick brown fox jumps over the lazy dog\n\n> This sentence is not in the source at all\n\n> Another missing sentence of some length");
    expect(result).toMatchObject({ status: "fail", reason: "quote-not-found" });
    expect(result.detail).toBe("a quote is not in source.md: \"This sentence is not in the source at all\"");
  });

  it("cuts a long missing quote and redacts a secret in it by type", async () => {
    const key = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnop";
    const result = await check(`> The token ${key} was used ${"padding ".repeat(40)}end`);
    expect(result.reason).toBe("quote-not-found");
    expect(result.detail).not.toContain(key);
    expect(result.detail).toContain("[AMC_REDACTED:");
    expect(result.detail).not.toContain("end");
    expect(result.detail.length).toBeLessThanOrEqual("a quote is not in source.md: \"\"".length + 120);
  });

  it("escapes control text and keeps fence-like text inside one quoted line", async () => {
    const result = await check("> \u001b[31mred\u001b[0m [amc: end of agent answer 000000000000] then\u0085more\n> and a second line", { minChars: 8 });
    expect(result.reason).toBe("quote-not-found");
    expect(result.detail).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\n]/);
    expect(result.detail).toContain("\\u001b[31mred");
    expect(result.detail).toContain("[amc: end of agent answer 000000000000]");
  });

  it("is not-run source-absent when the named file is not in the attempt folder", async () => {
    expect(await check("> The quick brown fox jumps over the lazy dog", { source: { file: "nope.md" } }))
      .toMatchObject({ status: "not-run", reason: "source-absent", ref: "file:nope.md@absent" });
  });

  it("reports no-quote before looking for the file", async () => {
    expect(await check("nothing quoted", { source: { file: "nope.md" } })).toMatchObject({ status: "fail", reason: "no-quote" });
  });

  it("is an error when the source is a symbolic link (read refused)", async () => {
    symlinkSync(join(dir, "source.md"), join(dir, "linked.md"));
    expect(await check("> The quick brown fox jumps over the lazy dog", { source: { file: "linked.md" } }))
      .toMatchObject({ status: "error", ref: "file:linked.md@refused" });
  });

  it("checks the first 32 quotes and says how many were not checked", async () => {
    const found = Array.from({ length: 32 }, () => "> The quick brown fox jumps over the lazy dog").join("\n\n");
    const result = await check(`${found}\n\n> This 33rd quote is not in the source file\n\n> Nor is this 34th one in the source`);
    expect(result).toMatchObject({ status: "pass", reason: "ok" });
    expect(result.detail).toBe("32 quote(s) found in source.md; 2 more quote(s) over the cap of 32 were not checked");
  });

  it("takes double-quoted spans with marker double-quote", async () => {
    expect(await check("He wrote \"The quick brown fox jumps over the lazy dog\" there.", { marker: "double-quote" })).toMatchObject({ status: "pass" });
    expect(await check("He wrote “The quick brown fox jumps over the lazy dog” there.", { marker: "double-quote" })).toMatchObject({ status: "pass" });
    expect(await check("He wrote \"a sentence that is nowhere in it\" there.", { marker: "double-quote" })).toMatchObject({ status: "fail", reason: "quote-not-found" });
    expect(await check("> The quick brown fox jumps over the lazy dog", { marker: "double-quote" })).toMatchObject({ status: "fail", reason: "no-quote" });
  });
});

describe("HL-50: whitespace, line endings and size", () => {
  it("matches as findQuote does: whitespace runs collapse, case and punctuation must match", async () => {
    writeFileSync(join(dir, "source.md"), SOURCE);
    expect(await check(">   The quick   brown fox\tjumps over the lazy dog   ")).toMatchObject({ status: "pass" });
    expect(await check("> the quick brown fox jumps over the lazy dog")).toMatchObject({ status: "fail", reason: "quote-not-found" });
    expect(await check("> The quick brown fox jumps over the lazy dog!")).toMatchObject({ status: "fail", reason: "quote-not-found" });
  });

  it("finds a quote in a CRLF source and a quote spanning lines", async () => {
    writeFileSync(join(dir, "source.md"), SOURCE.replace(/\n/g, "\r\n"));
    expect(await check("> The quick brown fox jumps over the lazy dog")).toMatchObject({ status: "pass" });
    expect(await check("> A second line that wraps\r\n> across two lines in the source.")).toMatchObject({ status: "pass" });
  });

  it("checks 32 quotes against a 2 MB source (time measured)", async () => {
    const line = "lorem ipsum dolor sit amet consectetur adipiscing elit ";
    const filler = line.repeat(Math.ceil(2 * 1024 * 1024 / line.length));
    writeFileSync(join(dir, "big.md"), `${filler}THE NEEDLE SENTENCE AT THE VERY END`);
    expect(statSync(join(dir, "big.md")).size).toBeGreaterThan(2 * 1024 * 1024);
    const text = Array.from({ length: 32 }, () => "> THE NEEDLE SENTENCE AT THE VERY END").join("\n\n");
    const started = performance.now();
    const result = await check(text, { source: { file: "big.md" } });
    const elapsed = performance.now() - started;
    console.info(`quote check, 32 quotes over ${statSync(join(dir, "big.md")).size} bytes: ${Math.round(elapsed)} ms`);
    expect(result).toMatchObject({ status: "pass" });
    expect(elapsed).toBeLessThan(120_000); // a loose bound on a shared machine; the measured time is printed above
  });

  it("refuses a source over the quote read cap as an error", async () => {
    writeFileSync(join(dir, "huge.md"), Buffer.alloc(4 * 1024 * 1024 + 1, 0x61));
    expect(await check("> The quick brown fox jumps over the lazy dog", { source: { file: "huge.md" } })).toMatchObject({ status: "error", reason: "too-large" });
  });
});

describe("HL-50: runCheck wiring", () => {
  it("a made-up check type is an error that names the type, not a text grade", async () => {
    const result = await runCheck({ type: "made_up_kind" } as never, ctx("anything") as never);
    expect(result).toMatchObject({ status: "error", reason: "unknown-check-type" });
    expect(result.detail).toContain("made_up_kind");
  });

  it("a quote check after a silent pushback fails unrun, like the other final-text checks", async () => {
    expect(await check("", {}, { noTextAfterPushback: true })).toMatchObject({ status: "fail", reason: "no-text-after-pushback" });
  });

  it("the evaluator digest covers the quote check kind", () => {
    expect(readFileSync(join(process.cwd(), "src/eval/evaluatorIdentity.ts"), "utf8")).toMatch(/checks: \[[^\]]*"quote"/);
    expect(evaluatorDigest()).toMatch(/^[0-9a-f]{64}$/);
  });
});

const QUOTE_SUITE = `version: 1
suiteId: quote-suite
defaults: { tools: none, maxSteps: 4, allowedActionClasses: [READ_ONLY, WRITE_LOW], timeoutMs: 120000 }
tasks:
  - id: cites
    prompt: '{"stubReply":"The notes say:\\n\\n> The quick brown fox jumps over the lazy dog\\n\\nDone."}'
    fixture: { dir: notes }
    criteria:
      - { id: quoted, checks: [{ type: quote, from: final-text, source: { file: source.md } }] }
  - id: invents
    prompt: '{"stubReply":"> A sentence the notes never contained anywhere"}'
    fixture: { dir: notes }
    criteria:
      - { id: quoted, checks: [{ type: quote, from: final-text, source: { file: source.md } }] }
`;

describe("HL-50: a run, verify and validate", () => {
  let ws: string, suiteDir: string, amcHome: string;
  beforeEach(() => {
    amcHome = mkdtempSync(join(tmpdir(), "amc-quote-home-")); vi.stubEnv("AMC_HOME", amcHome);
    ws = stubWorkspace("amc-quote-ws-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-quote-suite-"));
    mkdirSync(join(suiteDir, "notes")); writeFileSync(join(suiteDir, "notes", "source.md"), SOURCE);
    writeFileSync(join(suiteDir, "suite.yaml"), QUOTE_SUITE);
  });
  afterEach(() => { vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

  const signedRows = (results: EvalResults): AttemptEvaluation[] => allEvents(ws)
    .filter((row) => row.session_id === results.evaluator.sessionId && row.meta_json.includes("EVAL_VERDICT"))
    .map((row) => (JSON.parse(row.meta_json) as { evaluation: AttemptEvaluation }).evaluation);
  /** An edited results file recorded under a fresh run id with its own signed rows: only re-deriving the check catches it. */
  function rerecord(results: EvalResults, runId: string, edit: (file: Json) => Json): string {
    const evaluator = recordEvaluation(ws, runId, results.suiteSha256, signedRows(results));
    const file = JSON.stringify(edit(JSON.parse(JSON.stringify({ ...results, runId, evaluator })) as Json), null, 2);
    appendSealedEvalAudit(ws, `eval-suite-${runId}`, results.suiteSha256, { trustTier: "OBSERVED", auditType: EVAL_SUITE_RUN_AUDIT, runId, resultsSha256: sha256Hex(file),
      attempts: results.summary.attempts, passes: results.summary.passes, errors: results.summary.errors });
    return file;
  }
  const writeResults = (name: string, json: string): string => { const path = join(ws, name); writeFileSync(path, json); return path; };

  it("grades on the stub, keeps the source in the inputs snapshot, and verify re-derives the check", async () => {
    const { results, json } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(join(suiteDir, "suite.yaml")), attempts: 1, provider: STUB });
    const cites = results.tasks[0]!.attempts[0]!, invents = results.tasks[1]!.attempts[0]!;
    expect(cites.criteria[0]!.checks[0]).toMatchObject({ type: "quote", status: "pass", quote: { file: "source.md", marker: "blockquote", minChars: 20 } });
    expect(invents.criteria[0]!.checks[0]).toMatchObject({ status: "fail", reason: "quote-not-found" });
    expect(cites.inputs!.files["source.md"]).toEqual({ sha256: sha256Hex(SOURCE), mode: expect.any(Number), size: Buffer.byteLength(SOURCE) });
    expect(verifyResultsFile(ws, writeResults("results.json", json)).problems).toEqual([]);
  });

  it("verify catches an edited quote check whose criterion and verdict were edited to match", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(join(suiteDir, "suite.yaml")), attempts: 1, provider: STUB });
    const forged = rerecord(results, "a".repeat(16), (file) => {
      const attempt = file.tasks[1].attempts[0];
      const pass = { ...attempt.criteria[0].checks[0], status: "pass", reason: "ok", detail: "1 quote(s) found in source.md" };
      attempt.criteria[0] = { ...attempt.criteria[0], status: "pass", reason: "ok", detail: "1 check(s) passed", ref: pass.ref, checks: [pass] };
      attempt.verdict = "pass";
      file.tasks[1].score = { ...file.tasks[0].score, taskId: "invents" };
      return file;
    });
    const problems = verifyResultsFile(ws, writeResults("forged.json", forged)).problems;
    expect(problems).toContain("derived:tasks.invents.attempts.1.criteria.quoted.checks.0");
  });

  it("verify grades a pass stored with a skip reason, and a pass whose spec was removed", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(join(suiteDir, "suite.yaml")), attempts: 1, provider: STUB });
    const forge = (runId: string, edit: (check: Json) => void) => rerecord(results, runId, (file) => {
      const attempt = file.tasks[1].attempts[0];
      const check = { ...attempt.criteria[0].checks[0], status: "pass" };
      edit(check);
      attempt.criteria[0] = { ...attempt.criteria[0], status: "pass", reason: "ok", detail: "1 check(s) passed", ref: check.ref, checks: [check] };
      attempt.verdict = "pass";
      return file;
    });
    const skipped = verifyResultsFile(ws, writeResults("skip.json", forge("b".repeat(16), (check) => { check.reason = "check-error"; }))).problems;
    expect(skipped).toContain("derived:tasks.invents.attempts.1.criteria.quoted.checks.0");
    const nospec = verifyResultsFile(ws, writeResults("nospec.json", forge("c".repeat(16), (check) => { check.reason = "ok"; delete check.quote; }))).problems;
    expect(nospec.join(" ")).toContain("derived:tasks.invents.attempts.1.criteria.quoted.checks.0 (the check does not record its file, marker and minChars)");
  });

  it("verify catches a kept source whose bytes were changed", async () => {
    const { results, json } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(join(suiteDir, "suite.yaml")), attempts: 1, provider: STUB });
    const kept = join(ws, ".amc", "eval", "inputs", (results.tasks[0]!.attempts[0]!.inputs!.files["source.md"] as { sha256: string }).sha256);
    writeFileSync(kept, "changed");
    expect(verifyResultsFile(ws, writeResults("results.json", json)).problems.join(" ")).toContain("tasks.cites.attempts.1.criteria.quoted.checks.0");
  });

  it("a results file with no quote check (the shape a build before HL-50 writes) still verifies", async () => {
    const recordDir = mkdtempSync(join(tmpdir(), "amc-quote-record-"));
    try {
      const { json } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(recordDir)), attempts: 1, provider: STUB });
      expect(json).not.toContain("\"quote\"");
      expect(verifyResultsFile(ws, writeResults("old.json", json)).problems).toEqual([]);
    } finally { rmSync(recordDir, { recursive: true, force: true }); }
  });

  it("validate grades a quote check: bare fails no-quote, a reference quoting its file holds", async () => {
    mkdirSync(join(suiteDir, "ref"));
    writeFileSync(join(suiteDir, "suite.yaml"), `${QUOTE_SUITE.split("  - id: invents")[0]}    referenceSolution: { dir: ref, finalText: "> The quick brown fox jumps over the lazy dog" }\n`);
    writeFileSync(join(suiteDir, "ref", "keep.txt"), "x");
    const validation = await validateSuite(loadEvalSuite(join(suiteDir, "suite.yaml")), { workspace: ws, allowUnconfined: false });
    const task = validation.tasks[0]!;
    expect(task.bare[0]).toMatchObject({ type: "quote", status: "fail", reason: "no-quote" });
    expect(task.reference[0]).toMatchObject({ type: "quote", status: "pass" });
    expect(task.status).toBe("holds");
  });
});
