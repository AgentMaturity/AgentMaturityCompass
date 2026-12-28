import { realpathSync } from "node:fs";
import { join } from "node:path";
import { compactionSummaryRows } from "../agent/compaction/summaryPrompt.js";
import { UNSIGNED } from "../agent/runReport.js";
import { projectNativeCost } from "../budgets/nativeCostProjection.js";
import { searchesUsd } from "../budgets/searchCost.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { readEventPayload } from "../session/eventPayload.js";
import { LIVE_TEXT_COMMITTED_AUDIT } from "../session/liveTextCommitRule.js";
import { summaryOf } from "../session/openaiItemMeta.js";
import { failedRequestBlocks } from "../session/historyRule.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { readSessionSpillObject } from "../session/spill/spillRead.js";
import { extractSpillRef } from "../session/spill/spillTypes.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalImportRefusal } from "../prompt/context/instructionImports.js";
import type { SearchResult, SearchWorkerInput } from "../tools/builtin/grepWorker.js";
import { searchInWorker } from "../tools/builtin/searchTools.js";
import { copyTop } from "../toolhub/copyPlaces.js";
import { loadVerifiedToolsConfigSnapshot, pathAllowedByPatterns, pathAllowedInCopy } from "../toolhub/toolhubValidators.js";

const MOST_FILES = 5_000, AT_ONCE = 50;
export interface FolderFiles { readonly files: readonly string[]; readonly more: boolean }

/** What the signed rules of this folder let the AI read, or null when they could not be checked. `top`: where the names begin, the folder or a copy of it. */
function readable(workspace: string, top: string): ((name: string) => boolean) | null {
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
  if (!signatureValid || !config) return null;
  const rule = config.tools.allowedTools.find(({ name }) => name === "fs.read");
  const allow = rule?.allow?.paths ?? [], deny = rule?.deny?.paths ?? [];
  return name => rule !== undefined && (top === workspace ? pathAllowedByPatterns(workspace, join(top, name), allow, deny) : pathAllowedInCopy(workspace, top, join(top, name), allow, deny)).ok;
}

/**
 * The names of the files that a person can put into a message, newest first, or null when the rules or the folder could not be read.
 * Names only: the AI reads a file with its own tool, under the signed rules. The search runs in a thread of its own and leaves
 * out what .gitignore names, links and build folders. What the rules close for the AI, and a file
 * that can hold keys or passwords, is dropped here. `copy`: the copy of the folder that the chat works in. Its names count from its own top.
 */
export async function folderFiles(workspace: string,
  search: (input: SearchWorkerInput) => SearchResult | Promise<SearchResult> = searchInWorker, copy?: string): Promise<FolderFiles | null> {
  // A copy is named by its real place, so the folder is too: it can be open through a link.
  const here = copy === undefined ? workspace : realpathSync.native(workspace), top = copy === undefined ? here : copyTop(here, copy), mayRead = readable(here, top);
  if (!mayRead) return null;
  const found = await search({ kind: "glob", workspace: top,
    args: { pattern: "**", includeIgnored: false, sortBy: "mtime", timeoutMs: 10_000, maxResults: MOST_FILES } });
  if (!found.ok) return null;
  // The search writes its remarks as lines that begin with [amc: and puts them after the names.
  const lines = found.output.split("\n"), remarks = lines.filter(line => line.startsWith("[amc:"));
  const names = lines.filter(line => line !== "" && !line.startsWith("[amc:")), files: string[] = [];
  for (let at = 0; at < names.length; at += AT_ONCE) {
    files.push(...names.slice(at, at + AT_ONCE).filter(name => canonicalImportRefusal(top, name) === null && mayRead(name)));
    await new Promise(resolve => setImmediate(resolve)); // an answer that is being written goes on meanwhile
  }
  return { files, more: remarks.some(line => !line.startsWith("[amc: no files match")) };
}

/** What the requests of an answer or of a whole chat cost. estimate: at least one price comes from a price list and not from the provider. */
export interface ReadCost { readonly usd: number; readonly estimate: boolean }
/** unpriced: requests without a known price. They are not in the sum, so with one of them the sum is only a lower end. */
export interface ChatCost { readonly usd: number | null; readonly estimate: boolean; readonly unpriced: number }

/**
 * The cost of each answer, by the id of its turn/end, and of the whole chat. It takes all rows of the record, not a cut list.
 * An answer has no cost when one of its requests has no known price: an unknown price is not zero. A request between two answers
 * counts only for the chat.
 */
export function costsOf(rows: readonly EvidenceEvent[], sessionId: string): { answers: ReadonlyMap<string, ReadCost>; chat: ChatCost } {
  const cost = projectNativeCost(rows, sessionId);
  const prices = new Map(cost.requests.map(request => [request.headerEventId, request]));
  const answers = new Map<string, ReadCost>(), estimated = (basis: string) => basis === "catalog-estimate";
  let open: typeof cost.requests[number][] | null = null, from = 0;
  // A search by an AI company costs as well (src/tools/companySearch.ts). Its price is an estimate of AMC.
  const mine = (id: string): boolean => id === sessionId, searches = searchesUsd(rows, mine);
  for (const [at, { id, event_type: type, session_id: session }] of rows.entries()) {
    if (session !== sessionId) continue;
    const price = type === "request/header" ? prices.get(id) : undefined;
    if (type === "turn/start") { open = []; from = at; }
    else if (price) open?.push(price);
    else if (type === "turn/end") {
      const looked = searches === 0 ? 0 : searchesUsd(rows.slice(from, at), mine);
      if (open?.length && open.every(({ attributedCostUsd }) => attributedCostUsd !== null))
        answers.set(id, { usd: open.reduce((sum, { attributedCostUsd }) => sum + attributedCostUsd!, looked), estimate: looked > 0 || open.some(({ costBasis }) => estimated(costBasis)) });
      open = null;
    }
  }
  return { answers, chat: { usd: searches === 0 ? cost.attributedSubtotalUsd : (cost.attributedSubtotalUsd ?? 0) + searches, estimate: searches > 0 || cost.requests.some(({ costBasis }) => estimated(costBasis)),
    unpriced: cost.requests.filter(({ attributedCostUsd }) => attributedCostUsd === null).length } };
}

/** What OpenAI wrote about its own thinking. The row itself is empty then. */
const summaryIn = (row: EvidenceEvent): string => summaryOf((JSON.parse(row.meta_json) as { openai?: unknown }).openai);
const MOST_THOUGHTS = 256 * 1024, NOTHING = sha256Hex("");
/** cut: the text was longer than this address gives. gone: AMC does not keep a part of it any more. */
export interface ReadThoughts { readonly text: string; readonly cut: boolean; readonly gone: boolean }

/**
 * The rows with what the AI was thinking, by the hash of the turn/end of their answer. The same rows count as in the words of a
 * chat: signed ones, without a summary that AMC asked for itself, and without a try that was asked again. A row without words
 * (the company kept them back) counts only with the summary that OpenAI put beside them.
 */
export function thinkingRows(rows: readonly EvidenceEvent[]): ReadonlyMap<string, readonly EvidenceEvent[]> {
  const answers = new Map<string, readonly EvidenceEvent[]>(), inSummary = compactionSummaryRows(rows), failed = failedRequestBlocks(rows);
  let open: EvidenceEvent[] = [];
  for (const row of rows) {
    if (row.event_type === "turn/start") open = [];
    else if (row.event_type === "turn/end") { answers.set(row.event_hash, open); open = []; }
    else if (row.event_type === "assistant/block" && row.writer_sig !== UNSIGNED && failed.get(row.id) !== true
      && !inSummary(row) && (JSON.parse(row.meta_json) as { blockKind?: unknown }).blockKind === "thinking" && (row.payload_sha256 !== NOTHING || summaryIn(row) !== "")) open.push(row);
  }
  return answers;
}

/**
 * How long the AI was thinking before each answer, by the hash of the turn/end: from every request with some thinking to its first
 * word, or to its end when it wrote none. The time on the way to the company counts too, because nobody can tell the two apart.
 * An answer has no time when a request wrote words and the record does not say when they began.
 */
export function thinkingTimes(rows: readonly EvidenceEvent[], thinking: ReadonlyMap<string, readonly EvidenceEvent[]>): ReadonlyMap<string, number> {
  const thought = new Set([...thinking.values()].flat().map(({ id }) => id)), times = new Map<string, number>();
  let sum: number | null = 0, request: { from: number; first?: number; end?: number; thinks: boolean; words: boolean } | null = null;
  const close = (): void => {
    const until = request?.first ?? (request?.words ? undefined : request?.end);
    if (request?.thinks) sum = sum === null || until === undefined ? null : sum + Math.max(0, until - request.from);
    request = null;
  };
  for (const row of rows) {
    const { event_type: type, ts } = row;
    if (type === "turn/start") { request = null; sum = 0; }
    else if (type === "request/header") { close(); request = { from: ts, thinks: false, words: false }; }
    else if (type === "turn/end") { close(); if (sum) times.set(row.event_hash, sum); sum = 0; }
    else if (request === null) continue;
    else if (type === "request/response") request.end = ts;
    else if (type === "assistant/block") { if (thought.has(row.id)) request.thinks = true; else request.words = true; }
    else if (type === "audit" && request.first === undefined && row.meta_json.includes(LIVE_TEXT_COMMITTED_AUDIT)) request.first = ts;
  }
  return times;
}

/** The words of these rows, with their secrets hidden before the text is cut. */
export function thoughtsOf(workspace: string, rows: readonly EvidenceEvent[]): ReadThoughts {
  const read = rows.map(row => {
    if (row.payload_sha256 === NOTHING) return summaryIn(row);
    const payload = readEventPayload(workspace, row);
    if (payload.status === "ok" && sha256Hex(payload.bytes) !== row.payload_sha256) throw new Error("The thinking does not match its signed row.");
    return payload.status === "ok" ? payload.bytes.toString("utf8") : null;
  });
  const text = redactSdkText(read.filter(one => one !== null).join("\n\n")), bytes = Buffer.from(text), cut = bytes.length > MOST_THOUGHTS;
  let end = MOST_THOUGHTS;
  while (cut && (bytes[end]! & 0xc0) === 0x80) end -= 1; // not in the middle of a letter
  return { text: cut ? bytes.subarray(0, end).toString("utf8") : text, cut, gone: read.includes(null) };
}

const MOST_OUTPUT = 1024 * 1024;
/** unknown: no step of this chat has this address. gone: AMC deleted it. large, binary: not for the page. */
export type WholeResult = { readonly status: "ok"; readonly text: string; readonly bytes: number } | { readonly status: "unknown" | "gone" | "large" | "binary" };

/**
 * All of a result of which the chat holds only the beginning and the end. The caller took the session out of the chat that this
 * person opened. The bytes are compared with the signed step before anything comes back, and secrets are hidden in the whole text:
 * in pieces, a key across two of them would stay. An earlier state of a file (file/checkpoint) is no result of a step.
 */
export function restOfResult(workspace: string, sessionId: string, locator: string): WholeResult {
  const events = readNativeSessionEvents(workspace, sessionId);
  const row = events.find(({ event_type, session_id, meta_json }) => event_type === "tool/spill-commitment" && session_id === sessionId
    && extractSpillRef(meta_json)?.locator === locator && (JSON.parse(meta_json) as { subject?: unknown }).subject !== "file/checkpoint");
  if (!row) return { status: "unknown" };
  if (extractSpillRef(row.meta_json)!.bytes > MOST_OUTPUT) return { status: "large" };
  let whole: Buffer;
  try {
    whole = readSessionSpillObject({ workspace, events, locator, maxBytes: MOST_OUTPUT }).bytes;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("spill retrieval failed (missing)")) return { status: "gone" };
    throw error;
  }
  try {
    return { status: "ok", text: redactSdkText(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(whole)), bytes: whole.length };
  } catch (error) {
    if (error instanceof TypeError) return { status: "binary" };
    throw error;
  } finally {
    whole.fill(0);
  }
}
