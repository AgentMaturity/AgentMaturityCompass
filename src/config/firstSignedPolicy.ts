import { lstatSync } from "node:fs";
import { merkleCurrentRootPath, merkleCurrentRootSigPath, merkleRootsPath } from "../transparency/merklePaths.js";
import { transparencyLogPath, transparencySealPath, transparencySealSigPath } from "../transparency/logChain.js";
import { captureReceiptOwnerPredecessor } from "../transparency/asyncWorkspaceAppend.js";

/** A missing file can be a broken installation. Never seed defaults over an
 * orphaned member, a previous signing entry or history we cannot verify. */
export function firstPolicyAvailable(workspace: string, path: string, priorEvents: readonly string[]): boolean {
  try {
    const present = (file: string) => lstatSync(file, { throwIfNoEntry: false }) !== undefined;
    if (present(path) || present(path + ".sig")) return false;
    if (![transparencyLogPath(workspace), transparencySealPath(workspace), transparencySealSigPath(workspace)].some(present))
      return ![merkleCurrentRootPath(workspace), merkleCurrentRootSigPath(workspace), merkleRootsPath(workspace)].some(present);
    const history = captureReceiptOwnerPredecessor(workspace);
    return history.signedRootLeafCount === history.entries.length && !history.entries.some(row => priorEvents.includes(row.type));
  } catch { return false; }
}

/** Setup holds a signed pair until its exact signing event is covered by a signed root. */
export function hasPolicyReceipt(workspace: string, type: string, id: string, digest: string): boolean {
  const history = captureReceiptOwnerPredecessor(workspace);
  return history.entries.some((row, index) => index < history.signedRootLeafCount && row.type === type
    && row.artifact.kind === "policy" && row.artifact.id === id && row.artifact.sha256 === digest);
}
