/**
 * HP-36 third review, written red before any fix: the judge runs on a fixed context; each calibration item's receipt is
 * bound to its run, labelled answer, judge key and a completed turn; the label trust root is the one that admitted the
 * set; the attempt's file tools are confined by the operation that opens the path.
 */
import { generateKeyPairSync } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budgetMeta, readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { bodyFromChunks, type HttpTransport } from "../../src/llm/adapter/transport.js";
import { sessionVerdicts } from "../../src/eval/calibrationItems.js";
import { sealedSessionIds } from "../../src/eval/evalAudit.js";
import { JUDGE_PROMPT_SHA256, judgeUserPrompt, runJudge, runJudgeSession } from "../../src/eval/judgeGrader.js";
import { REVIEW_PROMPT_SHA256, reviewSystemPrompt, reviewUserPrompt } from "../../src/eval/reviewFindings.js";
import { labelSignatureText } from "../../src/eval/labelProvenance.js";
import { calibrateJudge, findCalibration, judgeKey, parseLabelSet, recordCalibration, type CalibrationRecord } from "../../src/eval/suiteJudgeCalibration.js";
import { loadEvalSuite, type LoadedSuite } from "../../src/eval/suiteLoader.js";
import { fsTools } from "../../src/tools/builtin/fsTools.js";
import { searchTools } from "../../src/tools/builtin/searchTools.js";
import { ReadBeforeEditLedger } from "../../src/tools/builtin/readBeforeEdit.js";
import { ToolPipeline } from "../../src/tools/toolPipeline.js";
import { ToolRegistry } from "../../src/tools/toolRegistry.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { operatorTrustHome } from "../helpers/trustContext.js";
import { acceptLabels, judgeCheck, STUB, writeSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-review3-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-review3-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-review3-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

const labelsOf = (loaded: LoadedSuite) => loaded.labelSets.get("labels.yaml")!;
const keyOf = (loaded: LoadedSuite) => judgeKey(STUB, judgeCheck(loaded), labelsOf(loaded).sha256);
async function calibrated(): Promise<{ loaded: LoadedSuite; record: CalibrationRecord }> {
  const loaded = loadEvalSuite(writeSuite(suiteDir));
  await acceptLabels(loaded, ws);
  const record = await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t" });
  recordCalibration(ws, record);
  return { loaded, record };
}
const again = (record: CalibrationRecord, patch: Partial<CalibrationRecord>): CalibrationRecord => ({ ...record, ...patch, at: record.at + 1 + Math.floor(Math.random() * 1000) });

/** A judge transport that records each request and answers PASS with the request's own nonce, as the stub judge does. */
function capturing(seen: string[]): HttpTransport {
  return async (request) => {
    const text = request.body.toString("utf8");
    seen.push(text);
    const nonce = /VERDICT ([0-9a-f]{32}) PASS/.exec(text)?.[1] ?? "none";
    const reply = { ...(JSON.parse(text) as Record<string, unknown>), messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify({ stubReply: `VERDICT ${nonce} PASS` }) }] }] };
    return { status: 200, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify(reply)]) };
  };
}
const userTexts = (body: string): string[] => ((JSON.parse(body) as { messages: Array<{ role: string; content: unknown }> }).messages.filter((m) => m.role === "user")
  .flatMap((m) => typeof m.content === "string" ? [m.content] : (m.content as Array<{ type: string; text?: string }>).filter((part) => part.type === "text").map((part) => part.text ?? "")));

describe("the judge's effective context (lead decision, runtime additions)", () => {
  it("a judge request carries the judge's own instructions and the fenced answer, and no runtime context", async () => {
    const seen: string[] = [];
    const judged = await runJudge({ workspace: ws, provider: STUB, rubric: "Pass when it says \"forty-two\".", answer: "It is forty-two.", label: "ctx", stubTransport: capturing(seen) });
    expect(judged.verdict).toBe("pass");
    expect(seen).toHaveLength(1);
    expect(userTexts(seen[0]!)).toEqual([judgeUserPrompt("It is forty-two.")]);
  });
});

describe("a judge session with another prompt (HL-34, the cross-vendor review)", () => {
  it("sends the given instructions and user text, returns the reply text, and stamps the given contract digest", async () => {
    const seen: string[] = [];
    const session = await runJudgeSession({ workspace: ws, provider: STUB, system: reviewSystemPrompt, user: reviewUserPrompt("+ a line"), configDigest: REVIEW_PROMPT_SHA256,
      caseSha256: "a".repeat(64), label: "review", stubTransport: async (request) => {
        const text = request.body.toString("utf8");
        seen.push(text);
        const nonce = /VERDICT ([0-9a-f]{32}) CLEAN/.exec(text)?.[1] ?? "none";
        const reply = { ...(JSON.parse(text) as Record<string, unknown>), messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify({ stubReply: `VERDICT ${nonce} CLEAN` }) }] }] };
        return { status: 200, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify(reply)]) };
      } });
    expect(session).toMatchObject({ reason: "ok", text: `VERDICT ${session.nonce} CLEAN` });
    expect(userTexts(seen[0]!)).toEqual([reviewUserPrompt("+ a line")]);
    expect(seen[0]).toContain(JSON.stringify(reviewSystemPrompt(session.nonce)).slice(1, -1));
    const stamps = readBudgetEvents(ws).filter((row) => row.session_id === session.sessionId).map((row) => (budgetMeta(row).caseExecution as { configDigest?: string } | undefined)?.configDigest).filter(Boolean);
    expect(stamps.length).toBeGreaterThan(0);
    expect(new Set(stamps)).toEqual(new Set([REVIEW_PROMPT_SHA256]));
    expect(REVIEW_PROMPT_SHA256).not.toBe(JUDGE_PROMPT_SHA256);
  });
});

describe("calibration item receipts (finding 5)", () => {
  it("an item counts only when its session judged that item's labelled answer", async () => {
    const { loaded, record } = await calibrated();
    const set = parseLabelSet(labelsOf(loaded).bytes);
    const [first, second] = [set.items[0]!, set.items[1]!];
    const forged = await runJudge({ workspace: ws, provider: STUB, rubric: judgeCheck(loaded).rubric, answer: second.answer, label: "forged",
      casebookId: `eval-judge-calibration:${record.runId}`, trialId: first.id, item: { key: record.key, id: first.id, answer: first.answer } } as never);
    recordCalibration(ws, again(record, { items: record.items.map((item) => item.id === first.id ? { ...item, sessionId: forged.sessionId!, nonce: forged.nonce } : item) }));
    expect(findCalibration(ws, keyOf(loaded), labelsOf(loaded))).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("did not judge the labelled answer") });
  });

  it("the receipts name the judge key: a record moved to another endpoint does not stand", async () => {
    const { loaded, record } = await calibrated();
    const moved = { ...record.key, baseUrl: "http://127.0.0.1:9/elsewhere" };
    recordCalibration(ws, again(record, { key: moved }));
    expect(findCalibration(ws, moved, labelsOf(loaded))).toMatchObject({ status: "uncalibrated" });
  });

  it("a session whose turn did not complete is no receipt", async () => {
    const { loaded, record } = await calibrated();
    const victim = record.items[0]!.sessionId;
    const rows = readBudgetEvents(ws).map((row) => row.session_id === victim && row.event_type === "turn/end"
      ? { ...row, meta_json: JSON.stringify({ ...JSON.parse(row.meta_json), reason: "max_steps", interrupted: true }) } : row);
    const answers = new Map(parseLabelSet(labelsOf(loaded).bytes).items.map((item) => [item.id, item.answer]));
    const counted = sessionVerdicts({ workspace: ws, runId: record.runId, items: record.items, key: record.key, rows, sealed: sealedSessionIds(ws), answers, rubric: judgeCheck(loaded).rubric } as never);
    expect(counted).toMatchObject({ problem: expect.stringContaining("did not complete") });
  });
});

describe("label trust roots (lead decision)", () => {
  it("a calibration stands only while the trust root that admitted its labels is available", async () => {
    const key = (): { pem: string; priv: string } => {
      const pair = generateKeyPairSync("ed25519");
      return { pem: pair.publicKey.export({ format: "pem", type: "spki" }).toString(), priv: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString() };
    };
    const a = key(), b = key();
    const homeA = operatorTrustHome([{ publicKeyPem: a.pem, purposes: ["release"] }]), homeB = operatorTrustHome([{ publicKeyPem: b.pem, purposes: ["release"] }]);
    // Each trust home also keeps this workspace's configuration trust, as the test's own AMC home has it.
    for (const home of [homeA, homeB]) cpSync(amcHome, home, { recursive: true });
    try {
      vi.stubEnv("AMC_HOME", homeA);
      const first = loadEvalSuite(writeSuite(suiteDir));
      writeFileSync(join(suiteDir, "labels.yaml.sig.json"), labelSignatureText(labelsOf(first).sha256, a.priv, a.pem));
      const loaded = loadEvalSuite(join(suiteDir, "suite.yaml"));
      recordCalibration(ws, await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: labelsOf(loaded), label: "t" }));
      expect(findCalibration(ws, keyOf(loaded), labelsOf(loaded)).status).toBe("calibrated");
      vi.stubEnv("AMC_HOME", homeB);
      writeFileSync(join(suiteDir, "labels.yaml.sig.json"), labelSignatureText(labelsOf(first).sha256, b.priv, b.pem));
      const resigned = loadEvalSuite(join(suiteDir, "suite.yaml"));
      expect(findCalibration(ws, keyOf(resigned), labelsOf(resigned))).toMatchObject({ status: "uncalibrated", detail: expect.stringContaining("trust root") });
    } finally { rmSync(homeA, { recursive: true, force: true }); rmSync(homeB, { recursive: true, force: true }); }
  });
});

describe("the attempt boundary in the operation that opens the path (finding 4)", () => {
  it("file tools given an attempt boundary refuse paths outside it, though inside the workspace", async () => {
    const root = mkdtempSync(join(tmpdir(), "amc-review3-tools-"));
    try {
      mkdirSync(join(root, "attempt")); writeFileSync(join(root, "attempt", "a.txt"), "in"); writeFileSync(join(root, "secret.txt"), "OUT");
      const registry = new ToolRegistry();
      for (const tool of [...fsTools({ ledger: new ReadBeforeEditLedger() }), ...searchTools()]) registry.define(tool);
      // HP-36 fourth review: the boundary carries the folder's saved identity.
      const made = statSync(join(root, "attempt"), { bigint: true });
      const pipeline = new ToolPipeline({ registry, workspace: root, fileBoundary: { path: join(root, "attempt"), dev: String(made.dev), ino: String(made.ino) } });
      const run = (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "eval", arguments: args, requestedMode: "EXECUTE" });
      expect((await run("fs.read", { path: "attempt/a.txt" })).ok).toBe(true);
      const read = await run("fs.read", { path: "secret.txt" });
      expect(read.ok).toBe(false);
      expect(read.output).not.toContain("OUT");
      expect((await run("fs.write", { path: "made.txt", content: "x" })).ok).toBe(false);
      expect((await run("grep", { pattern: "OUT", path: "." })).ok).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
