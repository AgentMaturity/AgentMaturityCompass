/**
 * Verifying evidence that does not live in the `evidence_events` table.
 *
 * A workspace pinned to the JSONL backend keeps its session events in
 * .amc/sessions/*.jsonl. verifyLedgerIntegrity reads the SQLite table, so on
 * such a workspace it found NOTHING and reported success — demonstrated: a
 * JSONL workspace whose evidence had been openly rewritten returned
 * chain.ok = true with zero errors.
 *
 * A verifier that cannot see the evidence must never call it verified. This
 * routes those rows through the backend-independent verifier so their failures
 * reach the same chain errors as the SQLite path.
 */
import { realpathSync } from "node:fs";
import { readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { postgresChainProblems, readSignedPostgresHeadForCheck } from "../persistence/postgres/postgresHead.js";
import { PostgresSessionEventStore, readPostgresChainId } from "../persistence/postgres/postgresSessionEventStore.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { readSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import { describeSessionOrphan, findSessionLifecycleOrphans, sessionLifecycleIdentityErrors, verifySessionRecords } from "../persistence/sessionRecordVerification.js";
import { verifyStoredSessionEvents } from "../persistence/sessionStoreVerification.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { resolveSessionOrphanDispositions } from "../session/sessionOrphanDisposition.js";
import { hasCompleteJsonlRecords } from "../session/jsonlAppendBoundary.js";
import { openHistoryReader } from "../session/sessionHistoryReader.js";
import { containedExists } from "../utils/containedFs.js";
import type { TrustContext } from "../trust/trustContext.js";
import { sessionSealVerification, type SessionSealDowngradeStatus } from "../session/sessionSealVerification.js";
import { quarantineJournalProblems } from "../session/sessionQuarantineJournal.js";
import { decodeSessionSeal } from "../trust/sessionSealFormat.js";
import type { StoreHistory } from "../session/ledgerHeadAnchor.js";

type ReportQuarantine = (report: ReturnType<typeof resolveSessionOrphanDispositions>) => void;
type ReportSeals = (report: SessionSealDowngradeStatus) => void;
type ReportHeadAnchor = (history: StoreHistory) => void;

export function verifyAlternateBackendEvidence(
  workspace: string,
  expectedMonitorFingerprint: string | null,
  trust?: TrustContext,
  liveness: { readonly now: number; readonly legacyStaleAfterMs?: number } = { now: Date.now() },
  onQuarantine?: ReportQuarantine, onSeals?: ReportSeals, onHeadAnchor?: ReportHeadAnchor, closedPayloads?: string[]
): string[] {
  const marker = readSessionStoreMarker(workspace);
  if (marker === "postgres") return verifyPostgresEvidence(workspace, expectedMonitorFingerprint, trust, onSeals);
  if (marker !== "jsonl") {
    return [];
  }
  try {
    if (!containedExists(workspace, ".amc/jsonl/events.jsonl")) {
      return ["jsonl session event log is missing; a backend marker is not evidence"];
    }
    if (!containedExists(workspace, ".amc/jsonl/sessions.jsonl")) {
      return ["jsonl session lifecycle log is missing; restore the original session records"];
    }
    return verifyJsonlEvidence(workspace, expectedMonitorFingerprint, trust, liveness, onQuarantine, onSeals, onHeadAnchor, closedPayloads);
  } catch {
    // Native diagnostics may include private filesystem paths or key/provider details.
    return ["jsonl session store could not be read: unreadable or unauthenticated evidence"];
  }
}

function verifyJsonlEvidence(workspace: string, expectedMonitorFingerprint: string | null, trust: TrustContext | undefined,
  liveness: { readonly now: number; readonly legacyStaleAfterMs?: number },
  onQuarantine?: ReportQuarantine, onSeals?: ReportSeals, onHeadAnchor?: ReportHeadAnchor, closedPayloads?: string[]): string[] {
  const root = realpathSync(workspace);
  const reader = openHistoryReader(root, root);
  try {
    if (reader.backend !== "jsonl" || !hasCompleteJsonlRecords(workspace)) {
      return ["jsonl session log has an incomplete record or changed backend; restore the original evidence"];
    }
    return withContainedJsonlReads(() => {
      const rows = reader.store.readAllEvents();
      const records = [...readSessionRecords(workspace).values()];
      const stored = verifyStoredSessionEvents(workspace, rows, {
        trust, closedPayloads, ...(onQuarantine === undefined ? { sessionRecords: records, sealBackend: "jsonl" as const } : {}),
        ...(expectedMonitorFingerprint ? { expectedMonitorFingerprint } : {})
      });
      const errors = [...stored.errors, ...sessionLifecycleIdentityErrors(rows, records)];
      const resolved = onQuarantine && errors.length === 0 ? resolveSessionOrphanDispositions({ workspace, backend: "jsonl", events: rows,
        sessionRecords: records, scope: "workspace", ...liveness }) : undefined;
      const accepted = new Set(resolved?.findings.filter(row => row.disposition === "quarantined").map(row => row.sessionId));
      if (onQuarantine) {
        const missing = new Set(resolved?.findings.filter(row => row.reasonCode === "missing-lifecycle" && row.disposition === "quarantined").map(row => row.sessionId));
        const isolatedLegacyEmpty = new Set(resolved?.findings
          .filter(row => row.reasonCode === "legacy-empty-seal" && row.disposition === "quarantined").map(row => row.sessionId));
        const cutover = sessionSealVerification(workspace, "jsonl", rows);
        verifySessionRecords(rows, records, legacyLedgerRowKeys(workspace), errors, missing, { rejectLegacyEmpty: true, isolatedLegacyEmpty, cutover });
        onSeals?.(cutover.finish(errors));
      } else if (stored.sealDowngradeChecked !== undefined) {
        onSeals?.({ sealDowngradeChecked: stored.sealDowngradeChecked, legacySeals: stored.legacySeals ?? 0,
          ...(stored.legacySealsWithoutPosition ? { legacySealsWithoutPosition: stored.legacySealsWithoutPosition } : {}) });
      }
      const orphans = findSessionLifecycleOrphans(rows, records, liveness.now, liveness.legacyStaleAfterMs);
      errors.push(...orphans.filter(orphan => orphan.reasonCode !== "missing-lifecycle" && !accepted.has(orphan.sessionId)).map(describeSessionOrphan));
      reader.assertUnchanged();
      onHeadAnchor?.({ eventCount: rows.length, eventHashAt: position => rows[position - 1]?.event_hash });
      if (resolved) {
        errors.push(...quarantineJournalProblems(resolved.warnings));
        onQuarantine?.(resolved);
      }
      return errors;
    });
  } finally { reader.store.close(); }
}

/**
 * The same rule for a Postgres workspace: a store that cannot be read is an
 * error, never an empty pass. Beyond the rows' own hashes and signatures, the
 * chain must end at the database head and still contain the head the workspace
 * signed, so a database-side writer cannot truncate the tail unnoticed.
 */
function verifyPostgresEvidence(workspace: string, expectedMonitorFingerprint: string | null, trust?: TrustContext,
  onSeals?: ReportSeals): string[] {
  try {
    if (readPostgresChainId(workspace) === null) return ["postgres session store has no chain id for this workspace; a backend marker is not evidence"];
    const signed = readSignedPostgresHeadForCheck(workspace);
    const store = new PostgresSessionEventStore(workspace, { readOnly: true });
    try {
      const snapshot = store.readChainSnapshot();
      if (snapshot === null) return ["postgres session store has no chain id for this workspace; a backend marker is not evidence"];
      const rows = snapshot.events.map((entry) => entry.event);
      const errors = [
        ...postgresChainProblems(workspace, snapshot, signed),
        ...verifyStoredSessionEvents(workspace, rows, {
          trust, sessionRecords: snapshot.sessions, ...(expectedMonitorFingerprint ? { expectedMonitorFingerprint } : {})
        }).errors
      ];
      if (errors.length === 0) onSeals?.({ sealDowngradeChecked: false, legacySeals: snapshot.sessions
        .filter(record => decodeSessionSeal(record.session_seal_sig ?? "")?.version === 1).length });
      return errors;
    } finally {
      store.close();
    }
  } catch {
    return ["postgres session store could not be read: unreachable, misconfigured or unauthenticated evidence"];
  }
}
