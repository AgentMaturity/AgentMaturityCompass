/**
 * "Commit my change" for the page, the terminal chat and `amc session commit`: what the person sees first, and the commit
 * after the yes. AMC signs a row before Git starts and one with the result. Both name the person, the number of files and,
 * at the end, the commit. They hold no message, no path and no address.
 */
import { getMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { isContextSnapshot } from "../prompt/assembly/interpolate.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import { turnOf, wordsOf } from "../session/sessionRewind.js";
import { rewindActor, type SignedInOwner } from "../session/sessionRewindApply.js";
import { chatHistory, filesOfAnswer, filesTouched } from "../session/sessionRewindChanges.js";
import { settingsOf } from "../settings/settingsStore.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { nameInChat } from "./copyPlaces.js";
import { GitRefused } from "./fencedGit.js";
import { assertCanCommit, claimsACheck, COMMIT_PROBLEMS, commitList, commitWords, inPlainWords, makeCommit, NAME_COMMANDS, NO_CLAIM, NO_COMMIT, UNSURE, type CommitFile, type PersonName } from "./personCommit.js";

const LONGEST_FIRST_LINE = 72;

export interface CommitPlan {
  /** `mine`: this chat changed it. */
  readonly files: readonly (CommitFile & { readonly mine: boolean })[];
  readonly more: boolean;
  readonly who: PersonName | null;
  readonly hooks: boolean;
  /** What stands in the way, and commands that help. */
  readonly problem: { readonly words: string; readonly commands: readonly string[]; /** The person can make the same commit in a terminal. */ readonly byHand: boolean } | null;
  /** A first line for the message: the last question of the chat. */
  readonly first: string;
  /** The lines that AMC puts at the end. */
  readonly end: string;
}

/** The first line of the last question that changed something is what the person asked for. */
function firstLine(workspace: string, rows: ReturnType<typeof chatHistory>, turn: number): string {
  const words = rows.filter((row) => row.event_type === "user/message" && turnOf(row) === turn).map((row) => wordsOf(workspace, row)).find((text) => !isContextSnapshot(text)) ?? "";
  const line = redactSecrets(words, () => "…").redacted.split("\n").map((one) => one.replace(/\p{Cc}/gu, " ").trim()).find(Boolean) ?? "";
  if (line.length <= LONGEST_FIRST_LINE) return line;
  const cut = line.slice(0, LONGEST_FIRST_LINE - 1), space = cut.lastIndexOf(" ");
  return `${space > LONGEST_FIRST_LINE / 2 ? cut.slice(0, space) : cut}…`;
}

/** The last turn that changed a file. */
const lastChange = (workspace: string, rows: ReturnType<typeof chatHistory>): number => Math.max(0, ...[...filesTouched(workspace, rows).values()].flat().map(({ row }) => turnOf(row)));

/** What the person asked for: the first line of the last question of this chat that changed a file. */
export function askedFor(workspace: string, sessionId: string): string {
  const rows = chatHistory(workspace, sessionId);
  return firstLine(workspace, rows, lastChange(workspace, rows));
}

export interface CommitPlace {
  readonly workspace: string;
  /** The chat in the record. */
  readonly sessionId: string;
  /** Whose settings count (src/you/aboutYouPerson.ts). */
  readonly person: string | null;
  /** The copy of the folder that the chat works in. The commit goes on its branch. */
  readonly folderCopy?: string | undefined;
  /** For tests. */
  readonly backend?: SandboxBackend;
}

const linesOf = ({ workspace, sessionId, person }: CommitPlace) => {
  const mine = settingsOf(person, { workspace });
  return { line: mine.get("code.commit-line").trim(), record: mine.get("code.commit-record") ? sessionId : undefined };
};
const listOf = ({ workspace, folderCopy: copy, backend }: CommitPlace, first: ReadonlySet<string>) => commitList(workspace, { first, copy, ...(backend && { backend }) });
/** The files that this chat changed, as Git calls them where the chat works. */
const mineOf = ({ workspace, folderCopy }: CommitPlace, rows: ReturnType<typeof chatHistory>): ReadonlySet<string> => new Set(filesOfAnswer(workspace, rows, null).map(({ path }) => nameInChat(folderCopy, path)));
const AGENT_MODE = `This folder is in agent mode, so nobody makes a commit here. ${NO_COMMIT}`;
const inWords = (error: unknown): unknown => error instanceof GitRefused ? new GitRefused(inPlainWords(error)) : error;

const DID = { new: "Add", changed: "Change", removed: "Remove" } as const;
/** The words for a commit before the person changes them: what they asked for, and what happened to each file. The page writes the same (console/assets/changes/commit.js). */
export const suggestedWords = (first: string, files: readonly Pick<CommitFile, "path" | "kind">[]): string => {
  const list = files.map(({ path, kind }) => `${DID[kind]} ${path}`);
  return first === "" && list.length === 1 ? list[0]! : [first || "Change some files", list.map((line) => `- ${line}`).join("\n")].join("\n\n");
};

export async function commitPlan(place: CommitPlace): Promise<CommitPlan> {
  const { workspace, sessionId } = place;
  if (getMode(workspace) === "agent") throw new GitRefused(AGENT_MODE);
  const rows = chatHistory(workspace, sessionId), mine = mineOf(place, rows);
  const { files, more, who, hooks, problem } = await listOf(place, mine).catch((error: unknown) => { throw inWords(error); });
  const { line, record } = linesOf(place), claims = claimsACheck(line);
  return { files: files.map((file) => ({ ...file, mine: mine.has(file.path) })), more, who, hooks,
    problem: problem !== null ? { words: COMMIT_PROBLEMS[problem], commands: problem === "NO_NAME" ? NAME_COMMANDS : [], byHand: problem === "SIGNS" || problem === "ABOVE" }
      : claims ? { words: `${NO_CLAIM} Change it in Settings under "Line in your commits".`, commands: [], byHand: false } : null,
    first: firstLine(workspace, rows, lastChange(workspace, rows)),
    end: claims ? "" : [line, record === undefined ? "" : `AMC-Record: ${record}`].filter(Boolean).join("\n") };
}

export interface CommitWish { readonly files: readonly { readonly path: string; readonly mark: string }[]; readonly message: string }
export interface CommitDone { /** Null when the commit is there and Git did not say its number. */ readonly commit: string | null; readonly files: number; /** Null when the commit is there and AMC could not write its last row. */ readonly record: string | null }

/** `yes` asks the person, after everything was checked once. When it says no, nothing happens and the answer is null. */
export async function commitChange(place: CommitPlace, { files, message }: CommitWish, owner: SignedInOwner | undefined, yes: () => Promise<boolean>): Promise<CommitDone | null> {
  const { workspace, sessionId, folderCopy, backend } = place;
  if (getMode(workspace) === "agent") throw new GitRefused(AGENT_MODE);
  const mine = mineOf(place, chatHistory(workspace, sessionId));
  const by = rewindActor(owner), { line, record } = linesOf(place), choice = { files, words: commitWords(message, { line, record }) };
  try {
    assertCanCommit(await listOf(place, mine), choice);
    if (!await yes()) return null;
    // Read again: the yes took a moment.
    const list = await listOf(place, mine);
    assertCanCommit(list, choice);
    const row = (auditType: string, more: Record<string, unknown> = {}): string => appendOpsAuditEvent({ workspace, auditType, subjectId: sessionId,
      payload: { by, username: by.user, files: files.length, line: line !== "", record: record !== undefined, ...(folderCopy && { folderCopy }), ...more } }).eventId;
    const intendedEventId = row("COMMIT_INTENDED");
    const commit = await makeCommit(workspace, list, choice, { copy: folderCopy, ...(backend && { backend }) }).catch((error: unknown) => {
      // When Git did not say, only the first row stands: a commit was meant.
      if (!(error instanceof GitRefused && error.message === UNSURE)) row("COMMIT_NOT_MADE", { intendedEventId });
      throw error;
    });
    let done: string | null = null;
    try { done = row("COMMIT_BY_PERSON", { commit, intendedEventId }); } catch { /* The commit is there, and the first row names the person. The answer says that this row is missing. */ }
    return { commit, files: files.length, record: done };
  } catch (error) { throw inWords(error); }
}
