import { projectTurnChecks } from "../agent/turnVerification.js";
import { personAnswered } from "../evidence/recordStrength.js";
import { readEventPayload } from "../session/eventPayload.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { fileChangesOf } from "../tools/toolEvidence.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

/** This many names of files stand in the receipt. */
const NAMES = 5;
const count = (many: number, one: string): string => `${many} ${one}${many === 1 ? "" : "s"}`;
const times = (many: number): string => many === 0 ? "never" : many === 1 ? "once" : `${many} times`;

const metaOf = (event: EvidenceEvent): Record<string, unknown> => { try { return JSON.parse(event.meta_json) as Record<string, unknown>; } catch { return {}; } };

/** The files that a step changed, as AMC recorded them. Null when AMC cannot read that. */
function filesOf(workspace: string, event: EvidenceEvent): readonly string[] | null {
  const read = readEventPayload(workspace, event);
  if (read.status !== "ok" || sha256Hex(read.bytes) !== event.payload_sha256) return null;
  try { return fileChangesOf(JSON.parse(read.bytes.toString("utf8")) as Record<string, unknown>).map(change => change.path); } catch { return null; }
}

/** What the check after the last change says. Nothing when no action can have changed a file. */
function lastCheck(events: readonly EvidenceEvent[]): string | null {
  const last = projectTurnChecks(events).filter(row => row.status !== "no-changes").at(-1);
  return last === undefined ? null : last.status === "changed-and-checked-pass" ? "the check after the last change passed"
    : last.status === "changed-and-checked-fail" ? "the check after the last change failed" : "no check ran after the last change";
}

/**
 * What the AI did in this chat and who agreed to it, in one line, read from the checked record. Null when it used no tools.
 * It says what was recorded, never that the work is right. A copy tells of its own steps, not of those of the chat before it.
 * Throws when AMC cannot check the record.
 */
function chatReceipt(workspace: string, sessionId: string): string | null {
  const { events } = loadSessionEventHistory({ workspace, sessionId }), files = new Set<string>();
  let steps = 0, commands = 0, helpers = 0, failed = 0, denied = 0, yes = 0, no = 0, brokeOff = 0, unread = 0;
  for (const event of events) {
    const meta = metaOf(event);
    if (event.event_type === "turn/end" && meta.reason !== "complete") brokeOff += 1;
    if (event.event_type === "approval/answer" && personAnswered(meta)) { if (meta.answer === "allow") yes += 1; else no += 1; }
    if (event.event_type !== "audit" || !/^TOOL_CALL_(ALLOWED|FAILED|DENIED)$/.test(String(meta.auditType))) continue;
    steps += 1;
    if (meta.auditType === "TOOL_CALL_DENIED") { denied += 1; continue; }
    if (meta.auditType === "TOOL_CALL_FAILED") failed += 1;
    if (meta.effectiveMode === "SIMULATE") continue;
    if (meta.toolName === "bash" || meta.toolName === "job_start") commands += 1;
    if (meta.toolName === "delegate") helpers += 1;
    const changed = filesOf(workspace, event);
    if (changed === null) unread += 1; else changed.forEach(path => files.add(path));
  }
  if (steps === 0) return null;
  const names = [...files].slice(0, NAMES).map(escapeTerminalControls), refused = Math.max(0, denied - no);
  return [files.size === 0 ? "no file changed by the file tools" : `${count(files.size, "file")} changed: ${names.join(", ")}${files.size > NAMES ? ` and ${files.size - NAMES} more` : ""}`,
    ...(unread === 0 ? [] : [`AMC could not read what ${count(unread, "step")} changed`]),
    ...(commands === 0 ? [] : [`${count(commands, "command")} ran, and commands can change files too`]),
    ...(helpers === 0 ? [] : [`a helper worked ${times(helpers)}, with a record of its own`]),
    yes + no === 0 ? "nobody was asked for a yes" : `a person said yes ${times(yes)} and no ${times(no)}`,
    ...(refused === 0 ? [] : [`AMC refused ${count(refused, "step")}`]),
    ...(failed === 0 ? [] : [`${count(failed, "step")} failed`]),
    ...(brokeOff === 0 ? [] : [`${count(brokeOff, "answer")} broke off`]),
    ...[lastCheck(events)].filter(line => line !== null),
    "/export makes a page that anybody with AMC can check"].join(" · ");
}

/** The receipt; null without steps; a sentence for a record that AMC cannot check. */
export function receiptOf(workspace: string, sessionId: string): string | null {
  try { return chatReceipt(workspace, sessionId); }
  catch { return "AMC could not check the record, so there is no receipt. See amc session verify."; }
}
