import { verifyArchivedJournal, type SignedControlKind } from "../../lifecycle/signedControlJournal.js";
import type { readTarGzipFiles } from "../../security/safeTarArchive.js";
import { sha256Hex } from "../../utils/hash.js";
import { keyRevocationListWorkspaceId } from "../../keys/keyRevocations.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { DEFAULT_WORKSPACE_ID, workspaceIdFromDirectory } from "../../workspaces/workspaceId.js";
import type { BackupManifest } from "./backupSchema.js";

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
