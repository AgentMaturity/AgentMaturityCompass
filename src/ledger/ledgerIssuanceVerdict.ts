/**
 * Whether a workspace ledger verdict is clean enough to issue, export or attest on (a proof, a packet, a binder, a
 * report labelled verified). The CLI exits non-zero for each of these without an acceptance flag (`ledgerExitCode`);
 * a place that issues has no acceptance flag, so every one of them withholds the positive result. A parity test
 * (tests/ledgerIssuanceVerdict.test.ts) keeps this list equal to the CLI's verdict and lists every caller.
 */
import type { VerifyResult } from "./ledgerVerification.js";

type LedgerNotClean = "failed" | "payloads-not-evaluated" | "verified-with-quarantine" | "head-anchor-identity-changed" | "head-anchor-reanchor-needed";

type Verdict = Pick<VerifyResult, "ok" | "status" | "payloadsNotEvaluated" | "headAnchor">;

/** The first reason the verdict is not clean, or null when it is. */
function ledgerNotClean(result: Verdict): LedgerNotClean | null {
  if (result.status === "verified-with-quarantine") return "verified-with-quarantine";
  if (!result.ok) return "failed";
  if (result.payloadsNotEvaluated?.length) return "payloads-not-evaluated";
  if (result.headAnchor?.status === "identity-changed") return "head-anchor-identity-changed";
  if (result.headAnchor?.status === "reanchor-needed") return "head-anchor-reanchor-needed";
  return null;
}

const WORDS: Record<Exclude<LedgerNotClean, "failed">, string> = {
  "payloads-not-evaluated": "some payloads were not evaluated (the vault holding their key is locked)",
  "verified-with-quarantine": "sessions with missing records are quarantined",
  "head-anchor-identity-changed": "this machine anchored a different workspace identity at this path",
  "head-anchor-reanchor-needed": "this machine anchored this evidence at another path, not here (a copy or a moved folder)"
};

/** The verdict to issue on: unchanged when clean, otherwise `ok: false` with the status named in its errors. */
export function ledgerIssuanceVerdict<T extends Verdict & { errors: string[] }>(result: T): T {
  const status = ledgerNotClean(result);
  if (status === null || status === "failed") return result;
  return { ...result, ok: false, errors: [...result.errors, `Not clean enough to rely on (${status}): ${WORDS[status]}.`] };
}
