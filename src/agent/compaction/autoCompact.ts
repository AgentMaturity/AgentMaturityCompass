/**
 * Automatic compaction at a step boundary (P1-37).
 *
 * Deterministic first: old, large tool results are replaced by a fixed pointer
 * naming their bytes, digest and source row. Only when that is not enough does
 * one extra `compaction-summary` step ask the model to summarize the oldest
 * completed turns, or, when none is left, the oldest finished steps of the
 * running answer (`runningAnswer.ts`), through the normal request path (signed header, settlement,
 * usage, budget admission). Every edit is a signed `loop/compact` v2 receipt
 * citing the measurement that fired it. The replaced rows and spill objects are
 * never touched: compaction changes what the model sees, not what was recorded.
 *
 * HP-05: the same routine runs once more, reactively, when a provider refuses a step's request as too large for the
 * context window (`recoverOverflow`): it prunes without keeping recent steps and drops earlier restored file text, and
 * the turn asks once more only after a signed receipt exists (replay checks this: src/session/overflowRetryRule.ts).
 * Anything else (nothing to remove, a run limit, a second overflow in the turn) ends the turn with the provider's
 * original error, as before; no summary is requested on overflow. After a compaction that removed a file's read from
 * context, recent files are read again through the tool seam (`compactionFollowUp.ts`).
 */
import { compactionHook } from "../commandHookEvents.js";
import { PICTURE_TOKENS } from "../../budgets/pictureTokens.js";
import { DataFlowRefused } from "../../dataflow/purposePolicy.js";
import type { SettledStream } from "../../llm/adapter/streamRecorder.js";
import { isLlmError, LLM_FAILURE_CODE } from "../../llm/llmFailure.js";
import { CUT_THE_ANSWER } from "../../llm/modelAbilities.js";
import { isLoopbackHttp } from "../../llm/loopbackHttp.js";
import { IN_ITS_CLOUD } from "../../llm/studioProviders.js";
import { RequestEncodingError } from "../../llm/request/requestSpec.js";
import { COMPACTION_PLAN_AUDIT } from "../../session/compactionRecovery.js";
import { extractEnvelope, type TokenUsage } from "../../session/sessionTypes.js";
import { describeLiveEntries, describeMeasuredLiveEntries, type LiveSurfaceEntry } from "../../session/surfaceCompaction.js";
import { workspaceSelfTrust } from "../../trust/trustContext.js";
import { ANSWER_LEFT_OUT, compactionReceipt, fenceModelSummary, MODEL_SUMMARY_ROLE, PROMPT_TOKENS_FORMULA, SUMMARY_CLAIM_KIND, selectCompactionEntries,
  type AutomaticCompaction } from "../../session/surfaceCompactionValidation.js";
import { foldSurfaceEntries } from "../../session/surfaceProjection.js";
import type { EvidenceEvent } from "../../types.js";
import type { CompactionConfig } from "../loopTypes.js";
import { liveNativeFailureGuidance } from "../nativeFailureGuidance.js";
import { dispatchStepRequest } from "../requestRetry.js";
import { stepUsage, type StepRunnerInit } from "../stepRunner.js";
import { dropRestoredContext, recordOverflowDecision, restoreFilesAfterCompaction } from "./compactionFollowUp.js";
import { boundThoughts, oldestFinishedSteps, RUNNING_STEPS_KEPT, STEPS_BETWEEN_SUMMARIES, supersededContext, type Position } from "./runningAnswer.js";
import { DEFAULT_COMPACTION, measurePromptPressure } from "./promptPressure.js";
import { answerHistory, isShortForm } from "../../session/memoryParts.js";
import { COMPACTION_SUMMARY_STEP, SUMMARY_PROMPT_VERSION, summaryPrompt } from "./summaryPrompt.js";

type Trigger = AutomaticCompaction["trigger"];
type Notify = (message: string, eventIds?: readonly string[]) => void;
/** `freed`: the receipts that removed earlier context (not the summary step's own prompt and answer). */
interface Outcome { readonly eventIds: readonly string[]; readonly freed: readonly string[]; readonly steps: number }
const NOTHING: Outcome = { eventIds: [], freed: [], steps: 0 };

export function positions(events: readonly EvidenceEvent[]): ReadonlyMap<string, Position> {
  return new Map(events.map(row => {
    const envelope = extractEnvelope(row.meta_json);
    return [row.id, { turn: envelope?.turn ?? null, step: envelope?.step ?? null }];
  }));
}

/** The last `keep` model steps, from signed `step/start` rows; earlier summary steps do not count. */
function recentSteps(events: readonly EvidenceEvent[], keep: number): readonly Position[] {
  if (keep === 0) return []; // slice(-0) would keep every step
  const at = positions(events);
  return events.filter(row => row.event_type === "step/start"
    && (JSON.parse(row.meta_json) as { kind?: unknown }).kind !== COMPACTION_SUMMARY_STEP).slice(-keep).map(row => at.get(row.id)!);
}

/** The oldest contiguous run of whole completed turns before `cutoff`; whole turns keep every tool pair intact. */
function oldestCompletedTurns<T extends LiveSurfaceEntry>(live: readonly T[], at: ReadonlyMap<string, Position>, cutoff: number): readonly T[] {
  const first = live.findIndex(entry => entry.role !== "system");
  const range: T[] = [];
  for (const entry of first < 0 ? [] : live.slice(first)) {
    const turn = at.get(entry.originEventId)?.turn ?? null;
    if (entry.role === "system" || turn === null || turn >= cutoff) break;
    range.push(entry);
  }
  if (range.length <= 256) return range;
  // A receipt cites at most 256 sources: stop at the last whole turn that fits.
  const cut = at.get(range[256]!.originEventId)?.turn;
  return range.slice(0, 256).filter(entry => at.get(entry.originEventId)?.turn !== cut);
}

/**
 * The assistant and tool runs of a range. User messages (and any other role)
 * split runs and are never summarized: the user's own instructions stay
 * verbatim and keep their authority; only the agent's work is paraphrased.
 */
function summarizableRuns<T extends LiveSurfaceEntry>(range: readonly T[], forms?: ReadonlySet<string>): readonly (readonly T[])[] {
  const runs: T[][] = [];
  let current: T[] = [];
  for (const entry of range) {
    const include = forms ? entry.role === "assistant" && (entry.kind === "text" || entry.kind === "thinking")
      : entry.role === "assistant" || entry.role === "tool";
    if (include && forms && current.length && forms.has(entry.sourceEventId) !== forms.has(current[0]!.sourceEventId)) {
      runs.push(current);
      current = [];
    }
    if (include) { current.push(entry); continue; }
    if (current.length > 0) runs.push(current);
    current = [];
  }
  return current.length > 0 ? [...runs, current] : runs;
}

/** Complete text-only answers qualify; a tool call, a truncated block or empty text does not. */
function summaryText(settled: SettledStream | null): string | null {
  if (settled === null || settled.assembly.finishReason?.kind !== "stop") return null;
  const kept = settled.assembly.blocks.filter(record => record.outcome.status !== "dropped");
  if (kept.some(record => record.outcome.status !== "completed" || (record.block?.kind !== "text" && record.block?.kind !== "thinking"))) return null;
  const text = kept.flatMap(record => record.block?.kind === "text" ? [record.block.text] : []).join("\n").trim();
  return text.length > 0 ? text : null;
}

/** The `loop/compact` row of an earlier model-written summary inside the range, if one is there. */
function previousSummaryIn(range: readonly LiveSurfaceEntry[], events: readonly EvidenceEvent[]): string | undefined {
  const byId = new Map(events.map(row => [row.id, row]));
  return range.map(entry => byId.get(entry.sourceEventId)).find((row): row is EvidenceEvent => {
    return row !== undefined && isShortForm(row);
  })?.id;
}

/**
 * A provider, budget, wire-encoding or protected-data (P2-02, recorded by the retry layer) refusal skips the summary.
 * AMC_ codes are AMC's own contract or evidence failures.
 */
function isRefusal(error: unknown): boolean {
  return (isLlmError(error) && !error.code.startsWith("AMC_")) || error instanceof RequestEncodingError || error instanceof DataFlowRefused;
}

/**
 * How a refused summary step is named in the compaction notice: a protected-data refusal by its reason, anything
 * else by its failure code and HTTP status. Never the exception's own text (S9): a provider error quotes the
 * response body, which can carry request details or credentials, and the notice reaches stdout under stream-json.
 */
function summaryFailureLabel(failure: unknown): string {
  if (failure instanceof DataFlowRefused) return `Protected model request refused: ${failure.reason}`;
  const guidance = liveNativeFailureGuidance(failure);
  return guidance.httpStatus === null ? guidance.code : `${guidance.code} HTTP ${guidance.httpStatus}`;
}

export class AutoCompactor {
  private turn = 0;
  private count = 0;
  private overflowTurn: number | null = null;
  /** The step after which this turn last asked for a summary. */
  private summaryStep: number | null = null;
  /** A summary of the earlier turns was not smaller than what it would replace, so only the running answer is left. */
  private earlierSpent = false;
  private pending: { readonly eventIds: readonly string[]; readonly promptTokens: number } | null = null;

  /** `onUsage` sees each summary step's usage, so run limits count summary requests too. */
  constructor(private config: CompactionConfig, private readonly init: StepRunnerInit,
    private readonly onUsage: (usage: TokenUsage | null) => void = () => undefined) {}

  private enter(turn: number): void {
    if (turn === this.turn) return;
    this.turn = turn; this.count = 0; this.summaryStep = null; this.earlierSpent = false;
  }

  /** HP-09: after a move to a fallback route, measure pressure against that route's window; per-turn counts stay. */
  retarget(contextWindowTokens: number): void { this.config = { ...this.config, contextWindowTokens }; }

  private localChat(): boolean {
    const route = this.init.route.failover?.current(this.init.route) ?? this.init.route;
    return CUT_THE_ANSWER.includes(route.providerId) && !IN_ITS_CLOUD.test(route.model)
      && route.pinned !== undefined && URL.canParse(route.pinned.baseUrl) && isLoopbackHttp(new URL(route.pinned.baseUrl));
  }

  /** Whether `error` is a provider context-window refusal this turn may still compact for: at most once per turn. */
  canRecover(error: unknown, turn: number): boolean {
    return isLlmError(error) && error.code === LLM_FAILURE_CODE.CONTEXT_WINDOW_EXCEEDED && this.overflowTurn !== turn
      && (this.config.contextWindowTokens !== null || this.localChat());
  }

  /**
   * After step `step` of `turn` failed with a context-window refusal and its `step/end` committed: prune tool outputs
   * with no recent steps kept and drop earlier restored file text, then restore files so the caller asks once more.
   * No summary request is sent here: it would carry the whole context that just overflowed (review M1). Throws `error`
   * (the provider's own) whenever no retry may follow; `admit()` is the caller's run limits and step budget.
   */
  async recoverOverflow(turn: number, step: number, error: unknown, signal: AbortSignal, admit: () => boolean): Promise<void> {
    this.overflowTurn = turn;
    this.enter(turn);
    const { session } = this.init, at = positions(session.readEvents());
    const notify: Notify = (message, eventIds = []) => { this.init.notify({ kind: "compaction", turn, step, message, eventIds }); };
    const failure = session.readEvents().filter(row => row.event_type === "request/failure"
      && at.get(row.id)?.turn === turn && at.get(row.id)?.step === step).at(-1);
    const end = (reason: string, compactionEventIds: readonly string[] = []): never => {
      recordOverflowDecision(session, { turn, step, failureEventId: failure?.id ?? null, decision: "end", reason, compactionEventIds });
      notify(`the request was too large for the model's context window; ${reason}`, compactionEventIds);
      throw error;
    };
    if (failure === undefined) end("no signed failure row names the refused request, so nothing was compacted");
    if (this.count >= this.config.maxPerTurn) end(`this turn already compacted ${this.count} time(s), so the turn ends`);
    const trigger: Trigger = { kind: "overflow", contextWindowTokens: this.config.contextWindowTokens, failureEventId: failure!.id,
      failureCode: LLM_FAILURE_CODE.CONTEXT_WINDOW_EXCEEDED };
    await compactionHook(this.init.tools.extensionHooks, "PreCompact", "overflow", { turn, step }, signal); // HP-28
    const pruned = this.prune(trigger, 0), dropped = dropRestoredContext(session, trigger);
    const tryAnswers = pruned.length + dropped.length === 0 && this.localChat();
    const limited = tryAnswers && !admit();
    const left = tryAnswers && !limited ? this.leaveAnswers(turn, trigger, at) : null;
    const answers = left?.ids ?? [];
    const edited = [...pruned, ...dropped, ...answers], eventIds = edited.length === 0 ? [] : [...edited, ...this.dropThoughts(turn, trigger)];
    await compactionHook(this.init.tools.extensionHooks, "PostCompact", "overflow", { turn, step, removed: eventIds.length }, signal);
    const limit = "a run limit or the step limit leaves no room to ask again, so the turn ends";
    if (eventIds.length === 0) end(limited ? limit : "compaction found nothing it could remove, so the turn ends");
    this.count += 1;
    if (left) notify(left.notice, eventIds);
    if (!admit()) end(limit, eventIds);
    const restored = await restoreFilesAfterCompaction(this.init, turn, step, pruned, signal);
    recordOverflowDecision(session, { turn, step, failureEventId: failure!.id, decision: "retry", compactionEventIds: eventIds,
      reason: "the request was too large for the model's context window; AMC compacted the context and asks once more",
      restoredFilesEventId: restored });
    if (answers.length === 0) notify(`the request was too large for the model's context window; ${pruned.length} tool output(s) pruned, `
      + `${dropped.length} earlier restored file text(s) removed; asking once more`, eventIds);
  }

  /** Aim for three quarters of the window (about four text bytes per token), or of the refused text if smaller.
   * A draft fork's copied answers have no turn. Keep the current turn, all user words and tool pairs intact. */
  private leaveAnswers(turn: number, trigger: Trigger, at: ReadonlyMap<string, Position>): { ids: string[]; notice: string } | null {
    const { session } = this.init;
    const live = describeMeasuredLiveEntries(session.workspace, session.readStoredEvents(), { trust: workspaceSelfTrust(session.workspace) });
    const { forms, omitted } = answerHistory(session.readEvents());
    const earlier = [...omitted.values()];
    let count = earlier.filter(kind => kind === "answer").length, lostForm = false;
    let bytes = live.reduce((sum, entry) => sum + (entry.kind === "image" ? 4 * PICTURE_TOKENS : entry.bytes ?? 0), 0);
    const target = Math.min(bytes * 0.75, trigger.contextWindowTokens === null ? Infinity : trigger.contextWindowTokens * 3);
    const ids: string[] = [];
    const isForm = (run: readonly LiveSurfaceEntry[]) => forms.has(run[0]!.sourceEventId);
    const runs = summarizableRuns(live, forms);
    for (const run of [...runs.filter(one => !isForm(one)), ...runs.filter(isForm)]) {
      if (bytes <= target) break;
      if (run.length > 256 || !run.some(entry => entry.kind === "text") ||
        run.some(entry => entry.bytes === null || at.get(entry.originEventId)?.turn === turn)) continue;
      ids.push(session.dropSurfaceRange({ originEventIds: run.map(entry => entry.originEventId), automatic: { trigger }, reason: ANSWER_LEFT_OUT }).eventId);
      if (isForm(run)) lostForm = true;
      else count++;
      bytes -= run.reduce((sum, entry) => sum + entry.bytes!, 0);
    }
    if (!ids.length) return null;
    const answers = `${count} earlier answer${count === 1 ? "" : "s"}`;
    const short = lostForm || earlier.includes("shortForm");
    const what = short ? `${lostForm ? "the" : "an earlier"} short form of this chat` + (count ? ` and ${answers}` : "") : answers;
    return { ids, notice: `The AI no longer sees ${what}. The record and the chat on screen keep ${short ? "everything" : "every answer"}.` };
  }

  /**
   * Runs after a completed step's `step/end`, between steps. Returns how many extra summary steps it took.
   * `continues`: another request follows in this turn, so files may be restored into it.
   */
  async afterStep(turn: number, step: number, measuredAtEventId: string, usage: TokenUsage | null, signal: AbortSignal,
    continues = false): Promise<number> {
    this.enter(turn);
    const { session } = this.init, window = this.config.contextWindowTokens;
    if (window === null) return 0;
    const notify: Notify = (message, eventIds = []) => { this.init.notify({ kind: "compaction", turn, step, message, eventIds }); };
    const pressure = measurePromptPressure(usage, window);
    if (this.pending !== null) {
      session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "COMPACTION_EFFECT_OBSERVED", version: 1, turn, step,
        compactionEventIds: [...this.pending.eventIds], promptTokensBefore: this.pending.promptTokens,
        promptTokensAfter: pressure?.promptTokens ?? null, measuredAtEventId, formula: PROMPT_TOKENS_FORMULA,
        note: "provider-reported usage of the next request after compaction; an observation, not a savings claim" } });
      this.pending = null;
    }
    if (pressure === null) {
      notify("the provider reported no usage for this step, so prompt size was not measured and automatic compaction did not run");
      return 0;
    }
    const reserve = this.config.reserveTokens;
    if (reserve == null ? pressure.ratio < this.config.threshold : pressure.promptTokens < window - reserve) return 0;
    const measured = `prompt measured ${pressure.promptTokens} of ${window} declared tokens`;
    if (this.count >= this.config.maxPerTurn) {
      notify(`${measured}, but this turn already compacted ${this.count} time(s); no further automatic compaction`);
      return 0;
    }
    const trigger: Trigger = { kind: "automatic", promptTokens: pressure.promptTokens, contextWindowTokens: window,
      threshold: this.config.threshold, ratio: pressure.ratio, measuredAtEventId, formula: pressure.formula,
      ...(reserve == null ? {} : { reserveTokens: reserve }) };
    await compactionHook(this.init.tools.extensionHooks, "PreCompact", "automatic", { turn, step }, signal); // HP-28
    const keep = this.config.keepRecentSteps, pruned = this.prune(trigger, keep);
    // Summarize when pruning found nothing, or when an earlier boundary of this turn already compacted and pressure is still high.
    const thoughts = pruned.length === 0 ? [] : this.dropThoughts(turn, trigger);
    const due = this.summaryStep === null || step - this.summaryStep >= STEPS_BETWEEN_SUMMARIES;
    const spent = this.earlierSpent;
    // A local server can report more prompt tokens than its window holds. Before the next question,
    // let one summary reach the previous answer too. The current answer and every user message stay whole.
    const route = this.init.route.failover?.current(this.init.route) ?? this.init.route;
    const over = !continues && pressure.promptTokens > window && pruned.length === 0 && CUT_THE_ANSWER.includes(route.providerId);
    const dueNow = over ? this.summaryStep === null : due && (pruned.length === 0 || this.count > 0);
    const includePrevious = over && keep === DEFAULT_COMPACTION.keepRecentSteps;
    let summarized = this.config.summarize && dueNow ? await this.summarize(turn, trigger, signal, notify, includePrevious) : NOTHING;
    if (!over && !spent && this.earlierSpent) {
      const running = await this.summarize(turn, trigger, signal, notify);
      summarized = { eventIds: [...summarized.eventIds, ...running.eventIds], freed: running.freed, steps: summarized.steps + running.steps };
    }
    if (summarized.steps > 0) this.summaryStep = step + summarized.steps;
    const eventIds = [...pruned, ...thoughts, ...summarized.eventIds];
    await compactionHook(this.init.tools.extensionHooks, "PostCompact", "automatic", { turn, step, removed: eventIds.length }, signal);
    const local = !pruned.length && !summarized.freed.length && this.localChat() ? " (local chat)" : "";
    if (eventIds.length === 0) {
      notify(`${measured}; nothing was eligible for automatic compaction${local}`);
      return summarized.steps;
    }
    this.count += 1;
    this.pending = { eventIds, promptTokens: pressure.promptTokens };
    notify(`${measured}; ${pruned.length} tool output(s) pruned, ${summarized.freed.length > 0 ? 1 : 0} summary written${local}`, eventIds);
    if (continues) {
      dropRestoredContext(session, trigger);
      await restoreFilesAfterCompaction(this.init, turn, step, [...pruned, ...summarized.freed], signal);
    }
    return summarized.steps;
  }

  private prune(trigger: Trigger, keep: number): readonly string[] {
    const { session } = this.init, events = session.readEvents();
    // Authenticates the whole session and replays earlier compactions before anything is selected.
    const live = describeMeasuredLiveEntries(session.workspace, session.readStoredEvents(), { trust: workspaceSelfTrust(session.workspace) });
    const at = positions(events), recent = recentSteps(events, keep);
    const uses = new Set(live.filter(entry => entry.kind === "tool_use").map(entry => entry.slot));
    const candidates = live.flatMap(entry => {
      const position = at.get(entry.originEventId);
      if (entry.kind !== "tool_result" || entry.sourceEventId !== entry.originEventId || entry.bytes === null
        || entry.bytes < this.config.pruneMinBytes || !uses.has(`tool_use:${entry.slot.slice("tool_result:".length)}`)
        || recent.some(kept => kept.turn === position?.turn && kept.step === position?.step)) return [];
      const replacement = trigger.kind === "overflow"
        ? `[amc: tool output removed from context because the request was too large for the model's context window; ${entry.bytes} bytes; `
          + `sha256 ${entry.sha256}; source event ${entry.sourceEventId}. Do not repeat the same call unchanged: ask for a smaller part, such as a line range]`
        : `[amc: tool output removed from context by automatic compaction; ${entry.bytes} bytes; sha256 ${entry.sha256}; source event ${entry.sourceEventId}]`;
      return Buffer.byteLength(replacement, "utf8") < entry.bytes ? [{ entry, bytes: entry.bytes, replacement }] : [];
    }).sort((a, b) => b.bytes - a.bytes); // stable, so equal sizes keep origin order
    return candidates.map(({ entry, replacement }) => session.compactSurfaceEntry({ originEventId: entry.originEventId, replacement,
      reason: "automatic compaction: deterministic tool-output prune; the original result row and any spill object are retained", automatic: { trigger } }).eventId);
  }

  /** Leaves out Claude's thoughts of this turn, which an edit before them makes invalid. Their signed rows stay. */
  private dropThoughts(turn: number, trigger: Trigger): readonly string[] {
    const { session } = this.init, events = session.readEvents();
    return boundThoughts(describeLiveEntries(events), events, positions(events), turn, this.init.route.params)
      .map(run => session.dropSurfaceRange({ originEventIds: run, automatic: { trigger },
        reason: "automatic compaction: a thought of this answer is bound to the content before it, which AMC shortened; the signed row remains" }).eventId);
  }

  private async summarize(turn: number, trigger: Trigger, signal: AbortSignal, notify: Notify, includePrevious = false): Promise<Outcome> {
    const { session } = this.init, events = session.readEvents();
    const live = describeMeasuredLiveEntries(session.workspace, session.readStoredEvents(), { trust: workspaceSelfTrust(session.workspace) }), at = positions(events);
    const cutoff = includePrevious ? turn : Math.min(turn, ...recentSteps(events, this.config.keepRecentSteps).map(kept => kept.turn ?? turn));
    // An earlier answer that is a summary already has nothing left to shorten; then it is the running answer's turn.
    const compacted = new Set(events.filter(row => row.event_type === "loop/compact").map(row => row.id));
    const earlierTurns = oldestCompletedTurns(live, at, cutoff);
    const running = this.earlierSpent || summarizableRuns(earlierTurns).every(run => run.every(entry => entry.kind === "text" && compacted.has(entry.sourceEventId)));
    const range = running ? oldestFinishedSteps(live, at, turn, recentSteps(events, Math.max(RUNNING_STEPS_KEPT, this.config.keepRecentSteps))) : earlierTurns;
    const runs = summarizableRuns(range);
    const ids = (run: readonly LiveSurfaceEntry[]): readonly string[] => run.map(entry => entry.originEventId);
    const skip = (why: string): Outcome => { notify(`no summary: ${why}`); return NOTHING; };
    if (runs.length === 0) return skip("no completed earlier turn or finished step outside the kept recent steps holds assistant or tool content");
    if (runs.some(run => run.some(entry => entry.bytes === null))) return skip("part of the oldest range is retention-pruned, so its bytes cannot be measured");
    // The summary takes the place of the LAST run, after every kept user message of the range;
    // earlier runs are dropped, so each request precedes the account of the work done for it.
    const target = runs.at(-1)!, earlier = runs.slice(0, -1);
    try {
      const surface = foldSurfaceEntries(events);
      selectCompactionEntries(surface, ids(target), "summarize");
      for (const run of earlier) selectCompactionEntries(surface, ids(run), "drop");
    } catch (error: unknown) { return skip(error instanceof Error ? error.message : "the oldest range is not compactable"); }
    const targetBytes = target.reduce((sum, entry) => sum + (entry.bytes ?? 0), 0);
    // Thoughts go before the summary request: that one offers no tools, which unbinds them too. What AMC itself put between
    // the steps goes as well, so the steps are one run and the summary takes the place of all of them.
    const cleared = [...this.dropThoughts(turn, trigger), ...dropRestoredContext(session, trigger),
      ...supersededContext(range, live, events).map(id => session.dropSurfaceRange({ originEventIds: [id], automatic: { trigger },
        reason: "automatic compaction: a newer runtime-context snapshot supersedes this one; it was AMC's text, not the user's words; the row remains" }).eventId)];
    if (cleared.length > 0) {
      const rest = await this.summarize(turn, trigger, signal, notify, includePrevious);
      return { ...rest, eventIds: [...cleared, ...rest.eventIds] };
    }
    const turns = new Set(range.map(entry => at.get(entry.originEventId)?.turn)).size;
    const previous = previousSummaryIn(range, events);

    // PI-025: the row right before the summary step names what it will replace and drop, so a resume can settle a crash.
    const plan = { auditType: COMPACTION_PLAN_AUDIT, version: 1, turn, target: ids(target), earlier: earlier.map(ids) };
    session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(plan), meta: plan });
    const opened = session.startStep(COMPACTION_SUMMARY_STEP);
    let settled: SettledStream | null = null, usage: TokenUsage | null = null, stopReason: string | null = null, failure: unknown = null;
    try {
      session.recordUserMessage(summaryPrompt(turns, previous !== undefined, running));
      settled = await dispatchStepRequest({ session, llm: this.init.llm, route: this.init.route, systemPromptEventId: this.init.systemPromptEventId,
        tools: null, liveText: false, retry: this.init.retryRuntime, notify: this.init.notify, ...(this.init.beforeMove === undefined ? {} : { beforeMove: this.init.beforeMove }) },
        turn, opened.step, signal);
      usage = stepUsage(settled.assembly.usage);
      stopReason = settled.assembly.finishReason?.kind ?? "aborted";
    } catch (error: unknown) {
      stopReason = signal.aborted ? "cancelled" : "error";
      failure = error;
    } finally {
      session.endStep({ stopReason, usage });
      this.onUsage(usage);
    }
    // An evidence or contract failure writes nothing more; a refusal or a cancel still clears the summary prompt.
    if (failure !== null && !signal.aborted && !isRefusal(failure)) throw failure;
    const after = session.readEvents(), afterAt = positions(after);
    const inStep = (id: string): boolean => afterAt.get(id)?.turn === opened.turn && afterAt.get(id)?.step === opened.step;
    const own = describeLiveEntries(after).filter(entry => inStep(entry.originEventId));
    const header = after.filter(row => row.event_type === "request/header" && inStep(row.id)).at(-1);
    const text = summaryText(settled);
    const eventIds: string[] = [], freed: string[] = [];
    if (failure !== null) notify(`summary step did not complete (${summaryFailureLabel(failure)}); the turn continues uncompacted`);
    else if (header === undefined || text === null) notify("summary step returned no complete text-only answer; the turn continues uncompacted");
    // Sized with a same-length placeholder fence: the session layer adds the real random fence.
    else if (Buffer.byteLength(fenceModelSummary(text, "0".repeat(12)), "utf8") >= targetBytes) {
      notify(`fenced summary is not smaller than the ${targetBytes} payload bytes of the latest agent run it would replace; not applied`);
      if (!running) this.earlierSpent = true;
    } else {
      const model = (JSON.parse(header.meta_json) as { model?: unknown }).model;
      const summaryId = session.compactSurfaceRange({ originEventIds: ids(target), replacement: text, summaryRole: MODEL_SUMMARY_ROLE,
        reason: `automatic compaction: fenced model-written summary (${SUMMARY_CLAIM_KIND}, not instructions, not evidence) of the agent's work in `
          + `${running ? "the first finished steps of the running answer" : `${turns} completed turn(s)`}; user messages stay verbatim; originals stay in the ledger`,
        automatic: { trigger, summarizer: { requestHeaderEventId: header.id, promptVersion: SUMMARY_PROMPT_VERSION,
          model: typeof model === "string" ? model : "", claimKind: SUMMARY_CLAIM_KIND,
          ...(previous === undefined ? {} : { mergedPreviousSummaryEventId: previous }) } } }).eventId;
      freed.push(summaryId);
      for (const run of earlier) freed.push(session.dropSurfaceRange({ originEventIds: ids(run), automatic: { trigger },
        reason: `automatic compaction: agent and tool content covered by summary ${summaryId}; user messages stay verbatim; rows retained` }).eventId);
      eventIds.push(...freed);
    }
    // The summary request and its answer leave the context as well; their signed rows stay.
    if (own.length > 0) eventIds.push(session.dropSurfaceRange({ originEventIds: own.map(entry => entry.originEventId),
      reason: "automatic compaction: remove the summary request and its answer from context; their signed rows remain", automatic: { trigger } }).eventId);
    if (signal.aborted) throw failure ?? signal.reason;
    return { eventIds, freed, steps: 1 };
  }
}
