/**
 * `amc usage` (SH-OBS-02): usage and cost across native sessions from verified signed rows. Exit 2 when the evidence
 * does not verify (no partial numbers), 1 on any other error.
 */
import type { Command } from "commander";
import chalk from "chalk";

interface UsageOptions { since?: string; until?: string; by?: string; agent?: string; utc?: boolean; json?: boolean; expectMonitor?: string; includeEval?: boolean; left?: boolean }

/** `7d`, `12h`, `30m` relative to now, or an ISO timestamp. */
export function parseSince(value: string, now: number): number {
  const relative = /^(\d+)([dhm])$/.exec(value.trim());
  if (relative) {
    const unit = { d: 86_400_000, h: 3_600_000, m: 60_000 }[relative[2] as "d" | "h" | "m"];
    return now - Number(relative[1]) * unit;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`Cannot parse time "${value}": use 7d, 12h, 30m or an ISO timestamp.`);
  return parsed;
}

/** The window `amc usage` and `amc trace query` read: `--since` (default 7d) to `--until` (default now), refused when reversed. */
export function readWindow(opts: { readonly since?: string; readonly until?: string }, now: number): { since: number; until: number } {
  const until = opts.until === undefined ? now : parseSince(opts.until, now);
  const since = parseSince(opts.since ?? "7d", now);
  if (since > until) throw new Error("--since must not be after --until.");
  return { since, until };
}

export function registerUsageCommand(program: Command): void {
  program
    .command("usage")
    .description("What the chats and runs of this folder used: requests, tokens, cost and time, from the signed records (what is not known is named)")
    .option("--since <when>", "window start: 7d, 12h, 30m or an ISO timestamp", "7d")
    .option("--until <iso>", "window end (default now)")
    .option("--by <key>", "bucket by day | session | model | provider | agent | project (your own marks)", "day")
    .option("--agent <agentId>", "only sessions opened for this agent (default: all agents)")
    .option("--utc", "bucket days in UTC instead of the local calendar day budgets use")
    .option("--expect-monitor <sha256>", "pin the monitor key (ledger-row) by a fingerprint recorded outside what is verified")
    .option("--include-eval", "also count requests from sessions stamped as case executions (caseExecution)")
    .option("--left", "ask your AI companies what is left; only --json goes with it, and then prints a plain list")
    .option("--json", "Output as JSON (schema amc.usage-report/v2)")
    .action(async (opts: UsageOptions, command: Command) => {
      if (opts.left === true) return (await import("./cli/usageLeft.js")).usageLeft(command, opts.json === true);
      const { buildUsageReport, OtherMonitorKeyError, renderUsageReport } = await import("./observability/usageReport.js");
      try {
        const by = opts.by ?? "day";
        if (!["day", "session", "model", "provider", "agent", "project"].includes(by)) throw new Error(`--by must be day, session, model, provider, agent or project (got ${by}).`);
        const { since, until } = readWindow(opts, Date.now());
        const explicitAgent = opts.agent;
        const report = buildUsageReport({ workspace: process.cwd(), since, until, by: by as "day", utc: opts.utc === true, includeEval: opts.includeEval === true,
          ...(opts.expectMonitor === undefined ? {} : { expectedMonitorFingerprint: opts.expectMonitor }),
          ...(explicitAgent === undefined ? {} : { agentId: explicitAgent }) });
        const taken = by === "model" ? (await import("./llm/aiReport.js")).takenAnswers(process.cwd(), { since, until }) : undefined;
        console.log(opts.json ? JSON.stringify(taken === undefined ? report : { ...report, taken: taken && Object.fromEntries(taken) }, null, 2) : renderUsageReport(report, taken));
        if (opts.json) return;
        const { monthLine } = await import("./studio/personMonth.js"), { terminalPerson } = await import("./you/aboutYouPerson.js");
        const month = monthLine(process.cwd(), terminalPerson(process.cwd()));
        if (month !== null) console.log(month);
      } catch (error) {
        await reportVerifiedReadError("Usage", error instanceof OtherMonitorKeyError
          ? new Error("this folder does not use the key that --expect-monitor names, so AMC shows no numbers.") : error);
      }
    });
}

/** Exit 2 when the evidence did not verify (no partial numbers), 1 on any other error. Shared with `amc trace query`. */
export async function reportVerifiedReadError(what: string, error: unknown): Promise<void> {
  const { BudgetEvidenceIntegrityError } = await import("./budgets/nativeBudgetUsage.js");
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof BudgetEvidenceIntegrityError) {
    console.error(chalk.red(`${what} unavailable: the signed records did not verify, so AMC shows nothing from them. In detail: ${message}`));
    process.exitCode = 2;
    return;
  }
  console.error(chalk.red(`${what} unavailable: ${message}`));
  process.exitCode = 1;
}
