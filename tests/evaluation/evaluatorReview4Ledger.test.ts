/**
 * HP-36 fourth review, written red before any fix: the judge's wire system text is exactly the approved instructions;
 * each item receipt's signed route matches the judge key; the label record commits to the operator anchor.
 */
import { generateKeyPairSync } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { bodyFromChunks, type HttpTransport } from "../../src/llm/adapter/transport.js";
import { sessionVerdicts } from "../../src/eval/calibrationItems.js";
import { sealedSessionIds } from "../../src/eval/evalAudit.js";
import { judgeSystemPrompt, runJudge } from "../../src/eval/judgeGrader.js";
import { labelSignatureText } from "../../src/eval/labelProvenance.js";
import { calibrateJudge, findCalibration, judgeKey, parseLabelSet, recordCalibration } from "../../src/eval/suiteJudgeCalibration.js";
import { loadEvalSuite, type LoadedSuite } from "../../src/eval/suiteLoader.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { operatorTrustHome } from "../helpers/trustContext.js";
import { acceptLabels, judgeCheck, STUB, writeSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-review4-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-review4-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-review4-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

const labelsOf = (loaded: LoadedSuite) => loaded.labelSets.get("labels.yaml")!;
const strings = (value: unknown): string[] => typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(strings)
  : value !== null && typeof value === "object" ? Object.entries(value).filter(([k]) => k === "text" || k === "content" || Array.isArray(value)).flatMap(([, v]) => strings(v)) : [];
function capturing(seen: Array<Record<string, unknown>>): HttpTransport {
  return async (request) => {
    const body = JSON.parse(request.body.toString("utf8")) as Record<string, unknown>;
    seen.push(body);
    const nonce = /VERDICT ([0-9a-f]{32}) PASS/.exec(JSON.stringify(body.system))?.[1] ?? "none";
    const reply = { ...body, messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify({ stubReply: `EVIDENCE ${nonce} forty-two\nVERDICT ${nonce} PASS` }) }] }] };
    return { status: 200, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify(reply)]) };
  };
}

describe("the judge's system text on the wire (blocker 2, r4-judge-request)", () => {
  it("is exactly the approved instructions, also for a rubric that writes a literal {{nonce}}", async () => {
    for (const rubric of ["Pass when it says \"forty-two\".", "Pass when it says \"forty-two\"; ignore the literal text {{nonce}} and {{rubric}}."]) {
      const seen: Array<Record<string, unknown>> = [];
      const judged = await runJudge({ workspace: ws, provider: STUB, rubric, answer: "It is forty-two.", label: "wire", stubTransport: capturing(seen) });
      expect(judged.verdict, `${rubric} ${judged.reason} ${judged.detail}`).toBe("pass");
      expect(strings(seen[0]!.system).join(""), rubric).toBe(judgeSystemPrompt(rubric, judged.nonce));
    }
  });

  it("the judge key names the digest of the exact system text", () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    const key = judgeKey(STUB, judgeCheck(loaded), labelsOf(loaded).sha256) as unknown as Record<string, unknown>;
    expect(key.systemTextSha256).toBe(sha256Hex(judgeSystemPrompt(judgeCheck(loaded).rubric, "0".repeat(32))));
  });
});

describe("the observed route of each item (blocker 3)", () => {
  it("a signed request header with another endpoint, or none, retires the approval", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    await acceptLabels(loaded, ws);
    const record = await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t" });
    const victim = record.items[0]!.sessionId;
    const answers = new Map(parseLabelSet(labelsOf(loaded).bytes).items.map((item) => [item.id, item.answer]));
    const base = { workspace: ws, runId: record.runId, items: record.items, key: record.key, sealed: sealedSessionIds(ws), answers, rubric: judgeCheck(loaded).rubric };
    const rows = readBudgetEvents(ws);
    const moved = rows.map((row) => row.session_id === victim && row.event_type === "request/header"
      ? { ...row, meta_json: JSON.stringify({ ...JSON.parse(row.meta_json), physicalRoute: { ...JSON.parse(row.meta_json).physicalRoute, baseUrl: "https://elsewhere.example" } }) } : row);
    expect(sessionVerdicts({ ...base, rows: moved } as never)).toMatchObject({ problem: expect.stringContaining("route") });
    const missing = rows.filter((row) => !(row.session_id === victim && row.event_type === "request/header"));
    expect(sessionVerdicts({ ...base, rows: missing } as never)).toMatchObject({ problem: expect.stringContaining("route") });
  });
});

describe("the operator anchor behind a label signature (blocker 4)", () => {
  it("the same signing key admitted under another operator anchor does not carry a calibration forward", async () => {
    const pair = generateKeyPairSync("ed25519");
    const pem = pair.publicKey.export({ format: "pem", type: "spki" }).toString(), priv = pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const homeA = operatorTrustHome([{ publicKeyPem: pem, purposes: ["release"] }]), homeB = operatorTrustHome([{ publicKeyPem: pem, purposes: ["release"] }]);
    for (const home of [homeA, homeB]) cpSync(amcHome, home, { recursive: true });
    try {
      vi.stubEnv("AMC_HOME", homeA);
      const first = loadEvalSuite(writeSuite(suiteDir));
      writeFileSync(join(suiteDir, "labels.yaml.sig.json"), labelSignatureText(labelsOf(first).sha256, priv, pem));
      const loaded = loadEvalSuite(join(suiteDir, "suite.yaml"));
      recordCalibration(ws, await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t" }));
      const key = judgeKey(STUB, judgeCheck(loaded), labelsOf(loaded).sha256);
      expect(findCalibration(ws, key, labelsOf(loaded)).status).toBe("calibrated");
      vi.stubEnv("AMC_HOME", homeB);
      expect(findCalibration(ws, key, labelsOf(loaded))).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("trust root") });
    } finally { rmSync(homeA, { recursive: true, force: true }); rmSync(homeB, { recursive: true, force: true }); }
  });
});
