/**
 * Move a menu workspace without replacing existing approval rules. A crash before
 * first approval can restore only the signed, saved bytes. Once a new policy has
 * signed history, finish the setup instead. A journaled firewall is never undone.
 */
import { basename, join } from "node:path";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { recordPersonFolderTrust } from "../security/folderTrustPrompt.js";
import { approvalPolicyPath, canCreateFirstApprovalPolicy, loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { listVerifiedUsers, usersConfigPath } from "../auth/authApi.js";
import { actionPolicyPath } from "../governor/actionPolicyStore.js";
import { keysetAnchoring } from "../keys/keyset.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { assertOrgPairsCurrent, captureOrgFiles, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { loadRuntimeFirewallPolicy, runtimeFirewallPolicyPath } from "../runtime/firewall.js";
import { toolsConfigPath } from "../toolhub/toolhubValidators.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { localVaultPassphrasePath } from "../vault/localPassphrase.js";
import { changeVaultPassphrase } from "../vault/vaultCli.js";
import { assertPersonAdopts, chooseMovePassphrase, codingAdoptionBlockers, CODING_MOVE_PHRASE, currentPassphrase, hasCodingSetup,
  prepareCodingAdoption, type CodingAdoption, type CodingAdoptionIo } from "./codingAdoption.js";
import { ADOPTED, checkMoveLedger, fingerprints, moveCheckpoints, moveManifest, PUT_BACK, STARTED, verifiedMove } from "./codingMoveJournal.js";

const moveDir = (workspace: string): string => join(workspace, ".amc", "coding-move");
const manifestPath = (workspace: string): string => join(moveDir(workspace), "manifest.json");

function movedFiles(workspace: string): string[] {
  return [toolsConfigPath(workspace), actionPolicyPath(workspace), approvalPolicyPath(workspace), join(workspace, ".amc", "amc.config.yaml"),
    usersConfigPath(workspace)].flatMap(path => [path, path + ".sig"]);
}

export function codingMoveInterrupted(workspace: string): boolean {
  return lstatSync(manifestPath(workspace), { throwIfNoEntry: false }) !== undefined;
}

export type MoveWrites = ReturnType<typeof moveCheckpoints> & { readonly keepApproval: boolean };
export interface CodingMoveApply<R> {
  readonly firstApprovalDigest: string;
  readonly apply: (owner: CodingAdoption["owner"], keepFirewall: boolean, move: MoveWrites) => Promise<R>;
}

/** Do not follow a relocated backup or remove unrelated files. */
function checkCopies(workspace: string): void {
  const dir = moveDir(workspace), entry = lstatSync(dir, { throwIfNoEntry: false });
  if (!entry) return;
  const allowed = new Set([...movedFiles(workspace), manifestPath(workspace)].map(path => basename(path)));
  if (!entry.isDirectory() || readdirSync(dir, { withFileTypes: true }).some(file => !file.isFile() || !allowed.has(file.name))) {
    throw new Error("The saved setup files need inspection. Nothing was changed.");
  }
}

function closeMove(workspace: string): void {
  checkCopies(workspace);
  const dir = moveDir(workspace);
  for (const path of movedFiles(workspace)) {
    const copy = join(dir, basename(path));
    if (existsSync(copy)) unlinkSync(copy);
  }
  unlinkSync(manifestPath(workspace));
  rmdirSync(dir);
}

export async function runCodingMove<R>(workspace: string, webHosts: readonly string[], io: CodingAdoptionIo, steps: CodingMoveApply<R>): Promise<R | null> {
  assertPersonAdopts(workspace);
  const root = join(workspace, ".amc");
  if (!lstatSync(root).isDirectory() || keysetAnchoring(workspace).state !== "committed") {
    throw new Error("This computer did not create its keys (a copy or a clone). Nothing was changed.");
  }
  const hosts = [...webHosts];
  return withControlFileLockAsync({ root, name: "coding-move", operation: async () => {
    checkCopies(workspace);
    if (codingMoveInterrupted(workspace)) { await recoverCodingMove(workspace, io); return null; }
    if (hasCodingSetup(workspace)) {
      io.log("This folder already has the coding setup. Work here with the agent: amc agent-loop chat --provider stub --tools workspace --approval-mode default");
      return null;
    }
    return startMove(workspace, hosts, io, steps);
  } });
}

async function startMove<R>(workspace: string, webHosts: readonly string[], io: CodingAdoptionIo, steps: CodingMoveApply<R>): Promise<R | null> {
  const files = movedFiles(workspace), original = captureOrgFiles(files, workspace), before = fingerprints(original);
  const consent = captureOrgFiles([localVaultPassphrasePath(workspace), runtimeFirewallPolicyPath(workspace), manifestPath(workspace)], workspace);
  const adoption = await prepareCodingAdoption(workspace, webHosts, io);
  if (!adoption) return null;
  const late = codingAdoptionBlockers(workspace);
  if (late.length) throw new Error("A file changed while you answered. " + late.join(". ") + ". Nothing was changed.");
  assertOrgPairsCurrent(original);
  assertOrgPairsCurrent(consent);
  assertPersonAdopts(workspace);
  const keepFirewall = loadRuntimeFirewallPolicy(workspace) !== null;
  const keepApproval = existsSync(approvalPolicyPath(workspace));
  process.env.AMC_VAULT_PASSPHRASE = adoption.passphrase.current;
  checkMoveLedger(workspace);
  checkCopies(workspace);
  mkdirSync(moveDir(workspace), { recursive: true, mode: 0o700 });
  for (const file of original.members) {
    const path = join(moveDir(workspace), basename(file.path));
    const saved = captureOrgFiles([path], workspace).members[0]!;
    if (saved.bytes !== null && !file.bytes?.equals(saved.bytes)) throw new Error("A previous setup copy needs inspection.");
    if (file.bytes && !saved.bytes) writeFileAtomic(path, file.bytes, file.mode ?? 0o600);
  }
  const passphraseChange = adoption.passphrase.next !== null, startedAt = new Date().toISOString();
  const expectedApproval = before[basename(approvalPolicyPath(workspace))] ?? steps.firstApprovalDigest;
  const started = appendOpsAuditEvent({ workspace, auditType: STARTED, severity: "HIGH", payload: {
    owner: adoption.owner.username, atTerminal: true, osAccount: adoption.osAccount, passphraseChange, startedAt,
    before, keepFirewall, expectedApproval, webHosts } });
  const manifest = { startedEventId: started.eventId, startedAt, passphraseChange };
  assertOrgPairsCurrent(consent);
  assertOrgPairsCurrent(original);
  writeFileAtomic(manifestPath(workspace), JSON.stringify(manifest) + "\n", 0o600);
  const move = { keepApproval, ...moveCheckpoints(workspace, started.eventId, original) };
  const report = await steps.apply(adoption.owner, keepFirewall, move);
  move.assertCurrent();
  if (adoption.passphrase.next !== null) changeVaultPassphrase(workspace, adoption.passphrase.current, adoption.passphrase.next);
  process.env.AMC_VAULT_PASSPHRASE = adoption.passphrase.next ?? adoption.passphrase.current;
  move.assertCurrent();
  recordAdopted(workspace, { startedEventId: started.eventId, owner: adoption.owner.username, osAccount: adoption.osAccount,
    passphraseChanged: passphraseChange, firewallKept: keepFirewall, approvalKept: keepApproval, webHosts });
  await recordPersonFolderTrust(workspace, io, false);
  return report;
}

function recordAdopted(workspace: string, payload: Record<string, unknown>): void {
  const written = captureOrgFiles([...movedFiles(workspace), runtimeFirewallPolicyPath(workspace)], workspace);
  appendOpsAuditEvent({ workspace, auditType: ADOPTED, severity: "HIGH", payload: { ...payload, atTerminal: true,
    keysetGeneration: keysetAnchoring(workspace).generation, written: fingerprints(written),
    summary: "Each edit or command requires the approvals in the signed approval policy." } });
  closeMove(workspace);
}

function hold(): never {
  throw new Error("Setup files changed or their signing history is incomplete. Keep the saved copies and check the folder before continuing.");
}

async function recoverCodingMove(workspace: string, io: CodingAdoptionIo): Promise<void> {
  const paths = movedFiles(workspace);
  const manifestFiles = captureOrgFiles([manifestPath(workspace), localVaultPassphrasePath(workspace)], workspace);
  const manifest = moveManifest.parse(JSON.parse(manifestFiles.members[0]!.bytes!.toString("utf8")));
  const generated = manifestFiles.members[1]!.bytes !== null;
  const passphrase = await currentPassphrase(workspace, io);
  process.env.AMC_VAULT_PASSPHRASE = passphrase;
  const { start, progress, current } = verifiedMove(workspace, manifest, paths);
  io.log("A move of this folder to the coding setup started at " + start.startedAt + " and did not finish.");
  const state = captureOrgFiles(paths, workspace), now = fingerprints(state);
  const approval = basename(approvalPolicyPath(workspace)), keepApproval = start.before[approval] !== null;
  const signedAfterAction = progress?.phase === "action" && !keepApproval && now[approval] === start.expectedApproval;
  const finish = signedAfterAction || progress?.phase === "ready";
  for (const [name, actual] of Object.entries(now)) {
    if (signedAfterAction && (name === approval || name === approval + ".sig")) continue;
    if (actual !== current[name] && (finish || actual !== start.before[name])) hold();
  }
  const fixed = () => {
    assertPersonAdopts(workspace);
    checkCopies(workspace);
    assertOrgPairsCurrent(state);
    assertOrgPairsCurrent(manifestFiles);
  };
  fixed();
  if (!finish) {
    if (start.passphraseChange !== generated) hold();
    if (keepApproval ? loadVerifiedApprovalPolicy(workspace).verdict !== "valid" : !canCreateFirstApprovalPolicy(workspace)) hold();
    restoreMove(workspace, state, start.before, manifest.startedEventId);
    io.log("The earlier files are back, as they were before the move. A firewall policy the move wrote stays in place."
      + " Run amc init --coding again to finish setup.");
    return;
  }

  // A first signed policy has durable history. Removing its files cannot undo that history.
  const [owner, other] = listVerifiedUsers(workspace).users;
  if (!owner || other || owner.username !== start.owner || owner.status !== "ACTIVE" || !owner.roles.includes("OWNER")
    || !hasCodingSetup(workspace) || !loadRuntimeFirewallPolicy(workspace) || now[approval] !== start.expectedApproval
    || loadVerifiedApprovalPolicy(workspace).verdict !== "valid" || (generated && !start.passphraseChange)) hold();
  if (generated) {
    io.log("Your account and approval rules are signed. Finish by choosing a vault passphrase. The current rules will stay in place.");
    if ((await io.line("To finish setup type '" + CODING_MOVE_PHRASE + "' and press Enter. "))?.trim() !== CODING_MOVE_PHRASE) {
      io.log("Setup is paused. The saved files and rules are unchanged.");
      return;
    }
    const next = await chooseMovePassphrase(io);
    fixed();
    const checked = verifiedMove(workspace, manifest, paths);
    if (checked.progress?.phase !== progress?.phase || checked.start.expectedApproval !== start.expectedApproval) hold();
    changeVaultPassphrase(workspace, passphrase, next);
    process.env.AMC_VAULT_PASSPHRASE = next;
  }
  assertOrgPairsCurrent(state);
  recordAdopted(workspace, { startedEventId: manifest.startedEventId, finishedAfterInterruption: manifest.startedEventId,
    owner: start.owner, osAccount: start.osAccount, passphraseChanged: start.passphraseChange,
    approvalKept: keepApproval, firewallKept: start.keepFirewall, webHosts: start.webHosts });
  io.log("The coding setup is now recorded as finished.");
  await recordPersonFolderTrust(workspace, io, false);
}

/** Validate all copies first. Never copy through a path or unlink a later edit. */
function restoreMove(workspace: string, state: OrgPairsSnapshot, before: Record<string, string | null>, startedEventId: string): void {
  const saved = captureOrgFiles(state.members.map(m => join(moveDir(workspace), basename(m.path))), workspace);
  for (const copy of saved.members) {
    const name = basename(copy.path);
    if ((copy.bytes === null ? null : sha256Hex(copy.bytes)) !== before[name]) {
      throw new Error("The saved copy of .amc/" + name + " does not match the signed started record. Nothing was changed.");
    }
  }
  assertOrgPairsCurrent(saved);
  assertOrgPairsCurrent(state);
  for (const [index, file] of state.members.entries()) {
    const copy = saved.members[index]!;
    assertOrgPairsCurrent({ members: [file] });
    if (copy.bytes === null) { if (file.bytes !== null) unlinkSync(file.path); }
    else if (!copy.bytes.equals(file.bytes ?? Buffer.alloc(0))) writeFileAtomic(file.path, copy.bytes, copy.mode ?? 0o600);
  }
  const restored = fingerprints(captureOrgFiles(movedFiles(workspace), workspace));
  if (Object.entries(restored).some(([name, value]) => value !== before[name])) hold();
  appendOpsAuditEvent({ workspace, auditType: PUT_BACK, severity: "MEDIUM", payload: { startedEventId, atTerminal: true, restored } });
  closeMove(workspace);
}
