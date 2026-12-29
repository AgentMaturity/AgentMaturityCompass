import { projectTurnChecks } from "../agent/turnVerification.js";
import { personAnswered } from "../evidence/recordStrength.js";
import { askedHosts } from "../session/askedHosts.js";
import { copyOfRows } from "../session/chatCopyRow.js";
import { ON_CHAT_YES } from "../session/approvalEventMeta.js";
import { readEventPayload } from "../session/eventPayload.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { lookedOnly } from "../session/sessionRewind.js";
import { leftAndBack, otherStepsIn } from "../session/sessionRewindChanges.js";
import { nameInChat } from "../toolhub/copyPlaces.js";
import { PLAN_READY_AUDIT } from "../tools/builtin/planExitTool.js";
import { fileChangesOf } from "../tools/toolEvidence.js";
import type { FileChange } from "../tools/toolTypes.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { commandEnds, simulatedCall } from "./nativeInteractiveResults.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

/** This many names of files stand in the receipt. */
const NAMES = 5;
const count = (many: number, one: string): string => `${many} ${one}${many === 1 ? "" : "s"}`;
const times = (many: number): string => many === 1 ? "once" : `${many} times`;

const metaOf = (event: EvidenceEvent): Record<string, unknown> => { try { return JSON.parse(event.meta_json) as Record<string, unknown>; } catch { return {}; } };

/** What a step did to files, as AMC recorded it. Null when AMC cannot read that. */
function changesOfStep(workspace: string, event: EvidenceEvent): readonly FileChange[] | null {
  const read = readEventPayload(workspace, event);
  if (read.status !== "ok" || sha256Hex(read.bytes) !== event.payload_sha256) return null;
  try { return fileChangesOf(JSON.parse(read.bytes.toString("utf8")) as Record<string, unknown>); } catch { return null; }
}

/** Stands behind the count when a step ran whose changes AMC does not see. */
export const NOT_COUNTED = " (not counting commands and helpers)";
/** What became of the files of a chat, in the same words for /recap, /receipt and /exit. */
export function fileWords(touched: ReadonlyMap<string, readonly FileChange[]>, withNames: boolean): string[] {
  const { changed, back } = leftAndBack(touched);
  const names = (paths: readonly string[]): string => !withNames ? "" : `: ${paths.slice(0, NAMES).map(escapeTerminalControls).join(", ")}${paths.length > NAMES ? ` and ${paths.length - NAMES} more` : ""}`;
  return [...(changed.length === 0 ? [] : [`${count(changed.length, "file")} changed${names(changed)}`]),
    ...(back.length === 0 ? [] : [`${back.length === 1 ? "1 file is as it was" : `${back.length} files are as they were`} before this chat${names(back)}`])];
}

/** What the check after the last change says. Nothing when no action can have changed a file. */
function lastCheck(events: readonly EvidenceEvent[]): string | null {
  const last = projectTurnChecks(events).filter(row => row.status !== "no-changes").at(-1);
  return last === undefined ? null : last.status === "changed-and-checked-pass" ? "the check after the last change passed"
    : last.status === "changed-and-checked-fail" ? "the check after the last change failed" : "no check ran after the last change";
}

/**
 * What the AI did in this chat and who agreed to it, in one line, read from the checked record. Null when it used no tools and asked nobody.
 * It says what was recorded, never that the work is right. A copy tells of its own steps, not of those of the chat before it.
 * Throws when AMC cannot check the record.
 */
function chatReceipt(workspace: string, sessionId: string, leaving: boolean): string | null {
  const { events } = loadSessionEventHistory({ workspace, sessionId }), files = new Map<string, FileChange[]>();
  const looks = lookedOnly(events), ends = commandEnds(workspace), failing = new Set<unknown>(), copy = copyOfRows(events);
  let steps = 0, commands = 0, looked = 0, helpers = 0, failed = 0, refused = 0, others = 0, simulated = 0, yes = 0, no = 0, onChatYes = 0, unanswered = 0, notAsked = 0, brokeOff = 0, unread = 0, handedPlan = false;
  for (const event of events) {
    const meta = metaOf(event);
    // Its result stands behind the row that calls it failed, and a step from another chat has no such row. A search that found nothing is no failed step.
    if (meta.auditType === "TOOL_CALL_FAILED") failing.add(meta.callId);
    if (ends(event)?.fine === true && failing.delete(meta.toolCallId)) failed -= 1;
    // An answer that ends with a plan for the person did not break off.
    if (event.event_type === "turn/start") handedPlan = false;
    if (meta.auditType === PLAN_READY_AUDIT) handedPlan = true;
    if (event.event_type === "turn/end" && meta.reason !== "complete" && !(meta.reason === "blocked" && handedPlan)) brokeOff += 1;
    if (event.event_type === "approval/answer" && personAnswered(meta)) {
      if (meta.reason === ON_CHAT_YES) onChatYes += 1; else if (meta.answer === "allow") yes += 1; else no += 1;
    }
    // Only a question that was put to somebody has a request of its own. Without one, AMC refused the step at once.
    if (event.event_type === "approval/answer" && meta.answer === "unavailable") { if (typeof meta.approvalRequestId === "string") unanswered += 1; else notAsked += 1; }
    if (event.event_type !== "audit" || !/^TOOL_CALL_(ALLOWED|FAILED|DENIED)$/.test(String(meta.auditType))) continue;
    steps += 1;
    if (meta.auditType === "TOOL_CALL_DENIED") { if (meta.denialStage !== "approval") refused += 1; continue; }
    if (meta.auditType === "TOOL_CALL_FAILED") failed += 1;
    if (simulatedCall(meta) !== null) { simulated += 1; continue; }
    if (looks.has(meta.callId)) looked += 1; else if (meta.toolName === "bash" || meta.toolName === "job_start") commands += 1;
    if (meta.toolName === "delegate") helpers += 1;
    const changed = changesOfStep(workspace, event);
    if (changed === null) unread += 1; else for (const change of changed) { const name = nameInChat(copy, change.path); files.set(name, [...files.get(name) ?? [], change]); }
    if (changed?.length === 0 && meta.auditType === "TOOL_CALL_ALLOWED" && !["bash", "job_start", "delegate"].includes(String(meta.toolName))) others += 1;
  }
  if (steps + yes + no + unanswered + notAsked === 0) return null;
  const hosts = askedHosts(events), left = fileWords(files, true);
  const answers = [yes && `yes ${times(yes)}`, no && `no ${times(no)}`].filter(Boolean).join(" and ");
  return [...(left.length > 0 ? left : [`no file changed${otherStepsIn(events) > 0 ? NOT_COUNTED : ""}`]),
    ...(copy === undefined || left.length === 0 ? [] : [`all of it in ${copy}, a copy of the folder`]),
    ...(unread === 0 ? [] : [`AMC could not read what ${count(unread, "step")} changed`]),
    ...(commands === 0 ? [] : [`${count(commands, "command")} ran, and commands can change files too`]),
    ...(looked === 0 ? [] : [`${count(looked, "command")} only looked`]),
    ...(helpers === 0 ? [] : [`a helper worked ${times(helpers)}, with a record of its own`]),
    ...(others === 0 ? [] : [`${count(others, "other step")}`]),
    ...(simulated === 0 ? [] : [`${count(simulated, "step")} only simulated`]),
    ...(answers ? [`a person said ${answers}`] : unanswered + onChatYes + notAsked === 0 ? [helpers === 0 ? "nobody was asked for a yes" : "the chat itself asked nobody for a yes"] : []),
    ...(onChatYes === 0 ? [] : [`${count(onChatYes, "step")} ran on a yes for the whole chat`]),
    ...(unanswered === 0 ? [] : [`the AI got no answer to ${count(unanswered, "question")}`]),
    ...(notAsked === 0 ? [] : [`AMC did not do ${count(notAsked, "step")} that needed a yes, and asked nobody`]),
    ...(refused === 0 ? [] : [`AMC refused ${count(refused, "step")}`]),
    ...(failed === 0 ? [] : [`${count(failed, "step")} failed`]),
    ...(brokeOff === 0 ? [] : [`${count(brokeOff, "answer")} broke off`]),
    ...[lastCheck(events)].filter(line => line !== null),
    ...(hosts.length === 0 ? [] : [`the questions went to ${hosts.map(escapeTerminalControls).join(", ")}`]),
    ...(leaving ? [] : ["/export makes a page that anybody with AMC can check"])].join(" · ");
}

/** The receipt; null without steps and questions; a sentence for a record that AMC cannot check. `leaving`: the chat is over, so its commands are not named. */
export function receiptOf(workspace: string, sessionId: string, leaving = false): string | null {
  try { return chatReceipt(workspace, sessionId, leaving); }
  catch { return "AMC could not check the record, so there is no receipt. To see why, type: amc session check"; }
}
