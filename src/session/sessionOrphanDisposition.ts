import type { EvidenceEvent, SessionRecord } from "../types.js";
import { findSessionLifecycleOrphans, verifySessionRecords } from "../persistence/sessionRecordVerification.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { gatewaySealWitnesses } from "../ledger/interruptedSessions.js";
import type { SessionStoreBackendId } from "../persistence/sessionEventStore.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { readSessionQuarantineJournal } from "./sessionQuarantineJournal.js";

export interface SessionOrphanFinding {
  readonly sessionId: string;
  readonly reasonCode: "missing-lifecycle" | "missing-open" | "missing-seal" | "empty-start";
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

/** The caller must authenticate the complete event snapshot before resolving its lifecycle. */
export function resolveSessionOrphanDispositions(input: DispositionInput): {
  findings: readonly SessionOrphanFinding[];
  warnings: readonly string[];
} {
  if (input.backend === "postgres") return { findings: [], warnings: [] };
  // A scoped operation depends on the current authenticated lifecycle, independently of any owner disposition.
  const { latest, warnings } = input.scope === "workspace" || input.scope === "list"
    ? readSessionQuarantineJournal(input.workspace, input.backend)
    : { latest: new Map<string, never>(), warnings: [] as string[] };
  const seen = new Set<string>();
  const witnesses = gatewaySealWitnesses(input.events);
  const findings = findSessionLifecycleOrphans(input.events, input.sessionRecords, input.now ?? Date.now(), input.legacyStaleAfterMs)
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
  return { findings, warnings };
}

export function sessionOrphanWarning(count: number): string | null {
  if (count === 0) return null;
  const failed = count === 1 ? "session in this workspace failed its checks" : "sessions in this workspace failed their checks";
  return `${count} ${failed}. Run amc session verify --orphans to list them.`;
}
