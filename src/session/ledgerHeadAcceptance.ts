/**
 * `amc session accept-head --reason <why>`: a person accepts that this workspace's evidence now ends earlier than this
 * machine last recorded (an older copy restored on purpose, or a store moved aside by `amc verify --repair --apply`).
 *
 * A person's act: it needs an interactive terminal, no agent marker and a workspace not in agent mode (the same gate as
 * `amc session verify --quarantine`), an owner signature with the auditor key, and the typed word `accept`. It writes
 * one signed row (LEDGER_HEAD_ACCEPTED) naming who accepted which older head and why, and the position that row takes
 * in the evidence ledger. The heads and the row position are read before signing and read again under the writer
 * locks before the row is appended; only after the row commits does each mark move, to exactly the signed head (the
 * acceptance row itself for the evidence ledger), and only if the store still holds it (`ledgerHeadAnchor.ts`).
 */
import { realpathSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { openLedger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { jsonlLockPath } from "../persistence/jsonl/jsonlEventLog.js";
import { JsonlWriterLock } from "../persistence/jsonl/jsonlWriterLock.js";
import { readHighWater, recordHighWater, workspaceScope } from "../keys/highWater.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { restartSessionSealBoundary, sessionSealCutoverLost } from "./sessionSealBoundary.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import {
  ACCEPT_HEAD_COMMAND, acceptanceSessionId, LEDGER_HEAD_ACCEPTED_AUDIT, moveHeadMark, readHeadMark, readPathIdentity, readStoreHead, recordPathIdentity, sqliteStoreHistory, storeHoldsMark, transitionChain, transitionKey, transitionProblem, workspaceIdentity,
  type HeadAnchorBackend
} from "./ledgerHeadAnchor.js";

const MAX_REASON = 512;
const CUTOVER_RESTART_LINE = "This machine's record of when the seals here changed format no longer matches this evidence. Accepting starts "
  + "that record over: seals already in the evidence you accept, including ones in the older format, are read as written before the upgrade.";

export interface HeadChange {
  readonly backend: HeadAnchorBackend;
  readonly epoch: number;
  readonly recorded: { readonly position: number; readonly eventHash: string };
  readonly store: { readonly position: number; readonly eventHash: string | null };
}

/** Whether a carried key change into `identity` lacks its valid signed record (read now, outside any verification). */
function carriedUnproven(workspace: string, link: { from: string; to: string; transition: string }): boolean {
  const ledger = openLedger(workspace, { readonly: true });
  try { return transitionProblem(ledger.db, workspace, link) !== undefined; } finally { ledger.close(); }
}

function operator(workspace: string) {
  const gate = interactiveOperator({ workspace });
  if (!gate.ok) throw new Error(`A person must run ${ACCEPT_HEAD_COMMAND} in a terminal. Refused because ${operatorRefusalText(gate)}.`);
  return { user: userInfo().username, host: hostname(), how: "terminal-no-sign-in" as const };
}

/** The stores whose evidence no longer holds this machine's mark. Throws when the machine-local state is unreadable. */
function pendingHeadChanges(workspace: string, identity = workspaceIdentity(workspace)): HeadChange[] {
  const changes: HeadChange[] = [];
  for (const backend of ["sqlite", "jsonl"] as const) {
    const { epoch, mark } = readHeadMark(workspace, backend, identity);
    if (mark === null) continue;
    const head = readStoreHead(workspace, backend, mark.sequence);
    if (storeHoldsMark(head, mark)) continue;
    changes.push({ backend, epoch, recorded: { position: mark.sequence, eventHash: mark.sha256 }, store: { position: head.count, eventHash: head.last ?? null } });
  }
  return changes;
}

/** Shown to the person before they confirm. */
function describeHeadChanges(changes: readonly HeadChange[]): string[] {
  return changes.map(change => `${change.backend === "jsonl" ? "Session log" : "Evidence ledger"}: this machine recorded evidence up to position `
    + `${change.recorded.position}; the store now ends at ${change.store.position}.`);
}

/**
 * Sign and record the acceptance, then move the marks, and with a changed identity the path record. `confirm` sees
 * what will be accepted, in plain lines, and returns false to stop.
 */
export async function acceptOlderLedgerHead(inputWorkspace: string, reason: string,
  confirm: (lines: readonly string[]) => Promise<boolean>): Promise<{ accepted: readonly HeadChange[]; eventId: string } | null> {
  const workspace = realpathSync(inputWorkspace);
  const actor = operator(workspace);
  const why = reason.trim();
  if (why.length === 0 || why.length > MAX_REASON) throw new Error(`--reason must say why, in 1 to ${MAX_REASON} characters.`);
  const identity = workspaceIdentity(workspace);
  const changes = pendingHeadChanges(workspace, identity);
  const anchored = readPathIdentity(workspace)?.sha256;
  // A key change carried forward without its valid signed record is an identity change from the identity it left.
  const carried = transitionChain(workspace, identity)[0];
  const from = anchored !== undefined && anchored !== identity ? anchored : carried !== undefined && carriedUnproven(workspace, carried) ? carried.from : undefined;
  // The evidence written under the earlier identity stays in the store after a key rotation: a cut of it is shown and signed too.
  const identityChange = from !== undefined ? { from, changes: pendingHeadChanges(workspace, from) } : undefined;
  if (changes.length === 0 && identityChange === undefined) {
    throw new Error("Nothing to accept: the evidence here still holds the newest records this machine wrote.");
  }
  const lines = [...(identityChange ? [`Workspace identity: this machine anchored ${identityChange.from.slice(0, 16)}… at this path; the evidence `
    + `here is signed by ${identity.slice(0, 16)}….`, ...describeHeadChanges(identityChange.changes).map(line => `Under the earlier identity: ${line}`)] : []),
  ...describeHeadChanges(changes),
  // The person is told before confirming when accepting also restarts the seal format cutover (sessionSealBoundary.ts).
  ...(changes.some(change => sessionSealCutoverLost(workspace, change.backend)) ? [CUTOVER_RESTART_LINE] : [])];
  if (!await confirm(lines)) return null;
  // The acceptance row is the next event of the evidence ledger; its position is signed, then checked under the lock.
  const acceptanceRowPosition = readStoreHead(workspace, "sqlite").count + 1;
  const body = { schema: "amc.ledger-head-acceptance/v1", workspace: workspaceScope(workspace), identity, ...(identityChange ? { identityChange } : {}),
    changes, acceptanceRowPosition, reason: why, at: Date.now(), actor };
  const bytes = Buffer.from(canonicalize(body));
  const digest = sha256Hex(bytes);
  const assertOperator = () => {
    if (canonicalize(operator(workspace)) !== canonicalize(actor)) throw new Error("The operator changed while signing.");
  };
  const signed = await prepareFileSignatureWithAuditor(workspace, "ledger-head-acceptance", bytes, "REPAIR_RECEIPT", assertOperator);
  const lock = changes.some(change => change.backend === "jsonl") ? new JsonlWriterLock(jsonlLockPath(workspace)) : null;
  try {
    let eventId = "", eventHash = "";
    const ledger = openLedger(workspace);
    try {
      runImmediateTransaction(ledger.db, () => {
        lock?.assertHeld();
        if (canonicalize(pendingHeadChanges(workspace, identity)) !== canonicalize(changes) || sqliteStoreHistory(ledger.db).eventCount + 1 !== acceptanceRowPosition
          || readPathIdentity(workspace)?.sha256 !== anchored
          || (identityChange && canonicalize(pendingHeadChanges(workspace, identityChange.from)) !== canonicalize(identityChange.changes))) {
          throw new Error("The evidence or this machine's record changed while you were confirming. Nothing was written; run the command again.");
        }
        assertOperator();
        signed.assertCurrent();
        const auditSessionId = acceptanceSessionId(digest);
        const producer = "amc-ledger-head-acceptance";
        ledger.startSession({ sessionId: auditSessionId, runtime: "unknown", binaryPath: producer, binarySha256: sha256Hex(producer) });
        ({ id: eventId, eventHash } = ledger.appendEvidenceDetailed({ sessionId: auditSessionId, runtime: "unknown", eventType: "audit",
          meta: { auditType: LEDGER_HEAD_ACCEPTED_AUDIT, agentId: "@workspace", acceptance: body, ownerSignature: signed.signatureBytes, trustTier: "OBSERVED" } }));
        const written = sqliteStoreHistory(ledger.db);
        if (written.eventCount !== acceptanceRowPosition || written.eventHashAt(acceptanceRowPosition) !== eventHash) {
          throw new Error("The acceptance row did not land at the signed position. Nothing was written; run the command again.");
        }
        ledger.sealSession(auditSessionId);
      });
    } finally { ledger.close(); }
    // Before the head marks move, so a failure here is retried by running the command again (the change is still pending).
    for (const change of changes) {
      if (!restartSessionSealBoundary(workspace, change.backend, digest)) {
        throw new Error(`The acceptance was recorded (event ${eventId}), but this machine's seal format cutover could not be restarted. Run the command again.`);
      }
    }
    // After the signed row commits, so the mark never names evidence that was rolled back.
    for (const change of changes) {
      const expected = change.backend === "sqlite" ? { position: acceptanceRowPosition, eventHash } : change.store;
      if (!moveHeadMark(workspace, change.backend, identity, change.epoch + 1, digest, expected, change.backend === "jsonl")) {
        throw new Error(`The acceptance was recorded (event ${eventId}), but this machine's record could not be moved. Run the command again.`);
      }
    }
    // A carried key change into this identity now rests on this acceptance (verification reads it as the change's record).
    const link = readHighWater(transitionKey(workspace, identity));
    if (identityChange && ((carried?.from === identityChange.from && !recordHighWater(transitionKey(workspace, identity), (link?.sequence ?? 0) + 1, digest))
      || !recordPathIdentity(workspace, identity))) {
      throw new Error(`The acceptance was recorded (event ${eventId}), but this machine's identity record could not be moved. Run the command again.`);
    }
    return { accepted: changes, eventId };
  } finally { lock?.release(); }
}
