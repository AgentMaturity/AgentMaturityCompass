import { resolve } from "node:path";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import {
  captureWorkspaceRecordPredecessor, prepareWorkspaceRecordAsync, readTrustedWorkspaceRecords,
  withWorkspaceRecordPublicationLock, type RecordEnvelope, type RecordLocation
} from "./workspaceRecordStore.js";

interface Snapshot<T> {
  prior: ReturnType<typeof captureWorkspaceRecordPredecessor>;
  value: T | null;
  hash: string | null;
}

/** One signed, replaceable record. A missing record is a first use only when
 * the local ledger and revision history agree. Never hold the lock over I/O
 * with a remote signer. Recheck the exact predecessor before publication. */
export function signedWorkspaceHistory<T extends { id: string; workspaceId: string }>(
  workspace: string, at: RecordLocation, id: string, parse: (record: unknown) => T, damaged: () => Error
) {
  const root = resolve(workspace), workspaceId = workspaceIdFromDirectory(root);
  const location = { ...at, area: [...at.area], idField: "id" };
  function current() {
    try {
      const prior = captureWorkspaceRecordPredecessor(root, location, id);
      const { records, findings } = readTrustedWorkspaceRecords<RecordEnvelope>(root, location,
        { requireEmptyHistoryProof: true });
      if (findings.length || records.length > 1) throw damaged();
      const record = records[0];
      if (!record) {
        if (prior.target !== null) throw damaged();
        return { prior, value: null, hash: null };
      }
      const value = parse(record);
      if (value.id !== id || value.workspaceId !== workspaceId || !prior.target || prior.head !== record.record_hash ||
          record.signature === "unsigned" || !record.signature) throw damaged();
      return { prior, value, hash: record.record_hash };
    } catch { throw damaged(); }
  }

  function read(): Snapshot<T> {
    return withWorkspaceRecordPublicationLock(root, location, current);
  }

  async function replace(previous: Snapshot<T>, body: T, now: number, beforePublish: () => void) {
    const value = parse(body);
    if (value.id !== id || value.workspaceId !== workspaceId) throw damaged();
    const publication = await prepareWorkspaceRecordAsync(root, location, id, value, now, previous.prior, { beforePublish });
    return withWorkspaceRecordPublicationLock(root, location, () => {
      if (current().hash !== previous.hash) throw damaged();
      const record = publication.publish();
      const saved = current();
      if (!saved.value || saved.hash !== record.record_hash) throw damaged();
      return { value: saved.value, hash: saved.hash };
    });
  }

  return { read, replace, workspaceId };
}
