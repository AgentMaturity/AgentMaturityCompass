/**
 * HP-20: what AMC's scan of outside text found, written to the signed session evidence once per source and digest, and
 * read back in words for `amc session show` and the run summary.
 *
 * A row carries a kind, a location (a workspace-relative path, a skill name, AMC's own name for an MCP tool), the
 * scanned text's digest, the finding categories with their line numbers, and whether AMC withheld the source. Never any
 * of the scanned text: it may hold a secret, and it may be the very instruction the scan found.
 */
import type { NativeContextSession } from "../../agent/loopTypes.js";
import type { EvidenceEvent } from "../../types.js";
import { describeUntrustedFindings, type UntrustedFinding, type UntrustedSourceFindings, type UntrustedTextKind } from "../../shield/injection/untrustedTextScan.js";

export const UNTRUSTED_CONTENT_AUDIT = "NATIVE_UNTRUSTED_CONTENT";

const keyOf = (source: Pick<UntrustedSourceFindings, "kind" | "location" | "sha256" | "withheld">): string =>
  `${source.kind}\u0000${source.location}\u0000${source.sha256}\u0000${String(source.withheld)}`;

function rowsOf(events: readonly EvidenceEvent[], sessionId?: string): UntrustedSourceFindings[] {
  const rows: UntrustedSourceFindings[] = [];
  for (const event of events) {
    if (event.event_type !== "audit" || (sessionId !== undefined && event.session_id !== sessionId)) continue;
    let meta: Record<string, unknown>;
    try { meta = JSON.parse(event.meta_json) as Record<string, unknown>; } catch { continue; }
    if (meta.auditType !== UNTRUSTED_CONTENT_AUDIT || typeof meta.location !== "string" || typeof meta.sha256 !== "string"
      || !Array.isArray(meta.findings) || typeof meta.withheld !== "boolean") continue;
    rows.push({ kind: meta.contentKind as UntrustedTextKind, location: meta.location, sha256: meta.sha256,
      findings: meta.findings as UntrustedFinding[], withheld: meta.withheld });
  }
  return rows;
}

/**
 * A recorder that writes each source once per session: the first sight of a session seeds what it already recorded,
 * so a resumed session in a new process does not repeat its rows.
 */
export function createUntrustedContentRecorder(): (session: NativeContextSession, sources: readonly UntrustedSourceFindings[]) => void {
  const seen = new Map<string, Set<string>>();
  return (session, sources) => {
    if (sources.length === 0) return;
    let recorded = seen.get(session.sessionId);
    if (recorded === undefined) {
      recorded = new Set(rowsOf(session.readEvents(), session.sessionId).map(keyOf));
      seen.set(session.sessionId, recorded);
    }
    for (const source of sources) {
      const key = keyOf(source);
      if (recorded.has(key)) continue;
      session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: UNTRUSTED_CONTENT_AUDIT, version: 1,
        // `contentKind`, not `source`: the ledger reads `source` as the evidence producer.
        contentKind: source.kind, location: source.location, sha256: source.sha256, withheld: source.withheld,
        findings: source.findings.map(finding => ({ category: finding.category, line: finding.line })) } });
      recorded.add(key);
    }
  };
}

const KIND_WORDS: Readonly<Record<UntrustedTextKind, string>> = Object.freeze({
  "context-file": "workspace file", skill: "skill", "mcp-description": "MCP tool description"
});

/** One line per recorded source, in plain words. Location text came from the workspace: callers escape it for a terminal. */
export function describeUntrustedContent(events: readonly EvidenceEvent[], sessionId?: string): string[] {
  return rowsOf(events, sessionId).map(row => `AMC's scan flagged the ${KIND_WORDS[row.kind] ?? "source"} ${row.location}: `
    + `${describeUntrustedFindings(row.findings)}. `
    + (row.withheld
      ? row.kind === "skill" ? `It was not offered to the model; a person can load it with /${row.location}.` : "It was not offered to the model."
      : "Its text reached the model inside AMC's untrusted-data fence."));
}
