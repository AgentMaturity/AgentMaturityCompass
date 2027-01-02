import { verifyArchivedJournal, type SignedControlKind } from "../../lifecycle/signedControlJournal.js";
import type { readTarGzipFiles } from "../../security/safeTarArchive.js";
import { sha256Hex } from "../../utils/hash.js";
import { keyRevocationListWorkspaceId } from "../../keys/keyRevocations.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { DEFAULT_WORKSPACE_ID, workspaceIdFromDirectory } from "../../workspaces/workspaceId.js";
import type { BackupManifest } from "./backupSchema.js";

export interface CheckedCopy {
  whole: boolean;
  /** What an earlier copy may still hold (copyLacks). Zero when the signed rules or a shared database leave it out of every copy. */
  lacks: number | null;
  summary: string;
  current: boolean;
  files: number;
  madeTs: number;
}

const RECORDS = {
  checked: null,
  failed: "AMC copied what is here. The records do not check out (see amc verify).",
  unlisted: "AMC copied what is here. The signed list of the saved texts does not check out (see amc blobs verify).",
  unchecked: "AMC could not check the records when it made this copy.",
  excluded: "The signed copy rules leave out the records.",
  shared: "The records are in a shared database, so the copy does not hold them."
} as const;

/** To find the most complete of several copies. The rows weigh more than any number of files. Null when nobody looked: AMC made the copy before it checked this. */
export function copyLacks({ omittedRecordFiles, recordCheck: found }: BackupManifest): number | null {
  if (!found) return null;
  const { missing = 0, excluded = 0 } = omittedRecordFiles ?? {};
  return missing + excluded + found.damaged + found.unreadable + found.unchecked + (found.records === "checked" ? 0 : 1e9);
}

/** What a person has to know about the records in this copy, one sentence for each thing. None for a whole copy. */
function shortcomings({ omittedRecordFiles, recordCheck: found }: BackupManifest): string[] {
  const { missing = 0, excluded = 0 } = omittedRecordFiles ?? {}, { damaged = 0, unreadable = 0, unchecked = 0 } = found ?? {};
  const count = (n: number) => `${n} ${n === 1 ? "file" : "files"} named in the records`, are = (n: number) => n === 1 ? "is" : "are";
  const said: (string | false | null)[] = [
    missing > 0 && excluded > 0
      ? `Of the files named in the records, ${missing} ${missing === 1 ? "was" : "were"} missing here (see amc verify) and signed copy rules excluded ${excluded}.`
      : missing > 0 ? `This folder was missing ${count(missing)} (see amc verify).`
        : excluded > 0 && `The signed copy rules leave out ${count(excluded)}.`,
    damaged > 0 && `${count(damaged)} ${are(damaged)} damaged (see amc verify). The copy holds ${damaged === 1 ? "it as it is" : "them as they are"}.`,
    unreadable > 0 && `AMC may not read ${count(unreadable)}, so the copy leaves ${unreadable === 1 ? "it" : "them"} out (see amc blobs verify).`,
    unchecked > 0 && `AMC could not check ${count(unchecked)}.`,
    found ? RECORDS[found.records] : "AMC did not check the records when it made this copy."
  ];
  return said.filter((line): line is string => Boolean(line));
}

/** Only after comparing the archive with its signed list. A valid archive can hold part of the records. */
export function checkedCopy(manifest: BackupManifest, files: ReturnType<typeof readTarGzipFiles>, workspace: string): CheckedCopy {
  const said = shortcomings(manifest), found = manifest.recordCheck;
  const lost = (manifest.omittedRecordFiles?.missing ?? 0) + (found ? found.damaged + found.unreadable + found.unchecked : 0) > 0
    || ["failed", "unlisted", "unchecked"].includes(found?.records ?? "");
  return { whole: said.length === 0, lacks: found && !lost ? 0 : copyLacks(manifest), summary: said.join(" ") || "The copy is whole.",
    current: verifyControlCheckpoints(files, workspace).length === 0, files: manifest.files.length, madeTs: manifest.createdTs };
}

export function verifyDecryptedFiles(files: ReturnType<typeof readTarGzipFiles>, manifest: BackupManifest): string[] {
  const errors: string[] = [];
  const paths = new Set(manifest.files.map(row => row.path));
  if (paths.size !== manifest.files.length || [...files.keys()].some(path => !paths.has(path))) {
    errors.push("payload file set does not match signed manifest");
  }
  for (const row of manifest.files) {
      const bytes = files.get(row.path)?.bytes;
      if (!bytes) {
        errors.push(`missing file in payload: ${row.path}`);
        continue;
      }
      const sha = sha256Hex(bytes);
      if (sha !== row.sha256) {
        errors.push(`file hash mismatch: ${row.path}`);
      }
      if (bytes.byteLength !== row.bytes) {
        errors.push(`file size mismatch: ${row.path}`);
      }
  }
  return errors;
}

// Only the journal is portable. Trust pins must never be installed from the object being verified.
const journals = new Map<string, SignedControlKind>([
  ["guardrails/heads", "guardrail-control"], ["firewall/policy-revisions", "runtime-firewall-policy"],
  ["control-plan/heads", "compiled-control-plan"], ["residency/legal-holds/journal", "legal-hold-head"],
  ["project-trace-grants", "project-trace-grants"], ["remote-case-admissions", "remote-case-admissions"]
]);

export function verifyControlCheckpoints(files: ReturnType<typeof readTarGzipFiles>, workspace?: string): string[] {
  const groups = new Map<SignedControlKind, Map<number, Uint8Array>>();
  const destinationId = workspace && workspaceIdFromDirectory(workspace);
  // The list can only veto this path. A matching ID authorizes nothing. A staged
  // restore still checks the signed records and the local evidence position.
  if (workspace && destinationId) {
    const list = files.get(".amc/keys/revocations.signed.json");
    const bound = keyRevocationListWorkspaceId(list?.bytes);
    if (list && bound === null) return ["The workspace ID on the backup's key records could not be read."];
    if (bound && bound !== destinationId) {
      const id = oneLineText(bound, 64);
      return [`restore refused: this backup's key records are bound to workspace id ${id}, and the restore target ${oneLineText(workspace, 1024)}`
        + ` names ${oneLineText(destinationId, 64)}. Restore into a folder whose real path ends in workspaces/${id}`
        + (bound === DEFAULT_WORKSPACE_ID ? " or is outside a folder named workspaces" : "")];
    }
  }
  for (const [path, file] of files) {
    // The manifest has authenticated these bytes. Check their address before a restore can publish anything.
    // The ledger verifier still checks signatures, sequence, links and evidence on the staged database.
    if (destinationId && /^\.amc\/time\/checkpoints\/[1-9][0-9]*\.json$/.test(path)) {
      try {
        if (file.bytes.length > 64 * 1024 || JSON.parse(Buffer.from(file.bytes).toString("utf8"))?.checkpoint?.workspaceId !== destinationId) {
          return ["The ledger checkpoint workspace ID does not match the recovery path. Use the original workspace ID."];
        }
      } catch { return ["The ledger checkpoint workspace ID could not be read."]; }
    }
    const match = /^\.amc\/(.+)\/(\d{12})\.json$/.exec(path);
    if (!match) continue;
    const scoped = /^observability-checkpoints\/((?:incident|research)-control-[a-f0-9]{64})$/.exec(match[1]!);
    const kind = journals.get(match[1]!) ?? (scoped?.[1] as SignedControlKind | undefined);
    if (!kind) continue;
    if (!workspace) return ["Signed controls require a separate checkpoint archive. Restore it first and verify with --checkpoint-workspace <original-path>."];
    const revisions = groups.get(kind) ?? new Map<number, Uint8Array>();
    revisions.set(Number(match[2]), file.bytes);
    groups.set(kind, revisions);
  }
  for (const [kind, revisions] of groups) {
    try { verifyArchivedJournal(workspace!, kind, revisions); }
    catch { return [`Missing, stale or invalid checkpoint chain for ${kind}. Check the archive and original workspace path.`]; }
  }
  return [];
}
