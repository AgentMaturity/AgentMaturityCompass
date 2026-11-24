/**
 * HP-36 third review, written red before any fix: complete grading manifests, conditions per attempt, one eligibility
 * rule for unconfined grades, timing order, the literal rubric, the reader's root identity and restore failure, and
 * loading where a folder cannot be held.
 */
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { statSync } from "node:fs";
import { evaluateAttempt } from "../../src/eval/evaluator.js";
import { gradingManifest, type GradingManifest } from "../../src/eval/gradingManifest.js";
import { readHostileFile } from "../../src/eval/hostileRead.js";
import { judgeSystemPrompt } from "../../src/eval/judgeGrader.js";
import { labelProvenance, labelSignatureText } from "../../src/eval/labelProvenance.js";
import { runTimingOf } from "../../src/eval/runTiming.js";
import { baselineFromResults, compareResults, gateSchema } from "../../src/eval/suiteCompare.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { rankVariants, type RankableResults } from "../../src/eval/variantRanking.js";
import type { EvidenceEvent } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { operatorTrustHome } from "../helpers/trustContext.js";
import { STUB, writeSuite } from "./helpers/evaluatorSuite.js";

const dirs: string[] = [];
const cwd = process.cwd();
afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tmp = (): string => { const dir = mkdtempSync(join(tmpdir(), "amc-review3-")); dirs.push(dir); return dir; };

type Check = Record<string, unknown>;
type Attempt = { verdict: string; criteria: Array<{ id: string; required: boolean; status: string; checks: Check[] }> };
const attempt = (verdict: string, checks: Check[]): Attempt => ({ verdict, criteria: [{ id: "c", required: true, status: verdict, checks }] });
/** A manifest built by the code under test from what each attempt actually ran. */
function manifestOf(graded: Array<{ taskId: string; attempts: Attempt[] }>): GradingManifest {
  const dir = tmp();
  const loaded = loadEvalSuite(writeSuite(dir));
  return gradingManifest({ workspace: dir, loaded, tasks: [], provider: { providerId: "stub" }, allowUnconfined: false, taskSelection: null, calibrations: new Map(), commandChecks: [], graded } as never);
}
const results = (grading: unknown, attempts: Attempt[]): RankableResults =>
  ({ suiteSha256: "s", fixtures: {}, taskSelection: null, attemptsPerTask: attempts.length, grading, tasks: [{ taskId: "t", attempts: attempts.map((a) => ({ ...a, timing: { wallMs: 1, modelMs: 1, toolMs: 1, approvalWaitMs: 0, unknown: [] } })) }] }) as never;
const resultsJson = (grading: unknown, passes: number, runId = "r"): string => JSON.stringify({ schema: "amc.eval-results/v1", runId, suiteId: "s", suiteSha256: "s1", fixtures: {},
  provider: { providerId: "stub", model: null }, ...(grading === undefined ? {} : { grading }), tasks: [{ taskId: "t", score: { attempts: 4, passes, errors: 0, passRate: passes / 4 } }],
  summary: { attempts: 4, passes, errors: 0, passRate: passes / 4, cost: { attributedUsd: null, complete: false } } }, null, 2);
const gate = (source: string, current: string) => {
  const baseline = JSON.stringify(baselineFromResults(source));
  return compareResults({ baselineJson: baseline, resultsJson: current, gate: gateSchema.parse({}), recorded: { runs: new Set([sha256Hex(source), sha256Hex(current)]), baselines: new Set([sha256Hex(baseline)]) } });
};

const CONFINED = { type: "tests", status: "pass", confined: true, backend: "seatbelt" };
const REFUSED = { type: "tests", status: "error", reason: "grader-not-confined", confined: false, backend: "seatbelt" };
const CALIBRATED = { type: "llm_judge", status: "pass", calibrationSha256: "c".repeat(64) };
const UNCALIBRATED = { type: "llm_judge", status: "not-run", reason: "judge-uncalibrated", calibrationSha256: null };

describe("grading manifests must be complete (finding 2)", () => {
  // r3-partial-manifest: signed runs from a559036f3 carry a manifest without observedConfinement.
  const PARTIAL = { schema: "amc.eval-grading/v1", evaluatorDigest: "e", graderMode: "confined-or-refused", fixtures: {}, graderFixtures: {}, checks: {}, judges: [], taskSelection: null };

  it("a manifest missing a field is unknown: never equal by absence, never ranked", () => {
    const verdict = gate(resultsJson(PARTIAL, 4), resultsJson(PARTIAL, 4, "q"));
    expect(verdict.status).toBe("inconclusive");
    expect(verdict.gradingEquivalence).toBe("unknown");
    const outcome = rankVariants([{ id: "a", results: results(PARTIAL, [attempt("pass", [])]) }, { id: "b", results: results(PARTIAL, [attempt("pass", [])]) }]);
    expect(outcome.status).toBe("not-comparable");
  });

  it("unknown conditions are inconclusive before any regression arithmetic, at a low or a high pass rate", () => {
    const low = gate(resultsJson(undefined, 4), resultsJson(undefined, 0, "q"));
    expect(low.status, "a collapse under unknown conditions is not a fail").toBe("inconclusive");
    expect(low.regressedTasks).toEqual([]);
    const high = gate(resultsJson(undefined, 0), resultsJson(undefined, 4, "q"));
    expect(high.status).toBe("inconclusive");
    expect(high.improvedTasks).toEqual([]);
  });
});

describe("conditions per attempt (finding 2, new surfaces)", () => {
  it("a run whose attempts used a calibrated and an uncalibrated judge is unknown, with the reason", () => {
    const mixed = manifestOf([{ taskId: "t", attempts: [attempt("pass", [CALIBRATED]), attempt("pass", [UNCALIBRATED])] }]);
    const steady = manifestOf([{ taskId: "t", attempts: [attempt("pass", [UNCALIBRATED]), attempt("pass", [UNCALIBRATED])] }]);
    const verdict = gate(resultsJson(mixed, 4), resultsJson(steady, 4, "q"));
    expect(verdict.status).toBe("inconclusive");
    expect(verdict.reasons.join("\n")).toContain("did not all share one set of grading conditions");
    const outcome = rankVariants([{ id: "a", results: results(mixed, [attempt("pass", [CALIBRATED]), attempt("pass", [UNCALIBRATED])]) },
      { id: "b", results: results(steady, [attempt("pass", [UNCALIBRATED]), attempt("pass", [UNCALIBRATED])]) }]);
    expect(outcome.status).toBe("not-comparable");
    expect(JSON.stringify(outcome)).toContain("did not all share one set of grading conditions");
  });

  it("two runs in which different command checks ran or were refused do not match, though the sorted set is the same", () => {
    const one = [attempt("pass", [CONFINED, REFUSED])], two = [attempt("pass", [REFUSED, CONFINED])];
    const outcome = rankVariants([{ id: "a", results: results(manifestOf([{ taskId: "t", attempts: one }]), one) }, { id: "b", results: results(manifestOf([{ taskId: "t", attempts: two }]), two) }]);
    expect(outcome.status).toBe("not-comparable");
  });

  it("control: the same conditions and a real regression still fail; a check an aborted attempt never ran is not a condition", () => {
    const before = manifestOf([{ taskId: "t", attempts: [attempt("pass", [CONFINED]), attempt("pass", [CONFINED])] }]);
    const after = manifestOf([{ taskId: "t", attempts: [attempt("fail", [CONFINED]), attempt("error", [{ type: "tests", status: "error", reason: "session-not-sealed" }])] }]);
    expect(gate(resultsJson(before, 4), resultsJson(after, 0, "q")).status).toBe("fail");
  });
});

describe("one eligibility rule for unconfined grades (finding 10)", () => {
  it("a command that ran unconfined and then errored (a timeout) is never ranked or gated", () => {
    const timedOut = [attempt("error", [{ type: "tests", status: "error", reason: "timeout", confined: false, backend: "none" }])];
    const grading = manifestOf([{ taskId: "t", attempts: timedOut }]);
    const outcome = rankVariants([{ id: "a", results: results(grading, timedOut) }, { id: "b", results: results(grading, timedOut) }]);
    expect(outcome.status).toBe("not-comparable");
    expect(JSON.stringify(outcome)).toContain("unconfined-command-grades");
    expect(gate(resultsJson(grading, 4), resultsJson(grading, 4, "q")).status).toBe("inconclusive");
  });
});

let seq = 0;
const row = (event_type: string, ts: number, meta: Record<string, unknown>, id = `r${seq += 1}`): EvidenceEvent =>
  ({ id, ts, event_type, meta_json: JSON.stringify(meta), session_id: "s" }) as unknown as EvidenceEvent;
describe("timing order (finding 8, r3-rank-clock)", () => {
  it("a turn that starts before the previous one ended makes the wall time unknown", () => {
    const rows = [row("turn/start", 10, { turn: 1 }), row("turn/end", 20, { turn: 1 }), row("turn/start", 15, { turn: 2 }), row("turn/end", 25, { turn: 2 })];
    expect(runTimingOf(rows).wallMs).toBeNull();
  });

  it("a tool result recorded before its step's model settlement makes the tool time unknown", () => {
    const step = { turn: 1, step: 1 };
    const rows = [row("turn/start", 0, { turn: 1 }), row("request/header", 1, step, "h"), row("tool/call", 2, { ...step, toolCallId: "a" }), row("tool/call", 3, { ...step, toolCallId: "b" }),
      row("tool/result", 5, { ...step, toolCallId: "a" }), row("request/response", 10, { ...step, headerEventId: "h", durationMs: 9 }), row("tool/result", 25, { ...step, toolCallId: "b" }), row("turn/end", 30, { turn: 1 })];
    expect(runTimingOf(rows).toolMs).toBeNull();
  });
});

describe("judge prompt (new surface)", () => {
  it("keeps a literal {{nonce}} written in a rubric", () => {
    const rendered = judgeSystemPrompt("Explain the literal text {{nonce}} and {{rubric}}.", "a".repeat(32));
    expect(rendered).toContain("Explain the literal text {{nonce}} and {{rubric}}.");
  });
});

describe("the attempt reader (finding 4)", () => {
  it("a failed restore of the working folder aborts: it is never one unreadable file", () => {
    const dir = tmp(), root = join(dir, "attempt"), here = join(dir, "here");
    mkdirSync(join(root, "sub"), { recursive: true }); mkdirSync(here); writeFileSync(join(root, "sub", "a.txt"), "x");
    process.chdir(here);
    expect(() => readHostileFile(root, "sub/a.txt", 1024, { beforeStep: () => rmSync(here, { recursive: true }) } as never)).toThrow(expect.objectContaining({ code: "ERR_AMC_PIN_RESTORE" }));
  });

  it("enters the attempt root only when it is the folder whose identity was saved", () => {
    const dir = tmp(), root = join(dir, "attempt");
    mkdirSync(root); writeFileSync(join(root, "a.txt"), "inside");
    const saved = statSync(root, { bigint: true });
    renameSync(root, join(dir, "moved")); mkdirSync(root); writeFileSync(join(root, "a.txt"), "OTHER");
    expect(readHostileFile(root, "a.txt", 1024, { rootIdentity: { dev: saved.dev, ino: saved.ino } } as never)).toMatchObject({ kind: "error", reason: "link-not-followed" });
  });
});

describe("a failed restore inside the evaluator (finding 4, added after the fix; red by mutation)", () => {
  it("aborts the evaluation instead of reporting one check's error", async () => {
    const dir = tmp(), attemptDir = join(dir, "attempt");
    const loaded = loadEvalSuite(writeSuite(join(dir, "suite")));
    mkdirSync(attemptDir); writeFileSync(join(attemptDir, "answer.json"), "{\"answer\":42}");
    const task = loaded.suite.tasks.find((t) => t.id === "write-answer")!;
    const real = process.chdir.bind(process), here = process.cwd();
    let entered = false;
    vi.spyOn(process, "chdir").mockImplementation((to: string) => { if (entered && to === here) throw Object.assign(new Error("gone"), { code: "ENOENT" }); entered = true; real(to); });
    try {
      await expect(evaluateAttempt({ workspace: dir, loaded, task, provider: STUB, allowUnconfined: false, label: "x",
        evidence: { workspace: dir, sessionId: "s", attemptDir, rows: [{ id: "c", event_type: "session/close", meta_json: "{}" }] as never, finalText: "x" } }, [])).rejects.toMatchObject({ code: "ERR_AMC_PIN_RESTORE" });
    } finally { vi.restoreAllMocks(); real(here); }
  });
});

describe("where a folder cannot be held (Windows, worker threads)", () => {
  const asWindows = <T>(act: () => T): T => {
    const real = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    try { return act(); } finally { Object.defineProperty(process, "platform", real); }
  };

  it("loads a suite as on base, and a check that needs a held folder is an error at check time", () => {
    const dir = tmp();
    const suite = writeSuite(dir);
    const loaded = asWindows(() => loadEvalSuite(suite));
    expect(loaded.suite.tasks.length).toBeGreaterThan(0);
    writeFileSync(join(dir, "a.txt"), "x");
    expect(asWindows(() => readHostileFile(dir, "a.txt", 1024))).toMatchObject({ kind: "error", reason: "platform-unsupported" });
  });
});

describe("label trust roots (new surface)", () => {
  it("a label signature counts only from a trust list outside the workspace", () => {
    const ws = tmp();
    const signer = generateKeyPairSync("ed25519");
    const pem = signer.publicKey.export({ format: "pem", type: "spki" }).toString(), priv = signer.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const outside = operatorTrustHome([{ publicKeyPem: pem, purposes: ["release"] }]);
    dirs.push(outside);
    const inside = join(ws, "home");
    cpSync(outside, inside, { recursive: true });
    const suiteDir = join(ws, "suite"); mkdirSync(suiteDir);
    const first = loadEvalSuite(writeSuite(suiteDir)).labelSets.get("labels.yaml")!;
    writeFileSync(join(suiteDir, "labels.yaml.sig.json"), labelSignatureText(first.sha256, priv, pem));
    const labels = loadEvalSuite(join(suiteDir, "suite.yaml")).labelSets.get("labels.yaml")!;
    vi.stubEnv("AMC_HOME", outside);
    expect(labelProvenance(labels, { workspace: ws }).status).toBe("signed");
    vi.stubEnv("AMC_HOME", inside);
    expect(labelProvenance(labels, { workspace: ws }).status).toBe("none");
  });
});
