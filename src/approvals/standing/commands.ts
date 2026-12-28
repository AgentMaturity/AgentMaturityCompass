/**
 * "Yes, and commands without asking in this chat": what has to hold beside the rules for each single command, which grant.ts
 * reads. The one owner of a folder gives this yes at a question about a command, for their own chat alone. All of it is read
 * anew for each command, and what AMC cannot read counts as a reason to ask.
 */
import { evidenceWithOpenedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../../ledger/ledger.js";
import { askRefusal } from "../../rules/commandQuestions.js";
import { readNativeSessionEvents } from "../../session/readNativeSessionEvents.js";
import { ordinaryWorkspace } from "../../studio/regulatedWorkspace.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import type { EvidenceEvent } from "../../types.js";
import { browserPerson } from "../../you/aboutYouPerson.js";
import type { ApprovalRequestRecord } from "../approvalSchemas.js";
import { ownsAlone, type SmallChangesGiver } from "./smallChanges.js";

export const REGULATED = "This folder is for regulated work, so AMC asks each time.";
const ONE_OWNER = "Only the one owner of a folder can let the commands of a chat run.";
const OWN_CHAT = "This counts only in a chat of your own.";
const UNREAD_RULES = "AMC could not check the rules of this folder, so it asks each time.";
const HOME_OPEN = "Commands can still read the rest of your home folder, so AMC asks each time.";
const BY_ITSELF = "Nobody pressed for this message now, so AMC asks before its commands.";

/** The folder and the person: an ordinary folder with one owner, and this is the owner. */
export function commandsStand(workspace: string, giver: SmallChangesGiver): string | null {
  return !ordinaryWorkspace(workspace) ? REGULATED : ownsAlone(workspace, giver) ? null : ONE_OWNER;
}

/** Why this person cannot let the commands of this chat run now, or null. */
export function commandsHereRefusal(workspace: string, request: ApprovalRequestRecord, sessionId: string, giver: SmallChangesGiver): string | null {
  try { return commandsStand(workspace, giver) ?? refusalHere(workspace, request, sessionId, giver); } catch { return UNREAD_RULES; }
}
function refusalHere(workspace: string, { intentId, initiator }: ApprovalRequestRecord, sessionId: string, giver: SmallChangesGiver): string | null {
  if (giver.userId === null || (giver.authentication === "terminal" ? initiator : browserPerson(initiator)) !== giver.userId) return OWN_CHAT;
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
  if (!signatureValid || config === null) return UNREAD_RULES;
  // On Linux the rest of the home folder is always closed for a command in the fence.
  const fence = findToolDefinition(config, "bash")?.nativeSandbox, homeOpen = process.platform === "darwin" && fence?.remote === undefined && fence?.homeReading !== "closed";
  return askRefusal(workspace, config) ?? (homeOpen ? HOME_OPEN : personAsked(workspace, sessionId, intentId) ? null : BY_ITSELF);
}

/** How the number of each row begins that says that a message went out by itself: one that waited, or one that comes again. */
const WENT = "ops-chat_message_went_by_itself";
/** The row of the first message of a chat names no chat, because the chat has no record yet. */
const BEFORE_FIRST_MS = 60_000;

/**
 * Whether a person sent the message that the AI works on now, and the question is about a step of the AI or a check of that
 * answer. A goal goes on by itself, and its checks have a kind of their own. In doubt it is not so.
 */
function personAsked(workspace: string, sessionId: string, intentId: string): boolean {
  const told = (row: EvidenceEvent): Record<string, unknown> => JSON.parse(evidenceWithOpenedMetadata(workspace, row).meta_json) as Record<string, unknown>;
  try {
    const rows = readNativeSessionEvents(workspace, sessionId), of = (type: string) => rows.filter((row) => row.event_type === type);
    const step = of("approval/request").map(told).find(({ approvalId }) => approvalId === intentId)?.["toolCallId"];
    if (typeof step !== "string" || !(of("tool/call").some((row) => told(row)["toolCallId"] === step)
      || of("audit").map(told).some(({ kind, phase, callId }) => (kind === "native-validation" || kind === "native-verify-baseline") && phase === "check-start" && callId === step))) return false;
    const ended = of("turn/end").at(-1)?.ts, ledger = openLedger(workspace, { readonly: true });
    try {
      const went = ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id > ? AND session_id < ? AND event_type = 'audit' AND ts >= ?")
        .all(`${WENT}-`, `${WENT}.`, ended ?? rows[0]!.ts - BEFORE_FIRST_MS) as EvidenceEvent[];
      return !went.map(told).some(({ subjectId }) => subjectId === undefined ? ended === undefined : subjectId === sessionId);
    } finally { ledger.close(); }
  } catch { return false; }
}
