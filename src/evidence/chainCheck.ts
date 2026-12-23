import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { openLedger } from "../ledger/ledger.js";
import type { VerifyResult } from "../ledger/ledgerVerification.js";
import { recordTrust } from "./recordCheck.js";

export interface ChainCheck {
  checkedAt: number;
  ok: boolean | null;
  records: number;
  texts: "verified" | "not-read";
  keyPinned: boolean;
  problem: { recordId: string | null; words: string } | null;
}

const checks = new Map<string, ChainCheck>();
function key(workspace: string): string {
  try { return realpathSync(workspace); } catch { return resolve(workspace); }
}

export function lastChainCheck(workspace: string): ChainCheck | null {
  return checks.get(key(workspace)) ?? null;
}

export function recordCount(workspace: string): number {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    ledger.db.pragma("busy_timeout = 100");
    return ledger.db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
  } finally { ledger.close(); }
}

/** Only a workspace-wide read may publish a result. Never forward a raw diagnostic or a path. */
export function rememberCheck(workspace: string, input: {
  records: number; texts: ChainCheck["texts"]; ok: ChainCheck["ok"]; firstError?: string; words?: string; keyPinned?: boolean;
}): void {
  const errors: string[] = [];
  const keyPinned = input.keyPinned ?? recordTrust(workspace, errors).anchored;
  const ok = errors.length ? false : input.ok;
  const recordId = /^Event ([^\s/]{1,200}) /.exec(input.firstError ?? "")?.[1] ?? null;
  const words = input.words ?? (errors.length ? "AMC could not confirm the signing key. Check the trusted keys."
    : ok === false ? "The check failed. Run amc verify in the workspace folder."
    : "AMC could not finish the check. Run amc verify in the workspace folder.");
  checks.set(key(workspace), { checkedAt: Date.now(), records: input.records, texts: input.texts, ok, keyPinned,
    problem: ok === true ? null : { recordId, words } });
}

export function checkForBinder<T extends VerifyResult & { notClean?: string }>(workspace: string, verify: () => T): T {
  let records: number | undefined;
  try { records = recordCount(workspace); } catch { /* the verifier decides whether the store is readable */ }
  const result = verify();
  if (records !== undefined) {
    const status = result.notClean;
    const ok = result.onlyMoved ? null : status === undefined || status === "monitor-key-not-pinned" ? true
      : status === "failed" || status === "monitor-key-refused" ? false : null;
    rememberCheck(workspace, { records, ok, keyPinned: result.trustRoot.anchored, firstError: result.errors[0],
      texts: result.payloadsNotEvaluated?.length || !result.chain.ok ? "not-read" : "verified",
      ...(result.onlyMoved ? { words: "The workspace moved. Run amc verify in its new folder." } : {}) });
  }
  return result;
}
