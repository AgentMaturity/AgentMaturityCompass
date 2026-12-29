import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { openLedger } from "../ledger/ledger.js";
import { HEAD_ANCHOR_UNAVAILABLE, SEAL_CHECK_UNAVAILABLE } from "../ledger/ledgerIssuanceVerdict.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { anchorNeedsPerson } from "../session/ledgerHeadAnchor.js";
import type { VerifyResult } from "../ledger/ledgerVerification.js";
import { recordTrust } from "./recordCheck.js";

export interface ChainCheck {
  checkedAt: number;
  ok: boolean | null;
  records: number;
  texts: "verified" | "not-read";
  /**
   * "fits" when the last record is the one that this computer noted, and no check saw more. "newer" when records came after the
   * noted one and all that a check saw are still there. Else records can be missing.
   */
  end: "fits" | "newer" | "not-checked";
  /**
   * Why the end was not checked. "quick": AMC only read the records for a list, and that read does not look at the end. "no-note": this
   * computer has not noted yet where the records ended. "unread-note": it could not read that note. "other-store": the note belongs to
   * chats outside these records. "fewer": an earlier check saw more records.
   */
  why: "quick" | "no-note" | "unread-note" | "other-store" | "fewer" | null;
  /** How many records came after the noted one, also when they are gone again. Null when there was no note to compare. */
  newer: number | null;
  keyPinned: boolean;
  problem: { recordId: string | null; words: string } | null;
}

const KEY_WORDS = "AMC could not confirm the signing key. Check the trusted keys.";

/** `whole` is true when a check of the entire store read everything, or found that a person must look. */
const checks = new Map<string, { check: ChainCheck; whole: boolean; most: number }>();
function key(workspace: string): string {
  try { return realpathSync(workspace); } catch { return resolve(workspace); }
}

export function lastChainCheck(workspace: string): ChainCheck | null {
  return checks.get(key(workspace))?.check ?? null;
}

export function lastCheckWasWhole(workspace: string): boolean {
  return checks.get(key(workspace))?.whole ?? false;
}

export function recordCount(workspace: string): number {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    ledger.db.pragma("busy_timeout = 100");
    return ledger.db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
  } finally { ledger.close(); }
}

/**
 * Only a workspace-wide read may publish a result. Never forward a raw diagnostic or a path.
 * The read behind the list of sessions sees no texts and no missing end, and a locked vault hides texts from any check.
 * So a failure stays until a whole check passes. A pass of the seals alone does not replace the answer of a whole check, nor one that
 * looked at the end, unless it read fewer records than that check did.
 */
export function rememberCheck(workspace: string, input: {
  whole: boolean; records: number; texts: ChainCheck["texts"]; ok: ChainCheck["ok"]; head?: { position: number; newer: number }; note?: "no-note" | "unread-note"; firstError?: string; words?: string; keyPinned?: boolean;
}): void {
  const errors: string[] = [];
  const keyPinned = input.keyPinned ?? recordTrust(workspace, errors).anchored;
  const ok = errors.length ? false : input.ok;
  const last = checks.get(key(workspace));
  // Chats kept outside the ledger have a note of their own. It says nothing about the records.
  const elsewhere = resolveSessionStoreBackend(workspace) !== "sqlite", head = elsewhere ? undefined : input.head;
  const quick = input.head === undefined && input.note === undefined;
  const most = Math.max(last?.most ?? 0, input.records, head ? head.position + head.newer : 0);
  const fewer = last !== undefined && (input.records < last.check.records || (quick && last.check.why === "fewer"));
  if (ok !== false && !(ok && input.whole)
    && (last?.check.ok === false || (!input.whole && last?.whole && ((ok && !fewer) || last.check.ok === null))
      || (ok && quick && !fewer && last?.check.ok && last.check.end !== "not-checked"))) {
    checks.set(key(workspace), { ...last, most });
    return;
  }
  const recordId = /^Event ([^\s/]{1,200}) /.exec(input.firstError ?? "")?.[1] ?? null;
  const words = input.words ?? (errors.length ? KEY_WORDS
    : ok === false ? "The check failed. Run amc verify in the workspace folder."
    : "AMC could not finish the check. Run amc verify in the workspace folder.");
  const end = head?.position === most ? "fits" : head && head.position + head.newer === most ? "newer" : "not-checked";
  checks.set(key(workspace), { whole: input.whole, most, check: { checkedAt: Date.now(), records: input.records, texts: input.texts, end,
    why: end !== "not-checked" || ok !== true ? null : elsewhere ? "other-store" : head || fewer ? "fewer" : input.note ?? "quick", newer: head ? most - head.position : null, ok, keyPinned, problem: ok === true ? null : { recordId, words } } });
}

interface StoreAnswer {
  failed: boolean; trustRoot: { anchored: boolean; monitorAdmission?: { status: string } }; firstError?: string; status?: string; onlyMoved?: boolean;
  quarantinedSessions?: readonly string[]; headAnchor?: { status: string; position?: number | null; newer?: number }; payloadsNotEvaluated?: readonly string[];
}

/**
 * What a check of the whole store says. A refused key comes first, then an error. A moved workspace, a changed identity, a set-aside chat and
 * a check that could not run need a person, with or without locked texts.
 */
export function storeAnswer(answer: StoreAnswer): Omit<Parameters<typeof rememberCheck>[1], "records"> {
  const anchor = answer.headAnchor;
  // The same rule as the check of one record and the list of sessions: a key that a trust list names must be admitted.
  const refused = !["admitted", "not-pinned"].includes(answer.trustRoot.monitorAdmission?.status ?? "not-pinned");
  const failed = refused || (answer.failed && !answer.onlyMoved);
  const open = answer.onlyMoved || Boolean(answer.quarantinedSessions?.length) || anchorNeedsPerson(anchor?.status)
    || answer.status === SEAL_CHECK_UNAVAILABLE || answer.status === HEAD_ANCHOR_UNAVAILABLE;
  const read = !failed && !open && !answer.payloadsNotEvaluated?.length;
  return { whole: open || read, ok: failed ? false : open ? null : true, texts: read ? "verified" : "not-read",
    ...(!failed && !open && anchor?.status === "matched" && typeof anchor.position === "number"
      ? { head: { position: anchor.position, newer: anchor.newer ?? 0 } } : { note: anchor?.status === "no-mark" ? "no-note" : "unread-note" }),
    keyPinned: answer.trustRoot.anchored, firstError: answer.firstError,
    ...(refused ? { words: KEY_WORDS } : open && !failed ? { words: answer.onlyMoved ? "The workspace moved. Run amc verify in its new folder."
      : "A person must look at the result of the check. Run amc verify in the workspace folder." } : {}) };
}

export function checkForBinder<T extends VerifyResult & { notClean?: string }>(workspace: string, verify: () => T): T {
  let records: number | undefined;
  try { records = recordCount(workspace); } catch { /* the verifier decides whether the store is readable */ }
  const result = verify();
  if (records !== undefined) {
    // The issuance verdict adds its own line to the errors. The two lists below hold what the check itself found.
    const failed = result.notClean === "failed" || !result.chain.ok || !result.governance.ok;
    rememberCheck(workspace, { records, ...storeAnswer({ ...result, failed, status: result.notClean, firstError: result.errors[0] }) });
  }
  return result;
}
