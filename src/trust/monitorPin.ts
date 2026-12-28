/**
 * `amc trust pin-monitor`: the operator step that lets a workspace's ledger anchor (EVIDENCE_TRUST.md, "What issuers
 * verify"). Pinning is the operator vouching, on this machine, for the monitor key this workspace signs its ledger with:
 * it adds that key for `ledger-row` to the AMC home trust list (outside the workspace) and signs the list with the
 * operator's trust-list root key, exactly as `scripts/trust-list.mjs add` then `sign` do. It refuses when the ledger does
 * not verify under that key, takes the shared operator factor (confirmOperatorFactor), and records a signed row.
 *
 * ponytail: with no root key yet, it creates one beside the list in the AMC home (0600) and pins it; an operator who
 * keeps the root offline passes --root-key. A list whose root policy needs more than one signer is refused (sign it with
 * the maintainer tool), because this command holds one root key.
 */
import { generateKeyPairSync } from "node:crypto";
import { hostname, userInfo } from "node:os";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { getPublicKeyPem } from "../crypto/keys.js";
import { publicKeyFromPrivate } from "../crypto/keyHistoryEnvelope.js";
import { canonicalSigningKey, signingKeyId } from "../keys/algorithmPolicy.js";
import { boundProviderKey } from "../keys/keyset.js";
import { issuanceChecks, verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { writeFileAtomic } from "../utils/fs.js";
import { loadLocalVaultPassphrase, localVaultPassphrasePath } from "../vault/localPassphrase.js";
import { vaultExists, vaultOpensWith, vaultStatus } from "../vault/vault.js";
import { interactiveOperator, confirmOperatorFactor, type OperatorFactor, type OperatorFactorIo } from "../vault/operatorContext.js";
import { readPinnedTrustRoots } from "./rootRotation.js";
import { admitKey, type IssuerAdmission } from "./admission.js";
import { loadTrustContext } from "./trustContext.js";
import { readSignedTrustListFile, signTrustList, trustListSchema, verifySignedTrustList, type TrustList } from "./trustList.js";
import { endOfYes, homeListPath, listEnd } from "./yesEnded.js";

const PIN_MONITOR_COMMAND = "amc trust pin-monitor";
export const PIN_MONITOR_VOUCHING = "Pinning is you, the operator, vouching on this machine that this is the key this workspace signs its evidence "
  + "with. Compare the fingerprint with one you recorded outside the workspace when you created it; a key read from the workspace alone proves "
  + "only that the workspace is consistent with itself.";
/** For a key the trust context refuses for any reason other than "nothing pins it": look before pinning anything. */
export const MONITOR_PIN_CHECK_LIST = "Check the AMC home trust list (docs/TRUST_LIST.md) and run amc trust pin-monitor --status before pinning anything.";
/** How long a confirmation holds. */
export const PIN_DAYS = 365;

export interface MonitorKeyFact { fingerprint: string; publicKeyPem: string; source: string }

/** The key the ledger is signed with and where it was read from. */
export function workspaceMonitorKey(workspace: string): MonitorKeyFact {
  const bound = boundProviderKey(workspace, "ledger-row");
  const pem = bound?.publicKeyPem ?? getPublicKeyPem(workspace, "monitor");
  const canonical = canonicalSigningKey(pem)?.pem ?? pem;
  const fingerprint = signingKeyId(canonical);
  if (fingerprint === null) throw new Error("the workspace monitor key is not an Ed25519 or P-256 public key");
  return { fingerprint, publicKeyPem: canonical, source: bound ? `provider-bound ledger-row key (${bound.binding.provider})` : ".amc/keys/monitor_ed25519.pub" };
}

export interface MonitorPinStatus extends MonitorKeyFact {
  pinned: boolean;
  how: string;
  /** The admission status; null when the trust context could not be loaded. Callers branch on this, never on `how`. */
  admission: IssuerAdmission["status"] | null;
  detail: string | null;
  /** The list of trusted keys in the AMC home ran out at this time. */
  ended?: string;
  /** What that list said about this key until then. */
  atEnd?: IssuerAdmission["status"];
}

/** Whether the operator's trust context (environment pin or AMC home trust list) admits this workspace's monitor key. */
export function monitorPinStatus(workspace: string): MonitorPinStatus {
  const key = workspaceMonitorKey(workspace);
  const admit = (now = new Date()): IssuerAdmission => admitKey({ publicKeyPem: key.publicKeyPem, purpose: "ledger-row", signature: "ledger monitor key", context: loadTrustContext({ now }) });
  try {
    const admission = admit();
    const pinned = admission.status === "admitted" && admission.source !== "workspace-self";
    return { ...key, pinned, how: pinned ? `pinned (${admission.source})` : `not pinned (${admission.status})`, admission: admission.status, detail: admission.detail };
  } catch (error) {
    const ended = endOfYes(error);
    return { ...key, pinned: false, how: `the operator trust context could not be loaded: ${error instanceof Error ? error.message : String(error)}`, admission: null, detail: null,
      ...(ended === null ? {} : { ended, atEnd: admit(goodMoment(homeListPath(), new Date())).status }) };
  }
}

export interface PinMonitorResult extends MonitorKeyFact { listPath: string; listId: string; sequence: number; expiresAt: string; rootKeyId: string; createdRootKey: string | null; alreadyPinned: boolean }

function rootKey(trustDir: string, explicit: string | undefined, listExists: boolean): { pem: string; createdAt: string | null } {
  const path = explicit ?? join(trustDir, "root.key");
  if (existsSync(path)) return { pem: readFileSync(path, "utf8"), createdAt: null };
  if (explicit !== undefined || listExists) {
    throw new Error(`no trust-list root key at ${path}: pass --root-key with the private key that signs ${join(trustDir, "amc-trust-list.json")}`);
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileAtomic(path, privateKey.export({ type: "pkcs8", format: "pem" }).toString(), 0o600);
  writeFileAtomic(join(trustDir, "root.pub"), publicKey.export({ type: "spki", format: "pem" }).toString(), 0o644);
  return { pem: readFileSync(path, "utf8"), createdAt: path };
}

function pinnedRoots(home: string, trustDir: string, rootKeyId: string): void {
  const policy = readPinnedTrustRoots(home);
  if (policy === null) {
    writeFileAtomic(join(trustDir, "trust-roots.json"), `${JSON.stringify({ type: "amc.trust-roots", version: 1, roots: [rootKeyId] }, null, 2)}\n`, 0o600);
    return;
  }
  if (!policy.roots.includes(rootKeyId)) throw new Error(`root key ${rootKeyId} is not pinned in ${join(trustDir, "trust-roots.json")}; pass --root-key with a pinned root`);
  if ((policy.threshold ?? 1) > 1) throw new Error(`the trust-list root policy needs ${policy.threshold} signers; add the entry with node scripts/trust-list.mjs add and have each root holder sign it`);
}

/** A list that ran out is judged as of its last good moment, with the same signature, roots and distrust, so that a person can renew it. */
function goodMoment(listPath: string, now: Date): Date {
  const end = existsSync(listPath) ? Date.parse(listEnd(listPath)) : Infinity;
  return now.getTime() < end ? now : new Date(end - 1);
}

function nextList(listPath: string, rootKeyId: string, now: Date): TrustList {
  const expiresAt = new Date(now.getTime() + PIN_DAYS * 86_400_000).toISOString();
  if (!existsSync(listPath)) {
    return trustListSchema.parse({ type: "amc.trust-list", version: 1, listId: "amc-home", sequence: 1, issuedAt: now.toISOString(), expiresAt, entries: [], distrust: [] });
  }
  const current = verifySignedTrustList(readSignedTrustListFile(listPath), { pinnedRootKeyIds: [rootKeyId], now: goodMoment(listPath, now) });
  // The verifier refuses other content at an accepted sequence, so every re-signing raises it; it also renews the expiry.
  return { ...current, sequence: current.sequence + 1, issuedAt: now.toISOString(), expiresAt: current.expiresAt > expiresAt ? current.expiresAt : expiresAt };
}

/** Only the passphrase generated by bare amc, anchored to this computer, can take the account prompt. */
export function canConfirmLocalPin(workspace: string): boolean {
  if (process.env.CI || process.env.GITHUB_ACTIONS || !interactiveOperator({workspace}).ok) return false;
  const scratch = { ...process.env, AMC_VAULT_PASSPHRASE: "" };
  try {
    const file = lstatSync(localVaultPassphrasePath(workspace));
    return file.isFile() && (!process.getuid || (file.uid === process.getuid() && !(file.mode & 0o077))) &&
      loadLocalVaultPassphrase(workspace, scratch).loaded && /^amc-local-[\w-]{43}$/.test(scratch.AMC_VAULT_PASSPHRASE) &&
      vaultOpensWith(workspace, scratch.AMC_VAULT_PASSPHRASE);
  } catch { return false; }
}

export class PinDeclined extends Error {}

async function confirmLocalPin(workspace: string, fingerprint: string, ask: (fingerprint: string) => Promise<string>) {
  const check = () => {
    const status = monitorPinStatus(workspace);
    if (status.fingerprint !== fingerprint || status.admission !== "not-pinned" || !canConfirmLocalPin(workspace))
      throw new Error("This key needs a separate check. Run amc trust pin-monitor.");
  };
  check();
  if (await ask(fingerprint) !== "yes") throw new PinDeclined("Pin declined.");
  check();
  return { user:userInfo().username, host:hostname(), how:"yes at the terminal", checked:"interactive operator, generated local vault and monitor fingerprint" };
}

/**
 * Pin the workspace's monitor key for ledger-row in the AMC home trust list, after the ledger verifies under it. `factor`: Studio has
 * taken the word and the password of an owner already (src/studio/folderKey.ts), so no terminal is asked. `shown` is the fingerprint
 * that the person said yes to: another key is not confirmed.
 */
export async function pinMonitorKey(workspace: string, opts: { rootKeyPath?: string; io?: OperatorFactorIo; now?: Date; accountConfirm?: (fingerprint: string) => Promise<string>; factor?: OperatorFactor; shown?: string } = {}): Promise<PinMonitorResult> {
  const key = workspaceMonitorKey(workspace), home = resolveAmcHome(), trustDir = join(home, "trust"), listPath = homeListPath(), now = opts.now ?? new Date();
  if (opts.shown !== undefined && opts.shown !== key.fingerprint) throw new Error("The key of this folder changed while AMC asked. Nothing was confirmed. Look at it first: amc trust pin-monitor --status");
  // A locked vault hides the contents of the records from the check, so the passphrase comes first there.
  const early = opts.factor ?? (!opts.accountConfirm && vaultExists(workspace) && !vaultStatus(workspace).unlocked ? await confirmOperatorFactor(workspace, PIN_MONITOR_COMMAND, opts.io) : null);
  // The ledger must verify under exactly this key (pinned for this check only) before anyone vouches for it.
  const verdict = verifyLedgerForIssuance(workspace, { trust: loadTrustContext({ expectMonitor: key.fingerprint, now: goodMoment(listPath, now) }), checks: issuanceChecks(workspace) });
  if (!verdict.ok) throw new Error(`the evidence ledger does not verify under this monitor key, so it is not pinned: ${verdict.errors.slice(0, 5).join("; ")}`);
  const factor = opts.accountConfirm ? await confirmLocalPin(workspace, key.fingerprint, opts.accountConfirm) : early ?? await confirmOperatorFactor(workspace, PIN_MONITOR_COMMAND, opts.io);
  mkdirSync(trustDir, { recursive: true, mode: 0o700 });
  const root = rootKey(trustDir, opts.rootKeyPath, existsSync(listPath));
  const rootKeyId = signingKeyId(publicKeyFromPrivate(root.pem));
  if (rootKeyId === null) throw new Error("the trust-list root key is not an Ed25519 or P-256 private key");
  pinnedRoots(home, trustDir, rootKeyId);
  const list = nextList(listPath, rootKeyId, now);
  const alreadyPinned = list.entries.some(entry => entry.keyId === key.fingerprint && entry.purposes.includes("ledger-row") && entry.validTo === null);
  const entries = alreadyPinned ? list.entries : [...list.entries, {
    keyId: key.fingerprint, algorithm: canonicalSigningKey(key.publicKeyPem)!.algorithm, publicKeyPem: key.publicKeyPem, purposes: ["ledger-row" as const],
    subject: `AMC workspace ${workspace} monitor key, pinned by ${factor.user}@${factor.host}`.slice(0, 256),
    validFrom: now.toISOString(), validTo: null, allowKeyHistory: false, source: "operator" as const
  }];
  const signed = signTrustList(trustListSchema.parse({ ...list, entries }), root.pem);
  writeFileAtomic(listPath, `${JSON.stringify(signed, null, 2)}\n`, 0o600);
  appendOpsAuditEvent({ workspace, auditType: "MONITOR_KEY_PINNED", severity: "LOW", payload: { fingerprint: key.fingerprint, source: key.source,
    listPath, listId: list.listId, sequence: list.sequence, rootKeyId, factor: factor.how, checked: factor.checked, alreadyPinned } });
  return { ...key, listPath, listId: list.listId, sequence: list.sequence, expiresAt: list.expiresAt, rootKeyId, createdRootKey: root.createdAt, alreadyPinned };
}
