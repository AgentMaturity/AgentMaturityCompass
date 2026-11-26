/**
 * The fresh ledger verdict an issuer issues on: the live store verified with this machine's head mark under the
 * operator's trust context (loadTrustContext, as `amc verify` loads it), then ledgerIssuanceVerdict with the strict
 * checks the workspace or the organisation requires of issuers.
 *
 * The strict checks come from either place, and the stricter one wins:
 * - the organisation floor: `issuance: { requireHeadAnchor, requireSealCheck }` (src/managed/managedPolicy.ts);
 * - the workspace's signed `.amc/amc.config.yaml`: the same `issuance` block.
 * Requiring a check needs no signature, because it only adds checks. A config whose signature exists but does not
 * verify, an `issuance` value that does not parse, or a refused organisation floor requires both.
 *
 * Verify once per command and pass the result (or the trust context) to anything nested; nothing here caches.
 */
import YAML from "yaml";
import { verifyAmcConfigSignature } from "../config/amcConfigSignature.js";
import { CONFIG_REL } from "../keys/keysConfig.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { loadTrustContext, type TrustContext } from "../trust/trustContext.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { ledgerIssuanceVerdict, type RequiredChecks } from "./ledgerIssuanceVerdict.js";
import { verifyLedgerIntegrity } from "./ledgerVerification.js";

const BOTH: Required<RequiredChecks> = { requireHeadAnchor: true, requireSealCheck: true };

function workspaceChecks(workspace: string): RequiredChecks {
  let value: unknown;
  try {
    const bytes = readContainedOrNull(workspace, CONFIG_REL, 1024 * 1024);
    value = bytes === null ? undefined : (YAML.parse(bytes.toString("utf8")) as { issuance?: unknown } | null)?.issuance;
  } catch { return BOTH; }
  if (value !== undefined && (typeof value !== "object" || value === null || Array.isArray(value))) return BOTH;
  const block = (value ?? {}) as Record<string, unknown>;
  if (Object.entries(block).some(([key, flag]) => !(key in BOTH) || typeof flag !== "boolean")) return BOTH;
  const signature = verifyAmcConfigSignature(workspace);
  if (signature.signatureExists && !signature.valid) return BOTH;
  return { requireHeadAnchor: block.requireHeadAnchor === true, requireSealCheck: block.requireSealCheck === true };
}

/** The strict checks issuers in this workspace must require. */
export function issuanceChecks(workspace: string): RequiredChecks {
  const managed = loadManagedState();
  if (managed.state === "refused") return BOTH;
  const floor = managed.state === "active" ? managed.policy.floor.issuance ?? {} : {};
  const own = workspaceChecks(workspace);
  return { requireHeadAnchor: floor.requireHeadAnchor === true || own.requireHeadAnchor === true,
    requireSealCheck: floor.requireSealCheck === true || own.requireSealCheck === true };
}

/** The operator's trust context; a trust list that cannot be loaded refuses issuance, never falls back to self-trust. */
function issuanceTrust(): TrustContext {
  try { return loadTrustContext(); }
  catch (error) { throw new Error(`the operator trust context could not be loaded, so nothing can be issued: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
}

export interface IssuanceContext { trust: TrustContext; checks: RequiredChecks }

/** One command's trust and strict checks: load once, share with every verification the command makes. */
export function issuanceContext(workspace: string): IssuanceContext {
  return { trust: issuanceTrust(), checks: issuanceChecks(workspace) };
}

/** A fresh verdict of the live store for issuing on. `ok` is true only when the CLI would pass it with exit 0 and no allow flag. */
export function verifyLedgerForIssuance(workspace: string, context: IssuanceContext = issuanceContext(workspace)) {
  return ledgerIssuanceVerdict(verifyLedgerIntegrity(workspace, { headAnchor: true, trust: context.trust }), context.checks);
}

/**
 * A signed export or report that carries values computed from ledger evidence (an integrity index, outcome counts) is
 * re-checked here, at export: it is refused, naming why, unless the live ledger passes the fresh issuance verdict now.
 */
export function assertLedgerCleanForIssuance(workspace: string, what: string): void {
  const verdict = verifyLedgerForIssuance(workspace);
  if (!verdict.ok) throw new Error(`${what} is refused: the evidence ledger is not clean enough to rely on now: ${verdict.errors.slice(0, 5).join("; ")}`);
}

