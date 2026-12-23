import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportEvidenceBundle, verifyEvidenceBundle } from "../src/bundles/bundle.js";
import { reportMarkdownForSignedCopy } from "../src/bundles/bundleRunMarkdown.js";
import { generateReport, loadRunReport, runDiagnostic } from "../src/diagnostic/runner.js";
import { SessionService } from "../src/session/sessionService.js";
import { lockVault } from "../src/vault/vault.js";
import { getAgentPaths } from "../src/fleet/paths.js";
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
    // The bundle copy is the stored report minus only the anchor line; with no stored report it is a fresh render.
    const stored = readFileSync(join(getAgentPaths(workspace, run.agentId).reportsDir, `${run.runId}.md`), "utf8");
    expect(readFileSync(join(dir, "run.md"), "utf8")).toBe(stored.split("\n").filter(row => !row.startsWith("- Public log anchor")).join("\n"));
    const report = loadRunReport(workspace, run.runId, run.agentId);
    expect(reportMarkdownForSignedCopy(join(workspace, "..", "no-reports"), run.runId, report)).toBe(generateReport(report, "md"));
  });

  it("carries the newest experiment report, whatever the experiments are called", async () => {
    const run = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" });
    for (const [experiment, ts] of [["exp_f00000000001", 1_000], ["exp_a00000000002", 2_000], ["exp_c00000000003", 1_500]] as const) {
      const runs = join(getAgentPaths(workspace, run.agentId).rootDir, "experiments", experiment, "runs");
      mkdirSync(runs, { recursive: true });
      writeFileSync(join(runs, "report.json"), JSON.stringify({ experimentId: experiment, ts }));
      writeFileSync(join(runs, "report.md"), `# ${experiment}\n`);
    }
    const bundle = join(workspace, "..", "newest.amcbundle"), dir = join(workspace, "..", "extract-newest");
    exportEvidenceBundle({ workspace, runId: run.runId, outFile: bundle });
    mkdirSync(dir);
    expect(spawnSync("tar", ["-xzf", bundle, "-C", dir]).status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "experiments", "report.json"), "utf8"))).toMatchObject({ experimentId: "exp_a00000000002" });
    expect(readFileSync(join(dir, "experiments", "report.md"), "utf8")).toBe("# exp_a00000000002\n");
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
});
