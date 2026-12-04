import { join } from "node:path";
import { realpathSync } from "node:fs";
import { z } from "zod";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { readSignedControlJournal } from "../lifecycle/signedControlJournal.js";
import {
  captureSignedControlJournalAppend,
  retryOnControlJournalConflict,
} from "../lifecycle/signedControlJournalAsync.js";
import { physicalPathWithMissingSuffix } from "../utils/pathSafety.js";

const kind = "remote-case-admissions" as const;
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const reservations = z
  .array(z.strictObject({ profile: hex, requestId: hex }))
  .max(4096);

function journalConfig(workspace: string) {
  const root = realpathSync(workspace);
  const journalDir = join(root, ".amc", kind);
  if (physicalPathWithMissingSuffix(journalDir) !== journalDir)
    throw new Error("Remote admissions journal path changed.");
  return {
    workspace: root,
    journalDir,
    controlKind: kind,
    parsePayload: (raw: unknown) => reservations.parse(raw),
  };
}

function withAdmissionLock<T>(workspace: string, operation: () => T): T {
  return withControlFileLock({ root: join(workspace, ".amc"), name: kind, operation });
}

// Both status and dispatch can be the first caller after an interrupted publication.
// The caller holds the admission lock while the journal authenticates and recovers its pending checkpoint.
function recoverAdmissions(workspace: string) {
  return readSignedControlJournal({
    ...journalConfig(workspace),
    recoverPendingPublication: true,
  });
}

export function remoteCaseWasReserved(
  workspace: string,
  profile: string,
  requestId: string
) {
  const root = journalConfig(workspace).workspace;
  return withAdmissionLock(root, () =>
    recoverAdmissions(root).payload?.some(
      (row) => row.profile === profile && row.requestId === requestId
    ) ?? false
  );
}

/** Reserve before transport. Removing a local receipt cannot release an approved request or reset its profile limit. */
export async function reserveRemoteCase(
  workspace: string,
  profile: string,
  requestId: string,
  limit: number,
  check: () => void
) {
  const root = realpathSync(workspace);
  const journalDir = join(root, ".amc", kind);
  const ensureCurrent = () => {
    check();
    if (physicalPathWithMissingSuffix(journalDir) !== journalDir)
      throw new Error("Remote admissions journal path changed.");
  };
  const config = journalConfig(workspace);
  return retryOnControlJournalConflict(async () => {
    const captured = withAdmissionLock(root, () => {
      ensureCurrent();
      const head = recoverAdmissions(root);
      const prior = head.payload ?? [];
      if (prior.some((row) => row.requestId === requestId)) return null;
      if (
        prior.length >= 4096 ||
        prior.filter((row) => row.profile === profile).length >= limit
      )
        throw new Error("The signed endpoint request budget is exhausted.");
      return captureSignedControlJournalAppend({
        ...config,
        previous: head,
        payload: [...prior, { profile, requestId }],
      });
    });
    if (!captured) return false;
    const prepared = await captured.prepare(ensureCurrent);
    withAdmissionLock(root, () => {
      ensureCurrent();
      prepared.publish();
    });
    return true;
  });
}
