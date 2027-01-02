/**
 * "Do not delete" on the settings page (docs/BACKUPS.md): the signed register of legal holds, in the words and with the
 * steps of a person. Every deletion in AMC asks that register (src/residency/deletionGate.ts); nothing here decides it.
 */
import { listVerifiedUsers } from "../../auth/authApi.js";
import { issueScopedLegalHold, LegalHoldRegistryError, LOCAL_TENANT, readLegalHoldRegistry, releaseScopedLegalHold } from "../../residency/legalHoldRegistry.js";
import type { LegalHoldV1 } from "../../residency/types.js";
import { chatsOfPerson } from "../../studio/closedChatWords.js";
import { StepRefusal } from "../../studio/localOwner.js";
import { cannotSign, earlierParts } from "../../studio/nativeTaskDelete.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../../studio/nativeTaskDescriptors.js";
import { nativeTaskNames } from "../../studio/nativeTaskNames.js";
import { appendOpsAuditEvent } from "../audit.js";

const NOTHING = "Nothing was changed.";
const MOST_CHATS = 100;
interface Person { readonly userId: string; readonly username: string }
/** Two owners can have had one name, so the signed line also says which account it was. */
const signedAs = ({ userId, username }: Person): string => `${username} (${userId})`;

/** The signed reason codes of the register mean nothing to a person, and all of them have the same way out. */
function readable<T>(work: () => T): T {
  try { return work(); }
  catch (error) {
    if (!(error instanceof LegalHoldRegistryError)) throw error;
    throw new StepRefusal(409, "HOLDS_UNREADABLE", `AMC cannot read the signed list of what must not be deleted, so it deletes nothing. Run amc legal-hold --init in a terminal to see why. ${NOTHING}`);
  }
}

/** The owner's own chats that hold a record, the newest first. Other people's chats are not named here. */
function ownChats(workspace: string, { userId }: Person) {
  const descriptors = new NativeTaskDescriptors(workspace);
  return { descriptors, mine: chatsOfPerson(descriptors, userId) };
}
const sessionsOf = (mine: readonly NativeTaskDescriptor[], chat: NativeTaskDescriptor): string[] =>
  [...new Set([chat, ...earlierParts(mine, chat.taskId)].flatMap(part => part.sessionId ?? []))];

export interface HoldCard {
  readonly id: string; readonly reason: string; readonly by: string; readonly sinceTs: number; readonly untilTs: number | null;
  /** The name of the chat, null for everything here, or a sentence when it is something that this page did not make. */
  readonly what: { readonly kind: "everything" } | { readonly kind: "chat"; readonly name: string } | { readonly kind: "part" };
}

export function holdsFor(workspace: string, person: Person): { holds: HoldCard[]; unknown: number; chats: { number: string; name: string }[] } {
  const { holds, unverifiedLegacy } = readable(() => readLegalHoldRegistry(workspace)), now = Date.now();
  const { descriptors, mine } = ownChats(workspace, person), names = nativeTaskNames(workspace, descriptors);
  const active = holds.filter(hold => hold.active && (hold.expiresTs === null || hold.expiresTs > now)).sort((a, b) => b.issuedTs - a.issuedTs);
  const held = new Map(active.map(hold => [hold.holdId, mine.find(chat => chat.sessionId !== null && hold.scope.sessionIds.includes(chat.sessionId))]));
  const offered = mine.filter(chat => chat.sessionId !== null && chat.continuedBy === undefined).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MOST_CHATS);
  const entries = new Map([...offered, ...[...held.values()].filter(chat => chat !== undefined)].map(descriptor => [descriptor.taskId, { descriptor }]));
  names.look([...entries.values()]);
  const nameOf = (chat: NativeTaskDescriptor): string => names.title(entries.get(chat.taskId)!);
  const what = ({ holdId, scope }: LegalHoldV1): HoldCard["what"] => {
    const chat = held.get(holdId);
    if (chat) return { kind: "chat", name: nameOf(chat) };
    return scope.sessionIds.length + scope.dataKinds.length + scope.workspaceIds.length === 0 ? { kind: "everything" } : { kind: "part" };
  };
  return {
    holds: active.map(hold => ({ id: hold.holdId, reason: hold.reason, by: hold.issuedBy.replace(/ \([^()]*\)$/, ""), sinceTs: hold.issuedTs, untilTs: hold.expiresTs, what: what(hold) })),
    unknown: unverifiedLegacy.length,
    chats: offered.map(chat => ({ number: chat.taskId, name: nameOf(chat) }))
  };
}

function assertCanSign(workspace: string): void {
  if (cannotSign(workspace)) throw new StepRefusal(409, "CANNOT_SIGN", `AMC is locked or may not sign now. An owner opens it with the passphrase. ${NOTHING}`);
}

/** From now on nothing here, or nothing of one chat, can be deleted. The reason stands in the signed register and in no other record. */
export function placeHold(workspace: string, person: Person, wish: { readonly reason: string; readonly chat?: string }): void {
  assertCanSign(workspace);
  let sessionIds: string[] = [];
  if (wish.chat !== undefined) {
    const { mine } = ownChats(workspace, person), chat = mine.find(one => one.taskId === wish.chat);
    if (chat) sessionIds = sessionsOf(mine, chat);
    if (sessionIds.length === 0) throw new StepRefusal(404, "CHAT_NOT_FOUND", `This chat is not in your list, or nothing was said in it yet. ${NOTHING}`);
  }
  const { holdId } = readable(() => issueScopedLegalHold({ workspace, reason: wish.reason, issuedBy: signedAs(person),
    scope: { tenantId: readLegalHoldRegistry(workspace).identity?.tenantId ?? LOCAL_TENANT, workspaceIds: [], sessionIds, dataKinds: [] } }));
  appendOpsAuditEvent({ workspace, auditType: "LEGAL_HOLD_PLACED", payload: { holdId, of: wish.chat === undefined ? "everything" : "chat", ownerUserId: person.userId } });
}

/** Whoever placed it cannot end it as long as this workspace has another owner. */
export function assertMayEnd(workspace: string, person: Person, holdId: string): void {
  assertCanSign(workspace);
  const hold = readable(() => readLegalHoldRegistry(workspace)).holds.find(one => one.holdId === holdId && one.active);
  if (!hold) throw new StepRefusal(404, "HOLD_NOT_FOUND", "This one has ended already. Open the page again.");
  const others = listVerifiedUsers(workspace).users.filter(user => user.status === "ACTIVE" && user.roles.includes("OWNER") && user.userId !== person.userId);
  if (others.length > 0 && hold.issuedBy.endsWith(`(${person.userId})`))
    throw new StepRefusal(409, "OTHER_OWNER_ENDS", `You placed this one, so another owner has to end it: ${others.map(user => user.username).join(", ")}. ${NOTHING}`);
}

export function endHold(workspace: string, person: Person, holdId: string): void {
  assertMayEnd(workspace, person, holdId);
  if (!readable(() => releaseScopedLegalHold(workspace, holdId))) throw new StepRefusal(404, "HOLD_NOT_FOUND", "This one has ended already. Open the page again.");
  appendOpsAuditEvent({ workspace, auditType: "LEGAL_HOLD_ENDED", severity: "HIGH", payload: { holdId, ownerUserId: person.userId } });
}
