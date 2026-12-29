/**
 * What an AI still remembers of a chat: how full its memory is, what fills it, and where AMC put a short form in the place
 * of an older part. Everything is read from the signed rows. The page and the terminal use the same functions.
 */
import { PDF_MEDIA_TYPE } from "../attachments/nativeImageInput.js";
import { PICTURE_TOKENS } from "../budgets/pictureTokens.js";
import type { EvidenceEvent } from "../types.js";
import { readEventPayload } from "./eventPayload.js";
import { parseRequestHeaderMeta } from "./requestHeaderMeta.js";
import { sessionContextAccounting } from "./sessionContextAccounting.js";
import { describeMeasuredLiveEntries } from "./surfaceCompaction.js";
import { compactionReceipt, isAnswerLeftOut, isFencedModelSummary, type SurfaceCompactionReceipt } from "./surfaceCompactionValidation.js";
import type { TrustContext } from "../trust/trustContext.js";

/** One short form that the AI wrote. `message`: the number of the person's message that it came after. */
interface ShortForm { readonly at: number; readonly summaryEventId: string; readonly message: number | null }
interface LeftOut { readonly message: number; readonly count: number; readonly shortForm?: true }
export interface ChatMemory {
  /** Tokens of the last request, as the company counted them. Null when it did not say. */
  readonly used: number | null;
  /** Tokens that the AI can hold, from the last shortening or from what AMC knows about the AI. Null when neither says it. */
  readonly size: number | null;
  readonly shortened: readonly ShortForm[];
  /** The message whose short form a person put in the place of the older part, the last one. */
  readonly placed: number | null;
  /** One receipt per earlier answer, grouped by the message that needed room. A short form keeps this history. */
  readonly answersLeftOut?: readonly LeftOut[];
  /** The steps of the answers that took more than {@link LONG_STEPS}, by the number of their message. */
  readonly long: readonly { readonly message: number; readonly steps: number }[];
}
const LONG_STEPS = 8;

/** The page shows the last ones. All of them stay in the record. */
const MOST_SHORT_FORMS = 200;

function receiptOf(row: EvidenceEvent): SurfaceCompactionReceipt | null {
  if (row.event_type !== "loop/compact") return null;
  try { return compactionReceipt(row); } catch { return null; }
}

/** A receipt that holds a short form. The other receipts only took something out. */
const hasSummary = (mark: SurfaceCompactionReceipt | null): boolean => mark?.v === 2 && mark.summarizer !== undefined;
export function isShortForm(row: EvidenceEvent): boolean { return hasSummary(receiptOf(row)); }

const PLACED = /^A person put the short form of message (\d{1,7}) in its place, part (\d{1,7}) of (\d{1,7})$/;
export const placedReason = (message: number, part: number, parts: number): string =>
  `A person put the short form of message ${message} in its place, part ${part} of ${parts}`;
/** The message whose short form is in its place, when this was the last part of it. */
function placedMessage(reason: string): number | null {
  const [, message, part, parts] = PLACED.exec(reason) ?? [];
  return message !== undefined && part === parts ? Number(message) : null;
}

/** "Use it" places the answer of the last completed turn. Its words alone never identify a short form. */
export function answerHistory(rows: readonly EvidenceEvent[]): {
  readonly forms: ReadonlySet<string>; readonly omitted: ReadonlyMap<string, "shortForm" | "answer">;
} {
  const forms = new Set<string>(), omitted = new Map<string, "shortForm" | "answer">();
  let answer: string[] = [];
  for (const row of rows) {
    if (row.event_type === "turn/start") answer = [];
    if (row.event_type === "assistant/block") answer.push(row.id);
    const mark = receiptOf(row);
    if (!mark) continue;
    if (hasSummary(mark)) forms.add(row.id);
    if (mark.mode === "drop" && placedMessage(mark.reason) !== null) {
      for (const id of answer) forms.add(id);
    }
    if (isAnswerLeftOut(mark)) omitted.set(row.id, mark.sources.some(source => forms.has(source.sourceEventId)) ? "shortForm" : "answer");
  }
  return { forms, omitted };
}

/** `messages`: the numbers of the person's messages by their rows. */
export function memoryOf(rows: readonly EvidenceEvent[], messages: ReadonlyMap<string, number | null> = new Map()): ChatMemory {
  const { turns, contextWindowTokens } = sessionContextAccounting(rows);
  const header = rows.filter(row => row.event_type === "request/header").at(-1);
  const shortened: ShortForm[] = [];
  const steps = new Map<number, number>(), leftOut = new Map<number, LeftOut>();
  const { omitted } = answerHistory(rows);
  let message: number | null = null, placed: number | null = null;
  for (const row of rows) {
    message = messages.get(row.id) ?? message;
    if (row.event_type === "step/start" && message !== null) steps.set(message, (steps.get(message) ?? 0) + 1);
    const mark = receiptOf(row);
    if (!mark) continue;
    if (mark.mode === "drop") placed = placedMessage(mark.reason) ?? placed;
    if (message !== null && omitted.has(row.id)) {
      const earlier = leftOut.get(message) ?? { message, count: 0 };
      leftOut.set(message, omitted.get(row.id) === "shortForm"
        ? { ...earlier, shortForm: true } : { ...earlier, count: earlier.count + 1 });
    }
    if (hasSummary(mark)) shortened.push({ at: row.ts, summaryEventId: row.id, message });
  }
  return { used: turns.filter(turn => turn.lastPromptTokens !== null).at(-1)?.lastPromptTokens ?? null,
    size: contextWindowTokens ?? (header && parseRequestHeaderMeta(header.meta_json)?.modelMetadata?.contextWindowTokens) ?? null, shortened: shortened.slice(-MOST_SHORT_FORMS), placed,
    ...(leftOut.size && { answersLeftOut: [...leftOut.values()] }),
    long: [...steps].flatMap(([one, count]) => count > LONG_STEPS ? [{ message: one, steps: count }] : []).slice(-MOST_SHORT_FORMS) };
}

const MEMORY_PARTS = ["told", "mine", "answers", "tools", "pictures"] as const;
export type MemoryPart = (typeof MEMORY_PARTS)[number];
/** About four bytes of text are one token, and a picture costs tokens by its sides and not by its bytes. */
const PICTURE_BYTES = 4 * PICTURE_TOKENS;
/** A PDF costs tokens by its pages, and AMC does not count them: its bytes, and no more than a hundred full pages. */
const PDF_BYTES = 4 * 100 * 3_000;

/** The rows that AMC itself put between the steps, for example its note about the folder. They have the role "user". */
export function notesOfAmc(rows: readonly EvidenceEvent[]): ReadonlySet<string> {
  return new Set(rows.flatMap(row => {
    if (row.event_type !== "audit" || !row.meta_json.includes("context-delivery")) return [];
    const meta = JSON.parse(row.meta_json) as { phase?: unknown; contextEventId?: unknown };
    return meta.phase === "context-delivery" && typeof meta.contextEventId === "string" ? [meta.contextEventId] : [];
  }));
}

/** The size of each part in bytes of text. They show shares, not tokens. `stored`: the rows as the record keeps them. */
export function memoryParts(workspace: string, stored: readonly EvidenceEvent[], opened: readonly EvidenceEvent[], trust?: TrustContext): Readonly<Record<MemoryPart, number>> {
  const pdfs = new Set(opened.filter(row => row.event_type === "user/attachment" && (JSON.parse(row.meta_json) as { mimeType?: unknown }).mimeType === PDF_MEDIA_TYPE).map(row => row.id));
  const notes = notesOfAmc(opened), sum: Record<MemoryPart, number> = { told: 0, mine: 0, answers: 0, tools: 0, pictures: 0 };
  for (const { originEventId, sourceEventId, role, kind, bytes } of describeMeasuredLiveEntries(workspace, stored, { trust })) {
    const part = kind === "image" ? "pictures" : role === "system" || notes.has(sourceEventId) ? "told" : role === "assistant" ? "answers"
      : role === "tool" || kind === "tool_result" ? "tools" : "mine";
    sum[part] += kind !== "image" ? bytes ?? 0 : pdfs.has(originEventId) ? Math.min(bytes ?? PDF_BYTES, PDF_BYTES) : PICTURE_BYTES;
  }
  return sum;
}

/** The words of one short form, without the fence that AMC puts around them. Null when the row holds none, or its words are gone. */
export function shortFormWords(workspace: string, rows: readonly EvidenceEvent[], eventId: string): string | null {
  const row = rows.find(({ id }) => id === eventId);
  if (row === undefined || !isShortForm(row)) return null;
  const read = readEventPayload(workspace, row);
  if (read.status !== "ok") return null;
  const text = read.bytes.toString("utf8");
  return isFencedModelSummary(text) ? text.split("\n").slice(1, -1).join("\n") : text;
}
