/**
 * HP-04 verify-on-stop: where the checks come from, which setting a run has, and the one bounded continuation that
 * asks the model to fix a failing check before the turn is accepted. Only a root driver runs checks; a delegated child
 * records its status and leaves the check to its parent's turn, which counts the delegate call as a change.
 */
import { existsSync } from "node:fs";
import type { SessionService } from "../session/sessionService.js";
import { loadVerifiedToolsConfigSnapshot, toolsConfigPath } from "../toolhub/toolhubValidators.js";
import { checkFeedback } from "./checkFeedback.js";
import { freezeNativeValidationPlan, skippedForLayer, NativeValidationTurn, type NativeValidationPlan } from "./nativeValidation.js";
import type { AgentToolSeam } from "./toolSeam.js";
import { compareWatch, recordWatchChange, takeWatchSnapshot, watchOf, type WatchConfig, type WatchSnapshot } from "./verifyWatch.js";
import { CHECKABLE_REASONS, computeTurnVerification, recordTurnVerification, type VerifyOnStopSetting } from "./turnVerification.js";

/** A driver's input: absent reads the workspace; false is the operator's off switch; `parent` marks a delegated child. */
export type VerifyOnStopInit = false | NativeValidationPlan | { readonly parent: VerifyOnStopSetting };
const VERIFY_ON_STOP_KIND = "native-verify-on-stop";
/** HL-08: the kind of the check rows a turn's baseline run writes. */
const VERIFY_BASELINE_KIND = "native-verify-baseline";
interface WorkspaceChecks { readonly plan: NativeValidationPlan | null; readonly unverified: boolean; readonly baseline?: boolean; readonly watch?: WatchConfig }

/** The signed `tools.afterEdits` in `.amc/tools.yaml`, and nothing else: no repo file and no model output is read here. */
function loadWorkspaceChecks(workspace: string): WorkspaceChecks {
  if (!existsSync(toolsConfigPath(workspace))) return { plan: null, unverified: false };
  try {
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
    if (!snapshot.signatureValid || snapshot.digestSha256 === null || snapshot.config === null) return { plan: null, unverified: true };
    const afterEdits = snapshot.config.tools.afterEdits;
    if (afterEdits === undefined) return { plan: null, unverified: false };
    const watch = watchOf(afterEdits);
    return { plan: freezeNativeValidationPlan({ configSha256: snapshot.digestSha256, checks: afterEdits.checks.map(check => ({ ...check, timeoutMs: check.timeoutMs ?? 120_000 })) }),
      unverified: false, baseline: afterEdits.baseline === true, ...(watch === undefined ? {} : { watch }) };
  } catch { return { plan: null, unverified: true }; }
}
export const workspaceAfterEditChecks = (workspace: string): NativeValidationPlan | null => loadWorkspaceChecks(workspace).plan;

/** The run's setting and, for a root with checks on, the plan. */
export function resolveVerifyOnStop(workspace: string, hasValidation: boolean, init: VerifyOnStopInit | undefined):
  { readonly setting: VerifyOnStopSetting; readonly plan: NativeValidationPlan | null; readonly baseline?: boolean; readonly watch?: WatchConfig } {
  if (init !== undefined && init !== false && "parent" in init) {
    const checked = init.parent === "on" || init.parent === "validate" || init.parent === "child-parent-checks";
    return { setting: checked ? "child-parent-checks" : "child-no-parent-checks", plan: null };
  }
  if (hasValidation) return { setting: "validate", plan: null };
  if (init === false) return { setting: "off", plan: null };
  if (init !== undefined) return { setting: "on", plan: init };
  const loaded = loadWorkspaceChecks(workspace);
  return { setting: loaded.plan !== null ? "on" : loaded.unverified ? "config-unverified" : "no-checks", plan: loaded.plan, baseline: loaded.baseline === true,
    ...(loaded.watch === undefined ? {} : { watch: loaded.watch }) };
}

/** The driver's whole share of HP-04: the `turn/start` marker, the stop hook and the status row. */
export class TurnChecks {
  readonly setting: VerifyOnStopSetting;
  private readonly plan: NativeValidationPlan | null;
  private readonly baseline: boolean;
  private readonly watch: WatchConfig | undefined;
  private watchBefore: WatchSnapshot | null = null;
  private turn = 0;
  private runs = 0;
  private continued = false;
  private baselineRun: Promise<void> | null = null;
  private baselineFailed: ReadonlySet<string> = new Set();

  constructor(private readonly session: SessionService, hasValidation: boolean, init: VerifyOnStopInit | undefined, private readonly abandonGraceMs: number) {
    const resolved = resolveVerifyOnStop(session.workspace, hasValidation, init);
    ({ setting: this.setting, plan: this.plan } = resolved);
    this.baseline = resolved.baseline === true;
    this.watch = resolved.plan === null ? undefined : resolved.watch;
  }

  /** Called right after `turn/start`: the per-turn state starts empty. */
  begin(turn: number): void {
    this.turn = turn; this.runs = 0; this.continued = false; this.baselineRun = null; this.baselineFailed = new Set();
    // HL-09: only when the signed list has afterEdits.watch; otherwise no file is read here.
    this.watchBefore = this.watch === undefined ? null : takeWatchSnapshot(this.session.workspace, this.watch);
  }

  /**
   * HL-08, opt-in (`afterEdits.baseline: true`): before the turn's first dispatched call that can change files, run the
   * checks once and keep which failed; calls dispatched meanwhile wait for the same run. The rows use their own kind, so the turn's status ignores them.
   * A baseline that could not run is recorded and changes nothing else.
   */
  async beforeChanges(turn: number, step: number, tools: AgentToolSeam, signal: AbortSignal): Promise<void> {
    if (this.plan === null || !this.baseline) return;
    if (turn !== this.turn) this.begin(turn);
    return this.baselineRun ??= this.runBaseline(turn, step, tools, signal);
  }

  private async runBaseline(turn: number, step: number, tools: AgentToolSeam, signal: AbortSignal): Promise<void> {
    if (this.plan === null) return;
    const check = new NativeValidationTurn({ session: this.session, tools, plan: this.plan, turn, signal, abandonGraceMs: this.abandonGraceMs, kind: VERIFY_BASELINE_KIND });
    try { await check.run(step); } finally { check.finish(signal.aborted ? "cancelled" : "turn-ended"); }
    this.baselineFailed = new Set(check.results.filter(result => result.status === "failed").map(result => result.id));
  }

  /** Written on `turn/start`: this turn will end with exactly one status row, under this setting. */
  get marker(): { readonly verifyOnStop: VerifyOnStopSetting } { return { verifyOnStop: this.setting }; }

  /** The status row. Called in the turn's finally, after the validation bookkeeping, whether or not that threw. */
  record(turn: number, tools: AgentToolSeam, finishErrored: boolean): void {
    const context = { setting: this.setting, backgroundWork: tools.hasBackgroundWork?.() === true, finishErrored };
    // HL-09: in a turn that changed files, a difference in the watched files is one signed row before the status row.
    if (this.watch !== undefined && this.watchBefore !== null && this.turn === turn && computeTurnVerification(this.session.readEvents(), turn, context).changes > 0) {
      const after = takeWatchSnapshot(this.session.workspace, this.watch);
      const change = compareWatch(this.watchBefore, after);
      if (change !== null) recordWatchChange(this.session, turn, this.watchBefore, after, change);
    }
    recordTurnVerification(this.session, turn, context);
  }

  /**
   * Feedback for the one continuation, or null to accept the stop. At most two check runs per turn, through the existing
   * validation path (the same tool seam, approvals and deadlines as `--validate`); nothing is approved here.
   */
  async atStop(turn: number, step: number, tools: AgentToolSeam, signal: AbortSignal): Promise<string | null> {
    if (this.plan === null) return null;
    if (turn !== this.turn) this.begin(turn);
    if (this.runs > (this.continued ? 1 : 0)) return null;
    const now = computeTurnVerification(this.session.readEvents(), turn,
      { setting: this.setting, backgroundWork: tools.hasBackgroundWork?.() === true, finishErrored: false });
    if (now.status !== "changed-unchecked" || !CHECKABLE_REASONS.has(now.reason ?? "")) return null;
    // A server that runs on from an earlier turn starts no check when this turn changed nothing, or when one ran already.
    if (now.reason === "background-work-running" && (now.changes === 0 || now.checkEventId !== null)) return null;
    const round = this.runs++;
    const check = new NativeValidationTurn({ session: this.session, tools, plan: this.plan, turn, signal, abandonGraceMs: this.abandonGraceMs, ...(round === 0 ? {} : { round }) });
    try { await check.run(step); } finally { check.finish(signal.aborted ? "cancelled" : "turn-ended"); }
    const failed = check.results.filter(result => result.status === "failed");
    if (this.continued || failed.length === 0
      || check.results.some(result => result.status !== "passed" && result.status !== "failed" && !skippedForLayer(result))) return null;
    this.continued = true;
    // The marker the validation projection reads as "a second check run in this turn is expected".
    this.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: VERIFY_ON_STOP_KIND, version: 1, phase: "round-start", turn, configSha256: this.plan.configSha256, round: 1 } });
    return "A check this workspace runs after edits failed after your changes. You have one more chance in this turn to fix it; "
      + "the same check runs again if you change files. Do not claim it passes unless it does. "
      + checkFeedback(this.session, this.plan, check.results, this.baselineFailed);
  }
}
