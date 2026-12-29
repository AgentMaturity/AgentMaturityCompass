import { askedHosts } from "../session/askedHosts.js";
import { webAnswers, type WebRecord } from "../llm/web/webEvidence.js";
import { readSessionWriter } from "../session/sessionOwnership.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { levelIn } from "../llm/highestEffort.js";
import type { Effort } from "../llm/reasoningParams.js";
import { projectTurnChecks, type TurnCheckRow } from "../agent/turnVerification.js";
import { finalTurnCheck, taskCompletion } from "../agent/taskCompletion.js";
import type { ExecutionStatus } from "../execution/executionContract.js";
import { foldNativeRequestCosts, singleRequestPrice } from "../budgets/nativeCostProjection.js";
import { projectNativeRunUsage } from "../agent/nativeRunUsage.js";
import { DIFFERENT_RECORD, projectNativeRunDiagnostics } from "../agent/nativeFailureGuidance.js";
import { projectNativeValidation } from "../agent/nativeValidationProjection.js";
import type { NativeValidationResult } from "../agent/nativeValidation.js";
import { handedOver, type EndedAnswer, type HandedOver } from "./handedOver.js";
import { keepSaid, keptView, type KeptView, type Said } from "./keptToPlan.js";
import { readNativeTaskValidationOutputs } from "./nativeTaskValidation.js";
import { waitingOf, type NativeTaskWaiting } from "./nativeTaskWaiting.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { validateAcpCommittedTail } from "../acp/acpCommittedUpdates.js";
import { validateAcpOrderedHistory } from "../acp/acpHistoryContinuity.js";
import { projectSessionUpdates, type AcpSessionUpdate } from "../acp/acpProjection.js";
import { StillOpen } from "./chatHelperQuestions.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import { isTurnCancelCause } from "../session/sessionTypes.js";
import type { StopCause } from "./nativeTaskStop.js";
import { memoryOf, type ChatMemory } from "../session/memoryParts.js";
import { messageCounter } from "../session/forkWords.js";
import { skillsOfMessages, type StartedSkill } from "../skills/skillEvidence.js";
import { answerWriters, type AnswerWriter } from "../session/answerWriters.js";
import type { EvidenceEvent } from "../types.js";
import { listApprovalRequests } from "../approvals/approvalChainStore.js";
import { getApprovalInboxItem } from "../approvals/approvalInbox.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import type { NativeTaskApproval, NativeTaskEvent, NativeTaskValidationOutput, NativeTaskHistory, NativeTaskPlan, NativeTaskUsage, NativeTaskView } from "./nativeTaskTypes.js";
import { stepAnswers, type StepAnswer } from "./refusedSteps.js";
import { opendirSync, lstatSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { getAgentPaths } from "../fleet/paths.js";
import { openFoldersNow } from "../toolhub/openFolders.js";
import { sha256Hex } from "../utils/hash.js";
import { costsOf, thinkingRows, thinkingTimes, thoughtsOf } from "./chatReads.js";

/** Bound the existing signed inbox reader before it loads request files. Returns when the newest of them was written, or 0. */
function assertInboxBound(workspace: string, agentId: string): number {
  const path = join(getAgentPaths(workspace, agentId).rootDir, "approvals", "requests");
  let dir: ReturnType<typeof opendirSync>;
  try { dir = opendirSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0; throw error; }
  let count = 0, bytes = 0, newest = 0;
  try {
    for (let file = dir.readSync(); file; file = dir.readSync()) {
      if (!file.name.endsWith(".json")) continue;
      const info = lstatSync(join(path, file.name));
      if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 || ++count > 4096 || (bytes += info.size) > 16 * 1024 * 1024) throw new Error("Signed approval inbox exceeds the native display bound");
      newest = Math.max(newest, Math.ceil(info.mtimeMs));
    }
  } finally { dir.closeSync(); }
  return newest;
}

function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function contentText(value: unknown): string {
  if (object(value) && value.type === "text" && typeof value.text === "string") return value.text;
  if (Array.isArray(value)) return value.map(item => object(item) ? contentText(item.content) : "").join("\n");
  return "";
}
/** The file that a step names (acpToolCallView.ts keeps out what leads outside), as a path from the workspace. "" for none. */
function fileOf(update: AcpSessionUpdate, workspace: string | undefined): string {
  const place: unknown = Array.isArray(update.locations) ? update.locations[0] : null;
  const path = workspace && object(place) && typeof place.path === "string" ? relative(realpathSync.native(workspace), place.path) : "";
  return redactSdkText(path.split(sep).join("/"));
}
/** `message` numbers the message that begins with this update; a later part of the same message has none. */
export function projectNativeTaskUpdate(update: AcpSessionUpdate, cursor: number, message?: number | null, recordId?: string, web?: WebRecord, writer?: AnswerWriter,
  answer?: StepAnswer, skill?: StartedSkill, workspace?: string): NativeTaskEvent | null {
  const kind = update.sessionUpdate === "agent_message_chunk" ? "assistant" : update.sessionUpdate === "user_message_chunk" ? "user"
    : update.sessionUpdate === "tool_call" ? "tool" : update.sessionUpdate === "tool_call_update" ? "tool-update" : null;
  if (kind === null) return null;
  // ACP has already checked the complete signed source sequence and original bytes.
  // Return a bounded receipt, not another base64 copy or a fabricated original filename.
  if (kind === "user" && object(update.content) && (update.content.type === "image" || update.content.type === "audio")) {
    const type = update.content.type, content = update.content;
    if (typeof content.data !== "string" || typeof content.mimeType !== "string") throw new Error("Native attachment projection is incomplete.");
    const bytes = Buffer.from(content.data, "base64");
    if (bytes.toString("base64") !== content.data) throw new Error("Native attachment projection is not canonical.");
    return { cursor, kind, text: `[Committed ${type}: ${content.mimeType}, ${bytes.length} bytes]`, evidence: "committed", ...(message ? { message } : {}),
      attachment: { type, mimeType: content.mimeType, byteLength: bytes.length, sha256: sha256Hex(bytes) } };
  }
  const text = redactSdkText(typeof update.title === "string" ? update.title : contentText(update.content));
  const meta = object(update._meta) ? update._meta["dev.agentmaturity.amc"] : null;
  const unknownOutcome = kind === "tool-update" && object(meta) && (meta.outcome === "TOOL_OUTCOME_UNKNOWN" || meta.outcome === "unknown");
  const file = kind === "tool" ? fileOf(update, workspace) : "";
  const status = unknownOutcome ? "unknown" : update.status;
  return { cursor, kind, text, evidence: "committed", ...(message ? { message } : {}),
    ...(file ? { file } : {}),
    ...(kind === "user" && message && skill ? { skill } : {}),
    ...(kind === "assistant" && web ? { web } : {}),
    ...(kind === "assistant" && recordId ? { recordId } : {}),
    ...(kind === "assistant" && writer),
    ...(kind === "tool-update" ? answer : {}),
    ...(typeof update.toolCallId === "string" ? { toolCallId: `call_${sha256Hex(update.toolCallId)}` } : {}),
    ...(typeof status === "string" ? { status } : {}) };
}
function standingPlan(update: AcpSessionUpdate): NativeTaskPlan | null {
  // ACP's current-plan projector authenticates and validates the signed record before constructing this update.
  const meta = (update._meta as Record<string, { clear?: boolean; listKind: "todo" | "plan"; revision: number;
    recordSha256: string; sourceStatuses: readonly string[]; summary?: string }>)["dev.agentmaturity.amc"]!;
  if (meta.clear === true) return null;
  const entries = update.entries as { content: string; status: string }[];
  const statuses = meta.sourceStatuses;
  const text = [typeof meta.summary === "string" ? meta.summary : "", ...entries.map((entry, index) => `[${statuses[index] ?? entry.status}] ${entry.content}`)].filter(Boolean).join("\n");
  return { kind: meta.listKind, revision: Number(meta.revision), recordSha256: meta.recordSha256, text: redactSdkText(text), evidence: "committed", scope: "current-record" };
}
export function unavailableTaskHistory(hasSession: boolean, error: string | undefined, retryable: boolean, tooLong = false): NativeTaskHistory {
  return {
    status: hasSession ? "unavailable" : "not-started", backend: null, headEventHash: null, eventCount: 0,
    ...(hasSession && retryable ? { retryable: true } : {}), ...(hasSession && tooLong ? { tooLong } : {}),
    message: hasSession ? error ?? "Persisted history is unavailable. Refresh after restoring the original evidence."
      : "No native session has been recorded yet. Admission is not task completion."
  };
}

/** A row of the list. It says so itself, because a page must not take it for a checked record. */
export const NOT_READ: NativeTaskHistory = Object.freeze({ status: "not-read", backend: null, headEventHash: null, eventCount: 0,
  message: "The list does not check the record of a chat. Open the chat to check it." });

export interface NativeTaskProjection {
  /** Internal only. The signed owner before dispatch and the unsealed tail at the next read. */
  readonly writer?: ReturnType<typeof readSessionWriter>;
  readonly interruptedAt?: number;
  /** Internal only. The rows that this view was built from. Missing when the view also shows files that can change without a row (a question that waits, the output of a check). */
  readonly sameWhile?: { readonly historySha256: string; readonly builtAt: number; readonly foldersSha256?: string };
  readonly history: NativeTaskHistory;
  readonly storeHeadEventHash: string;
  readonly validation: NativeValidationResult;
  readonly memory: ChatMemory;
  /** What the chat cost so far, by the prices that AMC knows, or null. */
  readonly spentUsd: number | null;
  readonly usage: NativeTaskUsage; readonly plans: readonly NativeTaskPlan[]; readonly waiting?: NativeTaskWaiting; readonly handed?: HandedOver; readonly kept?: KeptView;
  readonly validationOutputs: readonly NativeTaskValidationOutput[];
  readonly events: readonly NativeTaskEvent[]; readonly nextCursor: number; readonly firstCursor: number;
  /** Each recorded part of a message of the person, with the number of the message that begins there or null. */
  readonly web?: ReadonlyMap<string, WebRecord>;
  readonly writers: ReadonlyMap<string, AnswerWriter>;
  readonly answers?: ReadonlyMap<string, StepAnswer>;
  readonly skills?: ReadonlyMap<string, StartedSkill>;
  readonly messages: ReadonlyMap<string, number | null>;
  readonly droppedEvents: number; readonly ending: string | null; readonly closed: boolean;
  readonly leftOut?: number;
  /** How hard the newest request asks the AI to think. Left out when the AI decides. */
  readonly thinks?: Effort;
  /** Every host that got a question of this chat. */
  readonly hosts: readonly string[];
  readonly endingId: string | null;
  readonly endingTurn: number | null;
  /** The last turn names a different record. The task descriptor itself keeps only the refusal code. */
  readonly differentRecord?: true;
  /** The limit that ended the last answer, or that kept the next one from beginning. */
  readonly stopCause?: StopCause;
  readonly lastCheck: TurnCheckRow | undefined;
  readonly approvals: readonly NativeTaskApproval[]; readonly approvalError: string | null;
}

/** What the page shows without asking for more: about ten answers of 64 steps. Older ones come with "Show earlier answers". */
export const MOST_EVENTS = 2_048, MOST_EVENT_BYTES = 8 * 1024 * 1024;

/** The words of a chat stand in files beside the rows. They are opened again after this time, also when no row is new. */
const WHOLE_LOOK_MS = 60_000;
/** About 480 steps that each read a page. One look at 18 MiB took a second and 600 MB of memory, so more is too slow today. */
const MOST_CHAT_BYTES = 32 * 1024 * 1024, MOST_CHAT_ROWS = 100_000;
/** One answer can take a chat past that limit. A copy of it is much shorter, so AMC reads up to this much once to make it. */
export const MOST_COPIED_BYTES = 2 * MOST_CHAT_BYTES;
export const TOO_LONG = "This chat has grown too long for AMC to open. Its record is whole. Go on in a new chat.";
export class ChatTooLongError extends Error { constructor() { super(TOO_LONG); } }

/** Authenticate before rendering. No summary or ACP stop code is promoted to a whole-ledger verdict. */
export function authenticatedHistory(workspace: string, sessionId: string, agentId: string, history = loadSessionEventHistory({ workspace, sessionId, agentId }), most = MOST_CHAT_BYTES) {
  const rows = history.events, bytes = rows.reduce((sum, row) => sum + Buffer.byteLength(row.meta_json), 0);
  if (rows.length > MOST_CHAT_ROWS || bytes > most) throw new ChatTooLongError();
  if (rows.length === 0) throw new Error("Native session has no committed opening.");
  validateAcpCommittedTail(workspace, sessionId, rows, 0, null);
  const opened = rows.map(row => evidenceWithOpenedMetadata(workspace, row));
  if (opened[0]?.event_type !== "session/open" || JSON.parse(opened[0].meta_json).agentId !== agentId) throw new Error("Native session belongs to a different agent.");
  validateAcpOrderedHistory(workspace, rows);
  return { ...history, events: opened, stored: rows, long: rows.length * 2 > MOST_CHAT_ROWS || bytes * 2 > MOST_CHAT_BYTES };
}

const timelineTypes = new Set(["session/open", "turn/start", "request/header", "request/response", "request/failure",
  "tool/call", "tool/result", "approval/request", "approval/answer", "session/recovery-claim", "session/recovered",
  "tool/reconciled", "turn/end", "turn/seal", "session/close"]);

/** Display only. A missing journal entry cannot establish that a write did not happen. Inspect the whole
 * authenticated session before clipping the display, including when a second reconciliation returned nothing.
 * `answer`: the hash of a turn/end, to read what the AI was thinking before it. null when it is not in this chat. */
export function readNativeTimeline(workspace: string, sessionId: string, agentId: string, answer?: string) {
  const history = authenticatedHistory(workspace, sessionId, agentId);
  const events = [];
  const pending = new Set<string>();
  // From all rows, before the list below is cut. A price is an extra: without it the check of the effects still has to work.
  let costs: ReturnType<typeof costsOf> | undefined;
  try { costs = costsOf(history.events, sessionId); } catch { /* no price is shown */ }
  const thinking = thinkingRows(history.events), times = thinkingTimes(history.events, thinking), asked = answer === undefined ? undefined : thinking.get(answer);
  for (const [index, row] of history.events.entries()) {
    if (!timelineTypes.has(row.event_type)) continue;
    const type = row.event_type;
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    if (type === "tool/call" || type === "tool/result" || type === "tool/reconciled") {
      const id = meta.toolCallId;
      if (typeof id !== "string" || !id) throw new Error("Missing tool call identity");
      if (type === "tool/call") pending.add(id);
      else if (type === "tool/result") {
        if (meta.outcome === "TOOL_OUTCOME_UNKNOWN") pending.add(id);
        else pending.delete(id);
      } else if (meta.result === "completed" || meta.result === "denied" || (meta.result === "not-found" && meta.rule === "may-repeat")) {
        pending.delete(id);
      } else pending.add(id);
    }
    const cost = costs?.answers.get(row.id);
    events.push({ index, type, ts: row.ts, eventHash: row.event_hash, ...(cost && { cost }), ...(thinking.get(row.event_hash)?.length && { thinking: true }), ...(times.has(row.event_hash) && { thought: times.get(row.event_hash) }) });
  }
  return { eventCount: history.events.length, headEventHash: history.headEventHash,
    events: events.slice(-256), truncated: events.length > 256, review: pending.size ? "check-effects" : "none-flagged",
    ...(costs && { cost: costs.chat }), ...(answer !== undefined && { thoughts: asked ? thoughtsOf(workspace, asked) : null }) };
}

const folderDigest = (paths: readonly string[]): string => sha256Hex(JSON.stringify(paths));

/** `last` is what this function gave at the look before, for the same chat. Check the rows and any folder list used to name a read.
 * `before`: show the newest parts that stand before this position, for "Show earlier answers". */
export function readNativeTaskProjection(workspace: string, sessionId: string, agentId: string, last?: NativeTaskProjection, before = Infinity): NativeTaskProjection {
  const read = loadSessionEventHistory({ workspace, sessionId, agentId });
  if (last?.sameWhile && last.sameWhile.historySha256 === read.historySha256 && Date.now() - last.sameWhile.builtAt < WHOLE_LOOK_MS
    && (last.sameWhile.foldersSha256 === undefined || last.sameWhile.foldersSha256 === folderDigest(openFoldersNow(workspace, agentId))))
    return { ...last, storeHeadEventHash: read.storeHeadEventHash };
  const history = authenticatedHistory(workspace, sessionId, agentId, read);
  const rows = history.events;
  const events: NativeTaskEvent[] = [];
  const plans: NativeTaskPlan[] = [];
  const open = new StillOpen(), requests = open.questions;
  let leftOut: number | undefined, thinks: Effort | undefined, stopCause: StopCause | undefined;
  let interrupted = false;
  let endingTurn: number | null = null;
  const endings: EndedAnswer[] = [];
  let bytes = 0, cursor = 0, droppedEvents = 0, ending: string | null = null, endingId: string | null = null, closed = false;
  for (const row of rows) {
    if (row.event_type === "turn/start") { interrupted = true; stopCause = undefined; }
    if (row.event_type === "loop/cancel") { const { cause } = JSON.parse(row.meta_json) as { cause?: unknown }; if (isTurnCancelCause(cause) && cause.kind === "limit") stopCause = cause; }
    if (row.event_type === "turn/seal") interrupted = false;
    if (row.event_type === "request/header") {
      const header = parseRequestHeaderMeta(row.meta_json), level = levelIn(header?.params ?? {});
      leftOut = header?.leftOutMessages; thinks = level === null || level === "tokens" ? undefined : level;
    }
    open.add(row);
    if (row.event_type === "turn/end") {
      const meta = readTurnEndMeta(row.meta_json);
      endingTurn = meta?.turn ?? null;
      ending = meta?.reason ?? null;
      if (meta) stopCause = meta.cancelCause?.kind === "limit" ? meta.cancelCause : undefined;
      endingId = row.id;
      endings.unshift({ turn: endingTurn, reason: ending }); endings.length = Math.min(endings.length, 2);
    }
    if (row.event_type === "session/close") closed = true;
  }
  // Remember the exact list used for names, including an empty list in case a folder opens again.
  let foldersSha256: string | undefined;
  const answers = stepAnswers(workspace, agentId, rows, paths => { foldersSha256 = folderDigest(paths); });
  const web = webAnswers(rows), writers = answerWriters(rows), skills = skillsOfMessages(rows);
  const messages = new Map<string, number | null>(), numberOf = messageCounter();
  const said: Said = new Map();
  const collectUpdate = (update: AcpSessionUpdate, source: EvidenceEvent): void => {
    keepSaid(said, update, source);
    if (update.sessionUpdate === "plan") { const plan = standingPlan(update); if (plan) plans.push(plan); else plans.length = 0; return; }
    if (update.sessionUpdate === "user_message_chunk") messages.set(source.id, numberOf(source));
    const event = projectNativeTaskUpdate(update, ++cursor, messages.get(source.id), history.backend === "sqlite" ? source.id : undefined, web.get(source.id), writers.get(source.id), answers.get(source.id), skills.get(source.id), workspace);
    if (!event) { cursor--; return; }
    if (cursor >= before) return;
    const size = Buffer.byteLength(JSON.stringify(event));
    // Oversized individual blocks are withheld, never silently shortened into an apparently exact quote.
    if (size > MOST_EVENT_BYTES) { droppedEvents++; return; }
    events.push(event); bytes += size;
    while (events.length > MOST_EVENTS || bytes > MOST_EVENT_BYTES) { bytes -= Buffer.byteLength(JSON.stringify(events.shift()!)); droppedEvents++; }
  };
  // Provenance is a cross-row contract. The shared projector checks the whole
  // history while this local collector retains only the bounded Studio suffix.
  // A later refusal discards these local arrays before any view is returned.
  const projected = projectSessionUpdates(workspace, rows, 0, { includeUser: true, includeCurrentPlans: true, collectUpdate });
  if (projected.unsigned !== 0) throw new Error("Native history contains unsigned output.");
  const approvals: NativeTaskApproval[] = [];
  let approvalError: string | null = null;
  if (requests.size > 0 || open.helpers.size > 0) {
    try {
      open.addHelpers(assertInboxBound(workspace, agentId), id => authenticatedHistory(workspace, id, agentId).events);
      if (requests.size > 32) throw new Error();
      const candidates = requests.size > 0 ? listApprovalRequests({ workspace, agentId }) : [];
      for (const candidate of candidates) {
        const native = requests.get(candidate.intentId);
        if (!native) continue;
        const item = getApprovalInboxItem({ workspace, agentId, approvalRequestId: candidate.approvalRequestId });
        if (item.request.agentId !== agentId || item.request.toolName !== native.toolName || item.request.actionClass !== native.actionClass
          || !item.requestIntegrity.valid || !item.chainIntegrity.valid || !item.contextIntegrity.valid) throw new Error();
        if (item.status !== "PENDING") continue;
        approvals.push({ approvalRequestId: item.request.approvalRequestId, requestDigestSha256: item.requestDigestSha256,
          toolName: item.request.toolName, actionClass: item.request.actionClass, riskTier: item.request.riskTier,
          status: item.status, required: item.quorum.required, received: item.quorum.received, expiresTs: item.request.expiresTs,
          rolesAllowed: [...item.request.rolesAllowed], ...(native.helper === undefined ? {} : { helper: native.helper }) });
      }
    } catch { approvals.length = 0; approvalError = "Pending approval records could not be authenticated; use the signed approval inbox before deciding."; }
  }
  const validation = projectNativeValidation(workspace, history.stored);
  const { requestReports: reports, cost, issues, ...usage } = projectNativeRunUsage(rows, sessionId);
  const unsent = new Set(reports?.flatMap(({ dispatchAttempted, headerEventId }) => dispatchAttempted === false ? [headerEventId] : []));
  const spent = foldNativeRequestCosts(cost?.requests.filter(({ headerEventId }) => !unsent.has(headerEventId)) ?? [], cost?.status === "invalid");
  const apiCost = usage.status === "recorded" && usage.syntheticRequests === 0 ? singleRequestPrice(cost) : undefined;
  const newest = history.stored.at(-1)!, validationOutputs = readNativeTaskValidationOutputs(workspace, rows, validation),
    handed = handedOver(workspace, rows, endings), kept = interrupted ? undefined : keptView(workspace, rows, said);
  const waiting = interrupted ? waitingOf(rows) : undefined;
  const refusal = ending === "error" && endingTurn !== null && !interrupted
    ? projectNativeRunDiagnostics(rows, sessionId).filter(row => row.turn === endingTurn).at(-1)?.guidance : undefined;
  return { writer: readSessionWriter(newest), ...(interrupted ? { interruptedAt: newest.ts } : {}),
    ...(refusal?.code === "AMC_AGENT_RULES_REFUSED" && refusal.summary === DIFFERENT_RECORD ? { differentRecord: true } : {}),
    ...(requests.size || open.helpers.size || validationOutputs.length ? {} : { sameWhile: { historySha256: history.historySha256, builtAt: Date.now(), ...(foldersSha256 && { foldersSha256 }) } }),
    history: { status: "authenticated", backend: history.backend, headEventHash: history.headEventHash,
      eventCount: rows.length, ...(history.long ? { long: true as const } : {}), message: "Persisted session metadata authenticated. Displayed payloads are checked separately; full run verification remains a separate action." },
    storeHeadEventHash: history.storeHeadEventHash, validation, spentUsd: spent.status === "complete" ? spent.attributedSubtotalUsd : null, usage: { ...usage, issueCount: issues.length, ...(apiCost ? { apiCost } : {}) }, plans, validationOutputs,
    memory: memoryOf(rows, messages), ...(leftOut ? { leftOut } : {}), ...(thinks ? { thinks } : {}), ...(waiting ? { waiting } : {}), hosts: askedHosts(rows), ...(handed ? { handed } : {}), ...(kept ? { kept } : {}), events, messages, web, writers, answers, skills, nextCursor: cursor, firstCursor: events[0]?.cursor ?? cursor + 1, droppedEvents, ending, endingId, endingTurn, ...(stopCause ? { stopCause } : {}),
    lastCheck: finalTurnCheck(projectTurnChecks(rows)), closed, approvals, approvalError };
}


/** `check` holds what the checks said after the last answer, also when a refused step keeps the answer itself unsettled (docs/CONSOLE.md, `/goal`). */
export function completionForTask(history: NativeTaskProjection | null | undefined, execution: ExecutionStatus | null,
  validation: NativeValidationResult, requested: boolean, interrupted: boolean): NonNullable<NativeTaskView["completion"]> {
  const check = history?.lastCheck, completion = taskCompletion({ turn: history?.endingTurn ?? null, check, execution,
    requested, validation: requested ? validation : history?.validation ?? validation, interrupted });
  return interrupted || !check || check.turn !== completion.turn ? completion : { ...completion,
    check: { status: check.status, reason: check.reason, ...(check.verificationChanged ? { testsChanged: true as const } : {}) } };
}
