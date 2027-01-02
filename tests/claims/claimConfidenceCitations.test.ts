import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { generateClaimConfidenceReport, recentClaimCitations, renderClaimConfidenceMarkdown } from "../../src/claims/claimConfidence.js";
import { insertClaim } from "../../src/claims/claimStore.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

const LOADED_MS = 120_000;

test("unreadable citations stay out of measured totals and the weakest measured claims appear first", () => {
  const workspace = mkdtempSync(join(tmpdir(), "claim-report-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const ledger = openLedger(workspace);
  try {
    const agentId = "default", sessionId = randomUUID(), now = Date.now();
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc", binarySha256: "fixture" });
    const id = ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdin", payload: "question",
      inline: true, meta: { agentId } });
    // An imported row whose outer metadata cannot be parsed is not usable evidence.
    ledger.db.prepare(`INSERT INTO evidence_events(id,ts,session_id,runtime,event_type,payload_sha256,meta_json,prev_event_hash,event_hash,writer_sig)
      VALUES('unreadable',?,?,'unknown','stdin','','{','','','unsigned')`).run(now, sessionId);
    const events = recentClaimCitations(ledger.db, workspace);
    expect(events.some(event => event.id === id)).toBe(true);
    expect(events.some(event => event.id === "unreadable")).toBe(false);
    for (const [claimId, confidence, evidence] of [["weakest", 0.1, id], ["stronger", 0.4, id], ["missing", 1, "unreadable"]] as const) {
      insertClaim(ledger.db, { claimId, confidence, agentId, evidenceRefs: [evidence], runId: "fixture", questionId: "AMC-1.1",
        assertionText: "A question was recorded", claimedLevel: 1, provenanceTag: "OBSERVED_FACT", lifecycleState: "PROMOTED",
        trustTier: "SELF_REPORTED", promotedFromClaimId: null, promotionEvidence: [], supersededByClaimId: null,
        createdTs: now, lastVerifiedTs: now, expiryTs: null, prev_claim_hash: "GENESIS_CLAIMS", claim_hash: claimId, signature: "fixture" });
    }
    const report = generateClaimConfidenceReport(ledger.db, agentId, events, { globalMinConfidence: 0.8 });
    expect(report).toMatchObject({ totalClaims: 3, measuredClaims: 2, belowThresholdCount: 2,
      penaltyBreakdown: { LOW_CITATION_QUALITY: 2, NO_CITATION: 1 } });
    expect(report.recommendations).toContain("2 claim(s) are below confidence threshold. Add evidence citations to improve.");
    const table = renderClaimConfidenceMarkdown(report).split("## Claims Below Threshold")[1]!;
    expect(table).toContain("LOW_CITATION_QUALITY");
    expect(table).toContain("| weakest...");
    expect(table.indexOf("| stronger...")).toBeGreaterThan(table.indexOf("| weakest..."));
    expect(table).not.toContain("| missing...");
  } finally {
    ledger.close();
    lockVault(workspace);
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  }
}, LOADED_MS);
