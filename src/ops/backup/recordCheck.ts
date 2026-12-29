/**
 * Whether the records check out: the rows, and each file with a saved text against its signed line. AMC looks while it
 * makes a copy, beside the copy (copyWorker.ts). No vault is open there, so the keys go with the question. It changes
 * nothing in the folder. A copy that somebody opens gets the same look without a key (openedRecords).
 */
import { existsSync, mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import { withEphemeralHighWater } from "../../keys/highWater.js";
import { dataKeySync, lendLedgerDataKeys, readDataKeyFile } from "../../ledger/encryption/dataKeys.js";
import { protectedLedgerEnabled } from "../../ledger/encryption/protectedProfile.js";
import { recordsHoldInMovedFolder, verifyLedgerForRestore, type VerifyResult } from "../../ledger/ledgerVerification.js";
import { CLOSED, GONE } from "../../ledger/retentionVerification.js";
import { readSessionStoreMarker } from "../../persistence/openSessionEventStore.js";
import { checkLedgerReferences } from "../../storage/blobs/blobIndexContinuity.js";
import { decodeBlobV1, decryptBlobV1 } from "../../storage/blobs/blobEncryptor.js";
import { loadCurrentBlobKey, readBlobKeyMaterial } from "../../storage/blobs/blobKeys.js";
import { isPayloadFile, type BlobIndexRow } from "../../storage/blobs/blobSchema.js";
import { inspectBlobIndex } from "../../storage/blobs/blobStore.js";
import type { TrustContext } from "../../trust/index.js";
import { workspaceSelfTrust } from "../../trust/trustContext.js";
import { readContained } from "../../utils/containedFs.js";
import { sha256Hex } from "../../utils/hash.js";
import { backupLimits } from "./backupLimits.js";
import type { BackupManifest } from "./backupSchema.js";

type RecordCheck = NonNullable<BackupManifest["recordCheck"]>;
type Keys = ReadonlyMap<number, Uint8Array>;
export type FoundInRecords = Omit<RecordCheck, "unreadable">;
export interface RecordsToCheck {
  /** The folder with the rows: the workspace, or the private files of a copy made before an update. */
  readonly folder: string;
  /** The path under which this computer remembers where the records ended. */
  readonly workspace: string;
  /** Every file that the copy holds. */
  readonly files: readonly string[];
  readonly blobKeys: Keys;
  /** Null when a key for the notes in the rows stayed closed. */
  readonly dataKeys: Keys | null;
  readonly trust: TrustContext;
}

/** The key that lies beside the texts of a folder without a vault. */
function openKey(folder: string): Map<number, Uint8Array> {
  try { return new Map([[0, readBlobKeyMaterial(folder, 0)]]); } catch { return new Map(); }
}

/** Asked in the thread that holds the vault. A text whose key does not open here counts as not checked. */
export function recordKeys(workspace: string, signer: string): Pick<RecordsToCheck, "blobKeys" | "dataKeys"> {
  const blobKeys = openKey(workspace), dataKeys = new Map<number, Uint8Array>();
  let newest = 0;
  try { newest = loadCurrentBlobKey(workspace).keyVersion; } catch { /* Then no text here has a key of the vault. */ }
  for (let version = 1; version <= newest; version++) {
    try { blobKeys.set(version, readBlobKeyMaterial(signer, version)); } catch { /* Counted with the files. */ }
  }
  try {
    for (const { keyVersion } of readDataKeyFile(workspace)?.keys ?? []) dataKeys.set(keyVersion, dataKeySync(workspace, keyVersion).key);
    return { blobKeys, dataKeys };
  } catch { return { blobKeys, dataKeys: null }; }
}

/** The signed list of the saved texts, and whether it names the text of each row. */
function signedLines(folder: string, trust: TrustContext, rowsHere: boolean): { rows: readonly BlobIndexRow[]; covers: boolean } {
  let list = inspectBlobIndex(folder, trust), lines = new Map(list.rows.map(row => [row.blobId, row]));
  const get = (id: string): BlobIndexRow | undefined => {
    if (!lines.has(id)) {
      // AMC writes the line of a text before its row. So a row that came after the first look has its line by now.
      list = inspectBlobIndex(folder, trust);
      lines = new Map(list.rows.map(row => [row.blobId, row]));
    }
    return lines.get(id);
  };
  try { if (rowsHere && list.errors.length === 0) checkLedgerReferences(folder, { get }, null); }
  catch { return { rows: list.rows, covers: false }; }
  return { rows: list.rows, covers: list.errors.length === 0 };
}

/** Null when the key of this text is not here. */
function fits(bytes: Buffer, path: string, line: BlobIndexRow | undefined, keys: Keys): boolean | null {
  if (path.endsWith(".txt")) return sha256Hex(bytes) === path.slice(-68, -4); // The name of an older file is the digest of its words.
  if (!line) return true; // No row may name it: signedLines looked. A text is stored before its line is.
  if (bytes.length !== line.encryptedBytes) return false;
  try {
    const envelope = decodeBlobV1(bytes, line.blobId), key = keys.get(line.keyVersion);
    if (envelope.keyVersion !== line.keyVersion || envelope.payloadSha256 !== line.payloadSha256) return false;
    if (!key) return null;
    decryptBlobV1({ blobId: line.blobId, key: Buffer.from(key), envelope });
    return true;
  } catch { return false; }
}

function compareTexts(folder: string, files: readonly string[], rows: readonly BlobIndexRow[], keys: Keys): { damaged: string[]; unchecked: number } {
  const lineOf = new Map(rows.map(row => [row.path.replaceAll("\\", "/"), row])), damaged: string[] = [];
  let unchecked = 0;
  for (const path of files.filter(isPayloadFile)) {
    let found: boolean | null = null;
    try { found = fits(readContained(folder, path, backupLimits.maxEntryBytes), path, lineOf.get(path), keys); } catch { /* AMC could not look. */ }
    if (found === null) unchecked++;
    else if (!found) damaged.push(path);
  }
  return { damaged, unchecked };
}

export function checkRecords(input: RecordsToCheck): FoundInRecords {
  if (input.folder === input.workspace) return look(input);
  // The private folder is gone in a moment. It leaves no mark on this computer.
  return withEphemeralHighWater(mkdtempSync(join(dirname(input.folder), "marks-")), () => look(input));
}

function look({ folder, workspace, files, blobKeys, dataKeys, trust }: RecordsToCheck): FoundInRecords {
  lendLedgerDataKeys(folder, dataKeys ?? new Map());
  const shared = readSessionStoreMarker(folder) === "postgres";
  const { rows, covers } = signedLines(folder, trust, !shared);
  // Before a protected folder is copied, AMC opens every text in it (protectedBackup.ts).
  const texts = compareTexts(folder, protectedLedgerEnabled(folder) ? [] : files, rows, blobKeys);
  const found = (records: RecordCheck["records"]): FoundInRecords => ({ damaged: texts.damaged.length, unchecked: texts.unchecked, records });
  if (shared) return found(covers ? "shared" : "unlisted");
  // A session that is still open, or that nobody closed, is no damage, however old its last row is.
  const { chain, movedFrom, headAnchor } = verifyLedgerForRestore(folder, workspace, {
    trust, blobKeyOptional: "closed", sessionQuarantine: true, legacyStaleAfterMs: Number.MAX_SAFE_INTEGER });
  const there = (store: string): boolean => existsSync(join(folder, store));
  const nothingYet = !there(".amc/evidence.sqlite") && headAnchor?.position === null && rows.length === 0 && !files.some(isPayloadFile);
  if (dataKeys && !(chain.ok || nothingYet || recordsHoldInMovedFolder({ movedFrom, chain }))) return found("failed");
  if (!covers) return found("unlisted");
  if (!dataKeys) return found("unchecked");
  return found([".amc/evidence.sqlite", ".amc/jsonl/events.jsonl"].some(store => there(store) && !files.includes(store)) ? "excluded" : "checked");
}

/** AMC locked the text of this row after it signed the row. Without the key nobody can compare the two. */
const LOCKED_LATER = /^Event (\S+) event_hash mismatch over its stored ciphertext; /;

export interface OpenedRecords {
  /** The pass over the rows, without what only a key can tell. */
  readonly rows: VerifyResult;
  readonly faults: readonly string[];
  /** Texts that AMC could not check now, because their key is not in the copy. */
  readonly locked: number;
  /** AMC checked every text and row when it made the copy, and signed that. */
  readonly checkedBefore: boolean;
}

/** `checked` is the pass over the rows in `stage` that left the texts closed. */
export function openedRecords(stage: string, manifest: BackupManifest, checked: VerifyResult): OpenedRecords {
  const notEvaluated = checked.payloadsNotEvaluated ?? [], later = new Set(checked.errors.flatMap(line => LOCKED_LATER.exec(line)?.[1] ?? []));
  const errors = checked.errors.filter(line => !later.has(/^Event (\S+) event_hash mismatch(?: over |$)/.exec(line)?.[1] ?? ""));
  const { rows, covers } = signedLines(stage, workspaceSelfTrust(stage), readSessionStoreMarker(stage) !== "postgres");
  const { damaged, unchecked } = compareTexts(stage, manifest.files.map(file => file.path), rows, openKey(stage));
  const found = manifest.recordCheck;
  return {
    rows: { ...checked, ok: errors.length === 0, errors, payloadsNotEvaluated: [] },
    faults: [
      ...notEvaluated.filter(line => line.endsWith(GONE)),
      ...damaged.map(path => `${path} does not fit the records`),
      ...(covers ? [] : ["The signed list of the saved texts does not check out."]),
      ...(found && found.damaged > damaged.length ? [`Damaged files named in the records when AMC made this copy: ${found.damaged}.`] : []),
      ...(found?.records === "failed" ? ["The records did not check out when AMC made this copy."] : [])
    ],
    locked: unchecked + later.size + notEvaluated.filter(line => !line.endsWith(GONE) && !line.endsWith(CLOSED)).length,
    checkedBefore: found?.records === "checked" && found.unchecked === 0
  };
}
