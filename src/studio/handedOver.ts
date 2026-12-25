/**
 * What the last ended answer put in front of the person: a plan, or questions. It is read from the signed rows of that answer, never
 * from the words of the AI. Such an answer ends, and the reply of the person is the next message, so nothing waits and
 * silence is never a yes.
 */
import { readEventPayload } from "../session/eventPayload.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import { QUESTION_READY_AUDIT } from "../agent/handOver.js";
import type { AskUserItem } from "../tools/builtin/askUserTool.js";
import { PLAN_READY_AUDIT } from "../tools/builtin/planExitTool.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import type { ChatWay } from "./chatWay.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";

export interface HandedOver {
  readonly turn: number;
  readonly kind: "plan" | "question";
  /** The questions of the AI. Missing when the record does not hold what was signed. */
  readonly questions?: readonly AskUserItem[];
  /** Missing where the AI had no way to hand it over: then the answer itself is the plan. */
  readonly text?: string; readonly sha256?: string;
  /** The answer was asked to plan, and its record does not say that it only read. */
  readonly unconfirmed?: true;
  /** The person wrote a message after it. The plan stays readable while the answer to that message works, and under it. */
  readonly answered?: true;
}

const metaOf = (row: EvidenceEvent): Record<string, unknown> => JSON.parse(row.meta_json) as Record<string, unknown>;

/** What was recorded, or undefined when it cannot be read or is not what was signed. */
function signedField(workspace: string, row: EvidenceEvent, field: string, digest: unknown): unknown {
  const read = readEventPayload(workspace, row);
  if (read.status !== "ok") return undefined;
  try {
    const value = (JSON.parse(read.bytes.toString("utf8")) as Record<string, unknown>)[field];
    return sha256Hex(typeof value === "string" ? value : JSON.stringify(value)) === digest ? value : undefined;
  } catch { return undefined; }
}

export interface EndedAnswer { readonly turn: number | null; readonly reason: string | null }
/** `ended`: the last two ended answers, the newest first. */
export function handedOver(workspace: string, rows: readonly EvidenceEvent[], [last, before]: readonly EndedAnswer[]): HandedOver | undefined {
  const now = last && handedIn(workspace, rows, last), earlier = now || !before ? undefined : handedIn(workspace, rows, before);
  return now ?? (earlier?.text === undefined ? undefined : { ...earlier, answered: true });
}

/** What one ended answer handed over. `rows` may be the rows of that answer alone. */
export function handedIn(workspace: string, rows: readonly EvidenceEvent[], { turn, reason }: EndedAnswer): HandedOver | undefined {
  if (turn === null || (reason !== "complete" && reason !== "blocked")) return undefined;
  const audits = rows.filter((row) => row.event_type === "audit" && extractEnvelope(row.meta_json)?.turn === turn);
  const asked = audits.filter((row) => metaOf(row).auditType === QUESTION_READY_AUDIT).at(-1);
  if (asked !== undefined) {
    const sha256 = metaOf(asked).questionsSha256, questions = signedField(workspace, asked, "questions", sha256);
    return { turn, kind: "question", ...(Array.isArray(questions) ? { questions: questions as readonly AskUserItem[], sha256: String(sha256) } : {}) };
  }
  if (!audits.some((row) => metaOf(row).auditType === "NATIVE_PLAN_MODE" && metaOf(row).way === undefined)) return undefined;
  const ready = audits.filter((row) => metaOf(row).auditType === PLAN_READY_AUDIT).at(-1);
  if (ready === undefined) return reason === "complete" ? { turn, kind: "plan" } : undefined;
  const sha256 = metaOf(ready).planSha256, text = signedField(workspace, ready, "plan", sha256);
  return { turn, kind: "plan", ...(typeof text !== "string" ? {} : { text, sha256: String(sha256) }) };
}

/** What still waits for the person, as one word for the record of the chat and for lists. */
export const handedKind = (handed: HandedOver | undefined): HandedOver["kind"] | undefined => handed && !handed.answered ? handed.kind : undefined;

/** The same for a recorded session: only when its last answer ended and nothing was written after it. */
export function sessionWaits(workspace: string, rows: readonly EvidenceEvent[]): HandedOver["kind"] | undefined {
  const last = rows.filter((row) => row.event_type === "turn/start" || row.event_type === "turn/end").at(-1);
  const ending = last?.event_type === "turn/end" ? readTurnEndMeta(last.meta_json) : null;
  return ending ? handedKind(handedOver(workspace, rows, [ending])) : undefined;
}

/** For the page: what waits for the person, and the way of the last message. */
export function handedView(task: NativeTaskDescriptor, read: { readonly handed?: HandedOver; readonly ending: string | null; readonly endingTurn: number | null } | undefined): { readonly way?: ChatWay; readonly wayBefore?: "ask-all"; readonly handed?: HandedOver } {
  const kept = read?.handed && { ...read.handed, ...(task.pendingTurn ? { answered: true as const } : {}) };
  const handed = !read || task.pendingTurn || (kept && !kept.answered) ? kept : (task.way === "plan" && read.ending === "complete" && read.endingTurn !== null ? { turn: read.endingTurn, kind: "plan" as const, unconfirmed: true as const } : kept);
  return { ...(task.way === undefined ? {} : { way: task.way }), ...(task.wayBefore === undefined ? {} : { wayBefore: task.wayBefore }), ...(handed === undefined ? {} : { handed }) };
}
