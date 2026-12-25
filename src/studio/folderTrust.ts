/**
 * "Trust it or only look" (docs/WORKSPACE_TRUST.md): what this folder brings along, the folders that this computer
 * trusts, and an owner's yes or its end. The same list and the same check as `amc trust workspace`
 * (src/security/workspaceTrust.ts). AMC signs a row before the list changes; the row holds no path.
 */
import { workspaceScope } from "../keys/highWater.js";
import { getMode } from "../mode/mode.js";
import { folderGatedContent, type FolderItem } from "../security/folderTrustPrompt.js";
import { folderContentVerdict, noteFolderInitialisedWithoutConsent, revokeWorkspaceTrust, suppliedTrustConsent, trustedFolders, trustWorkspace, workspaceTrustVerdict } from "../security/workspaceTrust.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { agentMarker } from "../vault/operatorContext.js";
import { folderState, type FolderState } from "../workspaces/knownFolders.js";
import { changedMeanwhile, StepRefusal, type LocalOwner } from "./localOwner.js";
import { writeStudioAuditEventAsync } from "./studioAudit.js";

export const NOTHING = "Nothing was changed.";
const DAMAGED = "AMC cannot read its list of trusted folders. Type this in a terminal, then trust the folder again: amc trust workspace --repair-store";

export interface FolderCard {
  /** ask: nobody trusted the folder. changed: its signed rules or keys are other ones since the yes. unreadable: AMC cannot tell. */
  readonly state: "ask" | "changed" | "trusted" | "unreadable";
  /** There is something to decide: things that stay out until then, or signed rules without which no chat starts. */
  readonly asks: boolean;
  /** Its signed rules count only after the yes, so no chat starts before it. */
  readonly blocks: boolean;
  readonly items: readonly FolderItem[];
  /** False: AMC could not list everything. */
  readonly complete: boolean;
  /** Of what stands here. The yes names it. */
  readonly digest: string;
  readonly words: string | null;
}

export function folderCard(workspace: string): FolderCard {
  const { items, complete, digest } = folderGatedContent(workspace), verdict = workspaceTrustVerdict(workspace), content = folderContentVerdict(workspace);
  const blocks = verdict.state === "first-use" || verdict.state === "changed";
  const unreadable = verdict.state === "refused" || (!content.loaded && content.reason === "store-unreadable");
  const state = unreadable ? "unreadable" : verdict.state === "changed" ? "changed" : blocks || !content.loaded ? "ask" : "trusted";
  return { state, blocks, items, complete, asks: unreadable || (state !== "trusted" && (blocks || items.length > 0 || !complete)),
    digest: sha256Hex(canonicalize({ digest, surface: blocks ? verdict.surface : null })),
    words: !unreadable ? null : trustedFolders() === null ? DAMAGED : "AMC cannot read the keys of this folder. Type this in a terminal to see why: amc doctor" };
}

interface KnownFolder { readonly id: string; readonly path: string; /** Null for a folder that counts as trusted because AMC was set up in it. */ readonly since: string | null; readonly here: boolean }
export interface FolderList { readonly here: FolderCard & { readonly path: string }; readonly folders: readonly (KnownFolder & FolderState)[]; /** The page may start AMC in a folder of the list. The Mac app starts its folders itself, with its own checks. */ readonly starts: boolean }

/** The list with the AMC that runs in each folder. */
export async function folderList(workspace: string): Promise<FolderList> {
  const { here, folders } = knownFolders(workspace);
  return { here, starts: process.env.AMC_STUDIO_DESKTOP !== "1", folders: await Promise.all(folders.map(async (one) => ({ ...one, ...(one.here ? { state: "running" as const, address: null, command: null } : await folderState(one.path)) }))) };
}

export function knownFolders(workspace: string): { readonly here: FolderList["here"]; readonly folders: readonly KnownFolder[] } {
  const here = workspaceScope(workspace), card = folderCard(workspace), listed = trustedFolders() ?? [];
  const known = listed.map(({ scope, folder, since }) => ({ id: scope, path: folder, since, here: scope === here }));
  return { here: { ...card, path: workspace }, folders: [...known.filter((one) => one.here),
    ...(card.state === "trusted" && !known.some((one) => one.here) ? [{ id: here, path: workspace, since: null, here: true }] : []), ...known.filter((one) => !one.here)] };
}

/** An AI never decides about trust, and no list is written that AMC could not read. */
export function mayDecide(workspace: string): void {
  if (agentMarker() !== null || getMode(workspace) === "agent") throw new StepRefusal(403, "FOLDER_AGENT", `An AI's program runs AMC here, so nobody can decide about folders. ${NOTHING}`);
  if (trustedFolders() === null) throw new StepRefusal(409, "FOLDER_LIST_DAMAGED", `${DAMAGED}`);
}

/** The password, the signed row, then the list. A row of its own says when the list could not be written. */
async function decide(workspace: string, owner: LocalOwner, password: string, ready: () => { readonly folder: string; readonly content?: string }, trusted: boolean, current: () => boolean, change: () => void): Promise<boolean> {
  ready(); // what stands in the way costs no try
  await owner.confirm(password, { about: "a trusted folder", nothing: NOTHING });
  if (!current()) return false;
  const what = ready();
  const row = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM", payload: { by: "page", user: owner.userId, username: owner.username, trusted, ...what } });
  await row(trusted ? "FOLDER_TRUSTED" : "FOLDER_TRUST_ENDED");
  try { change(); } catch {
    await row("FOLDER_TRUST_NOT_CHANGED");
    throw new StepRefusal(409, "FOLDER_NOT_SAVED", `AMC could not write its list of trusted folders. ${NOTHING}`);
  }
  return true;
}

/** Only for the folder that this AMC works in: nobody read here what another one brings. */
export async function trustThisFolder(workspace: string, { digest, password }: { readonly digest: string; readonly password: string }, owner: LocalOwner, current: () => boolean): Promise<FolderCard | null> {
  const ready = (): { folder: string; content: string } => {
    mayDecide(workspace);
    const card = folderCard(workspace);
    if (card.state === "unreadable") throw new StepRefusal(409, "FOLDER_UNREADABLE", card.words!);
    if (card.digest !== digest) throw changedMeanwhile("FOLDER_MOVED");
    return { folder: workspaceScope(workspace), content: card.digest };
  };
  return await decide(workspace, owner, password, ready, true, current, () => { trustWorkspace(workspace, "command"); }) ? folderCard(workspace) : null;
}

export async function endFolderTrust(workspace: string, { id, password }: { readonly id: string; readonly password: string }, owner: LocalOwner, current: () => boolean): Promise<FolderList | null> {
  let path = "";
  const ready = (): { folder: string } => {
    mayDecide(workspace);
    const folder = knownFolders(workspace).folders.find((one) => one.id === id);
    if (folder === undefined) throw changedMeanwhile("FOLDER_MOVED");
    // Such an AMC would write the yes again at the next chat.
    if (folder.here && suppliedTrustConsent(undefined) !== null) throw new StepRefusal(409, "FOLDER_SET_BY_START", `This AMC was started with AMC_TRUST_WORKSPACE=1, which trusts the folder each time. Start it without that. ${NOTHING}`);
    path = folder.path;
    return { folder: id };
  };
  // Also noted, or a folder that AMC was set up in would go on counting as trusted without a record.
  return await decide(workspace, owner, password, ready, false, current, () => { noteFolderInitialisedWithoutConsent(path); revokeWorkspaceTrust(path); }) ? folderList(workspace) : null;
}
