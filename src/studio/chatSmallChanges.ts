/**
 * "Small changes without a question" for a chat before its AI asks for one. A person chooses it in the menu of the message
 * box, for a new chat or for one that runs. The signed yes names this chat and this person (src/approvals/standing/grant.ts).
 * It counts only for whoever may say yes to such a change alone, once an owner allowed it for the folder.
 */
import { endYesesOfChat, giveSmallChangesAhead, smallChangesAheadRefusal, StandingRefusal } from "../approvals/standing/grant.js";
import type { StandingYes } from "../approvals/standing/record.js";
import { activeUserRecord } from "../auth/authApi.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { waysHere } from "./chatWay.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError, type NativeTaskActor } from "./nativeTaskTypes.js";

type Actor = Pick<NativeTaskActor, "principalId" | "agentId">;

/** The account behind the browser, or null: neither the administrator token nor the demo gives a yes for later. */
function giverOf(workspace: string, principalId: string): StandingYes["givenBy"] | null {
  const id = browserPerson(principalId), person = id === null ? null : activeUserRecord(workspace, id);
  return person === null || person.roles.length === 0 ? null : { userId: person.userId, username: person.username, roles: person.roles, authentication: "authenticated" };
}

function refusalHere(workspace: string, { principalId, agentId }: Actor): string | null {
  const giver = giverOf(workspace, principalId);
  if (giver === null) return "Sign in with your own account first.";
  return waysHere(workspace, agentId).includes("ask-all") ? smallChangesAheadRefusal(workspace, giver) : "The rules of this folder ask before every step.";
}

/** For the menu: whether this person can choose it now, or the reason. */
export const smallChangesHere = (workspace: string, actor: Actor): { readonly smallChanges: true } | { readonly noSmallChanges: string } => {
  const why = refusalHere(workspace, actor);
  return why === null ? { smallChanges: true } : { noSmallChanges: why };
};

/** Before a new chat is written down: a choice that cannot count starts nothing. */
export function assertSmallChanges(workspace: string, actor: Actor, wanted: true | undefined): void {
  const why = wanted === undefined ? null : refusalHere(workspace, actor);
  if (why !== null) throw new NativeTaskServiceError("SMALL_CHANGES_REFUSED", 409, `${why} Nothing was sent.`);
}

/** The yes for this chat, which has a record by now. */
export async function letSmallChangesRun(workspace: string, actor: Actor, { sessionId, agentId, principalId, tools, detached, trial, closed, way, wayBefore, approvalMode }: NativeTaskDescriptor): Promise<StandingYes> {
  const refuse = (words: string): never => { throw new StandingRefusal(words); };
  const giver = giverOf(workspace, actor.principalId) ?? refuse("Sign in with your own account first.");
  if (sessionId === null || principalId !== actor.principalId || agentId !== actor.agentId || closed) return refuse("This chat is not open, or it is not yours.");
  if (tools !== "workspace" || detached || trial) return refuse("Only a chat with a folder, with you beside it, can change files without a question.");
  if (approvalMode !== "default" || way === "ask-all" || wayBefore !== undefined) return refuse("This chat asks before every step. Choose “Ask as usual” and send a message first.");
  return giveSmallChangesAhead(workspace, { sessionId, agentId }, giver);
}

/** The same for a chat that runs, by its number in the record. */
export async function letSmallChangesRunIn(workspace: string, principalId: string, sessionId: string): Promise<StandingYes> {
  const chat = [...new NativeTaskDescriptors(workspace).scan()].find((one) => one.sessionId === sessionId && one.principalId === principalId);
  if (chat === undefined) throw new StandingRefusal("This chat is not open, or it is not yours.");
  return letSmallChangesRun(workspace, { principalId, agentId: chat.agentId }, chat);
}

/** Every yes that was given for this chat ends now, each with its row in the record. `principalId`: whoever ends it, by the choice to be asked before everything or because the chat takes no more messages. */
export async function endYesesHere(workspace: string, { sessionId, principalId }: Pick<NativeTaskDescriptor, "sessionId" | "principalId">): Promise<void> {
  if (sessionId !== null) await endYesesOfChat(workspace, sessionId, activeUserRecord(workspace, browserPerson(principalId) ?? "")?.username ?? principalId);
}
