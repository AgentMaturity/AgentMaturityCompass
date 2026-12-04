import { setImmediate as yieldTurn } from "node:timers/promises";
import { z } from "zod";
import { verifyLocalObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { readPrivateTokenFile } from "../setup/nativeApprovalIdentity.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { readProjectCostWindow, type CostRecord } from "./costTracker.js";

const query = z
  .strictObject({
    projectId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    agentId: z.string().min(1).max(256),
    fromMs: z.number().int().nonnegative().safe(),
    untilMs: z.number().int().positive().safe(),
    maxReceipts: z.number().int().min(0).max(256),
    increasePercent: z.number().int().min(1).max(10000).default(100),
    traffic: z.literal("all-recorded"),
  })
  .refine(
    (q) => q.fromMs < q.untilMs && q.untilMs - q.fromMs <= 7 * 86_400_000 && q.fromMs >= q.untilMs - q.fromMs,
    "Supply a positive window of up to seven days with a preceding baseline."
  );

type CostQuery = z.input<typeof query>;

// The smallest finite JSON number supported by Watch is 5e-324. Work on the
// exact decimal spelling stored by Watch, including sub-cent charges and credits.
const decimalPlaces = 324;
function units(value: number): bigint {
  const [mantissa, exponent = "0"] = value.toString().split("e");
  const [whole, fraction = ""] = mantissa!.split(".");
  return BigInt(whole! + fraction) * 10n ** BigInt(decimalPlaces + Number(exponent) - fraction.length);
}
function dollars(value: bigint): string {
  const digits = (value < 0n ? -value : value).toString().padStart(decimalPlaces + 1, "0");
  const fraction = digits.slice(-decimalPlaces).replace(/0+$/, "");
  return (value < 0n ? "-" : "") + digits.slice(0, -decimalPlaces) + (fraction ? "." + fraction : "");
}

function windowSummary(
  rows: CostRecord[],
  unresolved: number,
  unscoped: number,
  retained: boolean,
  incompleteFamilyRows: number
) {
  let reported = 0n,
    estimated = 0n,
    unclassified = 0n,
    credits = 0n;
  let reportedRows = 0,
    estimatedRows = 0,
    unclassifiedRows = 0,
    unpriced = 0,
    zero = 0,
    creditRows = 0;
  let covered = 0,
    partial = 0;
  for (const row of rows) {
    if (row.costUsd === null) {
      if (row.costCovered || row.aggregateParent) covered++;
      else unpriced++;
      continue;
    }
    if (row.costComplete === false) partial++;
    const value = units(row.costUsd);
    if (row.costSource === "reported") {
      reported += value;
      reportedRows++;
      if (value === 0n) zero++;
      if (value < 0n) {
        credits += value;
        creditRows++;
      }
    } else if (row.costSource === "estimated") {
      estimated += value;
      estimatedRows++;
    } else {
      unclassified += value;
      unclassifiedRows++;
    }
  }
  const evidence = rows
    .map((r) => ({ id: r.id, digest: sha256Hex(canonicalize(r)) }))
    .sort((a, b) => compareText(a.id, b.id));
  const calls = rows.filter((r) => !r.aggregateParent).length;
  const comparable =
    retained &&
    !incompleteFamilyRows &&
    calls > 0 &&
    reportedRows > 0 &&
    !estimatedRows &&
    !unclassifiedRows &&
    !unpriced &&
    !partial &&
    !unresolved &&
    !unscoped &&
    !covered &&
    !rows.some((r) => r.aggregateParent);
  return {
    reported,
    comparable,
    report: {
      retained,
      incompleteFamilyRows,
      calls,
      failedCalls: rows.filter((r) => !r.aggregateParent && r.status === "error").length,
      reportedRows,
      reportedNetUsd: dollars(reported),
      estimatedRows,
      estimatedUsd: dollars(estimated),
      unclassifiedRows,
      unclassifiedUsd: dollars(unclassified),
      reportedZeroRows: zero,
      reportedCreditRows: creditRows,
      reportedCreditUsd: dollars(credits),
      unpriced,
      partial,
      covered,
      unresolved,
      unscoped,
      comparable,
      evidenceDigest: sha256Hex(canonicalize(evidence)),
      citations: evidence.slice(0, 5),
    },
  };
}
function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function researchProjectCosts(
  workspace: string,
  raw: CostQuery,
  sessionFile: string | undefined,
  signal?: AbortSignal
) {
  const q = query.parse(raw);
  if (q.untilMs > Date.now()) throw new Error("Both cost windows must have ended.");
  if (!sessionFile) throw new Error("Cost research requires a tracked workspace owner.");
  const token = readPrivateTokenFile(sessionFile, "Cost research session");
  function authorize() {
    const actor = verifyLocalObservabilityPrincipal(workspace, token);
    if (!actor.roles.includes("OWNER")) throw new Error("Cost research requires a tracked workspace owner.");
    return actor.userId;
  }
  const actor = authorize(),
    baselineStartMs = q.fromMs - (q.untilMs - q.fromMs);
  const base = {
    tool: "amc.cost.research/v1",
    workspaceId: workspaceIdFromDirectory(workspace),
    actor,
    ...q,
    clock: "charge_end_time",
    baselineStartMs,
    source: "watch_cost_records",
    externalCostUsd: 0,
  };
  if (signal?.aborted) return { ...base, state: "cancelled", findings: [] };
  if (!q.maxReceipts) return { ...base, state: "budget_exhausted", findings: [] };
  const data = readProjectCostWindow(workspace, q, baselineStartMs, q.untilMs, q.maxReceipts);
  await yieldTurn();
  authorize();
  if (signal?.aborted) return { ...base, state: "cancelled", findings: [] };
  if (!data) return { ...base, state: "budget_exhausted", findings: [] };

  const split = (rows: CostRecord[], from: number, until: number) =>
    windowSummary(
      rows.filter((r) => r.ts >= from && r.ts < until),
      data.unresolved.filter((r) => r.ts >= from && r.ts < until).length,
      data.unscopedTimes.filter((ts) => ts >= from && ts < until).length,
      data.retainedFromMs !== null && data.retainedFromMs <= from,
      data.incompleteFamilyTimes.filter((ts) => ts >= from && ts < until).length
    );
  const previous = split(data.accepted, baselineStartMs, q.fromMs),
    current = split(data.accepted, q.fromMs, q.untilMs);
  const comparable = previous.comparable && current.comparable;
  const delta = current.reported - previous.reported;
  const groups = new Map<string, CostRecord[]>();
  for (const row of data.accepted) {
    const id = JSON.stringify([row.provider, row.model]);
    const group = groups.get(id) ?? [];
    group.push(row);
    groups.set(id, group);
  }
  const contributors = [...groups.entries()]
    .map(([key, rows]) => {
      const before = split(rows, baselineStartMs, q.fromMs),
        after = split(rows, q.fromMs, q.untilMs);
      return {
        key,
        amount: after.reported - before.reported,
        value: {
          provider: rows[0]!.provider,
          model: rows[0]!.model,
          baselineCalls: before.report.calls,
          currentCalls: after.report.calls,
          observedReportedDeltaUsd: dollars(after.reported - before.reported),
          baselineCitations: before.report.citations,
          currentCitations: after.report.citations,
        },
      };
    })
    .sort((a, b) => (a.amount === b.amount ? compareText(a.key, b.key) : a.amount > b.amount ? -1 : 1));
  // Ratios from zero or a net credit have no useful percentage denominator.
  const triggered =
    comparable && previous.reported > 0n && delta * 100n >= previous.reported * BigInt(q.increasePercent);
  const state = !comparable
    ? "insufficient_evidence"
    : previous.reported <= 0n
    ? "nonpositive_baseline"
    : triggered
    ? "increase"
    : "within_threshold";
  return {
    ...base,
    state,
    examined: data.examined,
    retainedFromMs: data.retainedFromMs,
    baseline: previous.report,
    current: current.report,
    reportedDeltaUsd: comparable ? dollars(delta) : null,
    findings: triggered
      ? contributors
          .filter((c) => c.amount > 0n)
          .slice(0, 10)
          .map((c) => c.value)
      : [],
  };
}
