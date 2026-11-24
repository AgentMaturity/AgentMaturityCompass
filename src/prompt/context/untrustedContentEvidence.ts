/**
 * HP-20: what AMC's scan of outside text found, written to the signed session evidence once per source, digest and
 * state, and read back in words for `amc session show` and the run summary.
 *
 * The plain metadata carries the kind of source, whether AMC withheld it, who accepted it (a person at the CLI) and the
 * finding categories with their line numbers. The location (a workspace-relative path, a skill name, AMC's own name for
 * an MCP tool) and the scanned text's digest go in the payload, which is encrypted at rest like other paths and content
 * digests (review M3). Never any of the scanned text.
 */
import type { NativeContextSession } from "../../agent/loopTypes.js";
import type { EvidenceEvent } from "../../types.js";
import { readEventPayload } from "../../session/eventPayload.js";
import { FOLDER_NOT_TRUSTED_WORDS } from "../../security/workspaceTrust.js";
import { describeUntrustedFindings, knownFindingDetails, type UntrustedFinding, type UntrustedSourceFindings, type UntrustedTextKind } from "../../shield/injection/untrustedTextScan.js";

export const UNTRUSTED_CONTENT_AUDIT = "NATIVE_UNTRUSTED_CONTENT";

const KINDS: ReadonlySet<string> = new Set(["context-file", "skill", "mcp-description", "workspace-folder"]);
const CATEGORIES: ReadonlySet<string> = new Set(["hidden-characters", "hidden-comment", "override-or-exfiltration", "tool-steering", "not-scanned", "not-trusted"]);

function recordedFinding({ category, line, view, patternId }: UntrustedFinding): UntrustedFinding {
  return { category, line, ...(knownFindingDetails({ category, line, view, patternId }) ? { view, patternId } : {}) };
}

// A resumed session can learn more about the same bytes after a scanner upgrade.
const keyOf = (source: UntrustedSourceFindings): string => JSON.stringify([
  source.kind, source.location, source.sha256, source.withheld, source.findings.map(recordedFinding)
]);

const validFindings = (value: unknown): value is UntrustedFinding[] => Array.isArray(value) && value.every(finding =>
  finding !== null && typeof finding === "object" && CATEGORIES.has((finding as UntrustedFinding).category)
  && knownFindingDetails(finding as UntrustedFinding) && Number.isSafeInteger((finding as UntrustedFinding).line) && (finding as UntrustedFinding).line >= 0);

/** Recorded rows, in order, with every field checked (review L3); a row that does not check out is skipped. */
function rowsOf(workspace: string, events: readonly EvidenceEvent[], sessionId?: string): UntrustedSourceFindings[] {
  const rows: UntrustedSourceFindings[] = [];
  for (const event of events) {
    if (event.event_type !== "audit" || (sessionId !== undefined && event.session_id !== sessionId)) continue;
    let meta: Record<string, unknown>, payload: Record<string, unknown>;
    try {
      meta = JSON.parse(event.meta_json) as Record<string, unknown>;
      if (meta.auditType !== UNTRUSTED_CONTENT_AUDIT) continue;
      const read = readEventPayload(workspace, event);
      if (read.status !== "ok") continue;
      payload = JSON.parse(read.bytes.toString("utf8")) as Record<string, unknown>;
    } catch { continue; }
    if (typeof meta.contentKind !== "string" || !KINDS.has(meta.contentKind) || typeof meta.withheld !== "boolean" || !validFindings(meta.findings)
      || typeof payload.location !== "string" || typeof payload.sha256 !== "string") continue;
    rows.push({ kind: meta.contentKind as UntrustedTextKind, location: payload.location, sha256: payload.sha256, findings: meta.findings, withheld: meta.withheld,
      ...(meta.acceptedBy === "cli" ? { acceptedBy: "cli" as const } : {}) });
  }
  return rows;
}

/**
 * A recorder that writes each source once per session and state: the first sight of a session seeds what it already
 * recorded, so a resumed session in a new process does not repeat its rows. Within one batch, a skill a person
 * accepted replaces its withheld entry, so one snapshot never says both.
 */
export function createUntrustedContentRecorder(): (session: NativeContextSession, sources: readonly UntrustedSourceFindings[]) => void {
  const seen = new Map<string, Set<string>>();
  return (session, sources) => {
    if (sources.length === 0) return;
    let recorded = seen.get(session.sessionId);
    if (recorded === undefined) {
      recorded = new Set(rowsOf(session.workspace, session.readEvents(), session.sessionId).map(keyOf));
      seen.set(session.sessionId, recorded);
    }
    const accepted = new Set(sources.filter(source => !source.withheld).map(source => `${source.kind}\u0000${source.location}`));
    for (const source of sources) {
      if (source.withheld && accepted.has(`${source.kind}\u0000${source.location}`)) continue;
      const key = keyOf(source);
      if (recorded.has(key)) continue;
      // `contentKind`, not `source`: the ledger reads `source` as the evidence producer.
      session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify({ location: source.location, sha256: source.sha256 }), meta: {
        auditType: UNTRUSTED_CONTENT_AUDIT, version: 3, contentKind: source.kind, withheld: source.withheld,
        ...(source.acceptedBy === undefined ? {} : { acceptedBy: source.acceptedBy }),
        findings: source.findings.map(recordedFinding) } });
      recorded.add(key);
    }
  };
}

const KIND_WORDS: Readonly<Record<UntrustedTextKind, string>> = Object.freeze({
  "context-file": "workspace file", skill: "skill", "mcp-description": "MCP tool description", "workspace-folder": "folder"
});

/**
 * One line per source, in plain words, its final recorded state only (a skill withheld, then loaded by a person, reads
 * as loaded). Location text came from the workspace: callers escape it for a terminal.
 */
export function describeUntrustedContent(workspace: string, events: readonly EvidenceEvent[], sessionId?: string): string[] {
  const latest = new Map<string, UntrustedSourceFindings>();
  for (const row of rowsOf(workspace, events, sessionId)) { const key = `${row.kind}\u0000${row.location}`; latest.delete(key); latest.set(key, row); }
  return [...latest.values()].map(row => row.kind === "workspace-folder"
    ? FOLDER_NOT_TRUSTED_WORDS
    : `AMC's scan flagged the ${KIND_WORDS[row.kind]} ${row.location}: ${describeUntrustedFindings(row.findings)}. `
    + (row.withheld
      ? row.kind === "skill" ? `It was not offered to the model; a person can load it with /${row.location}.` : "It was not offered to the model."
      : row.acceptedBy === "cli" ? "A person loaded it at the terminal; its text reached the model inside AMC's untrusted-data fence."
        : "Its text reached the model inside AMC's untrusted-data fence."));
}
