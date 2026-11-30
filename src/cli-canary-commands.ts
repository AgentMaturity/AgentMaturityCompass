import type { Command } from "commander";
import type { CanaryState, StopCondition } from "./lifecycle/canaryPlan.js";
import type { DriftReport } from "./lifecycle/trafficDrift.js";
import { safeIdSchema } from "./utils/pathSafety.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";

/** HP-42 canary, shadow and traffic drift commands under `amc audit monitoring`. */
interface AgentOptions { agent: string; json?: boolean }
interface PlanOptions extends AgentOptions {
  candidate: string; baseline: string; percent?: string; maxSessions?: string; start?: string; maxDurationHours: string;
  stop: string[]; shadow?: boolean; shadowMaxRuns?: string; shadowMaxTokens?: string; sessionTokenFile: string;
}
interface ChangeOptions extends AgentOptions { sessionTokenFile: string; reason?: string }
interface DriftOptions extends AgentOptions { canary?: boolean; since?: string; until?: string; referenceSince?: string; referenceUntil?: string; version?: string }

const VERSION = /^sha256:[a-f0-9]{64}$/;
const HOUR = 3_600_000;

function fail(error: unknown): void {
  console.error(oneLineText(error instanceof Error ? error.message : String(error), 1024));
  process.exitCode = 1;
}

function print(json: boolean | undefined, value: unknown, lines: readonly string[]): void {
  console.log(escapeTerminalControls(json ? JSON.stringify(value, null, 2) : lines.join("\n")));
}

function wholeNumber(value: string | undefined, option: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,10}$/.test(value)) throw new Error(`${option} must be a whole number.`);
  return Number(value);
}

function version(value: string, option: string): string {
  if (!VERSION.test(value)) throw new Error(`${option} must be a version digest such as sha256:<64 hex>.`);
  return value;
}

function stopConditions(values: readonly string[]): StopCondition[] {
  return values.map(value => {
    const match = /^([A-Za-z]+(?::[A-Z_]{1,32})?)=(0(?:\.\d+)?|1(?:\.0+)?)$/.exec(value);
    if (!match) throw new Error("--stop takes <signal>=<largest allowed increase between 0 and 1>, such as guardDenialRate=0.05.");
    return { signal: match[1]!, maxIncrease: Number(match[2]) };
  });
}

const collect = (value: string, previous: string[]): string[] => [...previous, value];
const when = (ts: number): string => new Date(ts).toISOString();

function stateLines(agentId: string, state: CanaryState | null): string[] {
  if (state === null) return [`No canary for ${agentId}.`];
  const { plan, status, change, actor, automatic, reason, evidence } = state.change;
  return [`Canary ${plan.planId} for ${agentId} is ${status} (last change ${change} by ${automatic ? "AMC automatically" : actor} at ${when(state.ts)}).`,
    `Candidate ${plan.candidateVersionDigest} (approval ${plan.candidateApprovalId}). Baseline ${plan.baselineVersionDigest}.`,
    `Candidate share ${plan.percent}% of new sessions${plan.maxSessions === null ? "" : `, at most ${plan.maxSessions} candidate sessions`}.`,
    `Window ${when(plan.startAt)} to ${when(plan.endAt)}.`,
    plan.stopConditions.length === 0 ? "No stop conditions." : `Stop when the candidate exceeds the baseline by more than: ${plan.stopConditions.map(row => `${row.signal} ${row.maxIncrease}`).join(", ")}.`,
    `Shadow runs ${plan.shadow.enabled ? `allowed, at most ${plan.shadow.maxRuns} runs and ${plan.shadow.maxTokens} tokens` : "off"}.`,
    ...(reason === null ? [] : [`Reason: ${reason}`]),
    ...(evidence === null ? [] : [`Hold evidence: drift report ${evidence.driftReportSequence} (${evidence.reportSha256}).`])];
}

function driftLines(report: DriftReport): string[] {
  const body = report.body as { mode: string; signals: { signal: string; status: string; reference: readonly number[]; subject: readonly number[]; difference: number | null; lower: number | null; upper: number | null }[] };
  const coverage = (report.body as { coverage?: unknown }).coverage;
  return [`Traffic drift report (${body.mode}): subject minus reference, 95% Newcombe interval from Wilson intervals. Descriptive only.`,
    ...(typeof coverage === "string" ? [coverage.charAt(0).toUpperCase() + coverage.slice(1) + "."] : []),
    ...body.signals.map(row => row.status === "compared"
      ? `${row.signal}: ${row.subject[0]}/${row.subject[1]} vs ${row.reference[0]}/${row.reference[1]}, difference ${row.difference} [${row.lower}, ${row.upper}]`
      : `${row.signal}: insufficient data (${row.subject[0]}/${row.subject[1]} vs ${row.reference[0]}/${row.reference[1]})`),
    ...(report.tripped.length === 0 ? [] : [`Stop conditions tripped: ${report.tripped.map(row => `${row.signal} (+${row.difference} > ${row.maxIncrease})`).join(", ")}.`]),
    report.recorded === null ? "Not recorded: nothing tripped. Use drift report --canary to record one." : `Recorded as signed drift report ${report.recorded.sequence} (${report.recorded.reportSha256}).`];
}

async function planCommand(opts: PlanOptions): Promise<void> {
  const workspace = process.cwd();
  const agentId = safeIdSchema.parse(opts.agent);
  const { parseIsoTimestamp } = await import("./incidents/incidentClockEvents.js");
  const hours = Number(opts.maxDurationHours);
  if (!Number.isFinite(hours) || hours <= 0) throw new Error("--max-duration-hours must be a positive number.");
  const { planCanary } = await import("./lifecycle/canaryPlan.js");
  const percent = wholeNumber(opts.percent, "--percent"), maxSessions = wholeNumber(opts.maxSessions, "--max-sessions");
  const state = planCanary({ workspace, agentId, sessionTokenFile: opts.sessionTokenFile,
    candidateVersionDigest: version(opts.candidate, "--candidate"), baselineVersionDigest: version(opts.baseline, "--baseline"),
    ...(percent === undefined ? {} : { percent }), ...(maxSessions === undefined ? {} : { maxSessions }),
    startAt: opts.start === undefined ? Date.now() : parseIsoTimestamp(opts.start, "--start"), durationMs: Math.round(hours * HOUR),
    stopConditions: stopConditions(opts.stop),
    shadow: { enabled: opts.shadow === true, maxRuns: wholeNumber(opts.shadowMaxRuns, "--shadow-max-runs") ?? 0,
      maxTokens: wholeNumber(opts.shadowMaxTokens, "--shadow-max-tokens") ?? 0 } });
  print(opts.json, state, stateLines(agentId, state));
}

async function statusCommand(opts: AgentOptions): Promise<void> {
  const workspace = process.cwd();
  const agentId = safeIdSchema.parse(opts.agent);
  const { readCanaryState } = await import("./lifecycle/canaryPlan.js");
  const state = readCanaryState(workspace, agentId);
  if (state === null || state.change.status !== "active") {
    print(opts.json, { state }, stateLines(agentId, state));
    return;
  }
  // Stop conditions are evaluated here and by drift report, never continuously. A trip records a report and a hold.
  const { canaryDriftReport } = await import("./lifecycle/trafficDrift.js");
  const evaluated = await canaryDriftReport(workspace, agentId, "when-tripped");
  print(opts.json, evaluated, [...stateLines(agentId, evaluated.state), ...driftLines(evaluated.report)]);
}

async function changeCommand(change: "hold" | "promote" | "rollback", opts: ChangeOptions): Promise<void> {
  const workspace = process.cwd();
  const agentId = safeIdSchema.parse(opts.agent);
  const { changeCanary } = await import("./lifecycle/canaryPlan.js");
  const state = changeCanary({ workspace, agentId, change, automatic: false, sessionTokenFile: opts.sessionTokenFile, reason: opts.reason ?? null });
  print(opts.json, state, stateLines(agentId, state));
}

async function driftCommand(opts: DriftOptions): Promise<void> {
  const workspace = process.cwd();
  const agentId = safeIdSchema.parse(opts.agent);
  const trafficDrift = await import("./lifecycle/trafficDrift.js");
  if (opts.canary) {
    if ([opts.since, opts.until, opts.referenceSince, opts.referenceUntil, opts.version].some(value => value !== undefined)) throw new Error("--canary takes its windows and versions from the plan.");
    const { report } = await trafficDrift.canaryDriftReport(workspace, agentId, "always");
    print(opts.json, report, driftLines(report));
    return;
  }
  if (!opts.since || !opts.until || !opts.referenceSince || !opts.referenceUntil) {
    throw new Error("Give --canary, or --since, --until, --reference-since and --reference-until.");
  }
  const { parseWindow } = await import("./cli-monitoring-commands.js");
  const report = await trafficDrift.windowDriftReport({ workspace, agentId, current: await parseWindow(opts.since, opts.until),
    reference: await parseWindow(opts.referenceSince, opts.referenceUntil), versionDigest: opts.version === undefined ? null : version(opts.version, "--version") });
  print(opts.json, report, driftLines(report));
}

function registerCanary(monitoring: Command): void {
  const canary = monitoring.command("canary").description("Plan and govern a canary for an approved new agent version");
  const run = <T>(action: (opts: T) => Promise<void>) => async (opts: T) => { try { await action(opts); } catch (error) { fail(error); } };
  canary.command("plan").description("Sign a canary plan (owner): candidate share, window and stop conditions")
    .requiredOption("--agent <id>", "agent ID").requiredOption("--candidate <digest>", "approved candidate version digest")
    .requiredOption("--baseline <digest>", "baseline version digest").option("--percent <n>", "share of new sessions assigned to the candidate (1-100)")
    .option("--max-sessions <n>", "most candidate sessions the canary admits").option("--start <iso>", "start time with a zone (default now)")
    .requiredOption("--max-duration-hours <n>", "longest the canary may run").option("--stop <signal=increase>", "hold when the candidate exceeds the baseline by more than this", collect, [])
    .option("--shadow", "allow shadow runs for this canary (off by default)").option("--shadow-max-runs <n>", "shadow run cap")
    .option("--shadow-max-tokens <n>", "shadow token cap").requiredOption("--session-token-file <file>", "owner session token from amc approvals login")
    .option("--json", "print JSON").action(run(planCommand));
  canary.command("status").description("Show the canary and evaluate its stop conditions; a trip records a drift report and a hold")
    .requiredOption("--agent <id>", "agent ID").option("--json", "print JSON").action(run(statusCommand));
  for (const change of ["hold", "promote", "rollback"] as const) {
    canary.command(change).description(change === "hold" ? "Stop assigning the candidate (owner)" : change === "promote"
      ? "Promote the candidate to all new sessions (owner)" : "Roll back: refuse the candidate in new sessions (owner)")
      .requiredOption("--agent <id>", "agent ID").requiredOption("--session-token-file <file>", "owner session token from amc approvals login")
      .option("--reason <text>", "reason recorded with the change").option("--json", "print JSON")
      .action(run((opts: ChangeOptions) => changeCommand(change, opts)));
  }
  monitoring.command("drift").description("Compare traffic-level signals from signed session evidence")
    .command("report").description("Sign a drift report: canary candidate against baseline, or a window against a pinned reference window")
    .requiredOption("--agent <id>", "agent ID").option("--canary", "compare the canary's candidate with its baseline")
    .option("--since <date>", "current window start").option("--until <date>", "current window end (excluded)")
    .option("--reference-since <date>", "reference window start").option("--reference-until <date>", "reference window end (excluded)")
    .option("--version <digest>", "only sessions of this version").option("--json", "print JSON").action(run(driftCommand));
}

interface ShadowRunOptions extends AgentOptions { session: string; sessionTokenFile: string }

/**
 * HP-42: the shadow run parses the trailing arguments with the agent-loop run command itself, so the candidate's options
 * build the run exactly as a deployed run builds it; admission then refuses unless the composition is the candidate.
 */
async function shadowRunCommand(runArgs: string[], opts: ShadowRunOptions): Promise<void> {
  const workspace = process.cwd();
  const agentId = safeIdSchema.parse(opts.agent);
  const { prepareShadowRun, finishShadowRun } = await import("./lifecycle/canaryShadow.js");
  const { shadowRunFor } = await import("./cli/agentShadowRun.js");
  const prepared = prepareShadowRun({ workspace, agentId, sessionId: opts.session, sessionTokenFile: opts.sessionTokenFile });
  const shadow = shadowRunFor(prepared);
  let failure: unknown = null;
  try {
    const { Command } = await import("commander");
    const { registerAgentCommands } = await import("./cli-agent-commands.js");
    const program = new Command().exitOverride();
    registerAgentCommands(program, undefined, shadow);
    await program.parseAsync(["agent-loop", "run", "--agent", agentId, ...runArgs], { from: "user" });
  } catch (error) { failure = error; }
  // Stopped before composition: nothing was reserved and no model was called.
  const reservation = shadow.reservation();
  if (reservation === null) throw failure ?? new Error("The run ended before composition. No model was called and nothing was charged.");
  // The end row is written whatever happened: measured spend, or the whole reservation when it cannot be measured.
  const link = finishShadowRun(prepared, reservation);
  print(opts.json, { shadowSessionId: link.shadowSessionId, link }, [
    `Shadow session ${link.shadowSessionId} for baseline session ${link.baselineSessionId} turn ${link.baselineTurn} (input sha256 ${link.inputPayloadSha256}).`,
    `Charged ${link.shadowTokens ?? 0} tokens; shadow use under this canary: ${link.runsUsed} of ${prepared.plan.shadow.maxRuns} runs, ${link.tokensUsed} of ${prepared.plan.shadow.maxTokens} tokens.`]);
  if (failure !== null) throw failure;
}

function registerShadow(monitoring: Command): void {
  const shadow = monitoring.command("shadow").description("Shadow runs of a canary candidate (off by default)");
  shadow.command("run").description("Send a baseline session's first input to the candidate version again, with every tool but workspace reads denied (owner)")
    .requiredOption("--agent <id>", "agent ID").requiredOption("--session <id>", "verified baseline session")
    .requiredOption("--session-token-file <file>", "owner session token from amc approvals login").option("--json", "print JSON")
    .argument("[runArgs...]", "after --: the candidate's exact agent-loop run options (provider, model, preset, tools, approvals)")
    .action(async (runArgs: string[], opts: ShadowRunOptions) => {
      try { await shadowRunCommand(runArgs, opts); } catch (error) { fail(error); }
    });
  shadow.command("status").description("Show the canary's shadow settings and shadow spend")
    .requiredOption("--agent <id>", "agent ID").option("--json", "print JSON")
    .action(async (opts: AgentOptions) => {
      try {
        const agentId = safeIdSchema.parse(opts.agent);
        const { readCanaryState } = await import("./lifecycle/canaryPlan.js");
        const plan = readCanaryState(process.cwd(), agentId)?.change.plan ?? null;
        const { shadowSpend } = await import("./lifecycle/canaryShadow.js");
        const spend = plan === null ? { runs: 0, tokens: 0, unfinished: false } : shadowSpend(process.cwd(), agentId, plan.planId);
        const settings = plan?.shadow ?? null;
        print(opts.json, { agentId, shadow: settings, ...spend }, [settings === null ? `No canary for ${agentId}.`
          : `Shadow runs ${settings.enabled ? "allowed" : "off"} (caps ${settings.maxRuns} runs, ${settings.maxTokens} tokens).`,
        `Shadow runs used ${spend.runs}, tokens charged ${spend.tokens}${spend.unfinished ? " (an unfinished run keeps its whole reservation)" : ""}.`]);
      } catch (error) { fail(error); }
    });
}

export function registerCanaryCommands(monitoring: Command): void {
  registerCanary(monitoring);
  registerShadow(monitoring);
}
