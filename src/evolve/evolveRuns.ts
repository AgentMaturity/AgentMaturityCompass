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
import { mkdirSync, readFileSync } from "node:fs";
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

export interface RunRecord { readonly runId: string; readonly resultsSha256: string; readonly results: EvalResults; readonly verified: boolean }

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
export const loopDir = (workspace: string, loopId: string): string => join(workspace, ".amc", "evolve", loopId);

/** Whether the loop's journal session is absent, open (a loop that stopped part-way), or sealed (a finished loop). */
export function journalState(workspace: string, loopId: string): "absent" | "open" | "sealed" {
  const ledger = openLedger(workspace);
  try {
    const record = ledger.getAllSessions().find((session) => session.session_id === journalSessionId(loopId));
    return record === undefined ? "absent" : record.session_seal_sig && record.session_final_event_hash ? "sealed" : "open";
  } finally { ledger.close(); }
}

/** Opens the journal session, or resumes it with a new writer when an earlier run stopped part-way. */
export function openJournalSession(workspace: string, loopId: string): SessionService {
  const sessionId = journalSessionId(loopId);
  if (journalState(workspace, loopId) === "open") {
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

/** A results file the loop wrote, re-read and re-verified against the digest the journal recorded. */
export function loadRun(workspace: string, loopId: string, done: { runId: string; resultsSha256: string }): RunRecord {
  if (!/^[0-9a-f]{16}$/.test(done.runId)) throw new Error("a recorded run id is malformed");
  const json = readFileSync(join(loopDir(workspace, loopId), "runs", `${done.runId}.json`), "utf8");
  if (sha256Hex(json) !== done.resultsSha256) throw new Error(`the results file of run ${done.runId} changed since the loop recorded it`);
  const check = verifyEvaluatedResults(workspace, json);
  return { ...done, results: JSON.parse(json) as EvalResults, verified: check.ok && !check.legacy };
}

/** One suite run of one persona on one split, under a claimed `probe` stage. */
export async function probe(ctx: LoopContext, input: { label: string; loaded: LoadedSuite; persona: string; taskIds?: readonly string[] }): Promise<RunRecord> {
  const stageInput = { label: input.label, suite: suitePin(input.loaded), persona: personaDigest(input.persona), tasks: input.taskIds ?? null };
  const key = ctx.journal.stageKey("probe", stageInput);
  const done = ctx.journal.completed(key) as { runId: string; resultsSha256: string } | undefined;
  if (done !== undefined) return loadRun(ctx.workspace, ctx.loopId, done);
  if (ctx.journal.unknown(key) !== undefined) refuseInterrupted(`the ${input.label} run`);
  ctx.guard();
  ctx.journal.start("probe", key, stageInput);
  ctx.onProgress?.(`running ${input.label}`);
  const { results, resultsSha256, json } = await runEvalSuite({ workspace: ctx.workspace, loaded: input.loaded, provider: ctx.provider, attempts: ctx.attempts, agentId: ctx.agentId,
    persona: input.persona, opaqueAttemptDirs: true, ...(input.taskIds === undefined ? {} : { taskIds: input.taskIds }),
    ...(ctx.attemptTransport === undefined ? {} : { stubTransport: ctx.attemptTransport }) });
  mkdirSync(join(loopDir(ctx.workspace, ctx.loopId), "runs"), { recursive: true });
  writeFileAtomic(join(loopDir(ctx.workspace, ctx.loopId), "runs", `${results.runId}.json`), json, 0o600);
  ctx.journal.complete("probe", key, { runId: results.runId, resultsSha256 });
  ctx.onProgress?.(`stage ${input.label} done`);
  const check = verifyEvaluatedResults(ctx.workspace, json);
  return { runId: results.runId, resultsSha256, results, verified: check.ok && !check.legacy };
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
  const output = await run();
  ctx.journal.complete(kind, key, output);
  ctx.onProgress?.(`stage ${what} done`);
  return output;
}

/** The hash of the journal's last row, which the receipt binds. */
export const journalHead = (session: SessionService): string | null => session.readEvents().at(-1)?.event_hash ?? null;

/** The final stage's input: its output is the receipt body, so a receipt is always derived from the journal. */
export const FINAL_STAGE = { final: "receipt" } as const;

export interface JournalView {
  readonly sealed: boolean;
  readonly eventHashes: ReadonlySet<string>;
  /** Completed probe stages: run id -> results digest. */
  readonly runs: ReadonlyMap<string, string>;
  /** The receipt body the final stage recorded, or null. */
  readonly final: unknown;
}

/** Reads the loop's journal session read-only from the verified history (chain and signatures checked by the reader). */
export function readJournal(workspace: string, loopId: string): JournalView {
  const sessionId = journalSessionId(loopId);
  if (journalState(workspace, loopId) === "absent") return { sealed: false, eventHashes: new Set(), runs: new Map(), final: null };
  const history = loadSessionEventHistory({ workspace, sessionId });
  const rows = history.events.filter((row) => row.session_id === sessionId);
  const runs = new Map<string, string>();
  let final: unknown = null;
  for (const row of rows) {
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    if (meta.kind !== "improvement/stage" || meta.status !== "completed" || row.event_type !== "audit") continue;
    const payload = readEventPayload(workspace, row);
    if (payload.status !== "ok" || sha256Hex(payload.bytes) !== row.payload_sha256) throw new Error("a journal stage payload does not verify");
    const value = parseCanonicalJson(payload.bytes) as Record<string, unknown>;
    if (meta.stage === "probe" && typeof value.runId === "string" && typeof value.resultsSha256 === "string") runs.set(value.runId, value.resultsSha256);
    if (meta.stage === "plan") final = value;
  }
  return { sealed: journalState(workspace, loopId) === "sealed", eventHashes: new Set(rows.map((row) => row.event_hash)), runs, final };
}
