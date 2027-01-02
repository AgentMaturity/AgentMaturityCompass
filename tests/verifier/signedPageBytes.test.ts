/**
 * Two saved documents are checked by drawing their page again and comparing every byte: the evidence package
 * (src/audit/validationPackage.ts) and the session page (src/observability/sessionExportHtml.ts). One changed word or
 * colour in that drawing code would make every page saved before the change fail its check. The digests below pin
 * each drawing AMC has ever saved. A digest that no longer matches means: keep the old drawing, add the new one beside
 * it, let the check accept both, and add a digest here. Never replace a digest.
 */
import { describe, expect, test } from "vitest";
import { renderValidationBinder } from "../../src/audit/validationBinder.js";
import type { SessionExportDocument } from "../../src/observability/sessionExport.js";
import { extractSessionExportJson, renderSessionExportHtml, sessionExportRenderings } from "../../src/observability/sessionExportHtml.js";
import { sha256Hex } from "../../src/utils/hash.js";

const DIGEST = "a".repeat(64);
const AT = Date.UTC(2026, 11, 22, 8, 31, 4);
const REFERENCE = { kind: "approval", id: "row-1", digestSha256: DIGEST, ts: AT, outcome: "support" as const,
  facts: { answeredBy: "<Lena & Daniel>", count: 2, late: false, note: null }, verification: "verified" as const };
const UNVERIFIABLE = { kind: "session", id: "row-2", reason: "chain not verified" };

/** Every branch of the drawing: controls in two states, keys, installation, providers, context, unverifiable rows. */
const BINDER: Parameters<typeof renderValidationBinder>[0] = {
  type: "iq", agentId: "consent-checker", generatedAt: AT, since: AT - 86_400_000, notice: "This package is not a certificate.",
  packageDigestSha256: DIGEST,
  evidenceKeys: [{ purpose: "ledger-row", fingerprint: DIGEST, anchor: "independent-pin", anchorAttribution: "issuer-statement",
    trustListCheck: "not-configured", trustListId: null, refusal: null },
  { purpose: "artifact-seal", fingerprint: null, anchor: "none", trustListCheck: "unavailable", trustListId: null, refusal: "key missing" }],
  controls: [
    { controlId: "IQ-1", title: "Installed release", section: "4.1", wordingToCheck: true, state: "partially evidenced",
      references: [REFERENCE], unverifiable: [UNVERIFIABLE], unmet: ["second reviewer"], applicability: null },
    { controlId: "IQ-2", title: "Audio", section: "4.2", wordingToCheck: false, state: "not applicable", references: [], unverifiable: [],
      unmet: [], applicability: { controlId: "IQ-2", reason: "No audio", userId: "u1", username: "meera.iyer", recordedAt: AT } }
  ],
  context: [{ ...REFERENCE, ts: null, outcome: "context" }], unverifiable: [{ ...UNVERIFIABLE, digestSha256: DIGEST }],
  installation: {
    outcome: "failed", statement: "One file differs.",
    running: { version: "1.2.0", node: "22.23.1", platform: "darwin", arch: "arm64", moduleAbi: "127", installedTreeSha256: null,
      installedFiles: null, nativeModules: "not recorded: AMC computes no native module identity" },
    release: { bundleSha256: DIGEST, manifestSha256: null, version: "1.2.0", commit: "abc", tag: null, dirty: true, sbomSha256: null,
      npmTgzSha256: DIGEST, signerKeyId: "key-1", admission: "refused", admissionSource: "pin", integrityErrors: ["one"],
      releaseTreeSha256: null, releaseFiles: 3, missing: 1, changed: 1, extra: 0, differingPaths: ["dist/amc.js"] }
  },
  providers: {
    records: [{ providerId: "anthropic",
      observed: { source: "observed in signed session evidence", routes: [{ model: "claude-sonnet-5-5", endpointOrigin: "https://api.example",
        routeConfigDigest: null, completedRequests: 4, firstTs: AT, lastTs: AT,
        firstRequest: { sessionId: "s", rowId: "r", eventHash: DIGEST }, lastRequest: { sessionId: "s", rowId: "r", eventHash: DIGEST } }] },
      declared: { source: "declared by the workspace", routes: [{ model: "claude-sonnet-5-5", configPath: ".amc/agents.yaml", configSha256: DIGEST }],
        processors: [{ endpointOrigin: "https://api.example", processorId: "p", legalName: "Example", contracts: [{ kind: "DPA", reference: "c-1",
          effective: "2026-01-01", expires: null }], reviewDate: "not held in the signed register" }],
        residency: [{ endpointOrigin: "https://api.example", destinationId: "d", jurisdiction: "EU", region: null,
          transferBasis: { kind: "SCC", reference: "r-1", reviewedBy: "Lena" } }] },
      gaps: ["no review date"] }],
    unattributedResponses: 1, unverifiedSessions: 1,
    registers: { processors: { path: ".amc/dataflow/processors.yaml", state: "verified", digestSha256: DIGEST, source: "declared by the workspace" },
      residency: { path: ".amc/residency/destinations.yaml", state: "missing", digestSha256: null, source: "declared by the workspace" } }
  }
};

/** The page embeds the document as text, so a small one is enough to pin the script, the style and the frame around it. */
const SESSION = { schema: "amc.session-export/v1", exportedAt: AT, sessionId: "ses_1", monitorPublicKeyPem: "PEM", monitorKeyFingerprint: DIGEST,
  record: null, rows: [], content: null, usage: { note: "</script><b>&" },
  workspaceNotice: { orphanSessionCount: 2, text: "two" } } as unknown as SessionExportDocument;

describe("pages that are checked by drawing them again keep their bytes", () => {
  test("the evidence package, with every section and without the optional ones", () => {
    expect(sha256Hex(renderValidationBinder(BINDER))).toBe("571f6d12d7b0eb14f334efa543008f1b7691b18b0a973bf91d440a4a7ddb4778");
    const { installation: _installation, providers: _providers, ...older } = BINDER;
    expect(sha256Hex(renderValidationBinder(older))).toBe("9d9101cd59f1ba7bfcec2ea729341ec021bd9fc936218721a40cd7d87d1c3ac0");
  });

  test("the session page: every drawing AMC has saved is still drawn the same way and still accepted", () => {
    const drawn = sessionExportRenderings(SESSION);
    expect(drawn.map(html => sha256Hex(html))).toEqual([
      "95c4ddf9353629db7e50d7370dcbf122298e41ac6f5e097ec7865ae812c9c9f4",
      "7a49caaeee2a3373e8a87e113e67576f06018d282a3613a984daa38b9d1aef99",
      "f4f8f21b27116102faa777ca53ad09550a85c15af382e4f45315ab14fa1fec8a"
    ]);
    expect(renderSessionExportHtml(SESSION)).toBe(drawn[0]);
    for (const html of drawn) {
      expect(extractSessionExportJson(html)).toEqual({ doc: JSON.parse(JSON.stringify(SESSION)), error: null });
      expect(extractSessionExportJson(html.replace("<body>", "<body> ")).error).toContain("not the canonical rendering");
    }
  });
});
