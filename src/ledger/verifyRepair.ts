/**
 * `amc verify --repair` without deletion (P0-45).
 *
 * Repair used to delete .amc/blobs, .amc/reports and then the ledger, which erased the trace of exactly the tampering
 * that makes signatures fail. Now it only plans; apply moves a failing evidence store into
 * .amc/quarantine/<id>/ after a legal-hold check, with a signed receipt naming every move. Every original byte stays
 * reachable. Files are renamed, never copied and deleted. Holds and signing are injected so this module stays free of
 * CLI, compliance and signing code.
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { SignedDigest } from "../crypto/signing/signerTypes.js";
import { readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { writeFileAtomic } from "../utils/fs.js";
import { isPlainRelativePath, listContainedDir, readContainedOrNull, ensureContainedDir } from "../utils/containedFs.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { sha256Hex } from "../utils/hash.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { amcVersion } from "../version.js";
import { verifyLedgerIntegrity } from "./ledgerVerification.js";
import { openLedger } from "./ledger.js";
import { sealableInterruptedSessions, sealInterruptedSessions, type InterruptedSession } from "./interruptedSessions.js";
import { checkpointComparisonErrors, checkpointSealRefusals, checkpointsWithoutLedger, compareLedgerWithCheckpoints } from "./sealRefusals.js";

export type RepairErrorClass = "missing_blob" | "payload_mismatch" | "signature_invalid"
  | "trust_root" | "ledger_missing" | "other_chain" | "governance" | "checkpoint_contradiction";
/** A file `--apply` would move: workspace-relative POSIX path, size and SHA-256 at plan time. */
export interface StoreFile { path: string; bytes: number; sha256: string }
export interface RepairPlan {
  verified: boolean;
  chainOk: boolean;
  errorCounts: Partial<Record<RepairErrorClass, number>>;
  /** The first 200 verifier messages. */
  errors: string[];
  action: "none" | "archive_evidence_store" | "seal_interrupted_sessions";
  files: StoreFile[];
  /** seal_interrupted_sessions (D-INT-8): the sessions --apply seals, each with one signed interrupted-sealed marker. */
  sessions?: InterruptedSession[];
  /** SR-I1: why every failure was a missing seal and still none is sealed (a signed ledger checkpoint forbids it). */
  sealRefused?: string[];
  /** Verified under this ID, with a matching checkpoint position. Still fails here. */
  checkpointsMovedFrom?: string;
  /** The folder was moved and no record failed its check: nothing is archived, and the folder goes back. */
  movedFrom?: string;
  /** The move is the only finding: no signed setting failed its check either. */
  onlyMoved?: true;
  /** CLI-03: payloads whose key a locked vault (or an unreachable key provider) holds; while any exist, nothing is proposed. */
  payloadsNotEvaluated?: number;
  /** Entries the archive cannot safely read or move. A person must review them before applying the plan. */
  byHand?: string[];
}
export interface RepairReceipt {
  v: 1; type: "amc.verify-repair"; id: string; createdAt: string; amcVersion: string;
  trigger: { errorCounts: RepairPlan["errorCounts"]; errors: string[] };
  legalHold: { state: "none"; checkedAt: string };
  moved: Array<{ from: string; to: string; bytes: number; sha256: string }>;
  untouched: string[];
}
export type HoldState = { state: "none" } | { state: "active"; holdIds: string[] } | { state: "unknown"; reason: string };
/** Apply declined before moving anything (or after putting back everything it moved). */
export class RepairRefused extends Error {}
/** Constructed only after the real move rollback has returned successfully. */
class RepairRolledBack extends RepairRefused {}

export const QUARANTINE_DIR = ".amc/quarantine";
const MAX_PLAN_ERRORS = 200;
const CLASS_BY_TEXT: ReadonlyArray<readonly [string, RepairErrorClass]> = [
  ["Missing blob file", "missing_blob"],
  ["payload hash mismatch", "payload_mismatch"],
  ["payload authentication failed", "payload_mismatch"],
  ["signature invalid", "signature_invalid"],
  ["trust root:", "trust_root"],
  ["Evidence ledger is missing", "ledger_missing"],
  ["jsonl session event log is missing", "ledger_missing"]
];

const posix = (path: string) => path.split(sep).join("/");
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function classify(message: string): RepairErrorClass {
  return CLASS_BY_TEXT.find(([text]) => message.includes(text))?.[1] ?? "other_chain";
}

/** A plan can report unsafe paths for review. Applying that plan must reject them. */
function containedTree(workspace: string, dir: string, byHand?: string[]): string[] {
  let names: string[];
  try { names = listContainedDir(workspace, dir).sort(); }
  catch (error) {
    if (!byHand) throw error;
    byHand.push(dir);
    return [];
  }
  return names.flatMap(name => {
    const path = `${dir}/${name}`;
    if (!isPlainRelativePath(path)) {
      if (!byHand) throw new RepairRefused("The evidence store contains an unsafe filename. Review the repair plan.");
      byHand.push(path);
      return [];
    }
    const stat = fs.lstatSync(join(workspace, path));
    return stat.isDirectory() ? containedTree(workspace, path, byHand) : [path];
  }).sort();
}

function describeFiles(workspace: string, paths: string[], byHand?: string[]): StoreFile[] {
  const files: StoreFile[] = [];
  for (const path of paths) {
    let bytes: Buffer | null;
    try { bytes = readContainedOrNull(workspace, path, Number.MAX_SAFE_INTEGER); }
    catch (error) {
      if (!byHand) throw error;
      byHand.push(path);
      continue;
    }
    if (bytes !== null) files.push({ path, bytes: bytes.length, sha256: sha256Hex(bytes) });
  }
  return files;
}

/**
 * The signed ledger checkpoints (with their time tokens) and the public log anchors describe one ledger, so they move
 * with it: left behind, they would name a head the next ledger cannot hold. Both file lists below end with these folders.
 */
const LEDGER_RECORD_DIRS = [".amc/time/checkpoints", ".amc/transparency/anchors"] as const;

/** How many signed checkpoints and public log anchor receipts a plan's files hold, for the sentence the CLI prints. */
export function archivedRecordCounts(files: ReadonlyArray<Pick<StoreFile, "path">>): { checkpoints: number; anchors: number } {
  const count = (pattern: RegExp) => files.filter((file) => pattern.test(file.path)).length;
  return { checkpoints: count(/^\.amc\/time\/checkpoints\/[1-9][0-9]*\.json$/), anchors: count(/^\.amc\/transparency\/anchors\/[1-9][0-9]*\.[^/]+\.json$/) };
}

/** The evidence store and the records that describe it: the SQLite ledger with its sidecars, the blob store, JSONL session logs, and LEDGER_RECORD_DIRS. */
function evidenceStoreFiles(workspace: string, byHand: string[]): StoreFile[] {
  const backend = readSessionStoreMarker(workspace);
  return describeFiles(workspace, evidencePaths(workspace, backend === "jsonl", byHand), byHand);
}

function evidencePaths(workspace: string, jsonl: boolean, byHand?: string[]): string[] {
  return [".amc/evidence.sqlite", ".amc/evidence.sqlite-wal", ".amc/evidence.sqlite-shm",
    ...containedTree(workspace, ".amc/blobs", byHand),
    ...(jsonl ? containedTree(workspace, ".amc/jsonl", byHand).filter(path => path.endsWith(".jsonl")) : []),
    ...LEDGER_RECORD_DIRS.flatMap(dir => containedTree(workspace, dir, byHand))];
}

/** Runs the read-only verifier and says what `--apply` would do. Changes nothing. */
export function planVerifyRepair(workspace: string, options: { expectedMonitorFingerprint?: string } = {}): RepairPlan {
  // CLI-03: a payload the vault keeps closed is not evaluated, as plain `amc verify` reports it, never "authentication failed".
  // Repair compares the ledger with its signed checkpoints itself, below, so that it can plan for a contradiction.
  const result = verifyLedgerIntegrity(workspace, { ...options, blobKeyOptional: true, checkpointComparison: false });
  const governance = new Set(result.governance.errors);
  const errorCounts: RepairPlan["errorCounts"] = {};
  for (const message of result.errors) {
    const kind = governance.has(message) ? "governance" : classify(message);
    errorCounts[kind] = (errorCounts[kind] ?? 0) + 1;
  }
  // No repair moves or seals evidence that cannot be authenticated here: the person unlocks first and plans again.
  const notEvaluated = result.payloadsNotEvaluated?.length ?? 0;
  if (notEvaluated > 0) {
    return { verified: result.ok, chainOk: result.chain.ok, errorCounts, errors: result.errors.slice(0, MAX_PLAN_ERRORS), action: "none", files: [], payloadsNotEvaluated: notEvaluated };
  }
  // Every failure an interrupted legacy session's missing seal: seal those sessions instead of archiving the store.
  const interrupted = !result.ok && result.governance.ok ? interruptedSessionsIn(workspace, result.chain.errors) : null;
  if (interrupted && "sessions" in interrupted) {
    return { verified: false, chainOk: false, errorCounts, errors: result.errors.slice(0, MAX_PLAN_ERRORS), action: "seal_interrupted_sessions", files: [], sessions: interrupted.sessions };
  }
  // A chain that verifies while the ledger contradicts its own signed checkpoints: every verify command fails on it, and
  // the archive, which carries those checkpoints, is the signed way out when the missing rows cannot be restored.
  const { errors: contradictions, movedFrom } = result.chain.ok ? checkpointContradictions(workspace) : { errors: [] };
  if (contradictions.length > 0) errorCounts.checkpoint_contradiction = contradictions.length;
  const errors = [...contradictions, ...result.errors];
  const chainOk = result.chain.ok && contradictions.length === 0;
  // A moved folder whose records hold: no key works at this path, so nothing could be archived here, and nothing needs it.
  const recordsHold = result.movedFrom !== undefined && result.chain.ok && (chainOk || movedFrom === result.movedFrom);
  // Nothing to archive when the evidence verified (governance-only failures need configs re-signed) or is already gone.
  const archive = !chainOk && !recordsHold && !errorCounts.ledger_missing;
  const byHand: string[] = [];
  const files = archive ? evidenceStoreFiles(workspace, byHand) : [];
  return {
    verified: result.ok && chainOk,
    chainOk,
    errorCounts,
    errors: errors.slice(0, MAX_PLAN_ERRORS),
    action: archive ? "archive_evidence_store" : "none",
    files,
    ...(byHand.length ? { byHand: byHand.sort() } : {}),
    ...(interrupted ? { sealRefused: interrupted.refused } : {}),
    ...(recordsHold ? { movedFrom: result.movedFrom, ...(result.onlyMoved ? { onlyMoved: true } : {}) } : {}),
    ...(movedFrom === undefined ? {} : { checkpointsMovedFrom: movedFrom })
  };
}

/** What the checkpoint comparison every verify command runs reports here, under the workspace's own keys as the seal refusals use. */
function checkpointContradictions(workspace: string): { errors: string[]; movedFrom?: string } {
  if (!fs.existsSync(join(workspace, ".amc", "evidence.sqlite"))) return { errors: checkpointsWithoutLedger(workspace) };
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const checked = compareLedgerWithCheckpoints(workspace, ledger.db, undefined);
    return { errors: checkpointComparisonErrors(checked), ...(checked.movedFrom ? { movedFrom: checked.movedFrom } : {}) };
  } finally { ledger.close(); }
}

/** The SQLite ledger only: a JSONL or Postgres session store keeps its session lifecycle elsewhere. */
function interruptedSessionsIn(workspace: string, chainErrors: readonly string[]): { sessions: InterruptedSession[] } | { refused: string[] } | null {
  const marker = readSessionStoreMarker(workspace);
  if (marker === "jsonl" || marker === "postgres" || !fs.existsSync(join(workspace, ".amc", "evidence.sqlite"))) return null;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const sessions = sealableInterruptedSessions(ledger, chainErrors, Date.now());
    if (!sessions) return null;
    const refused = checkpointSealRefusals(workspace, ledger, sessions.map((session) => session.sessionId));
    return refused.length > 0 ? { refused } : { sessions };
  } finally { ledger.close(); }
}

/**
 * `--apply` for seal_interrupted_sessions (D-INT-8): one signed marker and the seal per planned session, all in one
 * transaction, re-checked there, checkpoint refusals included (SR-I1). The CLI asks for the typed confirmation first. A
 * locked vault throws before any write.
 */
export function sealPlannedSessions(workspace: string, plan: RepairPlan, now = Date.now()): string[] {
  if (plan.action !== "seal_interrupted_sessions" || !plan.sessions?.length) throw new RepairRefused("nothing to seal: the plan's action is not seal_interrupted_sessions");
  const ledger = openLedger(workspace);
  try {
    const ids = plan.sessions.map((session) => session.sessionId);
    const refused = checkpointSealRefusals(workspace, ledger, ids);
    if (refused.length > 0) throw new RepairRefused(`not sealing: ${refused.join("; ")}`);
    return sealInterruptedSessions(ledger, { ids, recoveredBy: "amc verify --repair", now });
  } finally {
    ledger.close();
  }
}

function quarantineId(now: Date): string {
  return `${now.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "")}-${randomBytes(4).toString("hex")}`;
}

/** Removes the directories an aborted apply created; rmdirSync refuses any that still hold a file. */
function removeEmptyDirs(dir: string): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) removeEmptyDirs(join(dir, entry.name));
  }
  fs.rmdirSync(dir);
}

/** Puts moved files back, newest first. A file that cannot go back is named, never dropped. */
function rollBack(workspace: string, quarantineDir: string, moved: RepairReceipt["moved"]): void {
  const stuck: string[] = [], failures: unknown[] = [];
  for (const row of [...moved].reverse()) {
    try {
      fs.renameSync(join(workspace, row.to), join(workspace, row.from));
    } catch (error) {
      stuck.push(`${row.to} (${errorText(error)})`); failures.push(error);
    }
  }
  if (stuck.length > 0) {
    throw new Error(`repair aborted and could not put back: ${stuck.join(", ")}; the files are intact at those paths`, { cause: failures[0] });
  }
  // Every file is back, so the intent record describes nothing: remove it and the empty folders.
  try {
    fs.unlinkSync(join(quarantineDir, "repair-plan.json"));
    removeEmptyDirs(quarantineDir);
    fs.rmdirSync(dirname(quarantineDir));
  } catch {
    // A leftover empty folder or plan is reported by the archived-store note; it holds no evidence.
  }
}

function moveIntoQuarantine(workspace: string, quarantineDir: string, files: StoreFile[], moved: RepairReceipt["moved"] = []): RepairReceipt["moved"] {
  for (const file of files) {
    // .amc/blobs/x.blob -> .amc/quarantine/<id>/blobs/x.blob; the SQLite files come first and move together.
    const target = join(quarantineDir, relative(".amc", file.path));
    try {
      fs.mkdirSync(dirname(target), { recursive: true });
      fs.renameSync(join(workspace, file.path), target);
    } catch (error) {
      try { rollBack(workspace, quarantineDir, moved); }
      catch (rollback) { throw new AggregateError([error, rollback], "repair move and rollback failed; inspect retained paths"); }
      throw new RepairRolledBack(`could not move ${file.path}: ${errorText(error)}; every moved file was put back`, { cause: error });
    }
    moved.push({ from: file.path, to: posix(relative(workspace, target)), bytes: file.bytes, sha256: file.sha256 });
  }
  return moved;
}

interface PreparedRepairSignature {
  readonly digestSha256: string;
  readonly signatureBytes: string;
  assertCurrent(): void;
}
interface RepairDependencies { legalHolds: () => HoldState; now?: () => Date }
type RepairResult = { quarantineDir: string; receipt: RepairReceipt };
export class RepairPublicationError extends Error {
  readonly code = "REPAIR_PARTIAL";
  constructor(readonly quarantineDir: string, readonly phase: string, readonly publishedPaths: readonly string[],
    readonly attemptedMoves: readonly RepairReceipt["moved"][number][], cause: unknown) {
    super(`repair publication is incomplete at ${quarantineDir} (${phase}); inspect retained evidence before retrying`, { cause });
    this.name = "RepairPublicationError";
  }
}
const serialized = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const sameBytes = (a: Buffer | null, b: Buffer | null) => a === null ? b === null : b !== null && a.equals(b);
function pathPresent(path: string): boolean {
  try { fs.lstatSync(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}
function holdClear(legalHolds: () => HoldState): void {
  let hold: HoldState;
  try { hold = legalHolds(); } catch (error) { hold = { state: "unknown", reason: errorText(error) }; }
  if (hold.state === "unknown") throw new RepairRefused(`legal hold state unknown: ${hold.reason}`);
  if (hold.state === "active") throw new RepairRefused(`legal hold active: ${hold.holdIds.join(", ")}`);
}


function currentStore(workspace: string) {
  const marker = readContainedOrNull(workspace, ".amc/session-store.json", 64 * 1024);
  let backend: "sqlite" | "jsonl" | null = null;
  if (marker !== null) {
    const parsed: unknown = JSON.parse(marker.toString("utf8"));
    if (parsed && typeof parsed === "object" && "backend" in parsed && parsed.backend === "postgres") {
      throw new RepairRefused("this workspace's session store is Postgres; repair covers local SQLite and JSONL files only, so restore Postgres from the database's own backups");
    }
    if (!parsed || typeof parsed !== "object" || !("backend" in parsed) || (parsed.backend !== "sqlite" && parsed.backend !== "jsonl")) throw new RepairRefused("session-store marker is invalid");
    backend = parsed.backend;
  }
  return { marker, files: describeFiles(workspace, evidencePaths(workspace, backend === "jsonl")) };
}

function prepareRepair(workspace: string, input: RepairPlan, deps: RepairDependencies) {
  const legalHolds = deps.legalHolds, now = deps.now ?? (() => new Date());
  // Capture nested arguments before a signer can yield; no later caller mutation supplies the receipt.
  const plan: RepairPlan = { verified: input.verified, chainOk: input.chainOk, errorCounts: { ...input.errorCounts }, errors: [...input.errors],
    action: input.action, files: input.files.map(file => ({ path: file.path, bytes: file.bytes, sha256: file.sha256 })) };
  if (plan.action !== "archive_evidence_store") throw new RepairRefused("nothing to archive: the plan's action is none");
  if (plan.errorCounts.trust_root) throw new RepairRefused("the monitor key does not match the expected fingerprint (trust root); a fresh ledger would be signed by an unexpected key");
  holdClear(legalHolds);
  const checkedAt = now().toISOString(), store = currentStore(workspace);
  if (JSON.stringify(plan.files) !== JSON.stringify(store.files)) throw new RepairRefused("evidence changed since the plan");
  const id = quarantineId(now()), relativeDir = `${QUARANTINE_DIR}/${id}`, quarantineDir = join(workspace, relativeDir);
  if (pathPresent(quarantineDir)) throw new RepairRefused(`quarantine folder already exists: ${relativeDir}`);
  const moved = plan.files.map(file => ({ from: file.path, to: `${relativeDir}/${posix(relative(".amc", file.path))}`, bytes: file.bytes, sha256: file.sha256 }));
  const receipt: RepairReceipt = { v: 1, type: "amc.verify-repair", id, createdAt: now().toISOString(), amcVersion,
    trigger: { errorCounts: plan.errorCounts, errors: plan.errors }, legalHold: { state: "none", checkedAt }, moved, untouched: [".amc/reports"] };
  return { workspace, legalHolds, store, plan, planJson: serialized(plan), receipt, receiptJson: serialized(receipt), relativeDir, quarantineDir };
}
function publishRepair(plan: ReturnType<typeof prepareRepair>, signatureBytes: string, assertCurrent: () => void): RepairResult {
  return withControlFileLock({ root: join(plan.workspace, ".amc"), name: "verify-repair", operation: () => {
    holdClear(plan.legalHolds);
    const current = currentStore(plan.workspace);
    assertCurrent();
    if (!sameBytes(current.marker, plan.store.marker) || JSON.stringify(current.files) !== JSON.stringify(plan.store.files)) throw new RepairRefused("evidence changed since the plan");
    if (pathPresent(plan.quarantineDir)) throw new RepairRefused(`quarantine folder already exists: ${plan.relativeDir}`);
    let phase = "quarantine-directory";
    const published: string[] = [], moved: RepairReceipt["moved"] = [];
    try {
      ensureContainedDir(plan.workspace, QUARANTINE_DIR);
      fs.mkdirSync(plan.quarantineDir);
      phase = "repair-plan";
      fs.writeFileSync(join(plan.quarantineDir, "repair-plan.json"), plan.planJson, { flag: "wx" });
      published.push(`${plan.relativeDir}/repair-plan.json`);
      phase = "move";
      moveIntoQuarantine(plan.workspace, plan.quarantineDir, plan.plan.files, moved);
      phase = "moved-bytes";
      for (const row of moved) {
        const bytes = readContainedOrNull(plan.workspace, row.to, Number.MAX_SAFE_INTEGER);
        if (bytes === null || sha256Hex(bytes) !== row.sha256) throw new Error(`moved evidence differs: ${row.to}`);
      }
      if (currentStore(plan.workspace).files.length !== 0) throw new Error("live evidence appeared while the store moved");
      phase = "receipt-signature";
      writeFileAtomic(join(plan.quarantineDir, "repair-receipt.json.sig"), signatureBytes + "\n");
      published.push(`${plan.relativeDir}/repair-receipt.json.sig`);
      phase = "receipt";
      writeFileAtomic(join(plan.quarantineDir, "repair-receipt.json"), plan.receiptJson);
      published.push(`${plan.relativeDir}/repair-receipt.json`);
      return { quarantineDir: plan.quarantineDir, receipt: plan.receipt };
    } catch (error) {
      if (error instanceof RepairRolledBack) throw error; // Only the rename helper's confirmed restoration is an ordinary refusal here.
      throw new RepairPublicationError(plan.relativeDir, phase, Object.freeze([...published]), Object.freeze([...moved]), error);
    }
  } });
}

/** Retained sync API. Both existing signature calls finish before any quarantine effect or common repair lock. */
export function applyVerifyRepair(workspace: string, input: RepairPlan, deps: RepairDependencies & {
  sign: (digestHex: string) => SignedDigest;
}): RepairResult {
  const plan = prepareRepair(workspace, input, deps);
  try { deps.sign(sha256Hex(plan.planJson)); }
  catch (error) { throw new RepairRefused(`cannot sign a repair receipt: ${errorText(error)}`, { cause: error }); }
  const signed = deps.sign(sha256Hex(plan.receiptJson));
  return publishRepair(plan, JSON.stringify(signed, null, 2), () => {});
}

/** Internal async preparation used by the maintained repair CLI; apply is synchronous and performs no signing. */
export async function prepareVerifyRepairAsync(workspace: string, input: RepairPlan, deps: RepairDependencies & {
  prepareSignature: (path: string, bytes: Buffer, beforeSign?: () => void) => Promise<PreparedRepairSignature>;
}): Promise<{ apply(): RepairResult }> {
  const prepareSignature = deps.prepareSignature, plan = prepareRepair(workspace, input, deps);
  // Preparation-only source/hold/target decisions stop before the actual quarantine move.
  const assertPreparing = () => {
    holdClear(plan.legalHolds);
    const current = currentStore(plan.workspace);
    if (!sameBytes(current.marker, plan.store.marker) || JSON.stringify(current.files) !== JSON.stringify(plan.store.files))
      throw new RepairRefused("evidence changed since the plan");
    if (pathPresent(plan.quarantineDir)) throw new RepairRefused(`quarantine folder already exists: ${plan.relativeDir}`);
  };
  assertPreparing();
  const first = await prepareSignature(join(plan.quarantineDir, "repair-plan.json"), Buffer.from(plan.planJson), assertPreparing);
  if (first.digestSha256 !== sha256Hex(plan.planJson)) throw new RepairRefused("prepared plan signature digest mismatch");
  const firstCurrent = first.assertCurrent.bind(first);
  const beforeSecondSign = () => { assertPreparing(); firstCurrent(); };
  beforeSecondSign();
  const second = await prepareSignature(join(plan.quarantineDir, "repair-receipt.json"), Buffer.from(plan.receiptJson), beforeSecondSign);
  if (second.digestSha256 !== sha256Hex(plan.receiptJson)) throw new RepairRefused("prepared receipt signature digest mismatch");
  const secondCurrent = second.assertCurrent.bind(second), signatureBytes = second.signatureBytes;
  beforeSecondSign(); secondCurrent();
  return Object.freeze({ apply: () => publishRepair(plan, signatureBytes, () => { firstCurrent(); secondCurrent(); }) });
}

/** Report discovered files. Only a separate signature and content check can establish what was archived. */
export function repairArchiveNote(workspace: string): string | undefined {
  try {
    const { receipts, interrupted } = archivedStores(workspace);
    const last = receipts.at(-1);
    const notes = [];
    if (last !== undefined) {
      notes.push(`Found ${receipts.length} unverified repair receipt file${receipts.length === 1 ? "" : "s"}. `
        + `Check the contents and signature separately. Last path in name order: ${oneLineText(last, 512)}`);
    }
    for (const dir of interrupted) {
      notes.push(`${oneLineText(dir, 512)} holds a repair plan but no receipt. Check repair-plan.json for interrupted work.`);
    }
    return notes.join(" ") || undefined;
  } catch {
    return "AMC could not inspect the quarantine directory. Repair history is unverified.";
  }
}

/** Receipt filenames and quarantine folders holding a plan but no receipt, in name order. */
export function archivedStores(workspace: string): { receipts: string[]; interrupted: string[] } {
  const root = join(workspace, QUARANTINE_DIR);
  if (!fs.existsSync(root)) return { receipts: [], interrupted: [] };
  const receipts: string[] = [];
  const interrupted: string[] = [];
  for (const id of fs.readdirSync(root).sort()) {
    const dir = `${QUARANTINE_DIR}/${id}`;
    if (fs.existsSync(join(workspace, dir, "repair-receipt.json"))) receipts.push(`${dir}/repair-receipt.json`);
    else if (fs.existsSync(join(workspace, dir, "repair-plan.json"))) interrupted.push(dir);
  }
  return { receipts, interrupted };
}
