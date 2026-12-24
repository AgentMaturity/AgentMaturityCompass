/**
 * A private chat: its words go when the person ends it (nativeTaskDelete.ts). That it is private stands in its signed
 * record from the start, because it decides what AMC deletes. Where AMC could not keep that promise, it says so before the
 * first message. Nothing here deletes anything: a person presses "End it".
 */
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { loadOpsPolicy, privateChatsAllowed } from "../ops/policy.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { sessionPayloadCap } from "../session/sessionPayloadCap.js";
import type { ChatAi } from "../settings/chatSettings.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { cannotSign, isHeld, keptDays } from "./nativeTaskDelete.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

type Settings = Pick<NativeTaskDescriptor, "settings">;
export const isPrivate = (chat: Settings | undefined): boolean => chat?.settings?.["chat.private"] === true;

const refuse = (code: string, message: string): never => { throw new NativeTaskServiceError(code, 409, message); };
const KEPT = "The rules of this folder keep every chat, so there are no private chats here.";

function assertRulesAllowIt(workspace: string): void {
  if (!privateChatsAllowed(workspace)) refuse("PRIVATE_OFF", "The owner of this folder allows no private chats.");
  let kept: boolean, readable: boolean;
  try {
    kept = regulatedLeaseProfile(workspace).regulated || keptDays(workspace) > 0 || isHeld(workspace);
    readable = !loadOpsPolicy(workspace).opsPolicy.encryption.blobEncryptionEnabled;
  } catch { return refuse("PRIVATE_RULES_UNKNOWN", "AMC cannot read how long the rules of this folder keep chats, so it began no private chat."); }
  if (kept) refuse("PRIVATE_KEPT", KEPT);
  if (readable) refuse("PRIVATE_NOT_LOCKED", "This folder keeps the words of its chats in files without a lock, and AMC cannot take those out yet. So there are no private chats here.");
}

/** Every reason that AMC knows before the first message. Gives the settings back, for the record of the new chat. */
export function checkedPrivate<S extends Settings>(workspace: string, principalId: string, ai: ChatAi, chosen: S): S {
  if (!isPrivate(chosen)) return chosen;
  if (browserPerson(principalId) === null) refuse("PRIVATE_ACCOUNT", "A private chat needs an account of your own on this computer. AMC signs who ended it.");
  if (ai.tools === "workspace") refuse("PRIVATE_FOLDER", "A private chat cannot work in a folder, because AMC keeps the record of that work.");
  if (ai.tools !== "none") refuse("PRIVATE_WEB", "A private chat cannot use the web, because AMC keeps the record of that work.");
  if (ai.provider.startsWith("gemini")) refuse("PRIVATE_GEMINI", "AMC keeps answers of Gemini in its signed record. A private chat cannot use Gemini yet.");
  if (resolveSessionStoreBackend(workspace) !== "sqlite") refuse("PRIVATE_STORE", "This folder keeps its chats in files or in a shared database. AMC cannot delete a single chat there, so there are no private chats here.");
  if (cannotSign(workspace)) refuse("PRIVATE_NO_SIGN", "AMC cannot sign in this folder now, so it could not end a private chat. It began none.");
  assertRulesAllowIt(workspace);
  return chosen;
}

/** A larger input stands in its own locked file behind a signed row, and AMC cannot take that one out. */
export function assertPrivateInput(workspace: string, chat: Settings, bytes: number): void {
  if (isPrivate(chat) && bytes > sessionPayloadCap(workspace)) throw new NativeTaskServiceError("PRIVATE_TOO_LARGE", 413,
    "This is too large for a private chat, because AMC could not take it out again. Send less at once, or use an ordinary chat.");
}
