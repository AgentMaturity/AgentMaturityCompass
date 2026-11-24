/**
 * HP-38: the TEST split is looked at once. Before any TEST case is dispatched the loop appends a claim row naming the
 * frozen winner, the baseline, the route and attempt settings, and the content digests of every TEST case. The read,
 * the check and the append run in one immediate ledger transaction, so two invocations cannot both find the cases
 * unused. A case digest named by any claim row is spent for good: the scan reads every verified row, sealed or not, so
 * a claim whose writer died before sealing still counts, and so does a claim whose TEST runs never finished.
 *
 * Limit: the claims live in this workspace's ledger. A fresh workspace starts with none (the same-user limit in
 * docs/AGENT_EVOLUTION.md); landing in a later release records them in the deployment workspace too.
 */
import { randomUUID } from "node:crypto";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { openLedger } from "../ledger/ledger.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

export const EVOLVE_TEST_CLAIM_AUDIT = "EVOLVE_TEST_CLAIM";

export interface TestClaim {
  readonly loopId: string;
  readonly winnerPersonaDigest: string;
  readonly baselinePersonaDigest: string;
  /** The resolved route, credential reference by name and token limit (src/evolve/evolveReceipt.ts `EvolveRoute`). */
  readonly route: unknown;
  readonly attemptSettings: unknown;
  readonly testDigests: readonly string[];
  /** The TEST cases' prompt digests: a later case with the same prompt and other checks is spent too. */
  readonly testPromptDigests: readonly string[];
}

/** Every case and prompt digest a claim row names, from all verified rows (unsealed sessions included). */
function spentIn(rows: ReturnType<typeof readBudgetEvents>): Set<string> {
  const spent = new Set<string>();
  for (const row of rows) {
    if (row.event_type !== "audit") continue;
    const meta = budgetMeta(row);
    if (meta.auditType !== EVOLVE_TEST_CLAIM_AUDIT) continue;
    for (const digest of [meta.testDigests, meta.testPromptDigests].flatMap((list) => Array.isArray(list) ? list : [])) if (typeof digest === "string") spent.add(digest);
  }
  return spent;
}

/** The case and prompt digests already spent by a TEST claim in this workspace. */
export function spentTestDigests(workspace: string): ReadonlySet<string> {
  return spentIn(readBudgetEvents(workspace, undefined, { trust: workspaceSelfTrust(workspace) }));
}

/** Claims the TEST cases atomically; returns the claim's digest and session, or the digests some earlier claim already spent. */
export function claimTest(workspace: string, claim: TestClaim): { ok: true; claimDigest: string; sessionId: string } | { ok: false; spent: readonly string[] } {
  const ledger = openLedger(workspace);
  try {
    return ledger.db.transaction(() => {
      const spent = spentIn(readBudgetEvents(workspace, ledger, { trust: workspaceSelfTrust(workspace) }));
      const reused = [...claim.testDigests, ...claim.testPromptDigests].filter((digest) => spent.has(digest));
      if (reused.length > 0) return { ok: false as const, spent: reused };
      const claimDigest = sha256Hex(canonicalize(claim));
      const sessionId = `evolve-claim-${randomUUID()}`;
      const meta = { trustTier: "OBSERVED", auditType: EVOLVE_TEST_CLAIM_AUDIT, claimDigest, ...claim };
      ledger.startSession({ sessionId, runtime: "amc", binaryPath: "amc-evolve", binarySha256: claimDigest });
      ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), payloadExt: "json", inline: true, meta });
      ledger.sealSession(sessionId);
      return { ok: true as const, claimDigest, sessionId };
    }).immediate();
  } finally {
    ledger.close();
  }
}
