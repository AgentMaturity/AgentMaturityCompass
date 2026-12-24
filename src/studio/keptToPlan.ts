/**
 * "Kept to the plan?": which files the work of a chat changed, and which of them the plan had named. It only compares
 * names, without an AI, and it only reads signed rows. It never says whether the work is good.
 *
 * The plan of a piece of work is the last plan before the first answer that was allowed to change something. When the
 * person changed the words of the plan, the words of the person count. A later plan with its own work is compared with
 * its own files, so each file is held against the plan that stood when it was changed.
 */
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { projectSessionUpdates } from "../acp/acpProjection.js";
import { readEventPayload } from "../session/eventPayload.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import { fileChangesOf } from "../tools/toolEvidence.js";
import type { EvidenceEvent } from "../types.js";
import { handedIn } from "./handedOver.js";

export interface KeptToPlan {
  /** The changed files that the plan names, and the ones that it does not name. */
  readonly named: readonly string[];
  readonly outside: readonly string[];
  /** Files that were changed before there was a plan. They are not compared. */
  readonly before: readonly string[];
  /** Commands are only counted: what they changed is not in the list of files. */
  readonly commands: number;
}
export interface KeptView extends KeptToPlan { readonly line: string }
/** The record does not hold what was signed, or a part of it is gone. */
export class PlanUnreadable extends Error { constructor() { super("AMC could not check the record of this chat, so it compares nothing."); this.name = "PlanUnreadable"; } }

/** What was said in each answer: the words of the person before it, and the words of the AI. */
export type Said = Map<number, { person: string; ai: string }>;
/** Takes one update of `projectSessionUpdates` with its row. */
export function keepSaid(said: Said, update: { readonly sessionUpdate: string; readonly content?: unknown }, source: EvidenceEvent): void {
  const who = update.sessionUpdate === "user_message_chunk" ? "person" : update.sessionUpdate === "agent_message_chunk" ? "ai" : null;
  const turn = extractEnvelope(source.meta_json)?.turn, text = (update.content as { text?: unknown } | undefined)?.text;
  if (who === null || !turn || typeof text !== "string" || !text) return;
  const now = said.get(turn) ?? { person: "", ai: "" };
  said.set(turn, { ...now, [who]: now[who] ? `${now[who]}\n\n${text}` : text });
}

/** The message that carries a plan of its own: "Do it" after Edit, and "Do it in a new chat" (chat/planEdit.js). */
const OWN_PLAN = /^Do this plan(?:\. I changed it)?:\n\n([\s\S]+)$/;
const FILE_TOOLS = new Set(["fs.write", "fs.edit", "apply_patch"]), COMMANDS = new Set(["bash", "job_start", "terminal_send"]);
const metaOf = (row: EvidenceEvent): Record<string, unknown> => JSON.parse(row.meta_json) as Record<string, unknown>;

/** Whether the text names a file ("src/app.ts", its name alone) or, with a slash at the end, one of its folders. */
function stands(text: string, path: string): boolean {
  const last = /[^/]+\/?$/.exec(path)?.[0] ?? path;
  for (let at = text.indexOf(last); at >= 0; at = text.indexOf(last, at + 1)) {
    if (/^(?:[\p{L}\p{N}_@/-]|\.[\p{L}\p{N}_])/u.test(text.slice(at + last.length))) continue; // a longer name goes on here
    // The path as the plan writes it: "app/index.js" is a file of "src/app", and "lib/index.js" is another file.
    const written = `${/[\p{L}\p{N}_@./-]*$/u.exec(text.slice(Math.max(0, at - 512), at))?.[0] ?? ""}${last}`.replace(/^(?:\.\/)+/, "");
    if (written === path || `/${path}`.endsWith(`/${written}`) || written.endsWith(`/${path}`)) return true;
  }
  return false;
}
const names = (plan: string, path: string): boolean => {
  const folders = path.split("/").slice(0, -1).map((_, at, all) => `${all.slice(0, at + 1).join("/")}/`);
  return [path, ...folders].some((one) => stands(plan, one));
};

// ponytail: reads the same rows as `changesIn` of src/session/sessionRewind.ts, which is closed to other files here; use `sessionChanges` of src/session/sessionRewindChanges.ts once it is on this line.
function changedIn(workspace: string, row: EvidenceEvent): string[] {
  const read = readEventPayload(workspace, row);
  if (read.status !== "ok") throw new PlanUnreadable();
  try { return fileChangesOf(JSON.parse(read.bytes.toString("utf8")) as Record<string, unknown>).map(({ path }) => path); } catch { throw new PlanUnreadable(); }
}

/** `null`: no plan in this chat, or no work after it. The rows are the opened rows of one session, in their order. */
export function keptToPlan(workspace: string, rows: readonly EvidenceEvent[], said: Said): KeptToPlan | null {
  const turns = new Map<number, EvidenceEvent[]>();
  for (const row of rows) {
    const turn = extractEnvelope(row.meta_json)?.turn;
    if (turn && (row.event_type === "audit" || row.event_type === "turn/end")) turns.set(turn, [...(turns.get(turn) ?? []), row]);
  }
  const own = (turn: number) => OWN_PLAN.exec(said.get(turn)?.person ?? "")?.[1];
  const planned = (list: readonly EvidenceEvent[]) => list.some((row) => row.event_type === "audit" && metaOf(row).auditType === "NATIVE_PLAN_MODE");
  if (![...turns].some(([turn, list]) => own(turn) !== undefined || planned(list))) return null; // the usual chat ends here, and nothing was read
  const files = new Map<string, "named" | "outside" | "before">();
  let plan: string | undefined, next: string | undefined, commands = 0;
  for (const [turn, list] of [...turns].sort(([one], [two]) => one - two)) {
    if (planned(list)) { // this answer only read
      const reason = list.filter((row) => row.event_type === "turn/end").map((row) => readTurnEndMeta(row.meta_json)?.reason).at(-1);
      const handed = handedIn(workspace, list, { turn, reason: reason ?? null });
      if (handed?.kind !== "plan") continue;
      next = handed.text ?? (reason === "complete" ? said.get(turn)?.ai : undefined);
      if (!next) throw new PlanUnreadable();
      continue;
    }
    plan = own(turn) ?? next ?? plan;
    next = undefined;
    for (const row of list) {
      const { auditType, toolName } = metaOf(row);
      if (auditType !== "TOOL_CALL_ALLOWED" && auditType !== "TOOL_CALL_FAILED") continue;
      if (plan !== undefined && COMMANDS.has(String(toolName)) && metaOf(row).effectiveMode !== "SIMULATE") commands += 1;
      if (!FILE_TOOLS.has(String(toolName))) continue;
      for (const path of changedIn(workspace, row)) {
        // A file that was once outside a plan stays there. One that was changed before the plan is compared once the work after the plan changes it too.
        if (files.get(path) !== "outside") files.set(path, plan === undefined ? "before" : names(plan, path) ? "named" : "outside");
      }
    }
  }
  if (plan === undefined) return null;
  const all = (kind: string) => [...files].filter(([, is]) => is === kind).map(([path]) => path).sort();
  return { named: all("named"), outside: all("outside"), before: all("before"), commands };
}

/** The same for `amc session plan`. `undefined`: no chat with this name. */
export function sessionKeptToPlan(workspace: string, sessionId: string): KeptToPlan | null | undefined {
  try {
    if (readNativeSessionEvents(workspace, sessionId).length === 0) return undefined;
    const rows = loadSessionEventHistory({ workspace, sessionId }).events.map((row) => evidenceWithOpenedMetadata(workspace, row)), said: Said = new Map();
    const { unsigned } = projectSessionUpdates(workspace, rows, 0, { includeUser: true, collectUpdate: (update, source) => keepSaid(said, update, source) });
    if (unsigned) throw new PlanUnreadable();
    return keptToPlan(workspace, rows, said);
  } catch { throw new PlanUnreadable(); }
}

/** For the page, with the line that stands under the work. Only when there is something to compare. */
export function keptView(workspace: string, rows: readonly EvidenceEvent[], said: Said): KeptView | undefined {
  try {
    const kept = keptToPlan(workspace, rows, said), short = (list: readonly string[]) => list.slice(0, 100);
    return kept && sum(kept) > 0 ? { line: keptLine(kept), named: short(kept.named), outside: short(kept.outside), before: short(kept.before), commands: kept.commands } : undefined;
  } catch (error) { return { line: error instanceof PlanUnreadable ? error.message : new PlanUnreadable().message, named: [], outside: [], before: [], commands: 0 }; }
}

const sum = ({ named, outside }: KeptToPlan): number => named.length + outside.length;
/** One line. `null` stands for a chat without a plan. */
export function keptLine(kept: KeptToPlan): string {
  const all = sum(kept);
  if (all === 0) return "No file was changed after the plan.";
  if (kept.outside.length === 0) return all === 1 ? "The changed file was in the plan." : `All ${all} changed files were in the plan.`;
  if (all === 1) return `The changed file was not in the plan: ${kept.outside[0]}.`;
  const some = kept.outside.slice(0, 3).join(", "), more = kept.outside.length - 3;
  return `${kept.named.length} of ${all} changed files ${kept.named.length === 1 ? "was" : "were"} in the plan. Not in it: ${some}${more > 0 ? ` and ${more} more` : ""}.`;
}
export const KEPT_NOTES = ["This compares names. It does not judge whether the work is good.", "What a command or a helper changed does not show up here as a file."];
