/** How the records of a workspace lie on the disk, for the settings page (docs/BACKUPS.md). It reads, and makes a new key. */
import { statSync } from "node:fs";
import { join } from "node:path";
import { protectedLedgerEnabled } from "../ledger/encryption/protectedProfile.js";
import { ledgerFullFsync, ledgerSynchronousMode } from "../ledger/ledgerDurability.js";
import { readPostgresChainId } from "../persistence/postgres/postgresSessionEventStore.js";
import { blobKeyRotateCliAsync } from "../storage/blobs/blobCli.js";
import { loadCurrentBlobKey, verifyBlobCurrentKeySignature } from "../storage/blobs/blobKeys.js";
import { StepRefusal } from "../studio/localOwner.js";
import { vaultStatus } from "../vault/vault.js";
import { loadOpsPolicy } from "./policy.js";

export interface Locks {
  readonly words: boolean; readonly notes: boolean;
  /** Null before the first word was locked. `trusted` is false when the signature of the key's data does not check out. */
  readonly key: { readonly madeTs: number; readonly trusted: boolean } | null;
  readonly keyDays: number;
  readonly powerCut: boolean;
  readonly place: "here" | "database";
  readonly outsideTs: number | null;
}

export function locksOf(workspace: string): Locks {
  const { encryption } = loadOpsPolicy(workspace).opsPolicy, all = protectedLedgerEnabled(workspace);
  const signed = verifyBlobCurrentKeySignature(workspace), sync = ledgerSynchronousMode();
  return {
    words: all || encryption.blobEncryptionEnabled, notes: all || encryption.ledgerEncryptionEnabled === true,
    key: signed.reason === "blob key metadata missing" ? null : { madeTs: signed.valid ? loadCurrentBlobKey(workspace).createdTs : 0, trusted: signed.valid },
    keyDays: encryption.keyRotationDays,
    powerCut: ledgerFullFsync(workspace) && (sync === "FULL" || sync === "EXTRA"),
    place: readPostgresChainId(workspace) === null ? "here" : "database",
    outsideTs: statSync(join(workspace, ".amc", "archive", "worm", "worm-export-index.json"), { throwIfNoEntry: false })?.mtimeMs ?? null
  };
}

/** New words get the new key. The older keys stay in the key store, so nothing that is there becomes unreadable. */
export async function newWordsKey(workspace: string): Promise<void> {
  if (process.env.AMC_NO_SIGN === "1" || !vaultStatus(workspace).unlocked)
    throw new StepRefusal(409, "VAULT_LOCKED", "AMC is locked or may not sign now. An owner opens it with the passphrase. There is no new key.");
  try { await blobKeyRotateCliAsync(workspace); }
  catch { throw new StepRefusal(409, "KEY_UNSURE", "AMC could not finish the new key. Look at the day of the key here, and run amc blobs key rotate in a terminal to read why."); }
}
