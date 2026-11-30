import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { managedFloorsRecorded, readAgentRunSummary, renderVerifyReport, type AgentRunVerification } from "../src/agent/runReport.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initWorkspace } from "../src/workspace.js";

/**
 * How `amc session verify` words a verdict that is not plain VERIFIED: an unverified prefix, an erasure finding that
 * fails the run, and an erasure inspection that could not finish. The reports are built by hand: each case is one field.
 */
const base = (over: Partial<AgentRunVerification> = {}): AgentRunVerification => ({
  sessionId: "s1", ok: false, integrityOk: true, ledgerOk: true, ledgerErrors: [], sessionChainErrors: [], unsignedRowIds: [], requests: [],
  trustRoot: { anchored: true, monitorFingerprint: "f".repeat(64) }, ...over
} as unknown as AgentRunVerification);
const headline = (report: AgentRunVerification): string => renderVerifyReport(report).split("\n")[0]!;

describe("renderVerifyReport headline", () => {
  it("does not verify a prefix it could not verify, and says whether integrity held", () => {
    expect(headline(base({ scope: "verified-prefix", prefixVerified: false, integrityOk: true } as never)))
      .toBe("session s1: NOT VERIFIED: UNANCHORED PREFIX (prefix integrity verified, authorship not)");
    expect(headline(base({ scope: "verified-prefix", prefixVerified: false, integrityOk: false } as never))).toBe("session s1: NOT VERIFIED");
  });

  it("fails the run on an erased input outside an erasure-aware status, and names an unfinished erasure inspection", () => {
    const report = base({ erasedReferences: [{ carrierEventId: "ev1", requestId: "req1", erasedTs: 0, latest: true }],
      erasureInspectionError: "AMC could not finish checking the signed erasure records for this session." } as never);
    const lines = renderVerifyReport(report).split("\n");
    expect(lines[0]).toBe("session s1: RUN VERIFICATION FAILED");
    expect(lines).toContain("  ! ev1: payload erased under signed request req1 on 1970-01-01T00:00:00.000Z");
    expect(lines.at(-1)).toBe("  ! AMC could not finish checking the signed erasure records for this session.");
  });
});

describe("managedFloorsRecorded", () => {
  it("names each floor once from receipts and the session-start row, and skips an unreadable row", () => {
    const sha = "a".repeat(64);
    const rows = [
      { event_type: "audit", meta_json: JSON.stringify({ auditType: "EFFECTIVE_POLICY", managedFloor: { policyId: "org", sequence: 3, sha256: sha } }) },
      { event_type: "audit", meta_json: JSON.stringify({ auditType: "MANAGED_FLOOR", policyId: "org", sequence: 3, sha256: sha }) },
      { event_type: "audit", meta_json: "{not json" },
      { event_type: "user/message", meta_json: "{}" }
    ];
    expect(managedFloorsRecorded(rows as never)).toEqual([`org #3 (sha256 ${"a".repeat(16)})`]);
  });
});

describe("readAgentRunSummary", () => {
  it("counts no retry or ending for loop/retry and turn/end rows it cannot read", () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-run-summary-")));
    try {
      vi.stubEnv("AMC_VAULT_PASSPHRASE", "run-summary-fixture");
      initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
      const ledger = openLedger(workspace);
      try {
        for (const eventType of ["loop/retry", "turn/end"]) ledger.appendEvidence({ sessionId: "s-bad", runtime: "unknown", eventType, payload: "{}", meta: { not: "a record" } } as never);
      } finally { ledger.close(); }
      const summary = readAgentRunSummary(workspace, "s-bad", "idle");
      expect(summary).toMatchObject({ events: 2, retried: 0, retriesAbandoned: 0, endings: [] });
    } finally { vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); }
  });
});
