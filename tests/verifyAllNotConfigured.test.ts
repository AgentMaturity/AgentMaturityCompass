/**
 * `amc verify all` on optional features: a feature the workspace never configured reads NOT_CONFIGURED and does not
 * withhold the headline, while a configured feature that fails verification still fails it.
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { initWorkspace, signAmcConfig } from "../src/workspace.js";
import { anchorReceiptPath, anchorsDir, checkpointNotePath } from "../src/transparency/anchors/anchor.js";
import { verifyAll } from "../src/verify/verifyAll.js";
import { verifyAllExit } from "../src/cli-trust-flags.js";
import { passportPolicyPath, savePassportPolicy } from "../src/passport/passportStore.js";
import { capturePassportInitialization, passportInitForApi, passportPolicyApplyForApiAsync } from "../src/passport/passportApi.js";
import { passportInitCli, passportInitCliAsync } from "../src/passport/passportCli.js";
import { loadPassportPolicyAsync } from "../src/passport/passportPairPublication.js";
import { saveForecastSchedulerState, defaultForecastSchedulerState } from "../src/forecast/forecastStore.js";
import { transparencyLogPath, transparencySealPath, transparencySealSigPath } from "../src/transparency/logChain.js";
import { buildPromptPackForApi } from "../src/prompt/promptPackApi.js";
import { promptLatestPackPath } from "../src/prompt/promptPolicyStore.js";
import { promptSchedulerPath, savePromptSchedulerState } from "../src/prompt/promptPolicyStore.js";
import { defaultPromptSchedulerState } from "../src/prompt/promptPolicySchema.js";
import { openLedger } from "../src/ledger/ledger.js";
import { appendSealedEvalAudit } from "../src/eval/evalAudit.js";
import { recordEvaluation, verdictsDigest, type AttemptEvaluation } from "../src/eval/evaluatorRecord.js";
import { defaultPassportPolicy } from "../src/passport/passportPolicySchema.js";
import { openA4Store } from "../src/a4/a4Store.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import { A4Project, a4Workspace } from "./a4/a4Harness.js";

vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fresh(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-verify-notconfigured-"));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

const run = (workspace: string) => verifyAll({ workspace, trust: workspaceKeyTrust(workspace) });
/** Every optional part a fresh workspace has not set up, in report order. */
const FRESH_NOT_CONFIGURED = [
  "prompt-scheduler-signature", "prompt-packs", "audit-binder-exports", "passport-policy-signature", "passport-workspace-integrity",
  "standard-schema-bundle", "a4-projects", "eval-results", "forecast-signatures", "bench-artifacts", "backup-manifests", "release-bundles",
  "public-anchor"
];
const status = (report: Awaited<ReturnType<typeof run>>, id: string) => report.checks.find((check) => check.id === id)?.status;

describe("verify all: not configured is not INCOMPLETE", () => {
  test("a fresh workspace passes and names each part it has not configured", async () => {
    const ws = fresh();
    const report = await run(ws);
    expect(report.status).toBe("PASS");
    expect(report.skippedCritical).toEqual([]);
    expect(report.notConfigured).toEqual(FRESH_NOT_CONFIGURED);
    for (const id of report.notConfigured) expect(status(report, id)).toBe("NOT_CONFIGURED");
    expect(report.checks.filter((check) => check.status === "SKIP" || check.status === "FAIL")).toEqual([]);
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    verifyAllExit(report, workspaceKeyTrust(ws));
    expect(exit).not.toHaveBeenCalled();
  });

  // T-107: verify all says whether a public log anchor exists; only an anchor that does not verify changes the headline.
  test("public-anchor names the anchor state and withholds nothing while unanchored", async () => {
    const ws = fresh();
    const anchorCheck = (report: Awaited<ReturnType<typeof run>>) => report.checks.find((check) => check.id === "public-anchor");
    const none = await run(ws);
    expect(anchorCheck(none)).toEqual({ id: "public-anchor", status: "NOT_CONFIGURED", critical: false,
      details: [expect.stringMatching(/^Public log anchor: none \(unanchored\): no public log is configured/)] });
    const config = join(ws, ".amc", "amc.config.yaml");
    writeFileSync(config, YAML.stringify({ ...YAML.parse(readFileSync(config, "utf8")),
      transparency: { anchors: [{ name: "rekor", backend: "rekor-v2", url: "https://log.invalid/", logIds: ["rekor-v2-shard"] }] } }));
    signAmcConfig(ws);
    const pending = await run(ws);
    expect(anchorCheck(pending)).toMatchObject({ status: "WARN", critical: false,
      details: [expect.stringMatching(/^Public log anchor: none \(unanchored\): a public log is configured \(rekor\)/)] });
    // The headline and exit are what they were before the check existed.
    expect(pending.status).toBe("PASS");
    expect(pending.ok).toBe(true);
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    verifyAllExit(pending, workspaceKeyTrust(ws));
    expect(exit).not.toHaveBeenCalled();
    mkdirSync(anchorsDir(ws), { recursive: true });
    writeFileSync(anchorReceiptPath(ws, 1, "rekor"), "{}");
    writeFileSync(checkpointNotePath(ws, 1), "not a signed note");
    const forged = await run(ws);
    expect(anchorCheck(forged)).toMatchObject({ status: "FAIL", critical: false, details: [expect.stringMatching(/^Public log anchor: INVALID \(.+\)$/)] });
    expect(forged.status).toBe("FAIL");
    expect(forged.criticalFail).toBe(false);
  });

  // HL-47 (b): recorded eval suite runs, recounted from their signed rows on the verified handle.
  test("eval-results passes a run whose signed verdicts recount to its run row and fails one whose row they do not support", async () => {
    const ws = fresh();
    const evaluation = { taskId: "t", attempt: 1, agentSessionId: null, harnessDigest: null, variantDigest: null, verdict: "pass", criteria: [], timing: {}, claim: {} } as unknown as AttemptEvaluation;
    recordEvaluation(ws, "a".repeat(16), "s", [evaluation]);
    appendSealedEvalAudit(ws, `eval-suite-${"a".repeat(16)}`, "s", { trustTier: "OBSERVED", auditType: "EVAL_SUITE_RUN", runId: "a".repeat(16), resultsSha256: "0".repeat(64), attempts: 1, passes: 1, errors: 0 });
    const passed = await run(ws);
    expect(status(passed, "eval-results"), JSON.stringify(passed.checks.find((check) => check.id === "eval-results"))).toBe("PASS");
    recordEvaluation(ws, "b".repeat(16), "s", [evaluation]);
    appendSealedEvalAudit(ws, `eval-suite-${"b".repeat(16)}`, "s", { trustTier: "OBSERVED", auditType: "EVAL_SUITE_RUN", runId: "b".repeat(16), resultsSha256: "0".repeat(64), attempts: 1, passes: 0, errors: 0 });
    const failed = await run(ws);
    const check = failed.checks.find((entry) => entry.id === "eval-results")!;
    expect([check.status, check.critical]).toEqual(["FAIL", false]);
    expect(check.details.join(" ")).toContain(`run ${"b".repeat(16)}: differs: passes`);
  });

  // R2 item 10: an evaluator session without a seal fails the recount.
  test("eval-results fails a recorded run whose evaluator session is not sealed", async () => {
    const ws = fresh();
    const evaluation = { taskId: "t", attempt: 1, verdict: "pass" };
    const ledger = openLedger(ws);
    try {
      ledger.startSession({ sessionId: `eval-evaluator-${"c".repeat(16)}`, runtime: "amc", binaryPath: "amc-eval-suite", binarySha256: "s" });
      for (const meta of [{ trustTier: "OBSERVED", auditType: "EVAL_EVALUATION", runId: "c".repeat(16), verdictsSha256: verdictsDigest([evaluation]) },
        { trustTier: "OBSERVED", auditType: "EVAL_VERDICT", runId: "c".repeat(16), evaluation }]) {
        ledger.appendEvidence({ sessionId: `eval-evaluator-${"c".repeat(16)}`, runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), payloadExt: "json", inline: true, meta });
      }
    } finally { ledger.close(); }
    appendSealedEvalAudit(ws, `eval-suite-${"c".repeat(16)}`, "s", { trustTier: "OBSERVED", auditType: "EVAL_SUITE_RUN", runId: "c".repeat(16), resultsSha256: "0".repeat(64), attempts: 1, passes: 1, errors: 0 });
    const report = await run(ws);
    const check = report.checks.find((entry) => entry.id === "eval-results");
    expect(check, JSON.stringify(report.checks.map((entry) => [entry.id, entry.status]))).toMatchObject({ status: "FAIL" });
    expect(check!.details.join(" ")).toContain(`run ${"c".repeat(16)}: evaluator session not sealed`);
  });

  test("a configured, valid passport policy and A4 project pass and leave the not-configured list", async () => {
    const { workspace, alice, sessionId } = a4Workspace();
    savePassportPolicy(workspace, defaultPassportPolicy());
    await A4Project.create(workspace, alice);
    // The governance fixture leaves its session open; sealing it makes the ledger itself verify.
    const ledger = openLedger(workspace);
    try { ledger.sealSession(sessionId); } finally { ledger.close(); }
    const report = await run(workspace);
    expect(report.status).toBe("PASS");
    expect(status(report, "passport-policy-signature")).toBe("PASS");
    expect(status(report, "a4-projects")).toBe("PASS");
    expect(report.notConfigured).toEqual(FRESH_NOT_CONFIGURED.filter((id) => !id.startsWith("passport-") && id !== "a4-projects"));
    expect(report.skippedCritical).toEqual([]);
  });

  test("a configured passport policy whose signature no longer verifies fails", async () => {
    const ws = fresh();
    savePassportPolicy(ws, defaultPassportPolicy());
    appendFileSync(passportPolicyPath(ws), "\n# edited after signing\n");
    const report = await run(ws);
    expect(status(report, "passport-policy-signature")).toBe("FAIL");
    expect(report.status).toBe("FAIL");
    expect(report.criticalFail).toBe(true);
  });

  test("a configured A4 project whose record was altered fails", async () => {
    const { workspace, alice } = a4Workspace();
    const p = await A4Project.create(workspace, alice);
    const store = openA4Store(workspace);
    try {
      const db = store.ledger.db;
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'a4_projects'").all() as Array<{ name: string }>) {
        db.exec(`DROP TRIGGER "${name}"`);
      }
      expect(db.prepare("UPDATE a4_projects SET agent_id = 'another-agent' WHERE project_id = ?").run(p.projectId).changes).toBe(1);
    } finally {
      store.close();
    }
    const report = await run(workspace);
    expect(status(report, "a4-projects")).toBe("FAIL");
    expect(report.status).toBe("FAIL");
  });

  test("a passport policy deleted after signing fails: the surviving signature proves it was configured", async () => {
    const ws = fresh();
    savePassportPolicy(ws, defaultPassportPolicy());
    rmSync(passportPolicyPath(ws));
    const report = await run(ws);
    expect(status(report, "passport-policy-signature")).toBe("FAIL");
    expect(report.notConfigured).not.toContain("passport-policy-signature");
    expect(report.status).toBe("FAIL");
  });

  test("a prompt scheduler state file without its signature fails, and so does a signature without its state file", async () => {
    const ws = fresh();
    savePromptSchedulerState(ws, defaultPromptSchedulerState());
    expect(status(await run(ws), "prompt-scheduler-signature")).toBe("PASS");
    rmSync(`${promptSchedulerPath(ws)}.sig`);
    expect(status(await run(ws), "prompt-scheduler-signature")).toBe("FAIL");
    savePromptSchedulerState(ws, defaultPromptSchedulerState());
    rmSync(promptSchedulerPath(ws));
    expect(status(await run(ws), "prompt-scheduler-signature")).toBe("FAIL");
  });

  test.each([
    ["synchronously", (ws: string) => { savePassportPolicy(ws, defaultPassportPolicy()); }],
    ["through the async policy apply", async (ws: string) => { await passportPolicyApplyForApiAsync({ workspace: ws, policy: defaultPassportPolicy() }); }]
  ])("a passport policy saved %s and then deleted with its signature fails: the transparency log witnesses it", async (_how, save) => {
    const ws = fresh();
    await save(ws);
    rmSync(passportPolicyPath(ws));
    rmSync(`${passportPolicyPath(ws)}.sig`);
    const report = await run(ws);
    expect(status(report, "passport-policy-signature")).toBe("FAIL");
    expect(report.criticalFail).toBe(true);
    expect(report.status).toBe("FAIL");
    expect(report.notConfigured).not.toContain("passport-policy-signature");
  });

  test("a prompt scheduler state deleted with its signature fails: the transparency log witnesses it", async () => {
    const ws = fresh();
    savePromptSchedulerState(ws, defaultPromptSchedulerState());
    rmSync(promptSchedulerPath(ws));
    rmSync(`${promptSchedulerPath(ws)}.sig`);
    const report = await run(ws);
    expect(status(report, "prompt-scheduler-signature")).toBe("FAIL");
    expect(report.status).toBe("FAIL");
  });

  test("a prompt pack the transparency log records as built fails when its directory is deleted", async () => {
    const ws = fresh();
    buildPromptPackForApi({ workspace: ws, agentId: "default" });
    expect(status(await run(ws), "prompt-packs")).toBe("PASS");
    rmSync(dirname(promptLatestPackPath(ws, "default")), { recursive: true, force: true });
    const report = await run(ws);
    expect(status(report, "prompt-packs")).toBe("FAIL");
    expect(report.status).toBe("FAIL");
  });

  test.each([
    ["amc passport init", async (ws: string) => { await passportInitCliAsync(ws); }],
    ["the sync passport init", (ws: string) => { passportInitCli(ws); }],
    ["the API init", (ws: string) => { passportInitForApi(ws); }],
    ["the Studio startup init", async (ws: string) => { await capturePassportInitialization(ws).initialize(); }]
  ])("a passport policy created by %s and then deleted with its signature fails", async (_how, init) => {
    const ws = fresh();
    await init(ws);
    rmSync(passportPolicyPath(ws));
    rmSync(`${passportPolicyPath(ws)}.sig`);
    const report = await run(ws);
    expect(status(report, "passport-policy-signature")).toBe("FAIL");
    expect(report.status).toBe("FAIL");
  });

  test("a default policy an async reader creates is not witnessed until an explicit init witnesses it", async () => {
    const ws = fresh(), remove = () => { for (const file of [passportPolicyPath(ws), `${passportPolicyPath(ws)}.sig`]) rmSync(file); };
    await loadPassportPolicyAsync(ws);
    remove();
    expect(status(await run(ws), "passport-policy-signature")).toBe("NOT_CONFIGURED");
    await loadPassportPolicyAsync(ws);
    passportInitCli(ws);
    remove();
    expect(status(await run(ws), "passport-policy-signature")).toBe("FAIL");
  });

  test("a forecast scheduler state deleted with its signature fails", async () => {
    const ws = fresh();
    const saved = saveForecastSchedulerState(ws, defaultForecastSchedulerState());
    expect(status(await run(ws), "forecast-signatures")).toBe("PASS");
    rmSync(saved.path);
    rmSync(saved.sigPath);
    const report = await run(ws);
    expect(status(report, "forecast-signatures")).toBe("FAIL");
    expect(report.status).toBe("FAIL");
  });

  test.each([
    ["saved synchronously", (ws: string) => { savePassportPolicy(ws, defaultPassportPolicy()); }],
    ["applied asynchronously", async (ws: string) => { await passportPolicyApplyForApiAsync({ workspace: ws, policy: defaultPassportPolicy() }); }]
  ])("a transparency log restored to a copy taken before a policy was %s fails: the ledger witness disagrees", async (_how, save) => {
    const ws = fresh(), dir = join(ws, ".amc", "transparency"), snapshot = mkdtempSync(join(tmpdir(), "amc-verify-snapshot-"));
    roots.push(snapshot);
    cpSync(dir, snapshot, { recursive: true });
    await save(ws);
    rmSync(dir, { recursive: true, force: true });
    cpSync(snapshot, dir, { recursive: true });
    expect(status(await run(ws), "transparency-log")).toBe("FAIL");
    for (const file of [passportPolicyPath(ws), `${passportPolicyPath(ws)}.sig`]) rmSync(file);
    const report = await run(ws);
    expect(status(report, "passport-policy-signature")).toBe("FAIL");
    expect(status(report, "transparency-log")).toBe("FAIL");
    expect(report.status).toBe("FAIL");
  });

  test("without the witness log, removed passport files still fail on the ledger witness, and the log is not recreated", async () => {
    const ws = fresh();
    savePassportPolicy(ws, defaultPassportPolicy());
    for (const file of [passportPolicyPath(ws), `${passportPolicyPath(ws)}.sig`, transparencyLogPath(ws)]) rmSync(file);
    const report = await run(ws);
    expect(status(report, "passport-policy-signature")).toBe("FAIL");
    expect(status(report, "transparency-log")).toBe("FAIL");
    expect(report.status).toBe("FAIL");
    expect(existsSync(transparencyLogPath(ws))).toBe(false);
  });

  test.each([
    ["log", (ws: string) => [transparencyLogPath(ws)]],
    ["seal", (ws: string) => [transparencySealPath(ws), transparencySealSigPath(ws)]]
  ])("a missing transparency %s fails (the ledger records WITNESSING_ENABLED), never PASS, and verify all writes no new one", async (_what, files) => {
    const ws = fresh();
    for (const file of files(ws)) rmSync(file);
    for (let i = 0; i < 2; i++) {
      const report = await run(ws);
      expect(report.status).toBe("FAIL");
      expect(report.checks.find((check) => check.id === "transparency-log")?.details.join(" ")).toContain("WITNESSING_ENABLED");
      expect(report.skippedCritical).toEqual(["passport-policy-signature", "transparency-merkle", "a4-projects"]);
      for (const file of files(ws)) expect(existsSync(file)).toBe(false);
    }
  });
});
