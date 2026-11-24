/**
 * HP-36 / D-12 review: judge calibration records. The newest record for a judge decides; a newer failed, unreadable or
 * unsealed record retires older passes; the labelled set needs provenance; counts are rebuilt from items.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { labelProvenance, labelSignatureText, recordLabelAcceptance } from "../../src/eval/labelProvenance.js";
import { calibrateJudge, calibrationDigest, calibrationStats, findCalibration, judgeKey, parseLabelSet, recordCalibration, type CalibrationRecord } from "../../src/eval/suiteJudgeCalibration.js";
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
/** A record written by hand from the labelled set, so lookup rules are tested without sixty judge sessions each. */
function handRecord(loaded: LoadedSuite, verdict: (label: "pass" | "fail") => "pass" | "fail" | "error"): CalibrationRecord {
  const items = parseLabelSet(labelsOf(loaded).bytes).items.map((item) => ({ id: item.id, label: item.label, verdict: verdict(item.label), sessionId: null }));
  const { items: count, agreements, agreement, agreement95, kappa, calibrated } = calibrationStats(items);
  return { schema: "amc.eval-judge-calibration/v2", key: keyOf(loaded), items, provenance: { status: "accepted", at: new Date().toISOString() },
    stated: { items: count, agreements, agreement, agreement95, kappa, calibrated }, at: Date.now() };
}
const lookup = (loaded: LoadedSuite) => findCalibration(ws, keyOf(loaded), labelsOf(loaded));

describe("calibrating a judge", () => {
  it("refuses a labelled set nobody accepted or signed, and an agent's process cannot accept one", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    await expect(calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t" })).rejects.toThrow(/has no provenance/);
    expect(() => recordLabelAcceptance(labelsOf(loaded), 50, ws, { env: { CLAUDECODE: "1" }, amcHome })).toThrow(/AI agent/);
    expect(labelProvenance(labelsOf(loaded)).status).toBe("none");
  });

  it("stops without a record when a judge session does not complete (a budget stop, a crash), so no older pass is retired", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    acceptLabels(loaded, ws);
    await expect(calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t",
      stubTransport: async () => { throw new Error("provider down"); } })).rejects.toThrow(/did not complete.*nothing was recorded/);
  });

  it("runs the judge on every item, records each verdict, and qualifies with the interval stated", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    acceptLabels(loaded, ws);
    const record = await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t" });
    expect(record.items).toHaveLength(50);
    expect(record.stated, "the record states the agreement and its interval").toMatchObject({ items: 50, agreements: 50, agreement: 1, calibrated: true });
    expect(record.stated.agreement95.lower).toBeGreaterThan(0.92);
    expect(record.items.every((item) => item.verdict === item.label && item.sessionId !== null)).toBe(true);
    const sha = recordCalibration(ws, record);
    const found = lookup(loaded);
    expect(found).toMatchObject({ status: "calibrated", recordSha256: sha, stats: { items: 50, agreements: 50, calibrated: true } });
    expect(found.status === "calibrated" && found.stats.agreement95.lower).toBeGreaterThan(0.92);
    expect(keyOf(loaded).model, "the resolved model, not the flag as typed").toBe("amc-stub-1");
  });
});

describe("which calibration counts", () => {
  it("the newest record decides: a newer failed one retires an older pass, and a newer pass restores it", () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    acceptLabels(loaded, ws);
    const good = handRecord(loaded, (label) => label);
    recordCalibration(ws, good);
    expect(lookup(loaded).status).toBe("calibrated");
    recordCalibration(ws, handRecord(loaded, () => "error"));
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("did not meet the rule") });
    recordCalibration(ws, { ...good, at: Date.now() + 1 });
    expect(lookup(loaded).status).toBe("calibrated");
  });

  it("a newer unreadable or unsealed record retires older passes; one outside a calibration session is ignored", () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    acceptLabels(loaded, ws);
    const good = handRecord(loaded, (label) => label);
    recordCalibration(ws, good);
    const keySha256 = sha256Hex(canonicalize(good.key));
    appendSealedEvalAudit(ws, "eval-suite-forged", "x", { auditType: "EVAL_JUDGE_CALIBRATION", keySha256, record: { ...good, items: [] }, recordSha256: "0".repeat(64) });
    expect(lookup(loaded).status, "not a calibration session").toBe("calibrated");
    appendSealedEvalAudit(ws, "eval-judge-calibration-bad", "x", { auditType: "EVAL_JUDGE_CALIBRATION", keySha256, record: good, recordSha256: "0".repeat(64) });
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("cannot be read") });
    recordCalibration(ws, { ...good, at: Date.now() + 1 });
    const ledger = openLedger(ws);
    try { // An interrupted write: a signed row in a session that never got its seal.
      ledger.startSession({ sessionId: "eval-judge-calibration-open", runtime: "amc", binaryPath: "amc-eval-suite", binarySha256: "x" });
      const meta = { auditType: "EVAL_JUDGE_CALIBRATION", keySha256, record: good, recordSha256: calibrationDigest(good) };
      ledger.appendEvidence({ sessionId: "eval-judge-calibration-open", runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), payloadExt: "json", inline: true, meta });
    } finally { ledger.close(); }
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("unsealed") });
  });

});

describe("which calibration counts: provenance and signatures", () => {
  it("rebuilds counts from the items against the labelled set, and loses its standing when provenance is withdrawn", () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    acceptLabels(loaded, ws);
    const good = handRecord(loaded, (label) => label);
    recordCalibration(ws, { ...good, items: good.items.map((item, index) => index === 0 ? { ...item, label: item.label === "pass" ? "fail" : "pass" } : item) });
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("do not match the labelled set") });
    recordCalibration(ws, { ...good, at: Date.now() + 1 });
    expect(lookup(loaded).status).toBe("calibrated");
    rmSync(join(amcHome, "state", "eval-labels.json"));
    expect(lookup(loaded)).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("no provenance") });
  });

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

  it("a judge that errors on every item never calibrates", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    acceptLabels(loaded, ws);
    const record = await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t", stubTransport: stubProviderTransport({}) });
    recordCalibration(ws, record);
    expect(record.items.every((item) => item.verdict === "error")).toBe(true);
    expect(lookup(loaded).status).toBe("uncalibrated");
  });
});
