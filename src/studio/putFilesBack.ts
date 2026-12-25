/**
 * "Put my files back" on the page Changes: the files of one answer go back to what they held before it, or only the chosen
 * ones. The same signed rows and the same checks as `amc session rewind` (src/session/sessionRewind.ts). An owner decides,
 * with the password, after seeing the list.
 */
import { getMode } from "../mode/mode.js";
import { planSessionRewind, SessionRewindRefused, type RewindConflictReason, type RewindPlan } from "../session/sessionRewind.js";
import { executeSessionRewindBesideOthers } from "../session/sessionRewindApply.js";
import { filesToPutBack, stillWorking } from "./chatChanges.js";
import { changedMeanwhile, StepRefusal, type LocalOwner } from "./localOwner.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";

const NOTHING = "No file was changed.";
/** Why a file stays, for the page and the terminal chat. */
export const STAYS: Readonly<Record<RewindConflictReason, string>> = {
  "changed-since": "It changed after this answer, by you or by a program. It stays as it is.",
  "other-session": "Another chat changed it afterwards. It stays as it is.",
  "symlink-or-protected": "The rules of this folder close it, or it is a link now. It stays as it is.",
  "too-large": "It was too large to keep a copy. It stays as it is.",
  "not-stored": "AMC kept no copy of it. It stays as it is.",
  "no-pre-image": "AMC has no copy of it any more. It stays as it is.",
  "protected-data": "AMC keeps no copies while protected data is on. It stays as it is."
};
const STOPPED: Partial<Record<SessionRewindRefused["code"], string>> = {
  LIVE_WRITER: `Another chat of this folder is open. Close it there, then try again. ${NOTHING}`,
  NOT_FOUND: "AMC could not find this chat. Open the chat list again.",
  PRE_IMAGE: `AMC could not read a copy that it kept. ${NOTHING} Try again.`,
  PLATFORM: `AMC cannot put files back on Windows yet. ${NOTHING}`
};

function refused(error: unknown, chat: NativeTaskDescriptor): unknown {
  if (!(error instanceof SessionRewindRefused)) return error;
  if (error.code === "LIVE_WRITER" && error.openSessionId === chat.sessionId) return new StepRefusal(409, "CHANGES_LIVE_WRITER", `This chat is still open, perhaps in a terminal or in another window. Close it there, then try again. ${NOTHING}`);
  return new StepRefusal(error.code === "NOT_FOUND" ? 404 : 409, `CHANGES_${error.code}`, STOPPED[error.code] ?? `AMC could not check the record of this chat. ${NOTHING}`);
}

export interface PutBackList {
  readonly files: readonly {
    readonly path: string;
    /** back: the earlier text comes back; again: a removed file comes back; gone: the chat made it, so it goes; already: nothing to do. */
    readonly what: "back" | "again" | "gone" | "already";
    /** Later answers of this chat that changed the file too. What they wrote goes as well. */
    readonly later: readonly number[];
  }[];
  readonly stays: readonly { readonly path: string; readonly why: string }[];
  /** Commands and other steps since then. What they changed stays. */
  readonly otherSteps: number;
  /** The newest row of the record that this list was made from. The yes names it. */
  readonly head: string;
}
const WHAT = { restore: "back", recreate: "again", remove: "gone", already: "already" } as const;

function planFor(workspace: string, chat: NativeTaskDescriptor, message: number | undefined, onward = false, chosen?: readonly string[]): { plan: RewindPlan; later: ReadonlyMap<string, readonly number[]> } {
  if (getMode(workspace) === "agent") throw new StepRefusal(403, "CHANGES_AGENT_MODE", `This folder is in agent mode, so nobody puts files back here. ${NOTHING}`);
  if (stillWorking(chat)) throw new StepRefusal(409, "CHANGES_WORKING", "The AI is still working. Stop it first.");
  const { toTurn, files } = filesToPutBack(workspace, chat, message, onward), later = new Map(files.map((file) => [file.path, file.later]));
  if (files.length === 0) throw new StepRefusal(409, "CHANGES_NONE", "This answer changed no file with the file tools of AMC.");
  if (chosen?.some((path) => !later.has(path))) throw changedMeanwhile("CHANGES_MOVED");
  try { return { plan: planSessionRewind(workspace, chat.sessionId!, toTurn, null, chosen ?? [...later.keys()]), later }; } catch (error) { throw refused(error, chat); }
}

export function putBackList(workspace: string, chat: NativeTaskDescriptor, message?: number, onward?: boolean): PutBackList {
  const { plan, later } = planFor(workspace, chat, message, onward);
  return { files: plan.files.map(({ path, action }) => ({ path, what: WHAT[action], later: later.get(path)! })),
    stays: plan.conflicts.map(({ path, reason }) => ({ path, why: STAYS[reason] })), otherSteps: plan.uncoveredCalls, head: plan.parentHeadEventHash };
}

export interface PutBackChoice { readonly answer?: number | undefined; /** Also the files that only later answers changed: the folder as it was before that question. */ readonly onward?: boolean | undefined; readonly files: readonly string[]; readonly head: string; readonly password: string }
export interface PutBackDone { readonly files: readonly { readonly path: string; readonly done: boolean }[]; readonly record: string }

/** One at a time in a folder: two of them would each find the other's files changed. A commit from the page waits too. */
export const busy = new Set<string>();

/** The yes counts for the list that the person saw. Planned first, so what stands in the way costs no try; then the password, the signed row and the files. */
export async function putFilesBack(workspace: string, chat: () => NativeTaskDescriptor, choice: PutBackChoice, owner: LocalOwner, current: () => boolean): Promise<PutBackDone | null> {
  if (busy.has(workspace)) throw new StepRefusal(409, "CHANGES_BUSY", `AMC works on these files already. Wait a moment. ${NOTHING}`);
  busy.add(workspace);
  try {
    const plan = (): RewindPlan => {
      const { plan: now } = planFor(workspace, chat(), choice.answer, choice.onward, choice.files);
      if (now.parentHeadEventHash !== choice.head || now.conflicts.length > 0) throw changedMeanwhile("CHANGES_MOVED");
      return now;
    };
    plan();
    await owner.confirm(choice.password, { about: "putting files back", nothing: NOTHING });
    if (!current()) return null;
    // Planned again: the password took a moment, and an AI may have begun to work.
    const { results, finishedEventId } = await executeSessionRewindBesideOthers(plan(), owner);
    return { files: results.map(({ path, status }) => ({ path, done: status !== "failed" })), record: finishedEventId };
  } catch (error) { throw refused(error, chat()); } finally { busy.delete(workspace); }
}
