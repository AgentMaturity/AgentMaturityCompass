import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { storeKey } from "../evidence/sessionAudit.js";
import { foldUsageReport, readVerifiedNativeRows, type UsageReport } from "../observability/usageReport.js";
import { apiError, apiSuccess } from "./apiHelpers.js";

const timestamp = z.string().datetime({ offset: true }).transform(Date.parse).pipe(z.number().finite());
const query = z.object({ since: timestamp.optional(), until: timestamp.optional() }).strict();

function amount(bucket: UsageReport["totals"]) {
  const { cost, requests } = bucket;
  return { requests, usd: cost.attributedSubtotalUsd, estimate: cost.estimatedSubtotalUsd !== null,
    unknownRequests: cost.status === "invalid" ? requests : cost.unknownRequests + cost.partialRequests };
}

function calculate(workspace: string, since: number, until: number) {
  const { rows, verification } = readVerifiedNativeRows(workspace);
  const report = (by: UsageReport["by"], agentId?: string) => foldUsageReport(rows, { since, until, by, agentId }, verification);
  const list = (result: UsageReport) => result.buckets.map(bucket => ({ key: bucket.key, ...amount(bucket) }));
  const days = report("day");
  const agent = list(report("agent"));
  const pairs = agent.flatMap(({ key: agentId }) => report("provider", agentId).buckets.map(bucket => ({
    agentId, provider: bucket.key, requests: bucket.requests, usd: bucket.cost.attributedSubtotalUsd
  })));
  return { known: true, window: { since: new Date(since).toISOString(), until: new Date(until).toISOString(), dayBasis: "local" },
    total: amount(days.totals), company: list(report("provider")), model: list(report("model")), agent, day: list(days),
    pairs, leftOut: days.excluded.requests, note: "Questions of your own programs are not counted." };
}

// The read and all folds are synchronous. A second caller sees the completed snapshot, including its actual cutoff.
const cache = new Map<string, { stamp: string; at: number; data: ReturnType<typeof calculate> }>();

export async function handleUsageRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, workspace: string): Promise<boolean> {
  if (method !== "GET" || pathname !== "/api/v1/usage") return false;
  const params = new URL(req.url ?? pathname, "http://localhost").searchParams;
  const input = query.safeParse(Object.fromEntries(params));
  const now = Date.now();
  const date = new Date(now);
  const since = input.data?.since ?? new Date(date.getFullYear(), date.getMonth(), 1).getTime();
  const until = input.data?.until ?? now;
  if (!input.success || params.size !== new Set(params.keys()).size || since > until) {
    apiError(res, 400, "Give a start and end time with a time zone. The start must come first.", "INVALID_USAGE_WINDOW");
    return true;
  }
  const id = JSON.stringify([workspace, since, input.data.until, date.getTimezoneOffset(), Intl.DateTimeFormat().resolvedOptions().timeZone]);
  const stamp = storeKey(workspace);
  const previous = cache.get(id);
  if (previous && previous.at <= now && (now - previous.at < 60_000 || previous.stamp === stamp)) {
    apiSuccess(res, previous.data);
    return true;
  }
  try {
    const data = calculate(workspace, since, until);
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
    cache.set(id, { stamp, at: now, data });
    apiSuccess(res, data);
  } catch {
    apiSuccess(res, { known: false, reason: "AMC could not check its records, so it gives no cost." });
  }
  return true;
}
