import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportEvidenceBundle, verifyEvidenceBundle } from "../src/bundles/bundle.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { renderExperimentReportMarkdown } from "../src/experiments/experimentRunner.js";
import { verifyEvidencePayload } from "../src/ledger/retentionVerification.js";
import { initOutcomeContract } from "../src/outcomes/outcomeContractEngine.js";
import { runOutcomeReport } from "../src/outcomes/outcomeReport.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { SessionService } from "../src/session/sessionService.js";
import { loadBlobPlaintext } from "../src/storage/blobs/blobStore.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import type { EvidenceEvent, ExperimentReport } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor, workspaceKeyTrust } from "./helpers/trustContext.js";

const roots: string[] = [];
let workspace = "";

beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-bundle-compaction-")));
  roots.push(root);
  workspace = join(root, "ws");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "bundle-compaction-fixture");
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
});
afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A closed session whose tool result was compacted: the compaction row carries its own payload. */
function compactedSession(): string {
  const session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "3.2.0", compositionDigest: "c", policyDigest: "p" });
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("read the file");
  session.startStep();
  session.recordToolCall({ toolCallId: "call-1", toolName: "fs.read", dispatch: "native", parentToken: null, args: "{}" });
  session.recordToolResult({ toolCallId: "call-1", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "x".repeat(4_000) });
  session.endStep({ stopReason: "tool_use", usage: null });
  session.endTurn({ reason: "complete" });
  session.compactToolResult({ toolCallId: "call-1", replacement: "[compacted: 4000 bytes of fs.read output]", reason: "context pressure" });
  session.close({ reason: "completed" });
  return session.sessionId;
}

const experimentReport = (agentId: string, experimentId: string, ts: number): ExperimentReport => ({
  experimentId, agentId, ts, mode: "sandbox", casebookId: "cases", baselineConfigId: "a", candidateConfigId: "b", runId: "run_1", cases: [],
  baselineSuccessRate: 0.5, candidateSuccessRate: 0.25, upliftSuccessRate: -0.25, baselineValuePointsAvg: 0, candidateValuePointsAvg: 0, upliftValuePoints: 0,
  baselineCostPerSuccess: null, candidateCostPerSuccess: null, confidenceInterval95: null, effectSize: null, reportJsonSha256: "", reportSealSig: ""
});

describe("evidence bundles carry every payload a bundled row references", () => {
  it("a workspace holding a compacted session exports a bundle that verifies", async () => {
    compactedSession();
    const run = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" });
    const bundle = join(workspace, "..", "run.amcbundle");
    exportEvidenceBundle({ workspace, runId: run.runId, outFile: bundle });
    const verified = await verifyEvidenceBundle(bundle, workspaceKeyTrust(workspace));
    expect(verified.errors).toEqual([]);
    expect(verified.ok).toBe(true);
    // T-107: the written report states the public log anchor as it was then; the signed bundle copy leaves that line out.
    const dir = join(workspace, "..", "extract-md");
    mkdirSync(dir);
    expect(spawnSync("tar", ["-xzf", bundle, "-C", dir]).status).toBe(0);
    expect(readFileSync(join(getAgentPaths(workspace, run.agentId).reportsDir, `${run.runId}.md`), "utf8")).toContain("Public log anchor, checked by this workspace when this report was written (run amc verify all for the state now):");
    expect(readFileSync(join(dir, "run.md"), "utf8")).not.toContain("Public log anchor");
    // The bundle copy reads like the report the run wrote, without the anchor line.
    const stored = readFileSync(join(getAgentPaths(workspace, run.agentId).reportsDir, `${run.runId}.md`), "utf8");
    expect(readFileSync(join(dir, "run.md"), "utf8")).toBe(stored.split("\n").filter(row => !row.startsWith("- Public log anchor")).join("\n"));
  });

  it("the Markdown in a bundle is written from the reports the bundle carries, not from the stored Markdown", async () => {
    const run = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" });
    initOutcomeContract(workspace, "default");
    const outcome = runOutcomeReport({ workspace, window: "14d" });
    const experiment = experimentReport(run.agentId, "exp_1", 1);
    const paths = getAgentPaths(workspace, run.agentId), runs = join(paths.rootDir, "experiments", "exp_1", "runs");
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, "run_1.json"), JSON.stringify(experiment));
    const expected = [
      { member: "run.md", stored: join(paths.reportsDir, `${run.runId}.md`), text: `# Agent Maturity Compass Report (${run.runId})` },
      { member: "outcomes/report.md", stored: outcome.mdPath, text: readFileSync(outcome.mdPath, "utf8") },
      { member: "experiments/report.md", stored: join(runs, "run_1.md"), text: renderExperimentReportMarkdown(experiment) }
    ];
    for (const { stored } of expected) writeFileSync(stored, "another text\n");
    const bundle = join(workspace, "..", "run.amcbundle"), dir = join(workspace, "..", "extract-reports");
    exportEvidenceBundle({ workspace, runId: run.runId, outFile: bundle });
    mkdirSync(dir);
    expect(spawnSync("tar", ["-xzf", bundle, "-C", dir]).status).toBe(0);
    for (const { member, text } of expected) {
      expect(readFileSync(join(dir, member), "utf8"), member).toContain(text);
      expect(readFileSync(join(dir, member), "utf8"), member).not.toContain("another text");
    }
  });

  it("carries the newest experiment report, whatever the experiments are called", async () => {
    const run = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" });
    for (const [experiment, ts] of [["exp_f00000000001", 1_000], ["exp_a00000000002", 2_000], ["exp_c00000000003", 1_500]] as const) {
      const runs = join(getAgentPaths(workspace, run.agentId).rootDir, "experiments", experiment, "runs");
      mkdirSync(runs, { recursive: true });
      writeFileSync(join(runs, "report.json"), JSON.stringify(experimentReport(run.agentId, experiment, ts)));
      writeFileSync(join(runs, "report.md"), "another text\n");
    }
    const bundle = join(workspace, "..", "newest.amcbundle"), dir = join(workspace, "..", "extract-newest");
    exportEvidenceBundle({ workspace, runId: run.runId, outFile: bundle });
    mkdirSync(dir);
    expect(spawnSync("tar", ["-xzf", bundle, "-C", dir]).status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "experiments", "report.json"), "utf8"))).toMatchObject({ experimentId: "exp_a00000000002" });
    expect(readFileSync(join(dir, "experiments", "report.md"), "utf8")).toContain("exp_a00000000002");
  });

  it("a bundle with one payload removed fails verification, naming that payload", async () => {
    compactedSession();
    const run = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" });
    const bundle = join(workspace, "..", "full.amcbundle"), cut = join(workspace, "..", "cut.amcbundle"), dir = join(workspace, "..", "extract");
    exportEvidenceBundle({ workspace, runId: run.runId, outFile: bundle });
    mkdirSync(dir);
    expect(spawnSync("tar", ["-xzf", bundle, "-C", dir]).status).toBe(0);
    const removed = readdirSync(join(dir, "evidence", "blobs")).sort()[0]!;
    unlinkSync(join(dir, "evidence", "blobs", removed));
    expect(spawnSync("tar", ["-czf", cut, "-C", dir, "."]).status).toBe(0);
    const verified = await verifyEvidenceBundle(cut, workspaceKeyTrust(workspace));
    expect(verified.ok).toBe(false);
    expect(verified.errors.join("\n")).toContain(removed);
  });

  it("the check reads the bundle's own ledger, whatever its payload files are named", async () => {
    const run = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" });
    const bundle = join(workspace, "..", "plain.amcbundle"), added = join(workspace, "..", "added.amcbundle"), dir = join(workspace, "..", "extract-added");
    exportEvidenceBundle({ workspace, runId: run.runId, outFile: bundle });
    mkdirSync(dir);
    expect(spawnSync("tar", ["-xzf", bundle, "-C", dir]).status).toBe(0);
    mkdirSync(join(dir, "payloads", ".amc"), { recursive: true });
    writeFileSync(join(dir, "payloads", ".amc", "evidence.sqlite"), "another file\n");
    expect(spawnSync("tar", ["-czf", added, "-C", dir, "."]).status).toBe(0);
    const verified = await verifyEvidenceBundle(added, workspaceKeyTrust(workspace));
    expect(verified.ok).toBe(false);
    expect(verified.errors).toEqual(["Archive contains file not listed in manifest: payloads/.amc/evidence.sqlite"]);
  });

  it("a row's payload is a file of the workspace being checked, and no other file is opened for it", () => {
    const text = "a file beside the workspace\n", outside = join(workspace, "..", "beside.txt"), inside = join(workspace, "inside.txt");
    writeFileSync(outside, text);
    writeFileSync(inside, text);
    const row = (path: string): EvidenceEvent => ({
      id: "row-1", ts: 1, session_id: "session-1", runtime: "unknown", event_type: "stdout", payload_path: path, payload_inline: null,
      payload_sha256: sha256Hex(text), meta_json: "{}", prev_event_hash: "", event_hash: "", writer_sig: "", canonical_payload_path: path
    });
    const problems = (path: string): string[] => { const errors: string[] = []; verifyEvidencePayload(row(path), workspace, errors); return errors; };
    expect(problems(relative(workspace, inside))).toEqual([]);
    expect(problems(relative(workspace, outside))).toEqual(["Missing blob file for event row-1"]);
    expect(problems(outside)).toEqual(["Missing blob file for event row-1"]);
    expect(readEventPayload(workspace, row(relative(workspace, outside))).status).toBe("missing");
    for (const path of [relative(workspace, outside), outside]) expect(() => loadBlobPlaintext(workspace, path)).toThrow("path escapes the workspace");
  });
});
