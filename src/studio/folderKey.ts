/**
 * The key that signs the records of this folder, for an owner at the page: what stands there now, and the owner's word that it is
 * the right one. The same step as `amc trust pin-monitor` (src/trust/monitorPin.ts), with the owner's password in the place of the
 * terminal. AMC never confirms a key by itself: the page shows the fingerprint, and the yes names it.
 */
import { hostname } from "node:os";
import { getMode } from "../mode/mode.js";
import { monitorPinStatus, pinMonitorKey, type MonitorPinStatus } from "../trust/monitorPin.js";
import { agentMarker } from "../vault/operatorContext.js";
import { vaultExists, vaultStatus } from "../vault/vault.js";
import { folderCard } from "./folderTrust.js";
import { changedMeanwhile, StepRefusal, type LocalOwner } from "./localOwner.js";
import { writeStudioAuditEventAsync } from "./studioAudit.js";

export const KEY_NOTHING = "The key was not confirmed.";
const LOOK = "Look at it in a terminal in this folder: amc trust pin-monitor --status";

export interface FolderKey {
  /** open: nobody confirmed it yet. refused: this computer has a reason not to take it. */
  readonly state: "confirmed" | "open" | "refused";
  readonly fingerprint: string | null;
  /** What a person can do when the page cannot do it. */
  readonly words: string | null;
}
export interface ConfirmedKey extends FolderKey {
  /** The file that renews the word in a year, when AMC made it now. */
  readonly renewWith: string | null;
}

export function folderKey(workspace: string): FolderKey {
  let status: MonitorPinStatus;
  try { status = monitorPinStatus(workspace); }
  catch { return { state: "refused", fingerprint: null, words: "AMC cannot read the key of this folder. Type this in a terminal to see why: amc doctor" }; }
  const { fingerprint, pinned, admission } = status;
  if (pinned) return { state: "confirmed", fingerprint, words: null };
  // Taken back, run out, or a list that AMC cannot read: somebody decided that, or something is wrong. No page passes over it.
  return admission === "not-pinned" ? { state: "open", fingerprint, words: null } : { state: "refused", fingerprint, words: `This computer does not accept the key of this folder. ${LOOK}` };
}

/** Null when the sign-in ended while AMC looked at the password. */
export async function confirmFolderKey(workspace: string, { fingerprint, password }: { readonly fingerprint: string; readonly password: string }, owner: LocalOwner, current: () => boolean): Promise<ConfirmedKey | null> {
  const ready = (): void => {
    if (agentMarker() !== null || getMode(workspace) === "agent") throw new StepRefusal(403, "FOLDER_AGENT", `An AI's program runs AMC here, so nobody can confirm a key. ${KEY_NOTHING}`);
    const key = folderKey(workspace);
    if (key.state === "refused") throw new StepRefusal(409, "FOLDER_KEY_REFUSED", key.words!);
    if (key.state === "confirmed" || key.fingerprint !== fingerprint) throw changedMeanwhile("FOLDER_MOVED");
    if (folderCard(workspace).asks) throw new StepRefusal(409, "FOLDER_NOT_TRUSTED", `First decide if you trust this folder, on the page Folders. ${KEY_NOTHING}`);
    if (vaultExists(workspace) && !vaultStatus(workspace).unlocked) throw new StepRefusal(409, "FOLDER_LOCKED", `The words of this folder are locked, so AMC cannot check its records first. Type amc vault unlock in a terminal. ${KEY_NOTHING}`);
  };
  ready(); // what stands in the way costs no try
  await owner.confirm(password, { about: "the key of this folder", nothing: KEY_NOTHING });
  if (!current()) return null;
  ready();
  const said = { by: "page", user: owner.userId, username: owner.username, fingerprint };
  await writeStudioAuditEventAsync({ workspace, auditType: "MONITOR_KEY_CONFIRMED_BY_OWNER", severity: "MEDIUM", payload: said });
  ready();
  try {
    // ponytail: the check of the whole record runs in this process and holds it for that time. Give it to the worker of the record check when folders get large.
    const { createdRootKey } = await pinMonitorKey(workspace, { factor: { user: owner.username, host: hostname(), how: "owner-password", checked: "owner sign-in at this computer, password typed for this step, fingerprint shown" } });
    return { ...folderKey(workspace), renewWith: createdRootKey };
  } catch {
    await writeStudioAuditEventAsync({ workspace, auditType: "MONITOR_KEY_NOT_CONFIRMED", severity: "MEDIUM", payload: said });
    throw new StepRefusal(409, "FOLDER_KEY_REFUSED", `AMC checked the records of this folder with this key and could not finish. ${KEY_NOTHING} The terminal says why: amc trust pin-monitor`);
  }
}
