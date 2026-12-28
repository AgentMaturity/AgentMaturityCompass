import { workspaceAfterEditChecks } from "../agent/verifyOnStop.js";
import { AFTER_WEB, AFTER_YES } from "../enforce/ownChatInput.js";
import { lastChainCheck, rememberCheck, type ChainCheck } from "./chainCheck.js";
import { callPaper } from "./callPaper.js";
import { personAnswered } from "./recordStrength.js";
import { FULL_REPORT_EXPORT } from "../audit/disclosureTools.js";
/**
 * What the console shows an auditor and an approver about native agent sessions (UX-04, UX-05): the sessions a CLI chat
 * or run wrote, each with the actions it took, an export of one session for an auditor, and, for an approval still
 * waiting, the exact call it would let run. Read-only: nothing here writes, signs or seals.
 *
 * The call shown for an approval is the one the session recorded before the person was asked, and only when its
 * arguments hash to the digest the signed request binds (`callMatchesRequest`); otherwise it says why it is not shown.
 */
import type { ToolHubService } from "../toolhub/toolhubServer.js";
import { AI_REVIEW_TOOL, aiReviewFor } from "../residency/aiReview.js";
import { studioRule } from "../approvals/approvalEligibility.js";
import { isApprovalInitiator } from "../approvals/approvalQuorum.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { isToolhubCommand, privateCommandOption } from "../toolhub/commandArguments.js";
import { displayWord } from "../toolhub/blastRadiusConsent.js";
import { visibleApprovalName } from "../utils/terminalEscape.js";
import { plainWords } from "../approvals/plain/commandWords.js";
import { EDITOR_NAMES } from "../approvals/editorYes.js";
import { closedSetFor, gitBeginsAbove } from "../rules/commandSites.js";
import { onlyLooks } from "../rules/onlyLooks.js";
import { chatYesRefusal, readingEndedYes, shellStep, smallChangesRefusal, type AskedStep } from "../approvals/standing/grant.js";
import { reviewedExport } from "../audit/externalShare.js";
import { realpathSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { countedApprovalDecisions, listApprovalDecisions, loadApprovalRequestRecord, type ApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { approvalRuleForAction, loadApprovalPolicy, loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { projectHookRuns, type HookRunView } from "../extensions/nativeCommandHookEvidence.js";
import { buildSessionExport } from "../observability/sessionExport.js";
import { renderSessionExportHtml } from "../observability/sessionExportHtml.js";
import { readApprovalAnswerMeta } from "../session/approvalEventMeta.js";
import { readEventPayload } from "../session/eventPayload.js";
import { loadSessionEventHistory, loadCompleteSessionEventHistory, loadListableSessionHistory, SessionHistoryRefused, type SessionHistoryRefusal } from "../session/sessionEventHistory.js";
import { summarizeNativeSessions } from "../session/latestSession.js";
import { sessionOrphanWarning } from "../session/sessionOrphanDisposition.js";
import { callMatchesRequest, describeReportedCall } from "../setup/nativeApprovalPreview.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import type { EvidenceEvent } from "../types.js";
import { backgroundCall, startOfBackground } from "../jobs/backgroundCommand.js";
import { nativeToolDefinition } from "../tools/builtin/nativeToolSchemas.js";
import { copyNamed } from "../tools/chatCopy.js";
import { copyOfRows } from "../session/chatCopyRow.js";
import { copyPlace } from "../toolhub/copyPlaces.js";
import { settledArguments } from "../tools/toolArguments.js";
import { commitWithoutName } from "../sandbox/commitName.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { sha256Hex } from "../utils/hash.js";
import { clock } from "../utils/time.js";
import { canonicalize } from "../utils/json.js";

/** A native session id as AMC mints them; anything else is refused before it reaches a file name or a store. */
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;
const MAX_SESSIONS = 50;
const MAX_ACTIONS = 20;
const MAX_HOOKS = 20;

export interface AuditAction {
  readonly tool: string;
  readonly outcome: string;
  readonly simulated?: true;
  readonly approvedBy: string | null;
  readonly at: number;
}

export interface SessionAction extends Omit<AuditAction, "simulated"> {
  readonly simulated: boolean;
  readonly index: number;
  readonly actionClass: string | null;
  readonly askedAt?: number;
  readonly answeredAt?: number;
}

export interface AuditSession {
  readonly sessionId: string;
  readonly agentId: string | null;
  readonly sealed: boolean;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly turns: number;
  readonly actions: readonly AuditAction[];
  readonly moreActions: number;
  /** HP-28 hook runs of this session, newest MAX_HOOKS, as plain fields; a PermissionRequest refusal is event PermissionRequest, decision deny. */
  readonly hooks?: readonly HookRunView[];
  readonly moreHooks?: number;
  /**
   * Present when this session's own record cannot be read (its lifecycle record is missing or does not match its
   * rows): the row is listed under every agent, never sealed, with no actions, so an auditor sees it is broken.
   */
  readonly unreadable?: { readonly code: SessionHistoryRefusal; readonly reason: string };
}

function meta(row: EvidenceEvent): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(row.meta_json);
    return parsed !== null && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

/** Who decided an approval, from the signed approvals record it names (the session row says only which engine answered). */
function approverOf(workspace: string, agentId: string | null, approvalRequestId: string | null): string | null {
  if (approvalRequestId === null) return null;
  try {
    // An answer that stands on a yes for the whole chat names that yes: nobody answered at this moment.
    const names = listApprovalDecisions({ workspace, agentId: agentId ?? undefined, approvalRequestId, includeUncounted: true })
      .flatMap((d) => d.decision === "DENY" ? [] : d.standing !== undefined ? [`the yes of ${d.username} from ${clock(d.standing.since)}`]
        : d.editor !== undefined ? [`${d.username}, in ${EDITOR_NAMES[d.editor.name]}`]
        : countedApprovalDecisions([d]).map((row) => row.username));
    return names.length === 0 ? null : [...new Set(names)].join(", ");
  } catch {
    return null;
  }
}

/** Each tool call of one session, in order, with its recorded outcome and who approved it (when a person did). */
function actionsOf(workspace: string, agentId: string | null, rows: readonly EvidenceEvent[], detailed = false): SessionAction[] {
  const answers = new Map<string, string>();
  const details = new Map<string, { actionClass: string | null; askedAt?: number; answeredAt?: number }>();
  const key = (m: Record<string, unknown>, id: string) => JSON.stringify([m.turn, m.step, id]);
  const asked = new Map<string, string>();
  const simulated = new Set<string>();
  for (const row of rows) {
    const m = meta(row);
    if (row.event_type === "audit" && m.auditType === "TOOL_CALL_ALLOWED" && m.effectiveMode === "SIMULATE"
      && text(m.actionClass) && m.actionClass !== "READ_ONLY" && m.parentToken === null) {
      const owner = m.ownerStep as { sessionId?: unknown; turn?: unknown; step?: unknown; callId?: unknown } | undefined;
      if (owner?.sessionId === row.session_id && owner.callId === m.callId) {
        simulated.add(JSON.stringify([owner.turn, owner.step, owner.callId, m.toolName]));
      }
    }
    if (row.event_type === "audit" && text(m.callId) && text(m.actionClass)) {
      const owner = m.ownerStep as Record<string, unknown> | undefined;
      const call = key(owner ?? m, m.callId as string);
      details.set(call, { ...details.get(call), actionClass: text(m.actionClass) });
    }
    if (row.event_type === "approval/request" && text(m.approvalId) && text(m.toolCallId)) {
      const call = key(m, m.toolCallId as string);
      asked.set(m.approvalId as string, call);
      details.set(call, { actionClass: text(m.actionClass), askedAt: row.ts });
    }
    if (row.event_type === "approval/answer" && text(m.approvalId)) {
      const call = asked.get(m.approvalId as string);
      if (call === undefined) continue;
      details.set(call, { ...details.get(call)!, answeredAt: row.ts });
      const approver = approverOf(workspace, agentId, text(m.approvalRequestId))
        ?? (detailed ? (personAnswered(m) ? "a person" : null) : text(m.answeredBy) ?? "a person");
      if (m.answer === "allow" && approver) answers.set(call, approver);
    }
  }
  const calls = new Map<string, SessionAction>();
  for (const row of rows) {
    const m = meta(row);
    const id = text(m.toolCallId);
    if (id === null) continue;
    const identity = key(m, id);
    if (row.event_type === "tool/call") calls.set(identity, { index: calls.size + 1, simulated: false, actionClass: text(m.actionClass), ...details.get(identity),
      tool: text(m.toolName) ?? "a tool", outcome: "no result recorded", approvedBy: answers.get(identity) ?? null, at: row.ts });
    const call = calls.get(identity);
    if (row.event_type === "tool/result" && call !== undefined) {
      const outcome = text(m.outcome) ?? "unknown";
      calls.set(identity, { ...call, outcome,
        ...(outcome === "OK" && simulated.has(JSON.stringify([m.turn, m.step, id, call.tool])) ? { simulated: true } : {}) });
    }
  }
  return [...calls.values()];
}

export function sessionActions(workspace: string, agentId: string, sessionId: string): SessionAction[] | null {
  try {
    const history = loadSessionEventHistory({ workspace, agentId, sessionId });
    return actionsOf(workspace, agentId, history.events, true);
  } catch (error) {
    if (error instanceof SessionHistoryRefused && (error.code === "MISSING" || error.code === "IDENTITY_MISMATCH")) return null;
    throw error;
  }
}

/** The store's files: when none changed, the verified list built from them is reused instead of loading the history again. */
export function storeKey(workspace: string): string {
  return ["evidence.sqlite", "evidence.sqlite-wal", "evidence.sqlite-journal", "jsonl", join("jsonl", "events.jsonl"),
    join("jsonl", "sessions.jsonl"), "session-store.json", join("keys", "monitor_ed25519.pub"), join("keys", "monitor_history.json")].map((file) => {
    try {
      const stat = lstatSync(join(workspace, ".amc", file));
      return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
    } catch { return "-"; }
  }).join("|");
}
/** Every agent's sessions per workspace, keyed on the store's files; each request filters by agent (one build serves all). */
const built = new Map<string, { readonly key: string; readonly sessions: readonly AuditSession[] }>();

/**
 * Every native session of every agent, newest first, from one verified read of the history; each session's rows grouped
 * in one pass. A session whose own record cannot be read is a row of its own (`unreadable`), never dropped.
 */
function buildAuditSessions(workspace: string): readonly AuditSession[] {
  let failure: { firstError?: string; records: number } | undefined;
  let result: ReturnType<typeof loadListableSessionHistory>;
  try {
    result = loadListableSessionHistory(workspace, ([firstError], { events }) => { failure = { firstError, records: events.length }; });
  } catch (error) {
    rememberCheck(workspace, { whole: false, records: 0, ...failure, ok: error instanceof SessionHistoryRefused && error.code === "TAMPERED" ? false : null,
      texts: "not-read" });
    throw error;
  }
  const { history, unreadable } = result;
  if (history.backend === "sqlite") rememberCheck(workspace, { whole: false, records: history.verification.checkedStoreEventCount,
    ok: unreadable.length ? null : true, texts: history.verification.payloads });

  const rowsBy = new Map<string, EvidenceEvent[]>();
  for (const row of history.events) {
    const rows = rowsBy.get(row.session_id);
    if (rows === undefined) rowsBy.set(row.session_id, [row]);
    else rows.push(row);
  }
  // The agent argument only decides `canResume`, which this list does not show; agents are filtered per request.
  const readable: AuditSession[] = summarizeNativeSessions(workspace, "", history).filter((summary) => summary.source === "native").map((summary) => {
    const rows = rowsBy.get(summary.sessionId) ?? [];
    const actions = actionsOf(workspace, summary.agentId, rows);
    const hooks = projectHookRuns(rows);
    return { sessionId: summary.sessionId, agentId: summary.agentId, sealed: summary.state === "sealed", startedAt: rows[0]?.ts ?? summary.updatedAt,
      updatedAt: summary.updatedAt, turns: summary.turns, actions: actions.slice(-MAX_ACTIONS).map(({ index: _i, askedAt: _a, answeredAt: _b, actionClass: _c, simulated, ...action }) =>
        simulated ? { ...action, simulated: true as const } : action),
      moreActions: Math.max(0, actions.length - MAX_ACTIONS),
      hooks: hooks.slice(-MAX_HOOKS), moreHooks: Math.max(0, hooks.length - MAX_HOOKS) };
  });
  // Broken sessions first: they are what an auditor must see, and their own times cannot be trusted for ordering.
  const broken: AuditSession[] = unreadable.map((entry) => ({ sessionId: entry.sessionId, agentId: null, sealed: false, startedAt: 0, updatedAt: 0, turns: 0,
    actions: [], moreActions: 0, unreadable: { code: entry.code, reason: entry.reason } }));
  return [...broken, ...readable];
}

/**
 * One page of the workspace's native sessions for one agent, newest first (M7): at most `limit` (1-50) sessions and 20
 * actions each, continued with `cursor`. Unreadable sessions have no knowable agent and are listed for every agent. The
 * history has no per-session index, so the list is built from one verified read and reused until the store's files
 * change; a GET that finds them unchanged reads nothing.
 */
export function listAuditSessions(workspace: string, agentId = "default", page: { readonly limit?: number; readonly cursor?: string | null } = {}):
  { readonly sessions: readonly AuditSession[]; readonly total: number; readonly nextCursor: string | null; readonly chain: ChainCheck | null } {
  const key = storeKey(workspace);
  let cached = built.get(workspace);
  if (cached === undefined || cached.key !== key) {
    cached = { key, sessions: buildAuditSessions(workspace) };
    built.set(workspace, cached);
  }
  const mine = cached.sessions.filter((session) => session.unreadable !== undefined || session.agentId === agentId);
  const limit = Math.min(MAX_SESSIONS, Math.max(1, Math.trunc(page.limit ?? 20) || 20));
  const start = page.cursor !== undefined && page.cursor !== null && /^[0-9]{1,6}$/.test(page.cursor) ? Number(page.cursor) : 0;
  const sessions = mine.slice(start, start + limit);
  return { sessions, chain: lastChainCheck(workspace), total: mine.length, nextCursor: start + limit < mine.length ? String(start + limit) : null };
}

/**
 * One session as a file for an auditor: the signed record (`json`, what `amc-verify` and `amc session verify-export`
 * read) or the readable page (`html`). Payloads are not embedded, but every row's signed metadata is, and some carries
 * content (a Gemini part's call arguments and reply text, an approval question, a provider's error message), so the
 * route is for AUDITOR and OWNER only (src/api/accessPolicy.ts), as a review packet is.
 */
export function sessionAuditExport(workspace: string, sessionId: string, format: "json" | "html"):
  { readonly status: 200; readonly fileName: string; readonly contentType: string; readonly body: string; readonly workspaceWarning?: string }
  | { readonly status: 400 | 404 | 409; readonly error: string } {
  if (!SESSION_ID.test(sessionId)) return { status: 400, error: "not a session id" };
  let unreadableCount = 0;
  let orphanSessionCount = 0;
  let doc: ReturnType<typeof buildSessionExport>;
  try {
    const { history, unreadable } = loadListableSessionHistory(workspace);
    const broken = unreadable.find((entry) => entry.sessionId === sessionId);
    if (broken !== undefined) return { status: 409, error: broken.reason };
    if (!history.sessions.some((record) => record.session_id === sessionId)) return { status: 404, error: "no such session in this workspace" };
    unreadableCount = unreadable.length;
    doc = buildSessionExport({ workspace, sessionId, includeContent: false, onOrphans: count => { orphanSessionCount = count; } });
  } catch (error) {
    if (!(error instanceof SessionHistoryRefused)) throw error;
    // Workspace integrity failures outside the isolated cases can still block export.
    if (unreadableCount > 0) {
      return { status: 409, error: `This session cannot be exported while ${unreadableCount} other session(s) in this workspace have an incomplete record that cannot be read. Run amc verify in this workspace for the detail.` };
    }
    return { status: 409, error: `No session is exported: this workspace's evidence did not pass its checks (${error.code}). Run amc verify in this workspace for the detail.` };
  }
  const fileName = `amc-session-${sessionId.slice(0, 8)}.${format}`;
  const workspaceWarning = sessionOrphanWarning(orphanSessionCount);
  if (workspaceWarning !== null) doc = { ...doc, workspaceNotice: { orphanSessionCount, text: workspaceWarning } };
  const response = { status: 200 as const, fileName, ...(workspaceWarning === null ? {} : { workspaceWarning }) };
  return format === "json"
    ? { ...response, contentType: "application/json; charset=utf-8", body: JSON.stringify(doc, null, 2) }
    : { ...response, contentType: "text/html; charset=utf-8", body: renderSessionExportHtml(doc) };
}

type Coercions = readonly { readonly field: string; readonly from: string; readonly to: string }[];
const TYPE_WORDS: Readonly<Record<string, string>> = { string: "text", integer: "a whole number", number: "a number", boolean: "true or false",
  array: "a list", object: "an object", null: "empty", omitted: "left out" };
const typeWords = (type: string): string => TYPE_WORDS[type] ?? type.replace(/^name /, "the name ");

/** HP-14, for an approver: which fields AMC converted before anyone saw the call, in words. The copy that a chat works in is no other form of the call. */
function adjustedWords(coercions: Coercions): string[] {
  const copy = copyNamed(coercions), converted = coercions.filter(({ from }) => from !== "folder");
  return [...(copy === undefined ? [] : [`This chat works in "${copy}", a copy of this folder. Your own files stay as they are.`]),
    ...(converted.length === 0 ? [] : [`AMC converted part of this call before anyone was asked, because the agent sent it in a slightly different form: ${
      converted.map((item) => `${item.field} (sent as ${typeWords(item.from)}, read as ${typeWords(item.to)})`).join(", ")}. What is shown here is what will run.`])];
}

/**
 * HP-14: the call as it runs, when its approval row says AMC coerced it: the recorded model text coerced again by the
 * tool's own rules, and in a chat that works in a copy of the folder placed there again. It is shown only if that repeats exactly the coercions the row recorded; the digest check follows.
 */
function coercedCall(workspace: string, call: { toolName: string; rawArguments: string }, recorded: unknown):
  { toolName: string; rawArguments: string; adjusted?: Coercions } | { unavailable: string } {
  if (!Array.isArray(recorded) || recorded.length === 0) return call;
  let args: unknown;
  try { args = JSON.parse(call.rawArguments); } catch { args = null; }
  const again = args !== null && typeof args === "object" && !Array.isArray(args)
    ? settledArguments(nativeToolDefinition(workspace, call.toolName), call.toolName, args as Record<string, unknown>, copyNamed(recorded)) : null;
  if (again === null || canonicalize(again.coercions) !== canonicalize(recorded)) {
    return { unavailable: "AMC adjusted this call's arguments, and that adjustment could not be repeated here, so the call is not shown" };
  }
  return { toolName: call.toolName, rawArguments: JSON.stringify(again.arguments), adjusted: again.coercions };
}

/** The chat, the call and the signed word of the chat whether one yes may cover it for longer; null when AMC cannot read them. */
export function askedStep(workspace: string, request: ApprovalRequestRecord): AskedStep | null {
  try {
    const events = loadCompleteSessionEventHistory({ workspace }).events, asked = askedRow(events, request);
    const call = asked === undefined ? null : recordedCall(workspace, request, events);
    if (asked === undefined || call === null || "unavailable" in call) return null;
    return { sessionId: asked.session_id, call: { toolName: call.toolName, rawArguments: call.rawArguments }, mayStand: meta(asked).mayStand === true };
  } catch { return null; }
}

const askedRow = (events: readonly EvidenceEvent[], request: ApprovalRequestRecord): EvidenceEvent | undefined =>
  events.find((row) => row.event_type === "approval/request" && meta(row).approvalId === request.intentId);

/** A person said no to this same step earlier in this chat: who, and when. Read from the signed answers; null when nobody did. */
export function earlierNo(workspace: string, request: ApprovalRequestRecord): { readonly by: string; readonly at: number } | null {
  const same = (call: { toolName: string; rawArguments: string }): string => {
    const command = shellStep(call);
    return canonicalize([call.toolName, command ?? JSON.parse(call.rawArguments === "" ? "{}" : call.rawArguments)]);
  };
  try {
    const events = loadCompleteSessionEventHistory({ workspace }).events, asked = askedRow(events, request);
    const call = asked === undefined ? null : recordedCall(workspace, request, events);
    if (asked === undefined || call === null || "unavailable" in call) return null;
    const answers = events.slice(0, events.indexOf(asked)).filter((row) => row.session_id === asked.session_id && row.event_type === "approval/answer").reverse();
    for (const row of answers) {
      const { answer, approvalRequestId } = readApprovalAnswerMeta(row.meta_json) ?? {};
      if (answer !== "deny" || !approvalRequestId) continue;
      const which = { workspace, agentId: request.agentId, approvalRequestId };
      const before = recordedCall(workspace, loadApprovalRequestRecord({ ...which, requireValidSignature: true }), events);
      if (before === null || "unavailable" in before || same(before) !== same(call)) continue;
      const no = listApprovalDecisions(which).find((entry) => entry.decision === "DENY");
      if (no !== undefined) return { by: no.username, at: no.decisionTs };
    }
    return null;
  } catch { return null; }
}

/** The approval's own session row, then the tool call it asked about; null when no session recorded it. */
function recordedCall(workspace: string, request: ApprovalRequestRecord, events = loadCompleteSessionEventHistory({ workspace }).events):
  null | RecordedCall | { unavailable: string } {
  const asked = askedRow(events, request);
  if (asked === undefined) return null;
  const calledAs = (id: string): EvidenceEvent | undefined =>
    events.find((row) => row.session_id === asked.session_id && row.event_type === "tool/call" && meta(row).toolCallId === id);
  const call = callNumbers(request, asked).map(calledAs).find((row) => row !== undefined);
  if (call !== undefined) return readCall(workspace, request, asked, call);
  const callId = meta(asked).toolCallId, started = events.find((row) => row.session_id === asked.session_id && startsCheck(row) && meta(row).callId === callId);
  return started === undefined ? null : checkOfFolder(workspace, started);
}

const startsCheck = (row: EvidenceEvent): boolean => row.event_type === "audit" && row.meta_json.includes('"check-start"') && meta(row).phase === "check-start";

/** A check of this folder that AMC starts itself after changes. No AI called it, so its command comes from the signed list, and only while it is the recorded one. */
function checkOfFolder(workspace: string, started: EvidenceEvent): RecordedCall | null {
  const { checkId, argumentsSha256 } = meta(started);
  const check = loadVerifiedToolsConfigSnapshot(workspace).config?.tools.afterEdits?.checks.find(({ id }) => id === checkId);
  const rawArguments = check && JSON.stringify({ command: check.command, timeoutMs: check.timeoutMs ?? 120_000 });
  return rawArguments && sha256Hex(rawArguments) === argumentsSha256 ? { toolName: "bash", rawArguments, check: check!.title } : null;
}

type RecordedCall = { toolName: string; rawArguments: string; adjusted?: Coercions; backgroundMs?: number; afterWeb?: true; /** The title of a check that a person set. */ check?: string };

/** The numbers under which a chat may have recorded the asked call. The AI asked for a start in the background, and AMC made the command out of it. */
function callNumbers(request: ApprovalRequestRecord, asked: EvidenceEvent): string[] {
  const callId = text(meta(asked).toolCallId), start = callId === null || request.toolName !== "bash" ? null : startOfBackground(callId);
  return [callId, start].filter((id) => id !== null);
}

/** The step behind one question as its chat recorded it. `call` is null when its words are gone or locked. */
export interface AskedCall { readonly sessionId: string; readonly call: { toolName: string; rawArguments: string } | null; readonly outcome: string | null; readonly endedTs: number | null }

/** The calls behind many questions, from one reading of the chats. */
export function askedCalls(workspace: string): (request: ApprovalRequestRecord) => AskedCall | null {
  const asked = new Map<string, EvidenceEvent>(), steps = new Map<string, EvidenceEvent>(), checks = new Map<string, EvidenceEvent>();
  const key = (type: string, sessionId: string, callId: unknown): string => JSON.stringify([type, sessionId, callId]);
  for (const row of loadCompleteSessionEventHistory({ workspace }).events) {
    if (startsCheck(row)) checks.set(key("check", row.session_id, meta(row).callId), row);
    const type = row.event_type, facts = type === "approval/request" || type === "tool/call" || type === "tool/result" ? meta(row) : null;
    if (facts === null) continue;
    const [map, at] = type === "approval/request" ? [asked, String(facts.approvalId)] as const : [steps, key(type, row.session_id, facts.toolCallId)] as const;
    if (!map.has(at)) map.set(at, row);
  }
  return (request) => {
    const row = asked.get(request.intentId);
    if (row === undefined) return null;
    const found = (type: string): EvidenceEvent | undefined => callNumbers(request, row).map((id) => steps.get(key(type, row.session_id, id))).find((one) => one !== undefined);
    const step = found("tool/call"), end = found("tool/result");
    const check = checks.get(key("check", row.session_id, meta(row).toolCallId));
    const call = step !== undefined ? readCall(workspace, request, row, step) : check === undefined ? null : checkOfFolder(workspace, check);
    return { sessionId: row.session_id, call: call === null || "unavailable" in call ? null : call, outcome: end === undefined ? null : text(meta(end).outcome), endedTs: end?.ts ?? null };
  };
}

function readCall(workspace: string, request: ApprovalRequestRecord, asked: EvidenceEvent, call: EvidenceEvent): RecordedCall | null | { unavailable: string } {
  const payload = readEventPayload(workspace, call);
  if (payload.status !== "ok") return { unavailable: "the recorded arguments cannot be read here (the vault may be locked)" };
  if (sha256Hex(payload.bytes) !== call.payload_sha256) return { unavailable: "the recorded arguments failed their digest check, so they are not shown" };
  if (meta(call).toolCallId !== meta(asked).toolCallId) {
    if (text(meta(call).toolName) !== "job_start") return null;
    const command = backgroundCall(JSON.parse(payload.bytes.toString("utf8")));
    return { toolName: "bash", rawArguments: JSON.stringify(command.arguments), backgroundMs: command.timeoutMs };
  }
  const shown = coercedCall(workspace, { toolName: text(meta(call).toolName) ?? request.toolName, rawArguments: payload.bytes.toString("utf8") },
    meta(asked).argumentCoercions);
  return "unavailable" in shown || text(meta(asked).question)?.endsWith(AFTER_WEB) !== true ? shown : { ...shown, afterWeb: true };
}

/**
 * What a person deciding this request is approving: the call, shown as text (a diff, a command and its folder, a host),
 * only when it is the call the signed request binds. Shown for a request still waiting; a closed one points to its
 * session record, because a diff against today's files would not be what was approved then.
 */
export function approvalCallFor(workspace: string, request: ApprovalRequestRecord, status: string):
  ShownCall | { readonly unavailable: string; readonly approveHere?: false } | { readonly withheld: readonly string[]; readonly digest: string; readonly approveHere: false } {
  if (status !== "PENDING" && request.toolName !== AI_REVIEW_TOOL) return { unavailable: "this request is no longer pending; see the session record (Records, Agent sessions) for any recorded outcome" };
  try {
    if (request.toolName === AI_REVIEW_TOOL) {
      const review = aiReviewFor(workspace, request);
      if (!review) return { unavailable: "It changed while you were reading. Open it again.", approveHere: false };
      const digest = request.boundHashes.intentHash;
      const kinds = secretKinds(canonicalize(review.paper), request.toolName);
      if (kinds.length) return { withheld: kinds, digest, approveHere: false };
      return { title: review.paper.title, complete: true, digest, approveHere: status === "PENDING", folder: ".",
        lines: [review.askedBy + " asked to change the list."], aiReview: canonicalize(review) };
    }
    if (request.toolName === FULL_REPORT_EXPORT) {
      const intent = reviewedExport(workspace, request), digest = request.boundHashes.intentHash;
      const kinds = secretKinds(JSON.stringify(intent), request.toolName);
      if (kinds.length) return { withheld: kinds, digest, approveHere: false };
      const scope = intent.scopeType === "WORKSPACE" ? "the whole workspace" :
        (intent.scopeType === "AGENT" ? "agent " : "group ") + intent.scopeId;
      // Shorten by whole path components only. A CLI request can name a sibling or another volume.
      const file = relative(workspace, intent.outFile);
      const outside = isAbsolute(file) || file === ".." || file.startsWith(".." + sep);
      return { title: "Save a full report for external sharing", complete: true, digest, approveHere: true,
        folder: outside ? "Outside this workspace" : ".",
        lines: ["Include " + scope + ".", ...(intent.review ? [
          "For " + intent.review.reader.name + ".",
          new Date(intent.review.fromTs).toISOString() + " through " + new Date(intent.review.throughTs).toISOString(),
          "Papers left out: " + (intent.review.omit.join(", ") || "none"),
          "Read the exact copy before deciding. Review fingerprint " + intent.review.digest] : []), (outside ? "Save outside this workspace at " : "Save to ") + JSON.stringify(file),
          "An owner and a different reviewer must approve. The requester cannot count.", "Saving the file does not send it."] };
    }
    const events = loadCompleteSessionEventHistory({ workspace }).events, call = recordedCall(workspace, request, events);
    if (call === null) return { unavailable: "no agent session recorded this call, so its arguments cannot be shown here" };
    if ("unavailable" in call) return { ...call, approveHere: false };
    if (!callMatchesRequest(workspace, request, call)) return { approveHere: false, unavailable: "the recorded call does not match what the signed request binds, so it is not shown" };
    // One rule (UX-04): anything secret-shaped anywhere in the call, and no argument content leaves this process. The
    // person refuses here or decides at the terminal; the approval still covers the exact call, by its digest.
    const digest = typeof request.authorizationIntent?.argumentsDigest === "string" ? request.authorizationIntent.argumentsDigest : request.boundHashes.intentHash;
    const kinds = secretKinds(call.rawArguments, call.toolName);
    if (kinds.length > 0) return { withheld: kinds, digest, approveHere: false };
    const preview = describeReportedCall(workspace, call);
    const paper = callPaper(call.toolName, call.rawArguments, preview);
    const sessionId = askedRow(events, request)!.session_id, copy = copyOfRows(events.filter((row) => row.session_id === sessionId));
    const shown = { ...shareable(workspace, preview, paper, plainWords(workspace, call)), ...(copy === undefined ? {} : { folder: copyPlace(copy) }) };
    // Everything the card would carry is scanned too (M1): a secret the arguments hid in a key or a derived line withholds.
    const derived = secretKinds(JSON.stringify(shown), "");
    if (derived.length > 0) return { withheld: derived, digest, approveHere: false };
    const step = { sessionId, call: { toolName: call.toolName, rawArguments: call.rawArguments }, mayStand: true };
    const notes = [...(call.check === undefined ? [] : [`This is the check "${call.check}". A person set it, not the AI.`]), ...(call.adjusted === undefined ? [] : adjustedWords(call.adjusted)),
      ...(readingEndedYes(workspace, request, step) ? [AFTER_YES] : [])];
    // Approve is offered only for a call shown whole (M3), as the terminal allows a local decision only then.
    return { ...shown, digest, approveHere: shown.complete, ...(notes.length === 0 ? {} : { adjusted: notes.join(" ") }) };
  } catch (error) {
    void error; // its text can name host paths; the card gets a fixed reason
    return { unavailable: "the call could not be shown here", approveHere: false };
  }
}

type ShownCall = { readonly aiReview?: string; readonly paper?: ReturnType<typeof callPaper>;
  /** What the call does, in sentences for a person. They stand beside the call and never replace it. */
  readonly plain?: readonly string[]; readonly title: string; readonly lines: readonly string[]; readonly complete: boolean; readonly folder: string;
  /** The digest of the exact arguments the signed request binds: what the approval covers, not this rendering. */
  readonly digest?: string;
  /** Whether a console card may offer Approve: only for a call shown whole and with nothing secret-shaped in it. */
  readonly approveHere?: boolean;
  /** In words: which fields AMC converted before the question (HP-14, the call shown is the converted one), why it asks although a rule lets the call run, and that a check of a person asks. */
  readonly adjusted?: string };

/**
 * The call as it may leave this machine's process for a browser: host paths (the workspace, the home folder) written
 * relative. Nothing is hidden: a call with anything secret-shaped in it is withheld whole instead (`secretKinds`).
 */
function shareable(workspace: string, call: { title: string; lines: readonly string[]; complete: boolean }, paper?: ReturnType<typeof callPaper>, plain: readonly string[] = []): ShownCall {
  let real = workspace;
  try { real = realpathSync(workspace); } catch { /* the given path is all there is */ }
  const hosts: Array<[string, string]> = [[real, "."], [workspace, "."], [homedir(), "~"]];
  const clean = (text: string): string => hosts.reduce((out, [host, shown]) => (host.length > 1 ? out.split(host).join(shown) : out), text);
  const safe = paper && clean(JSON.stringify(paper)) === JSON.stringify(paper);
  return { ...(safe ? { paper } : {}), ...(plain.length > 0 ? { plain: plain.map(clean) } : {}), title: clean(call.title), lines: call.lines.map(clean), complete: call.complete, folder: "." };
}

type CommandSource = Pick<ToolHubService, "pendingCommand">;

const reviewDetails = {
  "git.status": {
    title: "Check Git status", impact: "Reads which files have changed in this repository.",
    risk: "File names and changes may be private.", recovery: "No file edit is requested. Restrict any shared output."
  },
  "git.commit": {
    title: "Save a Git commit", impact: "Can record changes in this repository and run its hooks.",
    risk: "Unintended content may enter history. Check staged changes and the arguments.",
    recovery: "Have the repository owner review a revert. Hook effects can require separate recovery."
  },
  "git.push": {
    title: "Send commits to a Git remote", impact: "Can change a shared repository and start deployments.",
    risk: "Others could receive private content or lose work.",
    recovery: "Ask the remote owner to restore the intended revision. Published copies may remain."
  },
  "process.spawn": {
    title: "Run a program", impact: "Runs with the permissions of the computer account running Studio.",
    risk: "The program could change files or contact another service.",
    recovery: "Check the backup and recovery steps for this program first. AMC cannot undo it automatically."
  }
} as const;

function commandForReview(workspace: string, request: ApprovalRequestRecord, source: CommandSource): ReturnType<typeof approvalCallFor> {
  const unavailable = { unavailable: "AMC could not confirm the original command and its rules. Ask the agent for a fresh request.", approveHere: false } as const;
  try {
    const digest = request.authorizationIntent?.argumentsDigest;
    if (typeof digest !== "string") return unavailable;
    const command = source.pendingCommand(request);
    if (!command) return unavailable;
    if ("withheld" in command) return { withheld: ["private command settings"], digest, approveHere: false };
    const { binary, argv, cwd, reason, expires } = command;
    if (privateCommandOption(request.toolName, argv)) return { withheld: ["private option"], digest, approveHere: false };
    const raw = JSON.stringify(command);
    if (raw.length > 4096) return { unavailable: "the command is too long to show here", approveHere: false };
    const kinds = secretKinds(JSON.stringify({ command, words: argv.join(" ") }), request.toolName);
    if (kinds.length) return { withheld: kinds, digest, approveHere: false };
    const words = [binary, ...argv, cwd ?? "", reason];
    if (words.some(word => !visibleApprovalName(word))) return { unavailable: "the command contains hidden characters", approveHere: false };
    // Never shorten the words of a command. Even a prefix substitution could change their meaning.
    const roots = [workspace, realpathSync(workspace), homedir()].filter(root => root.length > 1);
    if (words.some(word => roots.some(root => word.includes(root)))) return { withheld: ["local paths"], digest, approveHere: false };
    const folder = cwd == null || cwd === "" ? "This workspace" : displayWord(cwd) + (isAbsolute(cwd) ? " (absolute path)" : " (from this workspace)");
    const details = reviewDetails[request.toolName as keyof typeof reviewDetails];
    const lines = ["Program: " + displayWord(binary), "Arguments: " + JSON.stringify(argv),
      "Reason given in the signed work order: " + JSON.stringify(reason), "Impact: " + details.impact,
      "Risk: " + details.risk, "Recovery: " + details.recovery, "Expires: " + new Date(expires).toISOString()];
    if (/\b(?:urgency|urgent(?:ly)?|asap|right now|immediately|no time|without delay|can(?:not|'t) wait|skip (?:the )?review)\b/i.test(reason)) {
      lines.unshift("Time pressure in this request. Check the deadline with the person responsible before you decide.");
    }
    const derived = secretKinds(JSON.stringify({ lines, folder }), "");
    if (derived.length) return { withheld: derived, digest, approveHere: false };
    return { title: details.title, lines, folder, complete: true, digest, approveHere: true };
  } catch {
    return unavailable;
  }
}

/** Roles that record approval decisions at all (Studio's decide route), before the request's own rolesAllowed. */
const DECIDING_ROLES = ["APPROVER", "OWNER", "AUDITOR"];

/**
 * The `call` field of one approval request, only for someone who may decide THIS request (a deciding role the signed
 * request allows, or the admin token, as the decide route admits) or who raised it; everyone else gets nothing.
 */
export function approvalCallField(workspace: string, request: ApprovalRequestRecord, status: string,
  viewer: { readonly isAdmin: boolean; readonly userId: string | null; readonly roles: Iterable<string>; readonly username?: string | null; readonly sessionAuthSource?: string },
  source?: CommandSource): { readonly call?: ReturnType<typeof approvalCallFor>; /** One yes may cover this step for the whole chat. */ readonly chatYes?: true; /** The command only looks at the folder, so one rule may cover all of its kind. */ readonly looks?: true;
    /** The command makes a commit in the viewer's own chat, and Git would not know their name. */ readonly needsName?: true;
    /** Git begins in a folder above this one, so this step of Git would fail in the fence. */ readonly gitAbove?: true;
    /** A group of web sites that this command needs and that is closed. */ readonly needsSites?: { readonly id: string; readonly title: string };
    /** One yes may cover every small change of this chat: now, or once this owner allows it for the folder. */ readonly smallChanges?: "yes" | "owner";
    /** Somebody said no to this same step earlier in this chat. */ readonly earlierNo?: { readonly by: string; readonly at: number } } {
  const roles = [...viewer.roles];
  // A pending ToolHub command comes from memory. Only a local user who can
  // sign this request may open it. The list and admin views never carry it.
  const liveCommand = source && status === "PENDING" && isToolhubCommand(request) ? source : null;
  if (liveCommand || request.toolName === FULL_REPORT_EXPORT || request.toolName === AI_REVIEW_TOOL) {
    if (viewer.isAdmin || !viewer.userId || (liveCommand && viewer.sessionAuthSource !== "LOCAL_USER")) return {};
    const { policy } = loadVerifiedApprovalPolicy(workspace);
    if (!policy) return {};
    const rule = approvalRuleForAction(policy, request.actionClass);
    const eligible = request.rolesAllowed.some(role => DECIDING_ROLES.includes(role) &&
      roles.includes(role) && rule.rolesAllowed.includes(role));
    if (!eligible) return {};
    if (liveCommand && (rule.requireDistinctUsers || request.requireDistinctUsers)) {
      const user = { userId: viewer.userId, username: viewer.username ?? viewer.userId };
      if (isApprovalInitiator(request, user)) return {};
      const decisions = listApprovalDecisions({ workspace, agentId: request.agentId, approvalRequestId: request.approvalRequestId });
      if (decisions.some(entry => entry.decision !== "DENY" && (entry.userId === user.userId || entry.username === user.username))) {
        return { call: { unavailable: "You already voted. Another reviewer needs to decide.", approveHere: false } };
      }
    }
    return { call: liveCommand ? commandForReview(workspace, request, liveCommand) : approvalCallFor(workspace, request, status) };
  }
  // The decide route's rule: roles that both the signed request and the current policy allow. The admin token may say no.
  let allowed: readonly string[];
  try { allowed = studioRule(loadApprovalPolicy(workspace), request).rolesAllowed; }
  catch { allowed = []; }
  const decides = viewer.isAdmin || roles.some((role) => allowed.includes(role));
  const raised = viewer.userId !== null && request.initiator !== undefined && (request.initiator === viewer.userId || request.initiator.endsWith(`:${viewer.userId}`));
  if (!decides && !raised) return {};
  const call = approvalCallFor(workspace, request, status);
  const no = status === "PENDING" ? earlierNo(workspace, request) : null, told = no === null ? {} : { earlierNo: no };
  const step = call.approveHere !== true || viewer.isAdmin || !decides || status !== "PENDING" ? null : askedStep(workspace, request);
  if (step === null) return { call, ...told };
  if (request.toolName === "bash") {
    const command = shellStep(step.call)?.command ?? "", closed = closedSetFor(workspace, command), above = gitBeginsAbove(workspace, command);
    const own = !above && viewer.userId !== null && browserPerson(request.initiator) === viewer.userId && commitWithoutName(workspace, viewer.userId, command);
    return { call, ...told, ...(own ? { needsName: true as const } : {}), ...(above ? { gitAbove: true as const } : {}), ...(closed === null ? {} : { needsSites: closed }), ...(chatYesRefusal(workspace, request, step, false) === null ? { chatYes: true as const, ...(onlyLooks(workspace, command) ? { looks: true as const } : {}) } : {}) };
  }
  const giver = { userId: viewer.userId, authentication: "authenticated" as const };
  if (smallChangesRefusal(workspace, request, step, giver, roles.includes("OWNER")) !== null) return { call, ...told };
  return { call, ...told, smallChanges: smallChangesRefusal(workspace, request, step, giver) === null ? "yes" : "owner" };
}

/**
 * The kinds of secret the BROAD shared detectors find anywhere in the call: the raw argument text and every string value
 * of the parsed arguments (JSON-unescaped). Every argument counts: a file's content is what the approver approves.
 */
function secretKinds(raw: string, toolName: string): string[] {
  const kinds = new Set<string>();
  const scan = (text: string) => { for (const region of secretRegions(text)) kinds.add(region.type.replaceAll("_", " ")); };
  scan(raw);
  scan(toolName);
  const walk = (value: unknown): void => {
    if (typeof value === "string") scan(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === "object") for (const [key, item] of Object.entries(value)) { scan(key); walk(item); }
  };
  try { walk(JSON.parse(raw === "" ? "{}" : raw)); } catch { /* the raw text was scanned */ }
  return [...kinds].sort();
}
