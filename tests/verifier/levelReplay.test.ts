import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { checkBundleTar } from "../../packages/verifier/src/browser.js";
import { readTarMembers } from "../../packages/verifier/src/tarMembers.js";
import { getSigningKey, signHexDigest } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { exportEvidenceBundle } from "../../src/bundles/bundle.js";
import { overallScore } from "../../src/diagnostic/levelSemantics.js";
import { setQuestionApplicability } from "../../src/diagnostic/questionApplicability.js";
import { getQuestionSet } from "../../src/diagnostic/questionSets.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { pinWorkspaceMonitor, workspaceKeyPem } from "../helpers/trustContext.js";

const workspace = mkdtempSync(join(tmpdir(), "amc-reproduce-level-"));
const outFile = join(workspace, "observed.amcbundle");
const publicKey = join(workspace, "artifact.pub");
const signedCopy = mkdtempSync(join(workspace, "edited-"));
let measured: Awaited<ReturnType<typeof runDiagnostic>>;

beforeAll(async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "disposable-level-reproduction");
  vi.stubEnv("AMC_HOME", join(workspace, "test-home"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  const ledger = openLedger(workspace);
  try {
    // Arithmetic fixture only. Leave half the questions without a tagged row.
    const questionIds = getQuestionSet().questions.filter((_, i) => i % 2 === 0).map(q => q.id);
    const sessionId = "level-replay";
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
    for (const eventType of ["stdout", "artifact"] as const) ledger.appendEvidence({
      sessionId, runtime: "unknown", eventType, payload: "Fictional check", inline: true,
      meta: { questionIds, trustTier: "OBSERVED" }
    });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
  measured = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" });
  exportEvidenceBundle({ workspace, runId: measured.runId, outFile });
  writeFileSync(publicKey, workspaceKeyPem(workspace, "auditor"));
}, 180_000);

afterAll(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

// Re-sign the actual export with this test issuer. A valid cover signature and
// even a valid report seal are insufficient if the reported calculation disagrees.
function reissue(change: (report: typeof measured) => void, seal = true, bundle = outFile) {
  const { members } = readTarMembers(gunzipSync(readFileSync(bundle)));
  const text = (name: string) => Buffer.from(members.get(name)!).toString("utf8");
  const manifest = JSON.parse(text("manifest.json"));
  const report = JSON.parse(text("run.json")) as typeof measured;
  const signer = getSigningKey(workspace, "artifact-seal");
  change(report);
  if (seal) {
    report.reportJsonSha256 = sha256Hex(canonicalize({ ...report, reportJsonSha256: "", runSealSig: "" }));
    report.runSealSig = signHexDigest(report.reportJsonSha256, signer);
  }
  const run = JSON.stringify(report);
  manifest.files = [{ path: "run.json", sha256: sha256Hex(run), size: Buffer.byteLength(run) }];
  const cover = JSON.stringify(manifest), manifestSha256 = sha256Hex(cover);
  writeFileSync(join(signedCopy, "run.json"), run);
  writeFileSync(join(signedCopy, "manifest.json"), cover);
  writeFileSync(join(signedCopy, "manifest.sig"), JSON.stringify({ ...JSON.parse(text("manifest.sig")),
    manifestSha256, signature: signHexDigest(manifestSha256, signer) }));
  const tar = spawnSync("tar", ["-cf", "-", "-C", signedCopy, "run.json", "manifest.json", "manifest.sig"], {
    env: { PATH: process.env.PATH, COPYFILE_DISABLE: "1" }, maxBuffer: 32 * 1024 * 1024
  });
  expect(tar.status, String(tar.stderr)).toBe(0);
  return tar.stdout;
}

async function recalculate(change: (report: typeof measured) => void, seal = true) {
  return (await checkBundleTar(reissue(change, seal), readFileSync(publicKey, "utf8"))).level;
}

test("a newly signed cover cannot substitute for the original report seal", async () => {
  expect(await recalculate(r => { r.levelInputs!.reported = 5; }, false)).toMatchObject({ status: "failed", reason: expect.stringMatching(/digest/) });
  expect(await recalculate(r => { r.runSealSig = Buffer.alloc(64).toString("base64"); }, false))
    .toMatchObject({ status: "failed", reason: expect.stringMatching(/signature/) });
}, 60_000);

test.each([
  ["overall", (r: typeof measured) => { r.levelInputs!.reported = 4; }],
  ["layer", (r: typeof measured) => { r.layerScores[0]!.avgFinalLevel = 4; }],
  ["confidence", (r: typeof measured) => { r.layerScores[0]!.confidenceWeightedFinalLevel = 4; }],
  ["question", (r: typeof measured) => { r.questionScores[0]!.finalLevel = 4; }],
  ["explanation", (r: typeof measured) => { r.questionExplainability!.rows[0]!.finalLevel = 4; }],
  ["missing explanation row", (r: typeof measured) => { r.questionExplainability!.rows.pop(); }],
  ["empty explanation references", (r: typeof measured) => {
    const row = r.questionExplainability!.rows.find(item => item.acceptedEvidenceIds.length)!;
    row.acceptedEvidenceIds = [];
    row.signedEvidenceRefs = [];
  }],
  ["wrong accepted event ID", (r: typeof measured) => {
    r.questionExplainability!.rows.find(item => item.acceptedEvidenceIds.length)!.acceptedEvidenceIds[0] = "unrelated";
  }],
  ["wrong signed reference", (r: typeof measured) => {
    r.questionExplainability!.rows.find(item => item.signedEvidenceRefs.length)!.signedEvidenceRefs[0]!.evidenceId = "unrelated";
  }],
  ["accepted and rejected evidence overlap", (r: typeof measured) => {
    const row = r.questionExplainability!.rows.find(item => item.signedEvidenceRefs.length)!;
    row.rejectedEvidence.push({ ...row.signedEvidenceRefs[0]!, reason: "rejected" });
  }],
  ["duplicate evidence ID", (r: typeof measured) => {
    const row = r.questionScores.find(item => item.evidenceEventIds.length)!;
    row.evidenceEventIds.push(row.evidenceEventIds[0]!);
  }],
  ["manifest window", (r: typeof measured) => { r.windowEndTs++; }],
  ["method digest", (r: typeof measured) => { r.methodology!.hash = "0".repeat(64); }],
  ["invented uniform weight", (r: typeof measured) => { r.levelInputs!.reach.forEach(row => { row.weight = 2; }); }],
  ["evidence coverage", (r: typeof measured) => { r.evidenceCoverage = 1; }],
  ["repeated question", (r: typeof measured) => { r.questionScores[1]!.questionId = r.questionScores[0]!.questionId; }],
  ["no evidence references", (r: typeof measured) => { r.questionScores.find(row => row.finalLevel > 0)!.evidenceEventIds = []; }]
] as const)("refuses a signed conflict in the %s", async (_name, edit) => {
  const result = await recalculate(edit);
  expect(result.status).toBe("failed");
  expect(result).not.toHaveProperty("recomputed");
}, 60_000);

test("reports missing or incomplete inputs separately from a failed check", async () => {
  expect(await recalculate(r => { delete r.levelInputs; })).toMatchObject({ status: "not-evaluated" });
  expect(await recalculate(r => { r.questionApplicability!.status = "over_limit"; })).toMatchObject({ status: "not-evaluated" });
  expect(await recalculate(r => { r.verificationPassed = false; })).toMatchObject({ status: "not-evaluated" });
}, 60_000);

test("the issuer's signed drift ceiling caps each layer and changes the total", async () => {
  const level = await recalculate(r => {
    r.levelInputs!.driftCap = { priorRunId: "prior", priorReportSha256: "a".repeat(64), maximum: 0.25 };
    r.levelInputs!.reported = 0.25;
    r.layerScores.forEach(row => { row.avgFinalLevel = row.confidenceWeightedFinalLevel = 0.25; });
  });
  expect(level).toMatchObject({ status: "matched", maximum: 0.25, reported: 0.25, recomputed: 0.25 });
}, 60_000);

test("the offline page recalculates the measured level on an actual sealed AMC bundle", async () => {
  const result = await checkBundleTar(gunzipSync(readFileSync(outFile)), readFileSync(publicKey, "utf8"));
  const overall = overallScore(measured.layerScores);
  expect(overall).toBeGreaterThan(0);
  expect(overall).toBeLessThan(1);
  expect(result).toMatchObject({ level: {
    status: "matched", scope: "scoring-arithmetic", method: measured.methodology!.version,
    issuerEvidence: { observed: 3, attested: 0, selfReported: 0, coverage: 0.5, trust: measured.trustLabel },
    runId: measured.runId, windowEndTs: measured.windowEndTs, questions: measured.questionScores.length,
    counted: measured.questionScores.length, reported: overall, recomputed: overall, layers: measured.layerScores
  } });
}, 60_000);

test("the offline command works with an independently supplied public key and refuses a different one", () => {
  const run = (pin: string, file = outFile, json = true) => spawnSync(process.execPath, [resolve("packages/verifier/bin/amc-verify.mjs"),
    "level", file, "--public-key", pin, ...(json ? ["--json"] : [])], { encoding: "utf8", timeout: 45_000, cwd: tmpdir(),
    env: { HOME: tmpdir(), PATH: process.env.PATH, NO_COLOR: "1" } });
  const result = run(publicKey);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ status: "matched", scope: "scoring-arithmetic",
    recomputed: overallScore(measured.layerScores), reported: overallScore(measured.layerScores) });
  const wrong = run(join(workspace, ".amc/keys/monitor_ed25519.pub"));
  expect(wrong.status).toBe(1);
  expect(wrong.stdout).not.toContain('"recomputed"');
  expect(run(join(workspace, "absent.pub")).status).toBe(64);
  expect(run(publicKey, join(workspace, "absent.amcbundle")).status).toBe(64);
  expect(run(publicKey, outFile, false).stdout).toContain("3 observed, 0 attested, 0 self-reported");
}, 100_000);

test.each(["amc-legacy-240-v1", "amc-lifecycle-2026-v1"] as const)("the %s score keeps the order of counted layers after signed exclusions", async version => {
  const questions = getQuestionSet({ version }).questions;
  const omitted = questions.filter(q => /^AMC-2\.[1-5]$/.test(q.id));
  expect(omitted).toHaveLength(5);
  for (const question of omitted)
    setQuestionApplicability({ workspace, agentId: measured.agentId, question, reason: "Fictional exclusion for arithmetic only" });
  const second = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto", questionSetVersion: version });
  const path = join(workspace, version + ".amcbundle");
  exportEvidenceBundle({ workspace, runId: second.runId, outFile: path });
  const { level } = await checkBundleTar(gunzipSync(readFileSync(path)), readFileSync(publicKey, "utf8"));
  expect(level).toMatchObject({ status: "matched", methodHash: second.methodology!.hash, questionSet: version,
    counted: questions.length - omitted.length, questions: questions.length, layers: second.layerScores, recomputed: overallScore(second.layerScores) });

  // Re-sign an actual report after changing the issuer package version. The
  // arithmetic remains pinned even when the issuer can sign a different method.
  const withVersion = async (amcVersion: string, edit = false) => {
    const tar = reissue(report => {
      const { hash: _old, ...method } = report.methodology!;
      method.amcVersion = amcVersion;
      if (edit) {
        if (!("scoreScale" in method) || !Array.isArray(method.scoreScale)) throw new Error("Missing scoring table");
        method.scoreScale[1].questionsThatCanReach = 1;
      }
      report.methodology = { ...method, hash: sha256Hex(canonicalize(method)) };
    }, true, path);
    return (await checkBundleTar(tar, readFileSync(publicKey, "utf8"))).level;
  };
  for (const v of ["1.2.0", "2.0.0"])
    expect.soft(await withVersion(v), v).toMatchObject({ status: "matched", questionSet: version, recomputed: overallScore(second.layerScores) });
  for (const invalid of [await withVersion("2.0.1"), await withVersion("2.0.0", true)])
    expect(invalid).toMatchObject({ status: "failed", reason: expect.stringMatching(/published version/) });
}, 150_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("check a score offline by choosing two files, clear stale results and refuse changed inputs", async () => {
  const engine = process.env.AMC_SCORE_BROWSER === "webkit" ? "webkit" : "chromium";
  const browser = await (await import("@playwright/test"))[engine].launch();
  try {
    const page = await browser.newPage({ offline: engine !== "webkit", viewport: { width: 1280, height: 960 } });
    // WebKit's offline emulation also disables File.text and File.stream. Block
    // all network requests before loading the page and count even attempted requests.
    await page.route(/^https?:/, route => route.abort());
    const problems: string[] = [];
    page.on("pageerror", err => problems.push(err.message));
    page.on("request", req => { if (/^https?:/.test(req.url())) problems.push(req.url()); });
    page.on("console", msg => { if (msg.type() === "error" && /script-src|style-src/.test(msg.text())) problems.push(msg.text()); });
    const file = page.locator("#bundle-file");
    const pin = page.locator("#bundle-key-file");
    const key = page.locator("#bundle-key");
    const status = page.locator("#bundle-result");
    const submit = page.getByRole("button", { name: "Check on this device" });
    async function fits(name: string) {
      const width = page.viewportSize()!.width;
      expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(width);
      const cut = await page.locator(".receipt-grid, #bundle-form, .receipt-check, #bundle-analysis").evaluateAll(els =>
        els.filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.className));
      expect(cut, name).toEqual([]);
    }
    for (const path of ["website/verify.html", "website/verify/score-check.html"]) {
      const kind = path.includes("score-check") ? "offline" : "website";
      await page.goto(pathToFileURL(resolve(path)).href);
      if (kind === "offline") expect(await key.inputValue()).toBe("");
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({width, height: width > 800 ? 960 : 780});
        await file.setInputFiles(outFile);
        await pin.setInputFiles(publicKey);
        await expect.poll(() => key.inputValue()).toContain("BEGIN PUBLIC KEY");
        await expect.poll(() => status.textContent()).toContain("Public key loaded");
        await submit.click();
        await expect.poll(() => status.textContent(), { timeout: 15_000 }).toContain("The score adds up");
        const total = Number(overallScore(measured.layerScores).toFixed(4));
        expect(await page.locator(".receipt-value").textContent()).toBe(total + " out of 5");
        expect(await page.getByRole("progressbar").count()).toBe(5);
        await page.locator("#bundle-analysis summary").click();
        expect(await page.locator("#bundle-analysis").textContent()).toContain(measured.runId);
        await fits(kind + "-" + width);
        await key.fill("");
        expect(await page.locator(".receipt-value").count()).toBe(0);
        expect(await status.textContent()).toBe("");
      }
      await pin.setInputFiles(join(workspace, ".amc/keys/monitor_ed25519.pub"));
      await expect.poll(() => status.textContent()).toContain("Public key loaded");
      await submit.click();
      await expect.poll(() => status.textContent()).toContain("Signature check failed");
      expect(await page.locator(".receipt-value").count()).toBe(0);
      await pin.setInputFiles({name:"private.pem",mimeType:"text/plain",buffer:Buffer.from("-----BEGIN PRIVATE KEY-----")});
      await expect.poll(() => status.textContent()).toContain("Choose an Ed25519 public key");
      expect(await key.inputValue()).toBe("");
      await pin.setInputFiles(publicKey);
      await expect.poll(() => status.textContent()).toContain("Public key loaded");
      const different = gzipSync(reissue(r => { r.levelInputs!.reported = 5; }));
      await file.setInputFiles({name:"contradiction.amcbundle",mimeType:"application/gzip",buffer:different});
      await submit.click();
      await expect.poll(() => status.textContent(), { timeout: 15_000 }).toContain("Score check failed");
      expect(await page.locator(".receipt-value").count()).toBe(0);
      await fits(kind + "-mismatch");
    }
    expect(problems).toEqual([]);
  } finally { await browser.close(); }
}, 200_000);
