/**
 * HP-36 / D-12 review: judge calibration records. The newest record for a judge decides; a pending, failed, unreadable
 * or unsealed newer record retires older passes; the labelled set needs provenance; every item's verdict is recounted
 * from its own sealed judge session of this run.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { budgetsPath, signBudgetsConfig } from "../../src/budgets/budgets.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { acceptLabelsAsPerson, labelProvenance, labelSignatureText } from "../../src/eval/labelProvenance.js";
import { calibrateJudge, calibrationDigest, findCalibration, judgeKey, recordCalibration, type CalibrationRecord } from "../../src/eval/suiteJudgeCalibration.js";
import { loadEvalSuite, type LoadedSuite } from "../../src/eval/suiteLoader.js";
import { canonicalize } from "../../src/utils/json.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { operatorTrustHome } from "../helpers/trustContext.js";
import { acceptLabels, judgeCheck, STUB, writeSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-calibration-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-calibration-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-calibration-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

const labelsOf = (loaded: LoadedSuite) => loaded.labelSets.get("labels.yaml")!;
const keyOf = (loaded: LoadedSuite) => judgeKey(STUB, judgeCheck(loaded), labelsOf(loaded).sha256);
const lookup = (loaded: LoadedSuite) => findCalibration(ws, keyOf(loaded), labelsOf(loaded));
/** One real calibration (50 governed judge sessions), accepted and recorded. */
async function calibrated(): Promise<{ loaded: LoadedSuite; record: CalibrationRecord; sha: string }> {
  const loaded = loadEvalSuite(writeSuite(suiteDir));
  await acceptLabels(loaded, ws);
  const record = await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t" });
  return { loaded, record, sha: recordCalibration(ws, record) };
}
const again = (record: CalibrationRecord, patch: Partial<CalibrationRecord> = {}): CalibrationRecord => ({ ...record, ...patch, at: record.at + 1 + Math.floor(Math.random() * 1000) });

describe("calibrating a judge", () => {
  it("refuses a labelled set nobody accepted or signed; an agent's process or a home inside the workspace cannot accept one", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    await expect(calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t" })).rejects.toThrow(/has no provenance/);
    await expect(acceptLabelsAsPerson(labelsOf(loaded), 50, ws, async () => null, { env: { CLAUDECODE: "1" }, amcHome })).rejects.toThrow(/AI agent/);
    await expect(acceptLabelsAsPerson(labelsOf(loaded), 50, ws, async () => "Not confirmed.", { env: {}, amcHome })).rejects.toThrow(/Not confirmed/);
    const inside = join(ws, "home"); mkdirSync(inside);
    await expect(acceptLabelsAsPerson(labelsOf(loaded), 50, ws, async () => null, { env: {}, amcHome: inside })).rejects.toThrow(/inside the workspace/);
    expect(labelProvenance(labelsOf(loaded)).status).toBe("none");
  });

  it("runs the judge on every item in its own session, and qualifies with the interval stated", async () => {
    const { loaded, record, sha } = await calibrated();
    expect(record.items).toHaveLength(50);
    expect(new Set(record.items.map((item) => item.sessionId)).size, "one session per item").toBe(50);
    expect(record.stated).toMatchObject({ items: 50, agreements: 50, agreement: 1, calibrated: true });
    const found = lookup(loaded);
    expect(found).toMatchObject({ status: "calibrated", recordSha256: sha, stats: { items: 50, agreements: 50, calibrated: true } });
    expect(found.status === "calibrated" && found.stats.agreement95.lower).toBeGreaterThan(0.92);
  });

  it("a reassessment that dies leaves its pending record, so the older pass no longer counts (replaces the round-one 'no record' rule)", async () => {
    const { loaded } = await calibrated();
    expect(lookup(loaded).status).toBe("calibrated");
    await expect(calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t",
      stubTransport: async () => { throw new Error("provider down"); } })).rejects.toThrow(/did not complete.*pending record stays/);
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("has no result") });
  });
});

describe("which calibration counts: the newest record", () => {
  it("a newer pending, unreadable or unsealed record retires the pass; re-recording the complete record restores it", async () => {
    const { loaded, record } = await calibrated();
    recordCalibration(ws, { schema: "amc.eval-judge-calibration/v6", status: "pending", key: record.key, runId: "next", at: Date.now() });
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("has no result") });
    recordCalibration(ws, again(record));
    expect(lookup(loaded).status).toBe("calibrated");
    const keySha256 = sha256Hex(canonicalize(record.key));
    appendSealedEvalAudit(ws, "eval-suite-forged", "x", { auditType: "EVAL_JUDGE_CALIBRATION", keySha256, record: { ...record, items: [] }, recordSha256: "0".repeat(64) });
    expect(lookup(loaded).status, "not a calibration session").toBe("calibrated");
    appendSealedEvalAudit(ws, "eval-judge-calibration-bad", "x", { auditType: "EVAL_JUDGE_CALIBRATION", keySha256, record, recordSha256: "0".repeat(64) });
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("cannot be read") });
    recordCalibration(ws, again(record));
    const ledger = openLedger(ws);
    try { // An interrupted write: a signed row in a session that never got its seal.
      ledger.startSession({ sessionId: "eval-judge-calibration-open", runtime: "amc", binaryPath: "amc-eval-suite", binarySha256: "x" });
      const meta = { auditType: "EVAL_JUDGE_CALIBRATION", keySha256, record, recordSha256: calibrationDigest(record) };
      ledger.appendEvidence({ sessionId: "eval-judge-calibration-open", runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), payloadExt: "json", inline: true, meta });
    } finally { ledger.close(); }
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("unsealed") });
  });
});

describe("which calibration counts: the items and their sessions", () => {
  it("recounts every verdict from its own sealed session of this run; stored verdicts, other runs and reused sessions do not count", async () => {
    const { loaded, record } = await calibrated();
    recordCalibration(ws, again(record, { items: record.items.map((item) => ({ ...item, verdict: "error" as const })), stated: { ...record.stated, agreements: 0, calibrated: false } }));
    expect(lookup(loaded).status, "stored verdicts are never used").toBe("calibrated");
    recordCalibration(ws, again(record, { runId: "another-run" }));
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("does not belong to this calibration run") });
    recordCalibration(ws, again(record, { items: record.items.map((item, index) => index === 1 ? { ...item, sessionId: record.items[0]!.sessionId } : item) }));
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("reuses the judge session") });
    recordCalibration(ws, again(record, { items: record.items.map((item, index) => index === 0 ? { ...item, sessionId: "no-such-session" } : item) }));
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("missing from the ledger") });
    recordCalibration(ws, again(record, { items: record.items.map((item) => ({ ...item, nonce: "f".repeat(32) })) }));
    // HP-36 fourth review: the code is part of the signed system text, so a wrong one is caught before the recount.
    expect(lookup(loaded), "a wrong one-time code").toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("did not run on the approved instructions") });
  });

  it("loses its standing when the acceptance is withdrawn", async () => {
    const { loaded } = await calibrated();
    rmSync(join(amcHome, "state", "eval-labels.json"));
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("no provenance") });
  });
});

describe("which calibration counts: provenance and failures", () => {
  it("a label set signed by a key the trust list admits has provenance; an unlisted key does not", async () => {
    const signer = generateKeyPairSync("ed25519");
    const pem = signer.publicKey.export({ format: "pem", type: "spki" }).toString(), priv = signer.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const home = operatorTrustHome([{ publicKeyPem: pem, purposes: ["release"] }]);
    try {
      vi.stubEnv("AMC_HOME", home);
      const first = loadEvalSuite(writeSuite(suiteDir));
      writeFileSync(join(suiteDir, "labels.yaml.sig.json"), labelSignatureText(labelsOf(first).sha256, priv, pem));
      expect(labelProvenance(labelsOf(loadEvalSuite(join(suiteDir, "suite.yaml"))))).toMatchObject({ status: "signed" });
      const other = generateKeyPairSync("ed25519");
      writeFileSync(join(suiteDir, "labels.yaml.sig.json"), labelSignatureText(labelsOf(first).sha256, other.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
        other.publicKey.export({ format: "pem", type: "spki" }).toString()));
      expect(labelProvenance(labelsOf(loadEvalSuite(join(suiteDir, "suite.yaml"))))).toMatchObject({ status: "none", reason: expect.stringContaining("not admitted") });
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("a judge that errors on every item, with a budget for its 100 requests, completes all-error and never calibrates", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    await acceptLabels(loaded, ws);
    // HL-46: every unreadable reply is asked once more, so 50 items make 100 judge requests: over the default 60 a minute.
    const budgets = readFileSync(budgetsPath(ws), "utf8");
    expect(budgets).toMatch(/maxLlmRequests: 60\b/);
    writeFileSync(budgetsPath(ws), budgets.replace(/maxLlmRequests: 60\b/, "maxLlmRequests: 1000"));
    signBudgetsConfig(ws);
    const record = await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t", stubTransport: stubProviderTransport({}) });
    expect(record.items.every((item) => item.verdict === "error" && item.retry !== undefined)).toBe(true);
    recordCalibration(ws, record);
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("did not meet the rule") });
    expect(keyOf(loaded).model, "the resolved model, not the flag as typed").toBe("amc-stub-1");
  });

  it("a judge that errors on every item stops when the request budget runs out and stays uncalibrated", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    await acceptLabels(loaded, ws);
    // A cap of 5 a minute, not the default 60: whether 100 stub requests pass 60 inside one minute depends on the machine's load.
    const budgets = readFileSync(budgetsPath(ws), "utf8");
    writeFileSync(budgetsPath(ws), budgets.replace(/maxLlmRequests: 60\b/, "maxLlmRequests: 5"));
    signBudgetsConfig(ws);
    await expect(calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t", stubTransport: stubProviderTransport({}) }))
      .rejects.toThrow(/did not complete/);
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("started and has no result") });
  });

  it("refuses to record an item whose retry session has no id", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    await acceptLabels(loaded, ws);
    vi.resetModules();
    vi.doMock("../../src/eval/judgeGrader.js", async (original) => ({ ...(await original<typeof import("../../src/eval/judgeGrader.js")>()),
      runJudge: async () => ({ verdict: "pass", sessionId: "first", nonce: "a".repeat(32), reason: "ok", detail: "judge said pass", evidence: null,
        retry: { sessionId: null, nonce: "b".repeat(32), reason: "no-verdict-line" } }) }));
    try {
      const fresh = await import("../../src/eval/suiteJudgeCalibration.js");
      await expect(fresh.calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t" })).rejects.toThrow(/did not complete/);
    } finally {
      vi.doUnmock("../../src/eval/judgeGrader.js");
      vi.resetModules();
    }
  });
});
