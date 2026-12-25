/**
 * A coding move can change several independently signed files. Only the latest open
 * move may authorize recovery. Its receipt records the original files. Each completed
 * step records the files it wrote. A crash inside a step leaves any unknown bytes on
 * hold so recovery cannot overwrite a newer account or policy.
 */
import { lstatSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import { boundKeyset, keysetAnchoring } from "../keys/keyset.js";
import { verifyLedgerIntegrity } from "../ledger/ledgerVerification.js";
import { ledgerVerdictCode } from "../ledger/ledgerIssuanceVerdict.js";
import { issuanceContext } from "../ledger/issuanceVerification.js";
import { openLedger } from "../ledger/ledger.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { assertOrgPairsCurrent, captureOrgFiles, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { defaultRuntimeFirewallPolicy, inspectRuntimeFirewallPolicy, readRuntimeFirewallPolicyJournal, type RuntimeFirewallPolicy } from "../runtime/firewall.js";
import { canonicalize } from "../utils/json.js";
import { localVaultPassphrasePath } from "../vault/localPassphrase.js";
import { readEventPayload } from "../session/eventPayload.js";
import { sha256Hex } from "../utils/hash.js";

export const STARTED = "WORKSPACE_CODING_SETUP_STARTED";
export const ADOPTED = "WORKSPACE_CODING_SETUP_ADOPTED";
export const PUT_BACK = "WORKSPACE_CODING_SETUP_PUT_BACK";
const PROGRESS = "WORKSPACE_CODING_SETUP_PROGRESS";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const snapshot = z.record(z.string(), hash.nullable());
export const moveManifest = z.object({
  startedEventId: z.string().min(1), startedAt: z.string().datetime(), passphraseChange: z.boolean()
}).strict();
const startPayload = z.object({
  journalVersion: z.union([z.literal(2), z.literal(3)]).optional(),
  auditType: z.literal(STARTED), owner: z.string().min(1), osAccount: z.string().min(1), atTerminal: z.literal(true),
  startedAt: z.string().datetime(), passphraseChange: z.boolean(), before: snapshot,
  vault: z.object({ generation: z.number().int().positive(), keys: hash, localFile: hash.nullable() }),
  webHosts: z.array(z.string()), keepFirewall: z.boolean(), expectedApproval: hash
});
const legacyStart = startPayload.omit({ vault: true, journalVersion: true }).strict();
const terminalPayload = z.discriminatedUnion("auditType", [
  z.object({ auditType: z.literal(ADOPTED), startedEventId: z.string(), atTerminal: z.literal(true),
    owner: z.string(), passphraseChanged: z.boolean(), written: snapshot }),
  z.object({ auditType: z.literal(PUT_BACK), startedEventId: z.string(), atTerminal: z.literal(true), restored: snapshot })
]);
const checkpointPayload = z.object({
  auditType: z.literal(PROGRESS), startedEventId: z.string().min(1), current: snapshot, firewall: hash.nullable(),
  phase: z.enum(["tools", "firewall", "config", "users", "action", "ready"])
});

/** No passwords or password hashes in the receipt. The local file must remain the
 * same file on this computer until the owner chooses a passphrase. */
export function vaultState(workspace: string) {
  const file = lstatSync(localVaultPassphrasePath(workspace), { bigint: true, throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1n)) invalid();
  const keyset = boundKeyset(workspace);
  if (!keyset) invalid();
  return { generation: keyset.generation, keys: sha256Hex(canonicalize(keyset.keys)),
    localFile: file ? sha256Hex([file.dev, file.ino, file.mtimeNs, file.ctimeNs].join("/")) : null };
}

type FirewallCommit = { policy: RuntimeFirewallPolicy; revision: number };
const firewallDigest = ({ policy, revision }: FirewallCommit) => sha256Hex(canonicalize({ policy, revision }));

export function firewallState(workspace: string): string | null {
  const { integrity, policy, revision } = inspectRuntimeFirewallPolicy(workspace);
  if (integrity === "uninitialized") return null;
  if (integrity !== "trusted" || !policy || !revision) return invalid();
  return firewallDigest({ policy, revision });
}

/** A crash can separate the first journal commit from its setup checkpoint.
 * Rollback never edits this policy. A later revision or a different policy is a hold. */
export function firstMoveFirewall(workspace: string, startedAt: string, startedEventId?: string): boolean {
  const { integrity, payload: policy, revision, metadata } = readRuntimeFirewallPolicyJournal(workspace);
  // Version 3 binds the initial commit itself to this move, even if the process
  // stopped before it could append the corresponding progress row.
  if (startedEventId && canonicalize(metadata ?? null) !== canonicalize({ setupStartedEventId: startedEventId })) return false;
  return integrity === "trusted" && revision === 1 && policy != null
    && Date.parse(policy.updatedAt) >= Date.parse(startedAt)
    && canonicalize(policy) === canonicalize({ ...defaultRuntimeFirewallPolicy("warn"), updatedAt: policy.updatedAt });
}

export function fingerprints(files: OrgPairsSnapshot): Record<string, string | null> {
  return Object.fromEntries(files.members.map(file => [basename(file.path), file.bytes === null ? null : sha256Hex(file.bytes)]));
}

/** The starter publisher can vouch only for each pair that it just wrote. */
export function moveCheckpoints(workspace: string, startedEventId: string, before: OrgPairsSnapshot) {
  type OtherPhase = Exclude<z.infer<typeof checkpointPayload>["phase"], "firewall">;
  let last = before, firewall = firewallState(workspace);
  return {
    startedEventId,
    assertCurrent() {
      assertOrgPairsCurrent(last);
      if (firewall !== firewallState(workspace)) invalid();
    },
    record(...[phase, change]: ["firewall", FirewallCommit] | [OtherPhase, string?]) {
      const pair = typeof change === "string" ? change : undefined;
      const untouched = last.members.filter(member => !pair || (member.path !== pair && member.path !== pair + ".sig"));
      assertOrgPairsCurrent({ members: untouched });
      const saved = captureOrgFiles(last.members.map(m => m.path), workspace);
      const observed = firewallState(workspace);
      if (phase === "firewall") {
        if (firewall !== null || change.revision !== 1 || observed !== firewallDigest(change)) invalid();
      } else if (observed !== firewall) invalid();
      firewall = observed;
      appendOpsAuditEvent({ workspace, auditType: PROGRESS,
        payload: { startedEventId, phase, current: fingerprints(saved), firewall } });
      assertOrgPairsCurrent(saved);
      if (firewallState(workspace) !== firewall) invalid();
      last = saved;
    }
  };
}

function invalid(): never {
  throw new Error("This move does not match the latest signed started record. Check the records before recovering this folder.");
}

/** This is a local setup round trip, never an issuance verdict. A first-time owner
 * may have no operator pin yet. In that case require this machine's existing,
 * rollback-checked ledger key. Never replace an operator pin or allow distrust. */
export function checkMoveLedger(workspace: string): void {
  const anchor = keysetAnchoring(workspace), keys = boundKeyset(workspace);
  const { trust, checks } = issuanceContext(workspace);
  const verified = verifyLedgerIntegrity(workspace, { headAnchor: true, trust });
  const admission = verified.trustRoot.monitorAdmission;
  if (!verified.ok || !keys || anchor.state !== "committed" || keys.generation !== anchor.generation
    || !admission?.keyId || admission.keyId !== keys.keys["ledger-row"]) invalid();
  const localOnly = !trust.lists.length && !trust.explicitPins.some(pin => pin.purposes.includes("ledger-row"))
    && admission.status === "not-pinned";
  const code = ledgerVerdictCode(verified, localOnly, checks);
  if (code !== 0 && !(code === 2 && localOnly)) invalid();
}

export function verifiedMove(workspace: string, manifest: z.infer<typeof moveManifest>, paths: string[]) {
  if (keysetAnchoring(workspace).state !== "committed") invalid();
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const lookup = (types: string[]) => {
      const result = ledger.db.prepare("SELECT id FROM evidence_events WHERE event_type = 'audit' AND json_extract(meta_json, '$.source') = 'ops' "
        + "AND json_extract(meta_json, '$.auditType') IN (" + types.map(() => "?").join(",") + ") ORDER BY rowid DESC LIMIT 1")
        .get(...types) as { id: string } | undefined;
      return result?.id ?? invalid();
    };
    const read = (id: string) => {
      const row = ledger.getEventById(id);
      if (!row) return invalid();
      const result = readEventPayload(workspace, row, { maxBytes: 256 * 1024, localReadOnly: true });
      if (result.status !== "ok" || sha256Hex(result.bytes) !== row.payload_sha256) return invalid();
      return JSON.parse(result.bytes.toString("utf8")) as unknown;
    };
    const currentId = () => lookup([STARTED, PROGRESS, ADOPTED, PUT_BACK]);
    const id = currentId(), startId = lookup([STARTED]), boundary = lookup([STARTED, ADOPTED, PUT_BACK]);
    if (startId !== manifest.startedEventId) invalid();
    const record = read(startId);
    const coversPaths = (snapshot: Record<string, unknown>) => Object.keys(snapshot).length === paths.length
      && paths.every(path => Object.hasOwn(snapshot, basename(path)));
    const sameMove = (start: z.infer<typeof legacyStart>) => start.passphraseChange === manifest.passphraseChange
      && start.startedAt === manifest.startedAt && coversPaths(start.before);
    if (typeof record === "object" && record && !Object.hasOwn(record, "vault") && !Object.hasOwn(record, "journalVersion")) {
      const legacy = legacyStart.safeParse(record);
      if (!legacy.success || !sameMove(legacy.data)) invalid();
      checkMoveLedger(workspace);
      if (currentId() !== id) invalid();
      throw new Error("This setup began in an earlier version without a recorded vault identity. Keep the folder and its saved copies. "
        + "Finish with the original trusted version or recover from a verified backup.");
    }
    const start = startPayload.parse(record);
    if (!sameMove(start)) invalid();
    if (boundary !== startId && id !== boundary) invalid();
    const terminal = boundary === startId ? null : terminalPayload.parse(read(boundary));
    if (terminal && terminal.startedEventId !== startId) invalid();
    if (terminal?.auditType === ADOPTED && (terminal.owner !== start.owner || terminal.passphraseChanged !== start.passphraseChange)) invalid();
    const updated = id === startId || terminal ? null : checkpointPayload.parse(read(id));
    if (updated && updated.startedEventId !== startId) invalid();
    if (updated && !coversPaths(updated.current)) invalid();
    checkMoveLedger(workspace);
    if (currentId() !== id) invalid();
    return { start, terminal, progress: updated, current: updated?.current ?? start.before };
  } finally { ledger.close(); }
}
