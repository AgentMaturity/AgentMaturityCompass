/** HP-36 second review: sealed-only gate records, suite file links, the held-chain attempt read and the calibration re-check. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLedger } from "../../src/ledger/ledger.js";
import { evaluateAttempt } from "../../src/eval/evaluator.js";
import { readHostileFile } from "../../src/eval/hostileRead.js";
import { recordedDigests } from "../../src/eval/suiteCompare.js";
import { judgeKey } from "../../src/eval/suiteJudgeCalibration.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { canonicalize } from "../../src/utils/json.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { judgeCheck, STUB, writeSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, dir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-review2-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-review2-"); dir = mkdtempSync(join(tmpdir(), "amc-review2-dir-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(dir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

describe("gate records (findings 2 and 7)", () => {
  it("a run or baseline digest counts only from its own sealed bookkeeping session", () => {
    const ledger = openLedger(ws);
    try {
      ledger.startSession({ sessionId: "eval-suite-open1", runtime: "amc", binaryPath: "amc-eval-suite", binarySha256: "x" });
      const meta = { auditType: "EVAL_SUITE_RUN", runId: "open1", resultsSha256: "a".repeat(64) };
      ledger.appendEvidence({ sessionId: "eval-suite-open1", runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), payloadExt: "json", inline: true, meta });
      ledger.startSession({ sessionId: "eval-suite-other", runtime: "amc", binaryPath: "amc-eval-suite", binarySha256: "x" });
      const wrong = { auditType: "EVAL_SUITE_RUN", runId: "elsewhere", resultsSha256: "b".repeat(64) };
      ledger.appendEvidence({ sessionId: "eval-suite-other", runtime: "amc", eventType: "audit", payload: JSON.stringify(wrong), payloadExt: "json", inline: true, meta: wrong });
      ledger.sealSession("eval-suite-other");
    } finally { ledger.close(); }
    const recorded = recordedDigests(ws);
    expect(recorded.runs.has("a".repeat(64)), "an unsealed run session vouches for nothing").toBe(false);
    expect(recorded.runs.has("b".repeat(64)), "a run row outside its own run session vouches for nothing").toBe(false);
  });
});

describe("suite loading (finding 3)", () => {
  it("refuses a suite file that is a link, even one pointing into a visible fixture", () => {
    const suite = writeSuite(dir);
    const moved = join(dir, "visible", "suite.yaml");
    writeFileSync(moved, readFileSync(suite));
    rmSync(suite);
    symlinkSync(moved, suite);
    expect(() => loadEvalSuite(suite)).toThrow(/not a readable plain file \(link-not-followed\)/);
  });
});

describe("attempt reads through a held folder chain (finding 4)", () => {
  it("a folder swapped for a link between the check and the open is refused, and nothing outside is read", () => {
    const root = join(dir, "attempt"), outside = join(dir, "outside");
    mkdirSync(join(root, "sub"), { recursive: true }); mkdirSync(outside);
    writeFileSync(join(root, "sub", "a.txt"), "inside"); writeFileSync(join(outside, "a.txt"), "OUTSIDE");
    const read = readHostileFile(root, "sub/a.txt", 1024, (folder) => {
      if (folder !== "sub") return;
      rmSync(join(root, "sub"), { recursive: true }); symlinkSync(outside, join(root, "sub")); // the swap, in the race window
    });
    expect(read).toMatchObject({ kind: "error", reason: "link-not-followed" });
    expect(readHostileFile(root, "plain.txt", 1024)).toEqual({ kind: "absent" });
  });
});

describe("the calibration decision is re-read before each judge call (finding 1)", () => {
  it("a decision remembered from earlier in the run is never used when the ledger now says otherwise", async () => {
    const loaded = loadEvalSuite(writeSuite(dir));
    const task = loaded.suite.tasks.find((t) => t.id === "control")!;
    const labels = loaded.labelSets.get("labels.yaml")!;
    const stale = new Map([[canonicalize(judgeKey(STUB, judgeCheck(loaded), labels.sha256)), { status: "calibrated" as const, recordSha256: "f".repeat(64), stats: {} as never }]]);
    const criteria = await evaluateAttempt({ workspace: ws, loaded, task, provider: STUB, allowUnconfined: false, label: "x", calibrations: stale,
      evidence: { workspace: ws, sessionId: "s", attemptDir: ws, rows: [{ id: "c", event_type: "session/close", meta_json: "{}" }] as never, finalText: "The answer is forty-two." } }, []);
    const style = criteria.find((c) => c.id === "style")!;
    expect(style.checks[1]).toMatchObject({ status: "not-run", reason: "judge-uncalibrated" });
  });
});
