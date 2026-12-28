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
import { vaultStatus } from "../vault/vault.js";
import { VAULT_LOCKED_MESSAGE, VAULT_LOCKED_PREFIX, VAULT_UNLOCK_PATHS } from "../vault/vaultLockedError.js";
import { ledgerIssuanceVerdict, type RequiredChecks } from "./ledgerIssuanceVerdict.js";
import { verifyLedgerIntegrity, type VerifyResult } from "./ledgerVerification.js";
import { KEYS_CLOSED_FINDING, onlyClosedDetails } from "./sessionVerification.js";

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

/**
 * A fresh verdict of the live store for issuing on. `ok` is true only when the CLI would pass it with exit 0 and no allow flag.
 * `blobKeyOptional` counts a payload whose key a locked vault holds as not evaluated, which is not `ok` either.
 */
export function verifyLedgerForIssuance(workspace: string, context: IssuanceContext = issuanceContext(workspace), blobKeyOptional = false) {
  return ledgerIssuanceVerdict(verifyLedgerIntegrity(workspace, { headAnchor: true, trust: context.trust, blobKeyOptional }), context.checks);
}

/** The locked vault holds the key for the protected details. With a key at an outside service, the name of that service stands in place of "file". */
const VAULT_KEY_CLOSED = "Session compaction not checked: KEY_PROVIDER_UNAVAILABLE: file: ";
/** What the check then says too: the rows it could not open, that it stopped there, and that it did not reach the end of the evidence. */
const STOPPED_THERE = /^(?:AMC could not open the key for the protected details of \d+ records?, |Evidence verification could not complete: |This machine recorded evidence up to position \d+ in the evidence ledger, but that store was not found or not verified here: )/;
/** A shortened chat with a text that did not open. A text that is gone has the same words. */
const SOURCE_NOT_OPENED = /^Session compaction invalid: compaction source (.+) has missing payload; /;

/**
 * The findings that a closed key alone makes: AMC could not look, so it knows of no fault there. Words that a real fault
 * can make too count only where the verdict itself shows that the lock made them.
 */
function onlyLocked({ errors, payloadsNotEvaluated = [] }: Pick<VerifyResult, "errors" | "payloadsNotEvaluated">): string[] {
  const vaultKeyClosed = errors.some(finding => finding.startsWith(VAULT_KEY_CLOSED));
  return errors.filter(finding => {
    const source = SOURCE_NOT_OPENED.exec(finding)?.[1];
    return finding === KEYS_CLOSED_FINDING || onlyClosedDetails([finding]) || finding.startsWith("Not clean enough to rely on (payloads-not-evaluated)")
      || (vaultKeyClosed && (finding.startsWith(VAULT_KEY_CLOSED) || STOPPED_THERE.test(finding)))
      || (source !== undefined && payloadsNotEvaluated.includes(`Event ${source} payload not evaluated: the blob key is unavailable here`));
  });
}

/**
 * A signed export or report that carries values computed from ledger evidence (an integrity index, outcome counts) is
 * re-checked here, at export: it is refused, naming why, unless the live ledger passes the fresh issuance verdict now.
 * Records that a locked vault keeps closed refuse it too, and the refusal says how to open them.
 */
export function assertLedgerCleanForIssuance(workspace: string, what: string): void {
  const { exists, unlocked } = vaultStatus(workspace), locked = exists && !unlocked && !process.env.AMC_VAULT_PASSPHRASE;
  const verdict = verifyLedgerForIssuance(workspace, undefined, locked);
  if (verdict.ok) return;
  const closed = locked ? onlyLocked(verdict).length : 0;
  if (closed > 0 && closed === verdict.errors.length) {
    throw new Error(`${VAULT_LOCKED_PREFIX} ${what} is refused, because the words in the records are locked and AMC cannot check them. ${VAULT_UNLOCK_PATHS}, then retry.`);
  }
  // Next to a real fault the cause names the lock, so a person at a terminal is asked for the passphrase and then reads every fault.
  throw new Error(`${what} is refused: the evidence ledger is not clean enough to rely on now: ${verdict.errors.slice(0, 5).join("; ")}`,
    closed > 0 ? { cause: new Error(VAULT_LOCKED_MESSAGE) } : undefined);
}

