import type { EvidenceEvent, SessionRecord } from "../types.js";
import { findSessionLifecycleOrphans, isLegacyEmptySeal, LEGACY_EMPTY_SEAL_REASON, verifySessionRecords } from "../persistence/sessionRecordVerification.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { gatewaySealWitnesses } from "../ledger/interruptedSessions.js";
import type { SessionStoreBackendId } from "../persistence/sessionEventStore.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { readSessionQuarantineJournal, type SessionQuarantineStatement } from "./sessionQuarantineJournal.js";

export const VERIFIED_WITH_QUARANTINE = "verified-with-quarantine";
export const QUARANTINE_ROLLBACK_UNCHECKED = "Quarantine is present. Rollback of a later reversal cannot be checked on this machine.";

export interface QuarantineVerification {
  readonly status: typeof VERIFIED_WITH_QUARANTINE;
  readonly quarantinedSessions: readonly string[];
  readonly rollbackChecked: boolean;
}

export interface SessionOrphanFinding {
  readonly sessionId: string;
  readonly reasonCode: SessionQuarantineStatement["reasonCode"];
  readonly reason: string;
  readonly snapshotDigest: string;
  readonly disposition: "unresolved" | "isolated" | "quarantined" | "changed";
}

interface DispositionInput {
  readonly workspace: string;
  readonly backend: SessionStoreBackendId;
  readonly events: readonly EvidenceEvent[];
  readonly sessionRecords: readonly SessionRecord[];
  readonly scope: "strict" | "workspace" | "continuation" | "export" | "list";
  readonly targetSessionId?: string;
  readonly now?: number;
  readonly legacyStaleAfterMs?: number;
}

function legacyEmptyFindings(input: DispositionInput) {
  if (input.backend !== "jsonl") return [];
  const candidates = input.sessionRecords.filter(isLegacyEmptySeal);
  if (candidates.length === 0) return [];
  const rowless = new Set(candidates.map(record => record.session_id));
  for (const event of input.events) rowless.delete(event.session_id);
  return candidates.filter(record => rowless.has(record.session_id)).map(record => ({
    sessionId: record.session_id, reasonCode: "legacy-empty-seal" as const, reason: LEGACY_EMPTY_SEAL_REASON,
    events: [], record
  }));
}

/** The caller must authenticate the complete event snapshot before resolving its lifecycle. */
export function resolveSessionOrphanDispositions(input: DispositionInput): {
  findings: readonly SessionOrphanFinding[];
  warnings: readonly string[];
  rollbackChecked: boolean;
} {
  if (input.backend === "postgres") return { findings: [], warnings: [], rollbackChecked: false };
  // A scoped operation depends on the current authenticated lifecycle, independently of any owner disposition. An exact
  // read of one session reads the journal too, so a quarantined orphan never blocks reading an intact session.
  const { latest, warnings, rollbackChecked } = input.scope === "workspace" || input.scope === "list" || input.scope === "strict"
    ? readSessionQuarantineJournal(input.workspace, input.backend)
    : { latest: new Map<string, never>(), warnings: [] as string[], rollbackChecked: false };
  const seen = new Set<string>();
  const witnesses = gatewaySealWitnesses(input.events);
  const incomplete = findSessionLifecycleOrphans(input.events, input.sessionRecords, input.now ?? Date.now(), input.legacyStaleAfterMs);
  const findings = [...incomplete, ...legacyEmptyFindings(input)]
    .filter(orphan => {
      const witnessed = witnesses.get(orphan.sessionId);
      if (witnessed && orphan.record?.session_final_event_hash !== witnessed.finalHash) return false;
      if (orphan.record?.session_final_event_hash == null) return true;
      const errors: string[] = [];
      verifySessionRecords(orphan.events, [orphan.record], legacyLedgerRowKeys(input.workspace), errors);
      return errors.length === 0;
    }).map(orphan => {
      const { sessionId, reasonCode, reason, events, record } = orphan;
      const snapshotDigest = sha256Hex(canonicalize({ backend: input.backend, sessionId, reasonCode, events, record }));
      const receipt = latest.get(sessionId);
      const active = receipt?.action === "quarantine";
      const scoped = (input.scope === "continuation" || input.scope === "export") && input.targetSessionId !== sessionId;
      const disposition = active
        ? receipt.snapshotDigest === snapshotDigest && receipt.reasonCode === reasonCode ? "quarantined" : "changed"
        : scoped ? "isolated" : "unresolved";
      seen.add(sessionId);
      return { sessionId, reasonCode, reason, snapshotDigest, disposition } satisfies SessionOrphanFinding;
    });
  if (findings.some(finding => finding.disposition === "changed") ||
    [...latest.values()].some(receipt => receipt.action === "quarantine" && !seen.has(receipt.sessionId))) {
    warnings.push("A quarantined session's evidence changed. The earlier quarantine was ignored.");
  }
  return { findings, warnings, rollbackChecked };
}

export function sessionOrphanWarning(count: number): string | null {
  if (count === 0) return null;
  const failed = count === 1 ? "session in this workspace failed its checks" : "sessions in this workspace failed their checks";
  return `${count} ${failed}. Run amc session verify --orphans to list them.`;
}

export interface SessionResumeNotice {
  readonly count: number;
  readonly sessionIds: readonly string[];
}

export function sessionResumeNotice(findings: readonly SessionOrphanFinding[]): SessionResumeNotice | undefined {
  if (!findings.length) return undefined;
  const sessionIds = findings.map(finding => finding.sessionId).sort();
  return Object.freeze({ count: sessionIds.length, sessionIds: Object.freeze(sessionIds) });
}
