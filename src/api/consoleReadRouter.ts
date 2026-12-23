/**
 * consoleReadRouter.ts — read-only routes for the console pages of HP-47: evolve runs, harness records, rewind plans,
 * electronic signatures, validation packages, monitoring and reviewed memory. Every route is a GET that reads; none
 * writes evidence, signs, records a drift report or changes a canary. Roles come from accessPolicy.ts (every signed-in
 * person reads; the rewind plan takes the verifier roles; a validation package download takes the attester roles); agent
 * and lease tokens are refused for every /api/v1 route by Studio. Each answer is bounded and carries no secret field.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { apiError, queryParam } from "./apiHelpers.js";
import { agentParam, AGENT_ID, answer, consoleMonitoringRoute, consoleValidationRoute } from "./consoleReadRoutes2.js";

const PREFIX = "/api/v1/console";
const LOOP_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const MAX_RUNS = 100;
const MAX_REQUESTS_SCANNED = 200;
const MAX_LIST = 200;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** One readonly ledger read of every loop's journal state (journalState opens the ledger once per loop). */
async function journalStates(workspace: string, loopIds: readonly string[]): Promise<Map<string, string>> {
  const { openLedger } = await import("../ledger/ledger.js");
  const { journalSessionId } = await import("../evolve/evolveRuns.js");
  const states = new Map<string, string>();
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const sessions = new Map(ledger.getAllSessions().map((session) => [session.session_id, session]));
    const closed = new Set(ledger.getAllEvents().filter((row) => row.event_type === "session/close").map((row) => row.session_id));
    for (const loopId of loopIds) {
      const id = journalSessionId(loopId), record = sessions.get(id);
      states.set(loopId, record === undefined ? "absent" : record.session_seal_sig && record.session_final_event_hash ? "sealed" : closed.has(id) ? "closed" : "open");
    }
  } finally { ledger.close(); }
  return states;
}

/** The loop folders under .amc/evolve, newest receipt first, each with its signed verdict when it has one. */
async function evolveRuns(workspace: string, res: ServerResponse): Promise<void> {
  let names: string[];
  try {
    names = readdirSync(join(workspace, ".amc", "evolve"), { withFileTypes: true }).filter((entry) => entry.isDirectory() && LOOP_ID.test(entry.name)).map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") { apiError(res, 409, "The evolve folder of this workspace could not be read."); return; }
    names = [];
  }
  const { readReceipt, receiptPath } = await import("../evolve/evolveReceipt.js");
  const { evolveState } = await import("../evolve/evolveTrust.js");
  const { evolveLandingOf } = await import("../evolve/evolveReview.js");
  const { requestsOf } = await import("../esign/esignManifest.js");
  const shown = names.sort().slice(-MAX_RUNS);
  const states = await journalStates(workspace, shown);
  const runs = shown.map((loopId) => {
    const state = states.get(loopId) ?? "absent";
    if (!existsSync(receiptPath(workspace, loopId))) return { loopId, state, receipt: "none" as const };
    try {
      const { receipt, signatureValid } = readReceipt(workspace, loopId);
      return { loopId, state, receipt: signatureValid ? "signed" as const : "signature-does-not-verify" as const, verdict: receipt.verdict, reason: receipt.reason,
        createdAt: receipt.createdAt, agentId: receipt.attemptSettings.agentId, suiteId: receipt.corpus.suiteId, providerId: receipt.route.providerId,
        model: receipt.route.model, generations: receipt.attemptSettings.generations, population: receipt.attemptSettings.population, numbers: receipt.numbers };
    } catch {
      return { loopId, state, receipt: "unreadable" as const };
    }
  }).sort((a, b) => ("createdAt" in b ? b.createdAt ?? 0 : 0) - ("createdAt" in a ? a.createdAt ?? 0 : 0));
  const state = evolveState(workspace);
  // Each proposal's version approval: the requests of its agent whose review names this loop (bounded scan).
  const requestsBy = new Map<string, ReturnType<typeof requestsOf>>();
  const proposals = state.proposals.slice(-MAX_LIST).map((proposal) => {
    if (!requestsBy.has(proposal.agentId)) requestsBy.set(proposal.agentId, AGENT_ID.test(proposal.agentId) ? requestsOf(workspace, proposal.agentId).slice(-MAX_REQUESTS_SCANNED) : []);
    const approvals = (requestsBy.get(proposal.agentId) ?? []).flatMap((request) => {
      try { return evolveLandingOf(workspace, request)?.loopId === proposal.loopId ? [{ approvalRequestId: request.approvalRequestId, status: request.status, createdTs: request.createdTs }] : []; }
      catch { return []; }
    });
    return { loopId: proposal.loopId, agentId: proposal.agentId, actor: proposal.actor, basePreset: proposal.basePreset, derivedPreset: proposal.derivedPreset,
      numbers: proposal.numbers, approvals };
  });
  answer(res, { runs, total: names.length, proposals, rollbackCheck: state.anchor.state, ignoredRows: state.ignored.length });
}

/** One loop: its receipt after the signature and the evidence reconcile, with every problem found; the persona is untrusted editor text. */
async function evolveRun(workspace: string, loopId: string, res: ServerResponse): Promise<void> {
  if (!LOOP_ID.test(loopId)) { apiError(res, 400, "a loop id is 1-48 characters of a-z, 0-9 and -"); return; }
  const { receiptPath } = await import("../evolve/evolveReceipt.js");
  if (!existsSync(receiptPath(workspace, loopId))) {
    const states = await journalStates(workspace, [loopId]);
    const state = states.get(loopId) ?? "absent";
    if (state === "absent") { apiError(res, 404, `No evolve loop ${loopId} in this workspace.`); return; }
    answer(res, { loopId, state, receipt: null });
    return;
  }
  const { verifyEvolveReceipt } = await import("../evolve/evolveVerify.js");
  try {
    const { receipt, problems } = verifyEvolveReceipt(workspace, loopId);
    const { signature, route, ...body } = receipt;
    answer(res, { loopId, state: "sealed", receipt: { ...body, route: { providerId: route.providerId, model: route.model, maxTokens: route.maxTokens } },
      signatureDigest: signature.digestSha256, problems: problems.slice(0, 50) });
  } catch {
    apiError(res, 409, `The receipt of loop ${loopId} could not be read or checked. See why with: amc evolve show ${loopId}`);
  }
}

async function harnessShow(workspace: string, agentId: string, res: ServerResponse): Promise<void> {
  if (!AGENT_ID.test(agentId)) { apiError(res, 400, "not an agent id"); return; }
  const { showHarness, HarnessCliError } = await import("../harness/harnessCli.js");
  try {
    const shown = showHarness(workspace, agentId);
    answer(res, { agentId, workspaceDigest: shown.workspaceDigest, record: shown.record });
  } catch (error) {
    apiError(res, 409, error instanceof HarnessCliError ? message(error) : "The harness record could not be read. See why with: amc harness show");
  }
}

/** Two records of one agent: each a session id or a harness digest some session recorded, never a file. */
async function harnessDiff(workspace: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const agentId = agentParam(req, res);
  if (agentId === null) return;
  const { SESSION_ID } = await import("../evidence/sessionAudit.js");
  const refs = ["a", "b"].map((key) => queryParam(req.url ?? "", key) ?? "");
  if (!refs.every((ref) => DIGEST.test(ref) || SESSION_ID.test(ref))) { apiError(res, 400, "a and b are each a session id or a 64-character harness digest"); return; }
  const { resolveHarnessRef, HarnessCliError } = await import("../harness/harnessCli.js");
  const { diffHarnessRecords } = await import("../harness/harnessRecord.js");
  try {
    const [left, right] = [await resolveHarnessRef(workspace, refs[0]!), await resolveHarnessRef(workspace, refs[1]!)];
    if (left.record.agentId !== agentId || right.record.agentId !== agentId) { apiError(res, 400, `Both records must belong to agent ${agentId}.`); return; }
    const side = (one: typeof left) => ({ label: one.label, digest: one.digest, record: one.record });
    answer(res, { agentId, a: side(left), b: side(right), diff: diffHarnessRecords(left.record, right.record) });
  } catch (error) {
    apiError(res, error instanceof HarnessCliError ? 404 : 409, error instanceof HarnessCliError ? message(error) : "The harness records could not be compared. See why with: amc harness diff <a> <b>");
  }
}

/** What a rewind to a turn would put back and what it cannot, and the session's checkpoint lines. Plans only; never rewinds. */
async function rewindPlan(workspace: string, sessionId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { SESSION_ID } = await import("../evidence/sessionAudit.js");
  if (!SESSION_ID.test(sessionId)) { apiError(res, 400, "not a session id"); return; }
  const turnText = queryParam(req.url ?? "", "toTurn") ?? "";
  if (!/^(0|[1-9][0-9]{0,8})$/.test(turnText)) { apiError(res, 400, "toTurn takes a turn number: 0, 1, 2 and so on"); return; }
  // As the command line: agent mode refuses even the dry run (OWNER_ONLY_COMMAND_PATHS).
  const { getMode } = await import("../mode/mode.js");
  if (getMode(workspace) === "agent") { apiError(res, 403, "This workspace is in agent mode, so a rewind plan is not shown."); return; }
  const { planSessionRewind, REWIND_CONFLICT_WORDS, SessionRewindRefused } = await import("../session/sessionRewind.js");
  const { describeSessionRewinds, unfinishedRewindOf } = await import("../session/sessionRewindEvidence.js");
  const { readNativeSessionEvents } = await import("../session/readNativeSessionEvents.js");
  try {
    const { workspace: _host, ...plan } = planSessionRewind(workspace, sessionId, Number(turnText), unfinishedRewindOf(workspace, sessionId));
    const lines = describeSessionRewinds(workspace, sessionId, readNativeSessionEvents(workspace, sessionId)).slice(0, MAX_LIST);
    answer(res, { plan: { ...plan, files: plan.files.slice(0, MAX_LIST), conflicts: plan.conflicts.slice(0, MAX_LIST).map((conflict) => ({ ...conflict, words: REWIND_CONFLICT_WORDS[conflict.reason] })) },
      moreFiles: Math.max(0, plan.files.length - MAX_LIST), moreConflicts: Math.max(0, plan.conflicts.length - MAX_LIST), checkpointLines: lines });
  } catch (error) {
    if (error instanceof SessionRewindRefused) { apiError(res, error.code === "NOT_FOUND" ? 404 : 409, message(error)); return; }
    apiError(res, 409, `The rewind plan could not be worked out. See why with: amc session rewind ${sessionId} --to-turn ${turnText} --dry-run`);
  }
}

/** Every signature and every requirement, without the stored ledger rows (bounded). */
async function esignReport(workspace: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const raw = queryParam(req.url ?? "", "agentId");
  if (raw !== undefined && !AGENT_ID.test(raw)) { apiError(res, 400, "not an agent id"); return; }
  const { workspaceEsignReport } = await import("../esign/esignManifest.js");
  try {
    const report = workspaceEsignReport(workspace, raw === undefined ? {} : { agentId: raw });
    const lean = <T extends { ledger: { row: unknown } | null }>(check: T) => ({ ...check, ledger: check.ledger === null ? null : { ...check.ledger, row: undefined } });
    answer(res, { status: report.status, policy: report.policy, notices: report.notices, total: report.records.length,
      records: report.records.slice(-MAX_LIST).map((record) => ({ ...record, signatures: record.signatures.map(lean) })), orphans: report.orphans.slice(0, MAX_LIST).map(lean) });
  } catch {
    apiError(res, 409, "The electronic signatures could not be checked. See why with: amc esign verify --all");
  }
}

/** Items held from loading, with the reason; each item redacted as the reasoning memory read route redacts it. */
async function heldMemory(workspace: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const agentId = agentParam(req, res);
  if (agentId === null) return;
  const { listHeldReasoningMemory } = await import("../learning/reasoningMemoryReview.js");
  const { redactReasoningMemoryItem } = await import("../learning/reasoningMemory.js");
  try {
    const held = listHeldReasoningMemory(workspace, agentId);
    answer(res, { agentId, total: held.length, held: held.slice(0, MAX_LIST).map((row) => ({ memoryId: row.memoryId, status: row.status, reason: row.reason,
      item: row.item === null ? null : redactReasoningMemoryItem(row.item, workspace) })) });
  } catch {
    apiError(res, 409, `The memory items of agent ${agentId} could not be read. See why with: amc memory retrieve --pending --agent ${agentId}`);
  }
}

export async function handleConsoleReadRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, workspace: string, context?: import("./index.js").ApiRouteContext): Promise<boolean> {
  if (!pathname.startsWith(`${PREFIX}/`)) return false;
  if (method !== "GET") { apiError(res, 405, "These console routes only read."); return true; }
  const rest = pathname.slice(PREFIX.length);
  // Every part below is decoded with decodeURIComponent; a malformed escape is the caller's mistake (400), not a 500.
  try { decodeURIComponent(rest); } catch { apiError(res, 400, "The address has a malformed %-escape."); return true; }
  if (rest === "/waiting") {
    const { waitingList, waitingQuery } = await import("../approvals/waitingList.js");
    const params = new URL(req.url ?? "", "http://localhost").searchParams;
    const query = waitingQuery.safeParse(Object.fromEntries(params));
    if (!query.success || [...params.keys()].some(key => params.getAll(key).length !== 1)) {
      apiError(res, 400, "Choose asked or decided and a limit from 1 to 200.");
      return true;
    }
    const { afterYesFor } = await import("../approvals/afterYes.js");
    answer(res, waitingList(workspace, context, await afterYesFor(workspace), query.data));
    return true;
  }
  const part = (at: number) => decodeURIComponent(rest.split("/")[at] ?? "");
  if (rest === "/house-rules") {
    const { houseRules } = await import("./houseRules.js");
    answer(res, houseRules(workspace));
    return true;
  }
  if (rest === "/evolve/runs") { await evolveRuns(workspace, res); return true; }
  if (/^\/evolve\/runs\/[^/]+$/.test(rest)) { await evolveRun(workspace, part(3), res); return true; }
  if (rest === "/harness/diff") { await harnessDiff(workspace, req, res); return true; }
  if (/^\/harness\/agents\/[^/]+$/.test(rest)) { await harnessShow(workspace, part(3), res); return true; }
  if (/^\/rewind\/sessions\/[^/]+$/.test(rest)) { await rewindPlan(workspace, part(3), req, res); return true; }
  if (rest === "/esign") { await esignReport(workspace, req, res); return true; }
  if (rest === "/memory/held") { await heldMemory(workspace, req, res); return true; }
  if (await consoleValidationRoute(rest, req, res, workspace)) return true;
  if (await consoleMonitoringRoute(rest, req, res, workspace)) return true;
  return false;
}
