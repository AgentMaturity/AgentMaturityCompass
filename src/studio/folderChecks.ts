/** The checks of a folder on the page Changes: the list, one check at a time, and "Find checks for this project" (src/toolhub/personChecks.ts). */
import { appendOpsAuditEvent } from "../ops/audit.js";
import { rewindActor } from "../session/sessionRewindApply.js";
import { ChecksWriteRefused, suggestChecks, writeSuggestedChecks, type CheckSuggestion } from "../toolhub/checkSuggestions.js";
import { personChecks, runPersonCheck, type CheckResult, type PersonChecks } from "../toolhub/personChecks.js";
import { sha256Hex } from "../utils/hash.js";
import { stillWorking } from "./chatChanges.js";
import { changedMeanwhile, StepRefusal, type LocalOwner } from "./localOwner.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { busy } from "./putFilesBack.js";

const NOTHING = "No check was started.", NOT_SAVED = "Nothing was saved.";
interface FoundCheck { readonly id: string; readonly command: string; /** What the project puts behind this name now. Shown only. */ readonly script: string | null; readonly from: string; /** Why no form ticks it beforehand. */ readonly note?: string }
export interface FolderChecks extends PersonChecks {
  /** What AMC finds in the files of the project, while no check is set. The commands are AMC's own. */
  readonly found: readonly FoundCheck[];
  /** Stands for what was found. The yes names it. */
  readonly mark: string;
}

/** Only those that the rules of the folder let the shell run. */
const usable = (workspace: string): readonly CheckSuggestion[] => suggestChecks(workspace).suggestions.filter(({ preflight }) => preflight?.ok === true);
const markOf = (found: readonly CheckSuggestion[]): string => sha256Hex(JSON.stringify(found));

export function folderChecks(workspace: string): FolderChecks {
  const now = personChecks(workspace), found = now.checks.length > 0 || now.problem !== null ? [] : usable(workspace);
  return { ...now, mark: markOf(found), found: found.map(({ id, command, source, note, shownPre, shownScript, shownPost }) => ({ id, command, from: source, ...(note === undefined ? {} : { note }), script: [shownPre, shownScript, shownPost].filter(Boolean).join(" && ") || null })) };
}

/** Whether a person can press "Run my checks" here and see one start. */
export function hasChecks(workspace: string): boolean {
  const { checks, problem } = personChecks(workspace);
  return checks.length > 0 && problem === null;
}

async function alone<T>(workspace: string, nothing: string, work: () => Promise<T>): Promise<T> {
  if (busy.has(workspace)) throw new StepRefusal(409, "CHANGES_BUSY", `AMC works on these files already. Wait a moment. ${nothing}`);
  busy.add(workspace);
  try { return await work(); } finally { busy.delete(workspace); }
}
const assertQuiet = (chat: NativeTaskDescriptor, nothing: string): void => {
  if (stillWorking(chat)) throw new StepRefusal(409, "CHANGES_WORKING", `The AI is still working in this folder. Stop it first. ${nothing}`);
};

/** `signal` ends the check when the person presses Stop or closes the page. */
export async function runCheck(workspace: string, chat: NativeTaskDescriptor, choice: { readonly check: string; readonly rules: string }, owner: LocalOwner, signal: AbortSignal): Promise<CheckResult> {
  assertQuiet(chat, NOTHING);
  if (chat.sessionId === null) throw new StepRefusal(409, "CHANGES_NONE", "This chat has no answer yet.");
  return alone(workspace, NOTHING, () => runPersonCheck({ workspace, sessionId: chat.sessionId!, signal }, { id: choice.check, rules: choice.rules }, owner));
}

/** Puts chosen checks into the signed rules. From then on AMC also runs them after an answer that changed files. */
export async function addChecks(workspace: string, chat: () => NativeTaskDescriptor, choice: { readonly ids: readonly string[]; readonly mark: string; readonly password: string }, owner: LocalOwner, current: () => boolean): Promise<FolderChecks | null> {
  return alone(workspace, NOT_SAVED, async () => {
    const chosen = (): readonly CheckSuggestion[] => {
      assertQuiet(chat(), NOT_SAVED);
      const found = personChecks(workspace).checks.length > 0 ? [] : usable(workspace), picked = found.filter(({ id }) => choice.ids.includes(id));
      if (markOf(found) !== choice.mark || picked.length !== choice.ids.length) throw changedMeanwhile("CHANGES_MOVED");
      return picked;
    };
    chosen();
    await owner.confirm(choice.password, { about: "adding checks to the rules of a folder", nothing: NOT_SAVED });
    if (!current()) return null;
    const picked = chosen(), by = rewindActor(owner); // read again: the password took a moment
    try { await writeSuggestedChecks(workspace, picked); } catch (error) {
      if (!(error instanceof ChecksWriteRefused)) throw error;
      throw new StepRefusal(409, "CHANGES_NOT_SAVED", `AMC could not write the rules of this folder. ${NOT_SAVED} Try it in a terminal: amc tools checks suggest --write`);
    }
    const now = folderChecks(workspace);
    appendOpsAuditEvent({ workspace, auditType: "CHECKS_ADDED_BY_PERSON", subjectId: "tools.afterEdits.checks", payload: { by, username: by.user, checks: picked.map(({ id }) => id), rulesSha256: now.rules } });
    return now;
  });
}
