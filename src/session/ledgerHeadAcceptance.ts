/**
 * `amc session accept-head --reason <why>`: a person accepts that this workspace's evidence now ends earlier than this
 * machine last recorded (an older copy restored on purpose, or a store moved aside by `amc verify --repair --apply`).
 *
 * It needs an interactive terminal, no agent marker and a workspace not in agent mode, the vault passphrase typed at
 * this command's own prompt or an owner sign-in (`confirmOperatorFactor`), an owner signature with the auditor key and
 * the typed word `accept`. That shows who ran it at a terminal, not that a person did (HP-49). It writes
 * one signed row (LEDGER_HEAD_ACCEPTED) naming who accepted which older head and why, how the vault was unlocked, every
 * earlier identity's cut it accepts and any seal-cutover restart, and the position that row takes
 * in the evidence ledger. The heads and the row position are read before signing and read again under the writer
 * locks before the row is appended; only after the row commits does each mark move, to exactly the signed head (the
 * acceptance row itself for the evidence ledger), and only if the store still holds it (`ledgerHeadAnchor.ts`).
 */
import { realpathSync } from "node:fs";
import { openLedger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { jsonlLockPath } from "../persistence/jsonl/jsonlEventLog.js";
import { JsonlWriterLock } from "../persistence/jsonl/jsonlWriterLock.js";
import { readHighWater, recordHighWater } from "../keys/highWater.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { restartSessionSealBoundary, sessionSealCutoverLost } from "./sessionSealBoundary.js";
import { earlierInEffect } from "./ledgerIdentityTransition.js";
import { anchoredPathsFull, forgetAnchoredPaths, indexAnchoredPath, nativeWorkspacePath, splitStoreHere } from "./ledgerHeadPaths.js";
import { anchoredStoreVerifier } from "../ledger/ledgerVerification.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { sha256Hex } from "../utils/hash.js";
import { sessionsDroppedSinceLastStart } from "./sessionStartMark.js";
import { canonicalize } from "../utils/json.js";
import { confirmOperatorFactor, interactiveOperator, operatorRefusalText, type OperatorFactorIo } from "../vault/operatorContext.js";
import {
  ACCEPT_HEAD_COMMAND, anchoredElsewhere, headScope, acceptanceSessionId, LEDGER_HEAD_ACCEPTED_AUDIT, moveHeadMark, pendingHeadChanges, readPathIdentity, readStoreHead,
  recordLedgerHead, recordPathIdentity, sqliteStoreHistory, transitionChain, transitionKey, workspaceIdentity, type HeadAnchorBackend, type HeadChange
} from "./ledgerHeadAnchor.js";

const MAX_REASON = 512;
const CUTOVER_RESTART_LINE = "Accepting lowers seal protection for the evidence you accept: this machine's record of when the seals here changed "
  + "format no longer matches it, so seals in it, including older-format seals (which anyone holding the ledger key can make), are no longer "
  + "checked against that record. The record restarts at the end you accept: every later session still needs a current-format seal.";

/** Shown to the person before they confirm: what was cut, by how much, in which store. */
function describeHeadChanges(changes: readonly HeadChange[]): string[] {
  return changes.map(change => {
    const store = change.backend === "jsonl" ? "Session log" : "Evidence ledger";
    const short = change.store.position < change.recorded.position ? `the store now ends at ${change.store.position}, `
      + `${change.recorded.position - change.store.position} event(s) fewer` : `the store holds different evidence at that position (it now ends at ${change.store.position})`;
    return `${store}: this machine recorded evidence up to position ${change.recorded.position}; ${short}.`;
  });
}

/**
 * Sign and record the acceptance, then move the marks, and with a changed identity the path record. `confirm` sees
 * what will be accepted, in plain lines, and returns false to stop. `io` supplies the typed passphrase or an owner sign-in.
 */
export async function acceptOlderLedgerHead(inputWorkspace: string, reason: string,
  confirm: (lines: readonly string[]) => Promise<boolean>, io: OperatorFactorIo = {}): Promise<{ accepted: readonly HeadChange[]; eventId: string } | null> {
  const workspace = realpathSync(inputWorkspace);
  const why = reason.trim();
  if (why.length === 0 || why.length > MAX_REASON) throw new Error(`--reason must say why, in 1 to ${MAX_REASON} characters.`);
  const gate = interactiveOperator({ workspace });
  if (!gate.ok) throw new Error(`${ACCEPT_HEAD_COMMAND} must be run at an interactive terminal. Refused because ${operatorRefusalText(gate)}.`);
  const identity = workspaceIdentity(workspace);
  const changes = pendingHeadChanges(workspace, identity);
  const anchored = readPathIdentity(workspace)?.sha256 ?? null;
  const { earlier, unproven } = earlierInEffect(workspace, identity, anchored);
  // An identity change: the path record names another identity, or a carried change into this one lacks its record.
  const carried = transitionChain(workspace, identity)[0];
  const from = anchored !== null && anchored !== identity ? anchored : unproven && carried !== undefined ? carried.from : undefined;
  const earlierChanged = earlier.filter(entry => entry.changes.length > 0);
  // Another path this machine anchored the same store at (a moved folder, a copy) whose record the evidence here no longer holds.
  // An original counts as live only when it verifies and holds its record (anchoredElsewhere), each verified once here.
  const verifies = anchoredStoreVerifier();
  const otherPathChanges = () => anchoredElsewhere(workspace, verifies).map(other => ({ path: other.path, changes: pendingHeadChanges(workspace, other.identity, other.scope) }))
    .filter(entry => entry.changes.length > 0);
  const others = otherPathChanges();
  // A copy or a moved folder: the store is anchored at other paths on this machine, this path at none. Accepting anchors it.
  const elsewhere = anchored === null ? anchoredElsewhere(workspace, verifies) : [];
  // The store is live at one of them: this path is a copy, and accepting splits it off as its own store.
  const copyOf = elsewhere.filter(other => other.live).map(other => other.path);
  const anchoredAt = copyOf.length > 0 ? [] : elsewhere.map(other => other.path);
  if (anchoredAt.length > 0) {
    const full = anchoredPathsFull(workspace);
    if (full !== null) {
      throw new Error(`Too many copies of this evidence are recorded on this machine (${full} paths). Nothing was written. Accept or remove the copies `
        + `you no longer use with ${ACCEPT_HEAD_COMMAND} at the copy that stays, then run this again.`);
    }
  }
  if (changes.length === 0 && from === undefined && earlierChanged.length === 0 && others.length === 0 && anchoredAt.length === 0 && copyOf.length === 0) {
    throw new Error("Nothing to accept: the evidence here still holds the newest records this machine wrote.");
  }
  const restarts = changes.filter(change => sessionSealCutoverLost(workspace, change.backend)).map(change => change.backend);
  const dropped = sessionsDroppedSinceLastStart(workspace);
  const lines = [...(copyOf.length > 0 ? [`This evidence is a copy of the store anchored on this machine at ${copyOf.map(path => oneLineText(path, 512)).join(", ")}. `
    + "Accepting makes this path its own store: from here the two are separate, and neither checks the other's record."] : []),
  ...(anchoredAt.length > 0 ? [`This evidence is anchored on this machine at ${anchoredAt.map(path => oneLineText(path, 512)).join(", ")}; this `
    + `path, ${oneLineText(nativeWorkspacePath(workspace), 512)}, is not. Accepting anchors this path at the current end of the evidence; those paths stay checked.`] : []),
  ...(from !== undefined ? [`Workspace identity: this machine anchored ${from.slice(0, 16)}… at this path; the evidence `
    + `here is signed by ${identity.slice(0, 16)}….`] : []),
  ...earlierChanged.flatMap(entry => describeHeadChanges(entry.changes).map(line => `Under the earlier identity ${entry.identity.slice(0, 16)}…: ${line}`)),
  ...others.flatMap(entry => describeHeadChanges(entry.changes).map(line => `Recorded at another path, ${oneLineText(entry.path, 512)}: ${line} Accepting stops checking that path's record here.`)),
  ...describeHeadChanges(changes),
  // The person is told before confirming when accepting also restarts the seal format cutover (sessionSealBoundary.ts).
  ...(restarts.length > 0 ? [CUTOVER_RESTART_LINE] : []),
  // And how many sessions this machine had seen at its last verified session start are no longer here (sessionStartMark.ts).
  ...(dropped.length > 0 ? [`Sessions this machine had seen that are no longer in the evidence: ${dropped.length}. Their id digests are recorded in the acceptance.`] : [])];
  if (!await confirm(lines)) return null;
  const actor = await confirmOperatorFactor(workspace, ACCEPT_HEAD_COMMAND, io);
  // The acceptance row is the next event of the evidence ledger; its position is signed, then checked under the lock.
  const acceptanceRowPosition = readStoreHead(workspace, "sqlite").count + 1;
  const cutoverAt = (backend: HeadAnchorBackend) => backend === "sqlite" ? acceptanceRowPosition
    : changes.find(change => change.backend === backend)!.store.position;
  const body = { schema: "amc.ledger-head-acceptance/v1", workspace: headScope(workspace), identity, ...(from !== undefined ? { identityChange: { from } } : {}),
    ...(earlierChanged.length > 0 ? { earlier: earlierChanged } : {}), ...(others.length > 0 ? { otherPaths: others } : {}),
    ...(anchoredAt.length > 0 ? { reanchor: { path: nativeWorkspacePath(workspace), anchoredAt } } : {}),
    ...(copyOf.length > 0 ? { split: { path: nativeWorkspacePath(workspace), copyOf } } : {}), changes, acceptanceRowPosition,
    ...(restarts.length > 0 ? { sealCutoverRestart: restarts.map(backend => ({ backend, at: cutoverAt(backend) })) } : {}),
    ...(dropped.length > 0 ? { droppedSessions: { count: dropped.length, sha256: dropped } } : {}),
    reason: why, at: Date.now(), actor };
  const bytes = Buffer.from(canonicalize(body));
  const digest = sha256Hex(bytes);
  const assertOperator = () => {
    if (!interactiveOperator({ workspace }).ok) throw new Error("The operator changed while signing.");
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
          || (readPathIdentity(workspace)?.sha256 ?? null) !== anchored
          || canonicalize(earlierChanged.map(entry => ({ identity: entry.identity, changes: pendingHeadChanges(workspace, entry.identity) }))) !== canonicalize(earlierChanged)
          || canonicalize(otherPathChanges()) !== canonicalize(others)) {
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
    for (const backend of restarts) {
      if (!restartSessionSealBoundary(workspace, backend, digest, cutoverAt(backend))) {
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
    // A carried change into this identity now rests on this acceptance: verification reads it as the change's record and
    // stops comparing the earlier identities' marks there (what they showed is signed above).
    const link = readHighWater(transitionKey(workspace, identity));
    const moveLink = carried !== undefined && (carried.from === from || earlierChanged.some(entry => entry.identity === carried.from));
    if ((moveLink && !recordHighWater(transitionKey(workspace, identity), (link?.sequence ?? 0) + 1, digest))
      || (from !== undefined && !recordPathIdentity(workspace, identity))) {
      throw new Error(`The acceptance was recorded (event ${eventId}), but this machine's identity record could not be moved. Run the command again.`);
    }
    // Re-anchoring: this path gets its own record now (and its marks from the current end), so later writes here raise it.
    if (anchoredAt.length > 0 || copyOf.length > 0) {
      if ((copyOf.length > 0 ? !splitStoreHere(workspace, copyOf) : !indexAnchoredPath(workspace)) || !recordPathIdentity(workspace, identity)) {
        throw new Error(`The acceptance was recorded (event ${eventId}), but this path could not be anchored on this machine. Run the command again.`);
      }
      recordLedgerHead(workspace, "sqlite");
      recordLedgerHead(workspace, "jsonl");
    }
    // Re-anchoring this path (moved here, or under a new identity) ends any split recorded for it: it is checked afresh.
    if (!forgetAnchoredPaths(workspace, others.map(entry => entry.path), anchoredAt.length > 0 || from !== undefined)) {
      throw new Error(`The acceptance was recorded (event ${eventId}), but this machine's list of paths for this evidence could not be updated. Run the command again.`);
    }
    return { accepted: changes, eventId };
  } finally { lock?.release(); }
}
