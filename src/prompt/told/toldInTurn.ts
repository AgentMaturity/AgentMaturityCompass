/**
 * What an AI was told for one answer of a chat, word for word, read from the signed record of the chat and never from
 * the files or the settings of today (docs/WHAT_AN_AI_WAS_TOLD.md). It shows what went out. It does not say that the AI
 * followed it, or that the answer is right.
 */
import { compactionSummaryRows } from "../../agent/compaction/summaryPrompt.js";
import { parseToolSchemas } from "../../llm/request/requestSources.js";
import { deriveRecordedRequest, type RequestDerivation } from "../../llm/request/deriveRequest.js";
import { redactSdkText } from "../../sdk/amcEvidence.js";
import { readEventPayload } from "../../session/eventPayload.js";
import { messageCounter } from "../../session/forkWords.js";
import { parseRequestHeaderMeta } from "../../session/requestHeaderMeta.js";
import { extractEnvelope } from "../../session/sessionTypes.js";
import { foldSurfaceEntries } from "../../session/surfaceProjection.js";
import { SKILL_CONTEXT_PREFIX } from "../../skills/skillPrompt.js";
import { authenticatedHistory } from "../../studio/nativeTaskProjection.js";
import { NATIVE_DEFAULT_SYSTEM_PROMPT } from "../../studio/nativeTaskContext.js";
import type { EvidenceEvent } from "../../types.js";
import { sha256Hex } from "../../utils/hash.js";
import { ANSWER_STYLES } from "../answerStyles.js";
import { isContextSnapshot, contextSnapshotBody } from "../assembly/interpolate.js";
import { PERSONA_SECTION } from "../assembly/promptTypes.js";
import { ABOUT_YOU_CONTEXT, aboutYouPiece, textsIn } from "../context/aboutYouContext.js";
import { compositionSource, type CompositionSource } from "../context/compositionProvenance.js";
import { AGENT_RULES_CONTEXT, TIME_CONTEXT, WORKSPACE_INSTRUCTIONS_CONTEXT } from "../context/contextTypes.js";
import { ORGANISATION_CONTEXT } from "../context/organisationContext.js";
import { isUnchangedLine, unchangedLine } from "../context/unchangedParts.js";
import { filesIn, piecesOf, type Piece } from "./snapshotPieces.js";

type ToldKind = "rules" | "instruction" | "style" | "file" | "about-you" | "skill" | "tools" | "time" | "added" | "question" | "summary" | "other";
export interface ToldPart {
  readonly kind: ToldKind;
  readonly title: string;
  /** Who wrote it, in words for a person. */
  readonly from: string;
  /** The words as they went out. Null: `missing` says why. */
  readonly text: string | null;
  /** They were deleted from the record, or only an owner of this AMC reads them. */
  readonly missing: "deleted" | "owner-only" | null;
  /** How many characters the words have. Null: they were deleted. */
  readonly length: number | null;
  /** The words hold something that looks like a key, and AMC shows a mark in its place. */
  readonly hidden: boolean;
  /** The message with which the words went out. A later one only names them as unchanged. */
  readonly since: number;
  /** The step of the answer from which on it held. 1: from the start. */
  readonly step: number;
  /** The signed row with the words: its number in the record of the chat, its name, and the checksum of its words. */
  readonly row: { readonly number: number; readonly id: string; readonly sha256: string };
}

export interface Told {
  /** The number of the question in the chat, counted from 1. */
  readonly message: number;
  readonly sessionId: string;
  readonly agentId: string;
  readonly ai: { readonly provider: string; readonly model: string };
  readonly at: number;
  /** How often AMC asked the AI for this answer. */
  readonly requests: number;
  /** AMC built the first of these requests again from the record: it is the same, it is not, the words are gone, or it cannot. */
  readonly check: "same" | "different" | "deleted" | "unknown";
  readonly parts: readonly ToldPart[];
  /** What else of this chat stood in the first request. */
  readonly before: { readonly questions: number; readonly files: number; readonly toolResults: number; readonly olderParts: boolean };
  /** How many results of tools went to the AI in the later requests of this answer. */
  readonly results: number;
}

/** What the files of the folder, the set-up of an agent, a skill or a text of somebody else say: words that only an owner opens elsewhere in AMC too. */
const OWNER_ONLY: readonly ToldKind[] = ["file", "instruction", "skill", "other"];
/** The same for somebody who is not an owner: every part is named, and these come without their words. */
export const withoutOwnersWords = (told: Told): Told =>
  ({ ...told, parts: told.parts.map(part => part.text === null || !OWNER_ONLY.includes(part.kind) ? part : { ...part, text: null, missing: "owner-only" }) });

export class ToldError extends Error {
  constructor(readonly code: string, readonly statusCode: 400 | 403 | 404 | 409 | 503, message: string) { super(message); }
}
export const chatUnreadable = (): ToldError => new ToldError("CHAT_UNREADABLE", 409, "AMC cannot confirm the record of this chat, so it does not say what the AI was told.");

interface Meta { readonly kind?: string; readonly phase?: string; readonly sources?: readonly CompositionSource[]; readonly contextEventId?: string }
interface Row { readonly event: EvidenceEvent; readonly number: number; readonly turn: number | null; readonly step: number | null; readonly meta: Meta }

/** The rows of one chat, with what this file asks about them. */
class Rows {
  readonly all: readonly Row[];
  private readonly byId: ReadonlyMap<string, Row>;
  constructor(readonly workspace: string, readonly events: readonly EvidenceEvent[]) {
    this.all = events.map((event, index) => {
      const envelope = extractEnvelope(event.meta_json), meta = JSON.parse(event.meta_json) as Meta & { turn?: number; step?: number };
      return { event, number: index + 1, turn: envelope?.turn ?? meta.turn ?? null, step: envelope?.step ?? meta.step ?? null, meta };
    });
    this.byId = new Map(this.all.map(row => [row.event.id, row]));
  }
  at(id: string): Row { const row = this.byId.get(id); if (row === undefined) throw chatUnreadable(); return row; }
  /** The words of a row. Null when they were deleted under the rules for keeping. */
  words(row: Row): string | null {
    const payload = readEventPayload(this.workspace, row.event);
    if (payload.status === "pruned") return null;
    if (payload.status !== "ok" || sha256Hex(payload.bytes) !== row.event.payload_sha256) throw chatUnreadable();
    return payload.bytes.toString("utf8");
  }
}

/** Each question of the person with its number, as the chat page counts them. A copied one stands in no turn. */
function questionsOf(rows: Rows): readonly { readonly message: number; readonly row: Row }[] {
  const inSummary = compactionSummaryRows(rows.events), numberOf = messageCounter();
  return rows.all.flatMap(row => {
    if (!["user/message", "user/attachment"].includes(row.event.event_type) || inSummary(row.event)) return [];
    const message = numberOf(row.event);
    return message === null ? [] : [{ message, row }];
  });
}

const EMPTY = compositionSource("prompt", "empty", "").digest;
/** The parts that a signed list names, without what is no text of its own: the numbers of the lines about a person. */
const textSources = (meta: Meta | undefined, kind: "prompt" | "context"): readonly CompositionSource[] => (meta?.sources ?? [])
  .filter(source => source.kind === kind && source.digest !== EMPTY && source.id !== "runtime-context-source" && !source.id.startsWith("about-you:"));

interface Snapshot { readonly row: Row; readonly step: number; readonly names: readonly string[]; readonly pieces: readonly Piece[] | null }
/** The runtime context that went out in one turn, one snapshot for each step. */
function snapshotsOf(rows: Rows, turn: number): readonly Snapshot[] {
  const mine = rows.all.filter(row => row.turn === turn), found: Snapshot[] = [];
  const lists = mine.filter(({ meta }) => meta.kind === "native-composition-provenance");
  const delivered = new Map(lists.flatMap(({ meta, step }) => meta.phase === "context-delivery" ? [[meta.contextEventId, step] as const] : []));
  for (const row of mine) {
    if (row.event.event_type !== "user/message") continue;
    const text = rows.words(row), step = delivered.get(row.event.id) ?? row.step ?? 1;
    // A record from before the lists has no names. Its snapshots are known by their first sentence.
    if (!delivered.has(row.event.id) && (text === null || !isContextSnapshot(text))) continue;
    const sources = textSources(lists.find(({ meta, step: of }) => meta.phase === "context" && of === step)?.meta, "context");
    found.push({ row, step, names: sources.map(({ id }) => id), pieces: text === null ? null : piecesOf(contextSnapshotBody(text), sources) });
  }
  return found;
}

/** The titles and writers of the parts that have one text. */
const KNOWN: Readonly<Record<string, readonly [ToldKind, string, string]>> = {
  [TIME_CONTEXT]: ["time", "Date and time", "AMC"],
  "context:plan-mode": ["rules", "Plan first, change nothing", "AMC"],
  "context:mission": ["instruction", "What this agent is for", "AMC, from the set-up of this agent"],
  "context:operator-skill": ["skill", "A skill", "Whoever wrote the skill"],
  [WORKSPACE_INSTRUCTIONS_CONTEXT]: ["file", "The instruction files of this folder", "The files of this folder"],
  [ORGANISATION_CONTEXT]: ["rules", "The text of your organisation", "Your organisation, for every AI on this computer"],
  [AGENT_RULES_CONTEXT]: ["instruction", "The job and the rules of this agent", "The people who planned this agent"],
  [ABOUT_YOU_CONTEXT]: ["about-you", "What AMC keeps about you", "You"]
};
const nameless = (names: readonly string[]): readonly [ToldKind, string, string] =>
  ["other", names.length === 0 ? "Other" : `Other (${names.map(name => name.replace(/^context:/, "")).join(", ")})`, "AMC cannot say who wrote it"];
const known = (name: string | null, names: readonly string[] = []): readonly [ToldKind, string, string] =>
  name === null ? nameless(names) : KNOWN[name] ?? (name.startsWith(SKILL_CONTEXT_PREFIX) ? ["skill", `Skill: ${name.slice(SKILL_CONTEXT_PREFIX.length)}`, "Whoever wrote the skill"] : nameless([name]));

type Draft = Omit<ToldPart, "row" | "hidden" | "missing" | "length"> & { readonly at: Row };

/** One piece as a person reads it: the files of a folder one by one, the lines and the texts about a person one by one. */
function drafts(piece: Piece, at: Row, since: number, step: number): readonly Draft[] {
  const draft = ([kind, title, from]: readonly [ToldKind, string, string], text: string): Draft => ({ kind, title, from, text, since, step, at });
  if (piece.name === WORKSPACE_INSTRUCTIONS_CONTEXT) {
    const { amc, files, length } = filesIn(piece.text), rest = piece.text.slice(length).trimStart();
    return [...(amc === "" ? [] : [draft(["rules", "How to read the files of this folder", "AMC"], amc)]),
      ...files.map(file => draft(["file", file.name, file.name.startsWith("../") ? "A file above this folder, in the same repository" : file.takenInBy === null ? "A file of this folder" : `A file of this folder, brought along by ${file.takenInBy}`], file.text)),
      ...(rest === "" ? [] : [draft(known(piece.name), rest)])];
  }
  if (piece.name === ABOUT_YOU_CONTEXT) return piece.text.split("\n\n").map(text => {
    const one = aboutYouPiece(text);
    return draft(one?.kind === "way" ? ["about-you", "Your own way of answering", "You"] : one?.kind !== "text" ? ["about-you", "Lines about you", "You"] : one.own ? ["about-you", "Your text for every AI", "You"] : ["other", "A text for every AI", one.from], text);
  });
  if (piece.name === "context:operator-skill" && piece.text.startsWith("# Skill: ")) return [draft(["skill", piece.text.slice(2, piece.text.indexOf("\n")), "Whoever wrote the skill"], piece.text)];
  return [draft(known(piece.name, piece.names), piece.text)];
}

/** A part that a step only names as unchanged, with the words of the earlier message that it stands for. */
function whole(piece: Piece, before: readonly { readonly message: number; readonly snapshot: () => readonly Snapshot[] }[]): { readonly piece: Piece; readonly at: Row; readonly since: number } | null {
  for (const { message, snapshot } of before) for (const { row, pieces } of [...snapshot()].reverse()) for (const older of pieces ?? []) {
    if (older.name === piece.name && older.name !== null && unchangedLine({ name: older.name, text: older.text }) === piece.text) return { piece: older, at: row, since: message };
    if (piece.name !== ABOUT_YOU_CONTEXT || older.name !== ABOUT_YOU_CONTEXT) continue;
    const text = textsIn(older.text).find(one => one.line === piece.text && one.text !== piece.text)?.text;
    if (text !== undefined) return { piece: { name: ABOUT_YOU_CONTEXT, text }, at: row, since: message };
  }
  return null;
}
const onlyNamed = (piece: Piece): boolean => isUnchangedLine(piece.text) || piece.name === ABOUT_YOU_CONTEXT && textsIn(piece.text).some(({ text }) => !text.includes("\n> "));

/** How much of an agent's instruction AMC wrote from its set-up (src/prompt/promptTemplates.ts). Words of somebody else, such as those of a set-up for chats, stand behind it. */
function generalLength(said: string): number {
  if (said === NATIVE_DEFAULT_SYSTEM_PROMPT || said.startsWith(`${NATIVE_DEFAULT_SYSTEM_PROMPT}\n\n`)) return NATIVE_DEFAULT_SYSTEM_PROMPT.length;
  if (!said.startsWith("AMC Northstar Prompt")) return 0;
  const last = said.indexOf("\nContinuous recurrence self-check:\n"), end = last < 0 ? -1 : said.indexOf("\n\n", last + 2);
  return end < 0 ? said.length : end;
}

/** AMC's instruction for the whole chat, taken apart: its rules, the agent's instruction, and the way of answering. */
function instructionDrafts(rows: Rows, header: Row, systemId: string, message: number): readonly Draft[] {
  const at = rows.at(systemId), text = rows.words(at), rules = ["rules", "AMC's own rules", "AMC"] as const;
  const list = rows.all.filter(({ meta, number }) => number < header.number && meta.kind === "native-composition-provenance" && meta.phase === "compose").at(-1);
  const draft = ([kind, title, from]: readonly [ToldKind, string, string], words: string | null): Draft => ({ kind, title, from, text: words, since: message, step: 1, at });
  if (text === null) return [draft(rules, null)];
  const pieces = piecesOf(text, textSources(list?.meta, "prompt")), own = pieces.filter(({ name }) => name?.startsWith("harness:"));
  return [...(own.length === 0 ? [] : [draft(rules, own.map(one => one.text).join("\n\n"))]), ...pieces.filter(one => !own.includes(one)).flatMap(one => {
    if (one.name !== PERSONA_SECTION) return [draft(one.name === null ? nameless(one.names ?? []) : ["instruction", one.name === "inherited-system-prompt" ? "The instruction of this helper" : `Other (${one.name})`, "AMC"], one.text)];
    const style = Object.values(ANSWER_STYLES).find(words => one.text.endsWith(words)), said = style === undefined ? one.text : one.text.slice(0, -style.length).trimEnd();
    const length = generalLength(said), added = said.slice(length).trimStart(), whoever = "Whoever set up this agent or started this chat";
    return [...(length === 0 ? [] : [draft(["instruction", "The instruction of this agent", "AMC, from the set-up of this agent"], said.slice(0, length))]),
      ...(added === "" ? [] : [draft(["instruction", length === 0 ? "The instruction of this agent" : "Words added to the instruction", whoever], added)]),
      ...(style === undefined ? [] : [draft(["style", "How it answers", "AMC. You chose it"], style)])];
  })];
}

/** The names of the tools with what AMC says about each. Their exact form stands in the record only. */
function toolDraft(rows: Rows, id: string | null, message: number): readonly Draft[] {
  if (id === null) return [];
  const at = rows.at(id), text = rows.words(at), tools = text === null ? null : parseToolSchemas(Buffer.from(text));
  if (text !== null && (tools === null || tools.length === 0)) return [];
  return [{ kind: "tools", title: tools === null ? "The tools it could use" : tools.length === 1 ? "The tool it could use" : `The ${tools.length} tools it could use`, from: "AMC, or the program that brings the tool",
    text: tools?.map(({ name, description }) => `${name}: ${description}`).join("\n\n") ?? null, since: message, step: 1, at }];
}

/** The other messages of this turn: the question, words that the person added, and what a tool or a hook put in. */
function messageDrafts(rows: Rows, turn: number, message: number, snapshots: readonly Snapshot[]): readonly Draft[] {
  const inSummary = compactionSummaryRows(rows.events), isSnapshot = new Set(snapshots.map(({ row }) => row));
  let first = true;
  return rows.all.filter(row => row.turn === turn && row.event.event_type === "user/message" && !isSnapshot.has(row) && !inSummary(row.event)).map((at): Draft => {
    const text = rows.words(at), step = at.step ?? 1, foreign = text?.startsWith("[amc: ") === true, asked = first && !foreign;
    if (asked) first = false;
    return { ...(foreign ? { kind: "added", title: "Added while it worked", from: "AMC, a tool or a hook" } : asked ? { kind: "question", title: "Your question", from: "You" }
      : { kind: "question", title: "What you added while it worked", from: "You" }), text, since: message, step, at };
  });
}

/** What the first request held of the chat before this question. */
function before(rows: Rows, header: Row, cutoff: string, question: Row): { readonly counts: Told["before"]; readonly summaries: readonly Row[] } {
  const snapshots = new Set(rows.all.flatMap(({ meta }) => meta.phase === "context-delivery" ? [meta.contextEventId] : []));
  const entries = foldSurfaceEntries(rows.events.slice(0, rows.at(cutoff).number)).map(entry => rows.at(entry.sourceEventId)).filter(row => row.number < header.number);
  const count = (type: string, fits: (row: Row) => boolean = () => true): number => new Set(entries.filter(row => row.event.event_type === type && fits(row))).size;
  const olderParts = entries.some(row => snapshots.has(row.event.id) && row.turn !== question.turn);
  return { summaries: [...new Set(entries.filter(row => row.event.event_type === "loop/compact"))], counts: { olderParts, toolResults: count("tool/result"), files: count("user/attachment"),
    questions: count("user/message", row => row.number < question.number && !snapshots.has(row.event.id)) } };
}

const CHECKS: Partial<Record<RequestDerivation["status"], Told["check"]>> = { reconstructed: "same", "digest-mismatch": "different", "evidence-inconsistent": "different", "payload-pruned": "deleted" };

/** `copied`: the question was copied from an older chat, so its request stands there. `nothing`: no AI was asked. */
export type ToldAnswer = Told | "copied" | "nothing";

/** Without `message`, the last question of the chat counts. */
export async function toldInTurn(workspace: string, chat: { readonly sessionId: string; readonly agentId: string }, message?: number): Promise<ToldAnswer> {
  let history: ReturnType<typeof authenticatedHistory>;
  try { history = authenticatedHistory(workspace, chat.sessionId, chat.agentId); } catch { throw chatUnreadable(); }
  const rows = new Rows(workspace, history.events), questions = questionsOf(rows), asked = message === undefined ? questions.at(-1) : questions.find(one => one.message === message);
  if (asked === undefined) {
    throw new ToldError("NO_SUCH_MESSAGE", 404, questions.length === 0 ? "This chat has no question yet. The rounds of a goal stand in records of their own." : `This chat has ${questions.length === 1 ? "one question" : `${questions.length} questions`}. Name one by its number.`);
  }
  const { turn } = asked.row;
  if (turn === null) return "copied";
  const inSummary = compactionSummaryRows(rows.events), headers = rows.all.filter(row => row.turn === turn && row.event.event_type === "request/header" && !inSummary(row.event)), header = headers[0];
  const request = header === undefined ? null : parseRequestHeaderMeta(header.event.meta_json);
  if (header === undefined || request === null) return "nothing";

  const lastSent = headers.at(-1)!.number, snapshots = snapshotsOf(rows, turn).filter(({ row }) => row.number < lastSent);
  const earlier = questions.filter(one => one.message <= asked.message && one.row.turn !== null).reverse().map(one => {
    let read: readonly Snapshot[] | undefined;
    return { message: one.message, snapshot: () => read ??= one === asked ? snapshots : snapshotsOf(rows, one.row.turn!) };
  });
  const context = snapshots.flatMap(({ row, step, names, pieces }): readonly Draft[] => {
    if (pieces === null) return names.map(name => { const [kind, title, from] = known(name); return { kind, title, from, text: null, since: asked.message, step, at: row }; });
    return pieces.flatMap(piece => piece.name === ABOUT_YOU_CONTEXT ? piece.text.split("\n\n").map(text => ({ name: piece.name, text })) : [piece]).flatMap(piece => {
      const older = onlyNamed(piece) ? whole(piece, earlier) : null;
      return older === null ? drafts(piece, row, asked.message, step) : drafts(older.piece, older.at, older.since, step);
    });
  });
  const past = before(rows, header, request.projectionCutoffEventId, asked.row);
  const summaries = past.summaries.flatMap((at): readonly Draft[] => {
    const text = rows.words(at);
    return text === "" ? [] : [{ kind: "summary", title: "The older part of this chat, shortened", from: "An AI or you, when the chat was shortened", text, since: asked.message, step: 1, at }];
  });
  const seen = new Set<string>(), all = [...instructionDrafts(rows, header, request.systemPromptEventId, asked.message), ...context, ...toolDraft(rows, request.toolSchemaEventId, asked.message), ...summaries,
    ...messageDrafts(rows, turn, asked.message, snapshots).filter(({ at }) => at.number < lastSent)];
  const parts = all.filter(({ kind, title, text }) => {
    // The clock goes out with each step. One reading is enough, and a part that stays is named once.
    const key = kind === "time" ? "time" : JSON.stringify([kind, title, kind === "file" ? text?.replace(/; touch event "[^"\n]*"/, "") : text]);
    if (seen.has(key) && kind !== "question") return false;
    seen.add(key);
    return true;
  });
  const { piAiEncodersFromEvents } = await import("../../llm/providers/piAi/piAiAdapter.js");
  const encoders = await piAiEncodersFromEvents(history.events);
  const { status } = deriveRecordedRequest({ workspace, events: history.events, headerEventId: header.event.id, ...(encoders === null ? {} : { encoders }) });
  return { message: asked.message, sessionId: chat.sessionId, agentId: chat.agentId, ai: { provider: request.providerId, model: request.model }, at: header.event.ts, requests: headers.length,
    check: CHECKS[status] ?? "unknown", before: past.counts, results: rows.all.filter(({ event, turn: of, number }) => event.event_type === "tool/result" && of === turn && number > header.number && number < lastSent).length,
    parts: parts.map(({ at, ...part }) => {
      const text = part.text === null ? null : redactSdkText(part.text);
      return { ...part, text, missing: text === null ? "deleted" : null, length: text?.length ?? null, hidden: text !== part.text, row: { number: at.number, id: at.event.id, sha256: at.event.payload_sha256 } };
    }) };
}
