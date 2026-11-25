/**
 * HP-37: the journal and the runs of one evolution loop.
 *
 * The loop's history is the existing improvement stage journal, kept in its own signed session `evolve-<loopId>`. Every
 * external effect, the baseline's runs included, happens under a claimed `probe` (or `edit`) stage: a rerun reuses a
 * completed stage whose results file still verifies, and never repeats one that started without completing (its
 * effects are unknown). A loop that stopped can be continued by a new writer: the session is resumed through the
 * existing writer claim. Results files sit in `.amc/evolve/<loopId>/runs/`, outside every attempt folder.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFileBounded } from "../utils/boundedRead.js";
import { readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { openSessionEventStore } from "../persistence/openSessionEventStore.js";
import { hostname } from "node:os";
import { join } from "node:path";
import { verifyEvaluatedResults } from "../eval/evaluatorRecord.js";
import { fixtureManifest, type LoadedSuite } from "../eval/suiteLoader.js";
import { runEvalSuite, type EvalResults } from "../eval/suiteRunner.js";
import { improvementJournal, type ImprovementJournal } from "../experiments/improvementJournal.js";
import type { TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { openLedger } from "../ledger/ledger.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { resumeSession } from "../session/sessionResume.js";
import { SessionService } from "../session/sessionService.js";
import { writeFileAtomic } from "../utils/fs.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { readEventPayload } from "../session/eventPayload.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { amcVersion } from "../version.js";
import { personaDigest } from "./evolvePatch.js";

const JOURNAL_AGENT = "evolve";
const JOURNAL_DIGEST = sha256Hex("amc-evolve/journal/v1");
const JOURNAL_IDENTITY = { agentId: JOURNAL_AGENT, harnessVersion: amcVersion, compositionDigest: JOURNAL_DIGEST, policyDigest: JOURNAL_DIGEST };

export interface RunRecord { readonly runId: string; readonly resultsSha256: string; readonly retries: number; readonly results: EvalResults; readonly verified: boolean }

export interface LoopContext {
  readonly workspace: string;
  readonly loopId: string;
  readonly session: SessionService;
  readonly journal: ImprovementJournal;
  readonly provider: TrialProviderSelection;
  readonly attempts: number;
  readonly agentId: string;
  readonly attemptTransport?: HttpTransport;
  readonly onProgress?: (line: string) => void;
  /** Throws {@link LoopAbstain} when the context pin moved; called before every run and editor call. */
  readonly guard: () => void;
}

/** A condition that ends the loop with ABSTAIN and this reason (an error anywhere, a moved context pin). */
export class LoopAbstain extends Error {
  constructor(reason: string) { super(reason); this.name = "LoopAbstain"; }
}

/** The pin of a suite: its file bytes and the bytes and modes of every fixture, grader-only file and labelled set. */
export function suitePin(loaded: LoadedSuite): string {
  return sha256Hex(canonicalize({ suite: loaded.suiteSha256, fixtures: fixtureManifest(loaded, "fixtures"), graderFixtures: fixtureManifest(loaded, "graderFixtures"),
    labels: [...loaded.labelSets.entries()].map(([path, set]) => [path, set.sha256, set.signature === null ? null : sha256Hex(set.signature)]).sort() }));
}

export const journalSessionId = (loopId: string): string => `evolve-${loopId}`;
const loopDir = (workspace: string, loopId: string): string => join(workspace, ".amc", "evolve", loopId);

export type JournalState = "absent" | "open" | "closed" | "sealed";

/**
 * Whether the loop's journal session is absent, open (a loop that stopped part-way), closed but not sealed (the process
 * stopped between writing the close row and the seal), or sealed (a finished loop).
 */
export function journalState(workspace: string, loopId: string): JournalState {
  const ledger = openLedger(workspace);
  try {
    const id = journalSessionId(loopId);
    const record = ledger.getAllSessions().find((session) => session.session_id === id);
    if (record === undefined) return "absent";
    if (record.session_seal_sig && record.session_final_event_hash) return "sealed";
    return ledger.getAllEvents().some((row) => row.session_id === id && row.event_type === "session/close") ? "closed" : "open";
  } finally { ledger.close(); }
}

/**
 * Completes an interrupted close: the journal's last row is its signed close row and only the seal is missing. The
 * seal is written through the session store, exactly as the close would have written it.
 */
export function sealClosedJournal(workspace: string, loopId: string): void {
  const id = journalSessionId(loopId);
  const ledger = openLedger(workspace);
  let last: string | undefined;
  try { last = ledger.getAllEvents().filter((row) => row.session_id === id).at(-1)?.event_type; } finally { ledger.close(); }
  if (last !== "session/close") throw new Error(`loop ${loopId}'s journal has rows after its close; it cannot be sealed and is not trusted`);
  const store = openSessionEventStore(workspace, "sqlite");
  try { store.sealSession(id); } finally { store.close(); }
}

/** Opens the journal session, or resumes it with a new writer when an earlier run stopped part-way. */
export function openJournalSession(workspace: string, loopId: string): SessionService {
  const sessionId = journalSessionId(loopId);
  const state = journalState(workspace, loopId);
  if (state === "closed" || state === "sealed") throw new Error(`loop ${loopId}'s journal is already closed`);
  if (state === "open") {
    const claimant = { pid: process.pid, hostId: hostname(), bootId: randomUUID(), startedAt: Date.now() };
    return resumeSession({ workspace, sessionId, ...JOURNAL_IDENTITY, claimant }).service;
  }
  const session = new SessionService(workspace);
  session.open({ sessionId, ...JOURNAL_IDENTITY });
  return session;
}

export function loopJournal(workspace: string, loopId: string, session: SessionService, identity: unknown): ImprovementJournal {
  return improvementJournal({ workspace, session, loopId, identity });
}

/** The stage is unknown: it started and never completed, so its effects are unknown and it is not repeated. */
function refuseInterrupted(what: string): never {
  throw new Error(`this loop stopped while ${what} was running, so what it did is unknown and it is not repeated; start a new loop id`);
}

const MAX_RESULTS_BYTES = 64 * 1024 * 1024;

export interface RunDone { readonly runId: string; readonly resultsSha256: string; readonly retries: number }

/** The text of a results file the loop wrote, in one bounded read, checked against the digest the journal recorded. */
export function readRunJson(workspace: string, loopId: string, done: RunDone): string {
  if (!/^[0-9a-f]{16}$/.test(done.runId)) throw new Error("a recorded run id is malformed");
  const json = readFileBounded(join(loopDir(workspace, loopId), "runs", `${done.runId}.json`), MAX_RESULTS_BYTES).toString("utf8");
  if (sha256Hex(json) !== done.resultsSha256) throw new Error(`the results file of run ${done.runId} changed since the loop recorded it`);
  return json;
}

/** A results file the loop wrote, re-read and re-verified against the evaluator's signed rows. */
export function loadRun(workspace: string, loopId: string, done: RunDone): RunRecord {
  const json = readRunJson(workspace, loopId, done);
  const check = verifyEvaluatedResults(workspace, json);
  return { ...done, results: JSON.parse(json) as EvalResults, verified: check.ok && !check.legacy };
}

/** Provider requests the runtime retried within the run's attempt sessions (a retry that then succeeded is a completed attempt). */
function retriesIn(workspace: string, results: EvalResults): number {
  const sessions = new Set(results.tasks.flatMap((task) => task.attempts.map((attempt) => attempt.sessionId)).filter((id): id is string => id !== null));
  return readBudgetEvents(workspace).filter((row) => row.event_type === "loop/retry" && sessions.has(row.session_id)).length;
}

/** Runs `work`; any error it throws ends the loop with ABSTAIN under this reason class, never without a receipt. */
async function abstainOnError<T>(reasonClass: string, work: () => Promise<T> | T): Promise<T> {
  try { return await work(); } catch (error) {
    if (error instanceof LoopAbstain) throw error;
    throw new LoopAbstain(`${reasonClass}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** One suite run of one persona on one split, under a claimed `probe` stage. */
export async function probe(ctx: LoopContext, input: { label: string; loaded: LoadedSuite; persona: string; taskIds?: readonly string[] }): Promise<RunRecord> {
  const stageInput = { label: input.label, suite: suitePin(input.loaded), persona: personaDigest(input.persona), tasks: input.taskIds ?? null };
  const key = ctx.journal.stageKey("probe", stageInput);
  const done = ctx.journal.completed(key) as RunDone | undefined;
  if (done !== undefined) return abstainOnError("run-unreadable", () => loadRun(ctx.workspace, ctx.loopId, done));
  if (ctx.journal.unknown(key) !== undefined) refuseInterrupted(`the ${input.label} run`);
  ctx.guard();
  ctx.journal.start("probe", key, stageInput);
  ctx.onProgress?.(`running ${input.label}`);
  const record = await abstainOnError("run-error", async () => {
    const { results, resultsSha256, json } = await runEvalSuite({ workspace: ctx.workspace, loaded: input.loaded, provider: ctx.provider, attempts: ctx.attempts, agentId: ctx.agentId,
      persona: input.persona, opaqueAttemptDirs: true, ...(input.taskIds === undefined ? {} : { taskIds: input.taskIds }),
      ...(ctx.attemptTransport === undefined ? {} : { stubTransport: ctx.attemptTransport }) });
    mkdirSync(join(loopDir(ctx.workspace, ctx.loopId), "runs"), { recursive: true });
    writeFileAtomic(join(loopDir(ctx.workspace, ctx.loopId), "runs", `${results.runId}.json`), json, 0o600);
    const out: RunDone = { runId: results.runId, resultsSha256, retries: retriesIn(ctx.workspace, results) };
    ctx.journal.complete("probe", key, out);
    const check = verifyEvaluatedResults(ctx.workspace, json);
    return { ...out, results, verified: check.ok && !check.legacy };
  });
  ctx.onProgress?.(`stage ${input.label} done`);
  return record;
}

/** A completion-only or effect stage, reused when completed; `run` computes its output once. */
export async function stage<T>(ctx: LoopContext, kind: "setup" | "plan" | "edit" | "select", input: unknown, what: string, run: () => Promise<T> | T): Promise<T> {
  const key = ctx.journal.stageKey(kind, input);
  const done = ctx.journal.completed(key);
  if (done !== undefined) return done as T;
  if (kind === "edit") {
    if (ctx.journal.unknown(key) !== undefined) refuseInterrupted(what);
    ctx.guard();
    ctx.journal.start(kind, key, input);
  }
  const output = await abstainOnError(`${kind}-error`, run);
  ctx.journal.complete(kind, key, output);
  ctx.onProgress?.(`stage ${what} done`);
  return output;
}

/** The hash of the journal's last row, which the receipt binds. */
export const journalHead = (session: SessionService): string | null => session.readEvents().at(-1)?.event_hash ?? null;

/** The final stage's input: its output is the receipt body, so a receipt is always derived from the journal. */
export const FINAL_STAGE = { final: "receipt" } as const;

/** One completed run of the journal, with the role its started row assigned (label, persona digest, task selection). */
export interface JournalRun { readonly label: string; readonly persona: string; readonly tasks: readonly string[] | null; readonly resultsSha256: string; readonly retries: number }

export interface JournalView {
  readonly sessionId: string;
  readonly sealed: boolean;
  readonly eventHashes: ReadonlySet<string>;
  /** Completed probe stages: run id -> role and results digest. */
  readonly runs: ReadonlyMap<string, JournalRun>;
  /** The receipt body the final stage recorded, or null. */
  readonly final: unknown;
}

type StageRow = { readonly meta: Record<string, unknown>; readonly value: Record<string, unknown> };

/** The verified stage rows of the journal session, payloads recomputed. */
function stageRows(workspace: string, sessionId: string): { rows: StageRow[]; hashes: Set<string> } {
  const events = loadSessionEventHistory({ workspace, sessionId }).events.filter((row) => row.session_id === sessionId);
  const rows = events.flatMap((row) => {
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    if (meta.kind !== "improvement/stage" || row.event_type !== "audit") return [];
    const payload = readEventPayload(workspace, row);
    if (payload.status !== "ok" || sha256Hex(payload.bytes) !== row.payload_sha256) throw new Error("a journal stage payload does not verify");
    return [{ meta, value: parseCanonicalJson(payload.bytes) as Record<string, unknown> }];
  });
  return { rows, hashes: new Set(events.map((row) => row.event_hash)) };
}

/** Reads the loop's journal session read-only from the verified history (chain and signatures checked by the reader). */
export function readJournal(workspace: string, loopId: string): JournalView {
  const sessionId = journalSessionId(loopId);
  const state = journalState(workspace, loopId);
  if (state === "absent") return { sessionId, sealed: false, eventHashes: new Set(), runs: new Map(), final: null };
  const { rows, hashes } = stageRows(workspace, sessionId);
  const started = new Map(rows.filter((row) => row.meta.status === "started").map((row) => [row.meta.stageKey, row.value]));
  const runs = new Map<string, JournalRun>();
  const finals = rows.filter((row) => row.meta.status === "completed" && row.meta.stage === "plan");
  if (finals.length > 1) throw new Error("the journal records more than one final receipt");
  for (const row of rows.filter((one) => one.meta.status === "completed" && one.meta.stage === "probe")) {
    const role = started.get(row.meta.stageKey);
    if (role === undefined || typeof row.value.runId !== "string") throw new Error("a completed journal run has no started row naming its role");
    runs.set(row.value.runId, { label: String(role.label), persona: String(role.persona), tasks: Array.isArray(role.tasks) ? role.tasks.map(String) : null,
      resultsSha256: String(row.value.resultsSha256), retries: Number(row.value.retries) });
  }
  return { sessionId, sealed: state === "sealed", eventHashes: hashes, runs, final: finals[0]?.value ?? null };
}
