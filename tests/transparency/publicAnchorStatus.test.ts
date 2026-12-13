/**
 * T-107: the read-only answer to "does a public log anchor exist?" for a workspace, and the lines verify, score and
 * init print from it. The anchored case runs in publicAnchorLifecycle.test.ts, which owns the loopback log fixture.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { anchorReceiptPath, anchorsDir, checkpointNotePath, checkpointNoteText } from "../../src/transparency/anchors/anchor.js";
import { anchoredOverLedger, publicAnchorInitHint, publicAnchorLine, publicAnchorStatus, withoutPublicAnchorLine, withPublicAnchorLine } from "../../src/transparency/anchors/anchorStatus.js";
import { unverifiedClaim } from "../../src/cli/claimOutput.js";
import { printExecutiveSummary } from "../../src/cli/reportRenderers.js";
import { explainDiagnosticReportStatus } from "../../src/diagnostic/runner.js";
import { publishDiagnosticReport } from "../../src/diagnostic/runReportPublication.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { signNote } from "../../src/transparency/checkpointNote.js";
import type { DiagnosticReport } from "../../src/types.js";
import { initWorkspace } from "../../src/workspace.js";
import { workspaceKeyTrust } from "../helpers/trustContext.js";
import { testKey } from "../trust/trustFixtures.js";

vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), "amc-anchor-status-home-"));
  roots.push(home);
  vi.stubEnv("AMC_HOME", home); // the default trust context never reads the developer's own AMC home
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fresh(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-anchor-status-"));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

function setTransparency(workspace: string, transparency: unknown): void {
  const path = join(workspace, ".amc", "amc.config.yaml");
  writeFileSync(path, YAML.stringify({ ...YAML.parse(readFileSync(path, "utf8")), transparency }));
}

const configured = { anchors: [{ name: "rekor", backend: "rekor-v2", url: "https://log.invalid/", logIds: ["rekor-v2-shard"] }] };

describe("publicAnchorStatus", () => {
  test("a workspace that never configured a log is unanchored, not configured", () => {
    const ws = fresh();
    const status = publicAnchorStatus(ws, workspaceKeyTrust(ws));
    expect(status).toMatchObject({ status: "unanchored", reason: "not-configured" });
    expect(publicAnchorLine(status)).toMatch(/^Public log anchor: none \(unanchored\): no public log is configured/);
  });

  test("a configured log with no anchor made yet is unanchored, not made", () => {
    const ws = fresh();
    setTransparency(ws, configured);
    const status = publicAnchorStatus(ws, workspaceKeyTrust(ws));
    expect(status).toMatchObject({ status: "unanchored", reason: "not-made" });
    expect(publicAnchorLine(status)).toMatch(/^Public log anchor: none \(unanchored\): a public log is configured \(rekor\)/);
  });

  test("an invalid transparency section is invalid, never anchored", () => {
    const ws = fresh();
    setTransparency(ws, { anchors: "rekor" });
    const status = publicAnchorStatus(ws, workspaceKeyTrust(ws));
    expect(status).toEqual({ status: "invalid", detail: "the transparency configuration in .amc/amc.config.yaml does not parse" });
    expect(publicAnchorLine(status)).toBe("Public log anchor: INVALID (the transparency configuration in .amc/amc.config.yaml does not parse)");
  });

  test("a receipt whose note cannot be read is invalid, with a fixed reason that names no path", () => {
    const ws = fresh();
    setTransparency(ws, configured);
    mkdirSync(anchorsDir(ws), { recursive: true });
    writeFileSync(anchorReceiptPath(ws, 1, "rekor"), "{}");
    writeFileSync(checkpointNotePath(ws, 1), "not a signed note");
    const status = publicAnchorStatus(ws, workspaceKeyTrust(ws));
    expect(status).toEqual({ status: "invalid", detail: "the stored anchor, or the trust it is checked against, cannot be read" });
  });

  // The Markdown report is copied into signed bundles and certificates, so its line carries no local path and no raw,
  // multi-line error text.
  test("the Markdown line names no path and stays one line when the note is missing or the configuration does not parse", () => {
    const missingNote = fresh();
    setTransparency(missingNote, configured);
    mkdirSync(anchorsDir(missingNote), { recursive: true });
    writeFileSync(anchorReceiptPath(missingNote, 7, "rekor"), "{}");
    const brokenConfig = fresh();
    writeFileSync(join(brokenConfig, ".amc", "amc.config.yaml"), "transparency: [\n  anchors: {\n");
    for (const ws of [missingNote, brokenConfig]) {
      const line = withPublicAnchorLine("# Report", ws).split("\n").slice(1);
      expect(line).toHaveLength(1);
      expect(line[0]).toMatch(/^- Public log anchor, checked by this workspace when this report was written \(run amc verify all for the state now\): INVALID \(/);
      expect(line[0]).not.toContain(ws);
    }
  });

  test("a receipt for a checkpoint the verified chain does not hold is invalid", () => {
    const ws = fresh();
    setTransparency(ws, configured);
    mkdirSync(anchorsDir(ws), { recursive: true });
    const key = testKey(), origin = "amc-transparency/forged";
    const text = checkpointNoteText({ workspaceId: "forged", sequence: 3, checkpointSha256: "a".repeat(64), treeSize: 1, rootHash: "b".repeat(64) });
    writeFileSync(checkpointNotePath(ws, 3), signNote(text, origin, key.privateKeyPem));
    writeFileSync(anchorReceiptPath(ws, 3, "rekor"), "{}");
    const status = publicAnchorStatus(ws, workspaceKeyTrust(ws));
    expect(status).toEqual({ status: "invalid", detail: "the anchor note names checkpoint 3, which is not in the verified ledger checkpoint chain" });
  });

  test("the default trust context is used when none is given, and a broken one is never read as anchored", () => {
    const ws = fresh();
    setTransparency(ws, configured);
    mkdirSync(anchorsDir(ws), { recursive: true });
    const key = testKey();
    const text = checkpointNoteText({ workspaceId: "forged", sequence: 3, checkpointSha256: "a".repeat(64), treeSize: 1, rootHash: "b".repeat(64) });
    writeFileSync(checkpointNotePath(ws, 3), signNote(text, "amc-transparency/forged", key.privateKeyPem));
    writeFileSync(anchorReceiptPath(ws, 3, "rekor"), "{}");
    expect(publicAnchorStatus(ws)).toEqual({ status: "invalid", detail: "the anchor note names checkpoint 3, which is not in the verified ledger checkpoint chain" });
    const home = mkdtempSync(join(tmpdir(), "amc-anchor-status-broken-home-"));
    roots.push(home);
    mkdirSync(join(home, "trust"), { recursive: true });
    writeFileSync(join(home, "trust", "amc-trust-list.json"), "not json");
    vi.stubEnv("AMC_HOME", home);
    const broken = publicAnchorStatus(ws);
    expect(broken.status).toBe("invalid");
    expect(broken.detail).not.toContain("not in the verified ledger checkpoint chain"); // the trust list failed first
  });
});

describe("a verified anchor and the ledger it names", () => {
  const anchor = { sequence: 3, log: "fixture", detail: "the log holds the checkpoint" };

  test("a ledger that no longer holds the anchored checkpoint's head is never read as verified", () => {
    const status = anchoredOverLedger(anchor, null);
    expect(status).toEqual({ status: "invalid", detail: "the ledger no longer holds the head of anchored checkpoint 3" });
    expect(publicAnchorLine(status)).toBe("Public log anchor: INVALID (the ledger no longer holds the head of anchored checkpoint 3)");
  });

  test("a ledger that holds the head stays verified and says where the head is", () => {
    const status = anchoredOverLedger(anchor, { position: 40, total: 52 });
    expect(status).toEqual({ status: "anchored", ...anchor, headPosition: 40, eventCount: 52 });
    expect(publicAnchorLine(status)).toBe("Public log anchor: verified, covers checkpoint 3 in fixture");
  });
});

describe("the anchor lines", () => {
  test("each state reads as the task words it", () => {
    expect(publicAnchorLine({ status: "anchored", sequence: 4, log: "rekor", detail: "x", headPosition: 9, eventCount: 12 })).toBe("Public log anchor: verified, covers checkpoint 4 in rekor");
    expect(publicAnchorLine({ status: "invalid", detail: "bad proof" })).toBe("Public log anchor: INVALID (bad proof)");
    expect(publicAnchorLine({ status: "unanchored", reason: "not-verified", detail: "the log is not pinned" }))
      .toBe("Public log anchor: not verified (unanchored): the log is not pinned");
    // A verifier detail can carry several lines (a schema error); the line stays one line.
    expect(publicAnchorLine({ status: "invalid", detail: "the anchor receipt is malformed: [\n  {\n    \"code\": \"x\"\n  }\n]" })).not.toContain("\n");
    expect(publicAnchorLine({ status: "unanchored", reason: "not-verified", detail: "a\nb" })).not.toContain("\n");
  });

  test("the Markdown line follows the trust boundary lines and says when it was true", () => {
    const ws = fresh();
    const markdown = ["# Report", "", "- Trust Boundary Violated: NO", "- Trust Boundary Message: none", "- IntegrityIndex: 0.500", ""].join("\n");
    const lines = withPublicAnchorLine(markdown, ws).split("\n");
    expect(lines.slice(3, 6)).toEqual(["- Trust Boundary Message: none",
      expect.stringMatching(/^- Public log anchor, checked by this workspace when this report was written \(run amc verify all for the state now\): none \(unanchored\): no public log is configured/),
      "- IntegrityIndex: 0.500"]);
    // A report without the header block still gets the line, at the end.
    expect(withPublicAnchorLine("# Other", ws)).toMatch(/^# Other\n- Public log anchor, checked by this workspace when this report was written \(run amc verify all for the state now\): none \(unanchored\)/);
  });

  test("a signed copy drops every line with the Markdown anchor prefix, in its current and earlier wording, and keeps a similar line", () => {
    const markdown = ["# Report", "- Trust Boundary Message: none",
      "- Public log anchor, checked by this workspace when this report was written (run amc verify all for the state now): none (unanchored): x",
      "- Public log anchor, when this report was written: none (unanchored): x",
      "- Public log anchor: verified, covers checkpoint 3 in rekor", "- IntegrityIndex: 0.500"].join("\n");
    expect(withoutPublicAnchorLine(markdown)).toBe(["# Report", "- Trust Boundary Message: none",
      "- Public log anchor: verified, covers checkpoint 3 in rekor", "- IntegrityIndex: 0.500"].join("\n"));
  });

  test("init points at anchoring only while no log is configured", () => {
    const ws = fresh();
    const hint = publicAnchorInitHint(ws);
    expect(hint).toHaveLength(1);
    expect(hint[0]).toContain("no public log anchor");
    expect(hint[0]).toContain("optional");
    expect(hint[0]).toContain("digest");
    expect(hint[0]).toContain("docs/PUBLIC_ANCHORING.md");
    setTransparency(ws, configured);
    expect(publicAnchorInitHint(ws)).toEqual([]);
  });
});

describe("where the anchor line is written", () => {
  // The anchor line is added to the Markdown before it is written; the guard that checks the original report must
  // still run after rendering and before the write, so a refusal there leaves no Markdown behind.
  test("a guard that refuses after the Markdown is rendered stops the Markdown write", async () => {
    const ws = fresh();
    const ledger = openLedger(ws);
    const reportsDir = join(ws, "reports-out");
    const ts = Date.now() - 1000;
    const body = { runId: "run-guard", agentId: "default", ts, windowStartTs: ts - 500, windowEndTs: ts, status: "VALID",
      verificationPassed: true, trustBoundaryViolated: false, runSealSig: "", reportJsonSha256: "" } as DiagnosticReport;
    let rendered = false;
    try {
      await expect(publishDiagnosticReport({ workspace: ws, ledger, body, noSign: true, unsignedStore: false, runsDir: join(ws, "runs-out"),
        reportsDir, targetProfileId: null, options: { synchronousSeal: true }, priorEffects: [],
        assertOriginal() { if (rendered) throw new Error("the original report changed"); },
        render: () => { rendered = true; return "# Diagnostic fixture\n"; } })).rejects.toThrow();
    } finally { ledger.close(); }
    expect(rendered).toBe(true);
    expect(existsSync(join(reportsDir, "run-guard.md"))).toBe(false);
  });

  test("the executive summary prints the workspace's anchor line when it is given the workspace", () => {
    const ws = fresh();
    const report = { runId: "run-exec", agentId: "default", ts: Date.now(), status: "VALID", layerScores: [], questionScores: [] } as unknown as DiagnosticReport;
    const logged: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
    try {
      printExecutiveSummary({ report, runId: report.runId, statusExplanation: explainDiagnosticReportStatus(report),
        claim: unverifiedClaim("t-107-test", 0), workspace: ws });
    } finally { spy.mockRestore(); }
    expect(logged.join("\n")).toMatch(/Public log anchor: none \(unanchored\): no public log is configured/);
  });
});
