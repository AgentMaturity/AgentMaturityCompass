import { realpathSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { boundProviderKey } from "../keys/keyset.js";
import { recordHighWater } from "../keys/highWater.js";
import { openLedger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { jsonlLockPath } from "../persistence/jsonl/jsonlEventLog.js";
import { JsonlWriterLock } from "../persistence/jsonl/jsonlWriterLock.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import type { TrustContext } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { inspectSessionOrphans } from "./sessionEventHistory.js";
import { exactHistoryId } from "./sessionHistoryReader.js";
import {
  quarantineJournalIdentity, quarantineJournalProblems, quarantineJournalSessionId, quarantineStatement, readSessionQuarantineJournal, SESSION_QUARANTINE_AUDIT
} from "./sessionQuarantineJournal.js";

type ReadOptions = { expectedMonitorFingerprint?: string; trust?: TrustContext };
type Action = "quarantine" | "unquarantine";
const COMMAND = "amc session verify";

export function readSessionOrphans(workspace: string, options: ReadOptions = {}) {
  const { trust, ...historyOptions } = options;
  return inspectSessionOrphans({ workspace, ...historyOptions }, trust);
}

function operator(workspace: string) {
  const gate = interactiveOperator({ workspace });
  if (!gate.ok) throw new Error(`A person must run ${COMMAND} in a terminal. Refused because ${operatorRefusalText(gate)}.`);
  return { user: userInfo().username, host: hostname(), how: "terminal-no-sign-in" as const };
}

function plan(workspace: string, sessionId: string, action: Action, options: ReadOptions) {
  const state = readSessionOrphans(workspace, options);
  if (state.backend === "postgres") throw new Error("Session quarantine is available for SQLite and JSONL.");
  const journal = readSessionQuarantineJournal(workspace, state.backend);
  const problem = quarantineJournalProblems(journal.warnings)[0];
  if (problem) throw new Error(problem);
  const prior = journal.latest.get(sessionId);
  const current = state.findings.find(finding => finding.sessionId === sessionId);
  if (action === "unquarantine") {
    if (prior?.action !== "quarantine") throw new Error("This session has no active quarantine to undo.");
    return { backend: state.backend, journal, finding: prior };
  }
  if (!current) throw new Error("This session is not an eligible orphan.");
  if (current.disposition === "quarantined") throw new Error("This session is already quarantined.");
  if (prior?.action === "quarantine") throw new Error("The evidence changed. Undo the earlier quarantine before reviewing it again.");
  return { backend: state.backend, journal, finding: current };
}

export async function publishSessionQuarantine(inputWorkspace: string, sessionId: string, action: Action, options: ReadOptions = {}) {
  const workspace = realpathSync(inputWorkspace);
  const actor = operator(workspace);
  exactHistoryId(sessionId, "sessionId");
  if (boundProviderKey(workspace, "ledger-row") !== null) {
    throw new Error("This workspace uses a provider-backed ledger key. The repair journal cannot yet verify its delegated write quota.");
  }
  const expected = plan(workspace, sessionId, action, options);
  const { key, workspaceDigest } = quarantineJournalIdentity(workspace, expected.backend);
  const body = quarantineStatement.parse({
    schema: "amc.session-orphan-disposition/v1", workspace: workspaceDigest, backend: expected.backend,
    sequence: expected.journal.sequence + 1, sessionId, action, reasonCode: expected.finding.reasonCode,
    reason: expected.finding.reason, snapshotDigest: expected.finding.snapshotDigest, at: Date.now(), actor
  });
  const bytes = Buffer.from(canonicalize(body));
  const assertOperator = () => {
    if (canonicalize(operator(workspace)) !== canonicalize(actor)) throw new Error("The operator changed while signing.");
  };
  const signed = await prepareFileSignatureWithAuditor(workspace, "session-orphan-disposition", bytes, "REPAIR_RECEIPT", assertOperator);
  const lock = expected.backend === "jsonl" ? new JsonlWriterLock(jsonlLockPath(workspace)) : null;
  try {
    const ledger = openLedger(workspace);
    try {
      runImmediateTransaction(ledger.db, () => {
        lock?.assertHeld();
        const current = plan(workspace, sessionId, action, options);
        if (current.backend !== expected.backend || current.journal.head !== expected.journal.head
          || current.journal.sequence !== expected.journal.sequence || current.finding.snapshotDigest !== body.snapshotDigest) {
          throw new Error("The session evidence or the quarantine journal changed. Review the current findings and try again.");
        }
        assertOperator();
        signed.assertCurrent();
        const auditSessionId = quarantineJournalSessionId(body.sequence);
        const producer = "amc-session-orphan-disposition";
        ledger.startSession({ sessionId: auditSessionId, runtime: "unknown", binaryPath: producer, binarySha256: sha256Hex(producer) });
        ledger.appendEvidenceDetailed({ sessionId: auditSessionId, runtime: "unknown", eventType: "audit",
          meta: { auditType: SESSION_QUARANTINE_AUDIT, agentId: "@workspace", sequence: body.sequence,
            disposition: body, ownerSignature: signed.signatureBytes, trustTier: "OBSERVED" } });
        ledger.sealSession(auditSessionId);
        // Match update-policy publication: reserve the rollback floor before committing its signed operations row.
        if (!recordHighWater(key, body.sequence, sha256Hex(bytes))) throw new Error("The quarantine rollback checkpoint could not be saved.");
      });
    } finally { ledger.close(); }
    return { sessionId, action, backend: body.backend, reasonCode: body.reasonCode };
  } finally { lock?.release(); }
}
