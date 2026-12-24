/**
 * What the last ended answer put in front of the person: a plan. It is read from the signed rows of that answer, never
 * from the words of the AI. Such an answer ends, and the reply of the person is the next message, so nothing waits and
 * silence is never a yes.
 */
import { readEventPayload } from "../session/eventPayload.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { PLAN_READY_AUDIT } from "../tools/builtin/planExitTool.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";

export interface HandedOver {
  readonly turn: number;
  readonly kind: "plan";
  /** Missing where the AI had no way to hand it over: then the answer itself is the plan. */
  readonly text?: string; readonly sha256?: string;
  /** The answer was asked to plan, and its record does not say that it only read. */
  readonly unconfirmed?: true;
  /** The person wrote a message after it. The plan stays readable while the answer to that message works, and under it. */
  readonly answered?: true;
}

const metaOf = (row: EvidenceEvent): Record<string, unknown> => JSON.parse(row.meta_json) as Record<string, unknown>;

/** The recorded text, or undefined when it cannot be read or is not the text that was signed. */
function signedText(workspace: string, row: EvidenceEvent, field: string, digest: unknown): string | undefined {
  const read = readEventPayload(workspace, row);
  if (read.status !== "ok") return undefined;
  try {
    const text = (JSON.parse(read.bytes.toString("utf8")) as Record<string, unknown>)[field];
    return typeof text === "string" && sha256Hex(text) === digest ? text : undefined;
  } catch { return undefined; }
}

export interface EndedAnswer { readonly turn: number | null; readonly reason: string | null }
/** `ended`: the last two ended answers, the newest first. */
export function handedOver(workspace: string, rows: readonly EvidenceEvent[], [last, before]: readonly EndedAnswer[]): HandedOver | undefined {
  const now = last && handedIn(workspace, rows, last), earlier = now || !before ? undefined : handedIn(workspace, rows, before);
  return now ?? (earlier?.text === undefined ? undefined : { ...earlier, answered: true });
}

function handedIn(workspace: string, rows: readonly EvidenceEvent[], { turn, reason }: EndedAnswer): HandedOver | undefined {
  if (turn === null || (reason !== "complete" && reason !== "blocked")) return undefined;
  const audits = rows.filter((row) => row.event_type === "audit" && extractEnvelope(row.meta_json)?.turn === turn);
  if (!audits.some((row) => metaOf(row).auditType === "NATIVE_PLAN_MODE")) return undefined;
  const ready = audits.filter((row) => metaOf(row).auditType === PLAN_READY_AUDIT).at(-1);
  if (ready === undefined) return reason === "complete" ? { turn, kind: "plan" } : undefined;
  const sha256 = metaOf(ready).planSha256, text = signedText(workspace, ready, "plan", sha256);
  return { turn, kind: "plan", ...(text === undefined ? {} : { text, sha256: String(sha256) }) };
}

/** For the page: what waits for the person, and the way of the last message. */
export function handedView(task: NativeTaskDescriptor, read: { readonly handed?: HandedOver; readonly ending: string | null; readonly endingTurn: number | null } | undefined): { readonly way?: "plan"; readonly handed?: HandedOver } {
  const kept = read?.handed && { ...read.handed, ...(task.pendingTurn ? { answered: true as const } : {}) };
  const handed = !read || task.pendingTurn || (kept && !kept.answered) ? kept : (task.way === "plan" && read.ending === "complete" && read.endingTurn !== null ? { turn: read.endingTurn, kind: "plan" as const, unconfirmed: true as const } : kept);
  return { ...(task.way === undefined ? {} : { way: task.way }), ...(handed === undefined ? {} : { handed }) };
}
