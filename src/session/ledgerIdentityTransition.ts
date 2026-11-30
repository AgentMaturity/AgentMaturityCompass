/**
 * A person-run rotation of the ledger-row vault key carries this machine's head anchor forward, so verification does not stop at a changed workspace identity after a routine rotation (HP-56).
 *
 * After the new key set commits, the OLD monitor key signs a transition record naming both identities, the current
 * head of each store and this machine's current marks. The record is written through the ledger writer as one audit
 * row; then this machine records the identity it left and the record's digest, and only then moves the path record.
 * A crash anywhere before that last step leaves the path record at the old identity: verification reads
 * `head-anchor-identity-changed` (exit 3), exactly as without this module. Verification (`transitionVerdict` in
 * ledgerHeadAnchor.ts) counts the record only when it is signed by the key whose fingerprint this machine had
 * recorded, its named heads are still on the chain, and every mark recorded under the earlier identity still holds.
 *
 * Without the old key (a key-compromise rotation, a lost key, a provider-held key) or in a first provider-key bind
 * (PROVIDER_BIND_NOT_CARRIED) no record is written: the change
 * still completes, verification reads identity-changed, and `amc session accept-head --reason` is the path.
 */
import { ACCEPT_HEAD_COMMAND } from "./acceptHeadCommand.js";
import { publicKeyFromPrivate } from "../crypto/keyHistoryEnvelope.js";
import { signHexDigest } from "../crypto/keys.js";
import { readHighWater, recordHighWater } from "../keys/highWater.js";
import { openLedger } from "../ledger/ledger.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import {
  headScope, earlierIdentities, LEDGER_IDENTITY_TRANSITION_AUDIT, pendingHeadChanges, transitionVerdict, type HeadChange, readHeadMark, readPathIdentity, readStoreHead, recordPathIdentity, transitionFromKey, transitionKey,
  transitionSessionId, workspaceIdentity, type HeadAnchorBackend
} from "./ledgerHeadAnchor.js";

/** An identity whose recorded evidence no longer holds, and what changed. */
export interface IdentityHeadChanges { readonly identity: string; readonly changes: readonly HeadChange[] }

/**
 * The earlier identities whose marks verification still compares (the chain stops at a change a person already
 * accepted), each with its pending changes, and whether a carried change into the current identity lacks its record.
 */
export function earlierInEffect(workspace: string, identity: string, anchored: string | null): { earlier: IdentityHeadChanges[]; unproven: boolean } {
  const chain = earlierIdentities(workspace, identity, anchored);
  const earlier: IdentityHeadChanges[] = [];
  let unproven = false;
  const ledger = chain.some(entry => entry.transition !== null) ? openLedger(workspace, { readonly: true }) : null;
  try {
    for (const entry of chain) {
      if (entry.transition !== null && ledger !== null) {
        const verdict = transitionVerdict(ledger.db, workspace, { from: entry.identity, to: entry.to, transition: entry.transition });
        if (verdict === "accepted") break;
        if (verdict !== "transition" && entry.to === identity) unproven = true;
      }
      earlier.push({ identity: entry.identity, changes: pendingHeadChanges(workspace, entry.identity) });
    }
  } finally { ledger?.close(); }
  return { earlier, unproven };
}

/** Every recorded head this machine kept, under any identity verification still compares, that the evidence no longer holds. */
function pendingEvidenceChanges(workspace: string): IdentityHeadChanges[] {
  const identity = workspaceIdentity(workspace);
  const current = { identity, changes: pendingHeadChanges(workspace, identity) };
  return [current, ...earlierInEffect(workspace, identity, readPathIdentity(workspace)?.sha256 ?? null).earlier].filter(entry => entry.changes.length > 0);
}

/** Refuses a ledger-row rotation while any record this machine kept, under any identity still compared, fails. */
export function refuseOverFailingHead(workspace: string): void {
  let failing: IdentityHeadChanges[];
  try { failing = pendingEvidenceChanges(workspace); } catch { return; } // unreadable state: nothing can be carried either
  if (failing.length === 0) return;
  const where = failing.flatMap(entry => entry.changes.map(change => `${change.backend === "jsonl" ? "session log" : "evidence ledger"} recorded up to `
    + `${change.recorded.position}, now ${change.store.position} (identity ${entry.identity.slice(0, 16)}…)`)).join("; ");
  throw new Error(`The evidence no longer holds what this machine recorded (${where}). The key was not rotated. If you restored or `
    + `removed evidence on purpose, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself first, then rotate.`);
}

/** Captured before the key set commits: the identity being left, keyed by the key the caller will sign with. */
export interface BegunIdentityTransition { readonly from: string; readonly fromPublicKeyPem: string; readonly fromPrivateKeyPem: string }

export type HeadAnchorCarry = { readonly carried: true } | { readonly carried: false; readonly reason: string; readonly nextStep: string };

const nextStep = () => `Verification on this machine will report a changed workspace identity (exit 3) until a person runs ${ACCEPT_HEAD_COMMAND} --reason "<why>".`;
const notCarried = (reason: string): HeadAnchorCarry => ({ carried: false, reason, nextStep: nextStep() });

/**
 * Before the commit. `oldPrivateKeyPem` is the ledger-row key being replaced, or null when it is unavailable (a
 * key-compromise rotation). Returns a reason when the anchor cannot be carried. Never throws.
 */
export function beginIdentityTransition(workspace: string, oldPrivateKeyPem: string | null): BegunIdentityTransition | string {
  if (oldPrivateKeyPem === null) return "the old ledger key does not sign a key-compromise rotation.";
  try {
    const from = workspaceIdentity(workspace), fromPublicKeyPem = publicKeyFromPrivate(oldPrivateKeyPem);
    if (sha256Hex(Buffer.from(fromPublicKeyPem, "utf8")) !== from) return "the workspace identity is not the key being replaced (a provider holds it).";
    if (readPathIdentity(workspace)?.sha256 !== from) return "this machine has not anchored this identity at this path.";
    return { from, fromPublicKeyPem, fromPrivateKeyPem: oldPrivateKeyPem };
  } catch (error) { return `the head anchor could not be read (${error instanceof Error ? error.message : String(error)}).`; }
}

function heads(workspace: string, from: string) {
  const out: Partial<Record<HeadAnchorBackend, unknown>> = {}, marks: Partial<Record<HeadAnchorBackend, unknown>> = {};
  for (const backend of ["sqlite", "jsonl"] as const) {
    const head = readStoreHead(workspace, backend);
    out[backend] = head.count === 0 || head.last === undefined ? null : { position: head.count, eventHash: head.last };
    const { epoch, mark } = readHeadMark(workspace, backend, from);
    marks[backend] = mark === null ? null : { epoch, position: mark.sequence, eventHash: mark.sha256 };
  }
  return { heads: out, marks };
}

/**
 * A first provider-key bind does not carry the anchor: once keys.refs names the provider key the vault key may not write,
 * and a record written after the bind would take a row of the owner's delegation quota (a cap of 1 would be used up).
 */
export const PROVIDER_BIND_NOT_CARRIED: HeadAnchorCarry = notCarried("a provider bind cannot add the record without using a row of the new delegation's quota.");

/** A written transition record (after a vault rotation's commit). */
type WrittenIdentityTransition = BegunIdentityTransition & { readonly to: string; readonly digest: string };

/**
 * Sign the transition to `to` with the old key and append it through the ledger writer. A record whose machine-local
 * step then never completes names a change this machine never moves to, and is never read.
 */
function writeIdentityTransition(workspace: string, begun: BegunIdentityTransition | string, to: string, reason: string): WrittenIdentityTransition | string {
  if (typeof begun === "string") return begun;
  try {
    const statement = { schema: "amc.ledger-identity-transition/v1", workspace: headScope(workspace), from: begun.from, to,
      fromPublicKeyPem: begun.fromPublicKeyPem, ...heads(workspace, begun.from), reason, at: Date.now() };
    const digest = sha256Hex(Buffer.from(canonicalize(statement)));
    const transitionSignature = signHexDigest(digest, begun.fromPrivateKeyPem);
    const ledger = openLedger(workspace);
    try {
      const sessionId = transitionSessionId(digest), producer = "amc-ledger-identity-transition";
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: producer, binarySha256: sha256Hex(producer) });
      ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit",
        meta: { auditType: LEDGER_IDENTITY_TRANSITION_AUDIT, agentId: "@workspace", transition: statement, transitionSignature, trustTier: "OBSERVED" } });
      ledger.sealSession(sessionId);
    } finally { ledger.close(); }
    return { ...begun, to, digest };
  } catch (error) { return `the transition record could not be written (${error instanceof Error ? error.message : String(error)}).`; }
}

/** After the commit: this machine records the identity it left and the record's digest, and moves its path record last. Never throws. */
function finishIdentityTransition(workspace: string, written: WrittenIdentityTransition | string): HeadAnchorCarry {
  if (typeof written === "string") return notCarried(written);
  try {
    if (workspaceIdentity(workspace) !== written.to) return notCarried("the key change did not land on the key the record names.");
    const rise = (key: string, sha: string) => recordHighWater(key, (readHighWater(key)?.sequence ?? 0) + 1, sha);
    if (!rise(transitionFromKey(workspace, written.to), written.from) || !rise(transitionKey(workspace, written.to), written.digest)
      || !recordPathIdentity(workspace, written.to)) return notCarried("this machine's record could not be saved.");
    return { carried: true };
  } catch (error) { return notCarried(`this machine's record could not be saved (${error instanceof Error ? error.message : String(error)}).`); }
}

/** After a vault rotation's commit: write the record under the new identity, then finish. Never throws. */
export function carryHeadAnchor(workspace: string, begun: BegunIdentityTransition | string, reason: string): HeadAnchorCarry {
  if (typeof begun === "string") return notCarried(begun);
  let to: string;
  try { to = workspaceIdentity(workspace); } catch { return notCarried("the new workspace identity could not be read."); }
  if (to === begun.from) return { carried: true };
  return finishIdentityTransition(workspace, writeIdentityTransition(workspace, begun, to, reason));
}

/** What the rotate commands print about the head anchor: nothing to do, or the one step a person takes. */
export function headAnchorCarryLines(carry: HeadAnchorCarry | undefined): string[] {
  if (carry === undefined) return [];
  if (carry.carried) return ["Head anchor: carried to the new key with a record signed by the old key; verification continues unchanged."];
  return [`Head anchor: not carried, because ${carry.reason}`, carry.nextStep];
}
