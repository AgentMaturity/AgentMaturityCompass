/**
 * The validation package and monitoring parts of consoleReadRouter.ts, and the helpers both files share. Reads only:
 * the canary is read with readCanaryState (its stop conditions are not evaluated here, since an evaluation that trips
 * records a drift report and a hold), the drift report shown is the newest one already signed, and the post-market
 * report is built unsigned and written nowhere.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { apiError, apiSuccess, queryParam } from "./apiHelpers.js";

export const AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/;
/** The default name `amc audit binder validation build` gives a package in the workspace folder. */
const PACKAGE_NAME = /^evidence-[A-Za-z0-9._-]{1,200}\.json$/;
const MAX_PACKAGES = 50;
const MAX_ROWS = 100;
const DAY = 86_400_000;
const MAX_WINDOW = 366 * DAY;

export function answer(res: ServerResponse, data: unknown): void {
  res.setHeader("Cache-Control", "no-store");
  apiSuccess(res, data);
}

/** The agent named by `?agentId=` (default "default"); null after a 400 when it is not an agent id. */
export function agentParam(req: IncomingMessage, res: ServerResponse): string | null {
  const agentId = queryParam(req.url ?? "", "agentId") ?? "default";
  if (AGENT_ID.test(agentId)) return agentId;
  apiError(res, 400, "agentId is 1 to 128 characters of a-z, 0-9, _ and -, starting with a letter or digit");
  return null;
}

const binderName = (name: string): string => `${name.slice(0, -5)}.html`;

/**
 * A package checked under the server operator's trust (P0-09, P0-51: never this workspace's own keys, which would make
 * the verdict a self-check), with its binder when one sits beside it. A package whose signer nobody pinned does not verify.
 */
async function checkPackage(workspace: string, name: string) {
  const { readValidationFile, verifyValidationPackage } = await import("../audit/validationPackage.js");
  const { loadTrustContext } = await import("../trust/index.js");
  const binder = existsSync(join(workspace, binderName(name))) ? readValidationFile(join(workspace, binderName(name))) : undefined;
  const bytes = readValidationFile(join(workspace, name));
  return { bytes, binder, result: verifyValidationPackage(bytes, loadTrustContext(), binder) };
}

async function validationList(workspace: string, res: ServerResponse): Promise<void> {
  const names = readdirSync(workspace, { withFileTypes: true }).filter((entry) => entry.isFile() && PACKAGE_NAME.test(entry.name)).map((entry) => entry.name).sort();
  const packages = [];
  for (const name of names.slice(-MAX_PACKAGES)) {
    try {
      const { binder, result } = await checkPackage(workspace, name);
      if (!result.ok) { packages.push({ name, verified: false, reason: result.reason }); continue; }
      const { body } = result;
      const states: Record<string, number> = {};
      for (const control of body.controls) states[control.state] = (states[control.state] ?? 0) + 1;
      packages.push({ name, verified: true, binder: binder !== undefined, binderChecked: result.binderChecked, type: body.type, agentId: body.agentId,
        generatedAt: body.generatedAt, since: body.since, issuance: body.issuance, controls: body.controls.length, states, packageDigestSha256: body.packageDigestSha256 });
    } catch {
      packages.push({ name, verified: false, reason: "The file could not be read as an evidence package." });
    }
  }
  answer(res, { packages, total: names.length, folder: "the workspace folder" });
}

/** The package or its binder as a download: only a name the list shows, and only after it verifies again. */
async function validationDownload(workspace: string, name: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!PACKAGE_NAME.test(name) || !existsSync(join(workspace, name))) { apiError(res, 404, "No evidence package with that name in the workspace folder."); return; }
  const part = queryParam(req.url ?? "", "part") ?? "package";
  if (part !== "package" && part !== "binder") { apiError(res, 400, "part is package or binder"); return; }
  let checked: Awaited<ReturnType<typeof checkPackage>>;
  try { checked = await checkPackage(workspace, name); }
  catch { apiError(res, 409, "The package could not be read."); return; }
  if (!checked.result.ok) { apiError(res, 409, `The package does not verify, so it is not offered: ${checked.result.reason}`); return; }
  if (part === "binder" && checked.binder === undefined) { apiError(res, 404, "This package has no printable binder beside it."); return; }
  const file = part === "binder" ? binderName(name) : name;
  res.writeHead(200, { "Content-Type": part === "binder" ? "text/html; charset=utf-8" : "application/json", "Content-Disposition": `attachment; filename="${file}"`,
    "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
  res.end(part === "binder" ? checked.binder : checked.bytes);
}

export async function consoleValidationRoute(rest: string, req: IncomingMessage, res: ServerResponse, workspace: string): Promise<boolean> {
  if (rest === "/validation/packages") { await validationList(workspace, res); return true; }
  const one = /^\/validation\/packages\/([^/]+)$/.exec(rest);
  if (!one) return false;
  await validationDownload(workspace, decodeURIComponent(one[1]!), req, res);
  return true;
}

/** Canary plan and state, shadow settings and spend, and the newest signed traffic drift report. */
async function monitoringState(workspace: string, agentId: string, res: ServerResponse): Promise<void> {
  const { readCanaryState } = await import("../lifecycle/canaryPlan.js");
  const { shadowSpend } = await import("../lifecycle/canaryShadow.js");
  const { readLatestDriftReport } = await import("../lifecycle/trafficDriftRecord.js");
  const part = <T>(read: () => T): { value: T } | { error: string } => {
    try { return { value: read() }; }
    catch (error) { return { error: error instanceof Error && /rollback|fork|sequence|signed|different agent/i.test(error.message) ? error.message : "could not be read" }; }
  };
  const { listUsers } = await import("../auth/authApi.js");
  // The record names its actor by user id; the page shows the username (a removed account reads as an owner).
  const canary = part(() => {
    const state = readCanaryState(workspace, agentId);
    if (state === null) return null;
    let actorName: string | null = null;
    try { actorName = listUsers(workspace).find((user) => user.userId === state.change.actor)?.username ?? null; } catch { /* no verified users file: no name */ }
    return { ...state, actorName };
  });
  const plan = "value" in canary ? canary.value?.change.plan ?? null : null;
  const shadow = plan === null ? null : part(() => shadowSpend(workspace, agentId, plan.planId));
  answer(res, { agentId, canary, shadow, drift: part(() => readLatestDriftReport(workspace, agentId)) });
}

function timeParam(req: IncomingMessage, key: string, fallback: number): number | null {
  const raw = queryParam(req.url ?? "", key);
  if (raw === undefined) return fallback;
  const ts = /^\d{1,15}$/.test(raw) ? Number(raw) : /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(`${raw}T00:00:00.000Z`) : Number.NaN;
  return Number.isFinite(ts) ? ts : null;
}

const capped = <T>(rows: readonly T[]) => ({ rows: rows.slice(-MAX_ROWS), total: rows.length });

/** The post-market report over a window (default the last 30 days), unsigned; long lists keep their newest rows. */
async function postMarket(workspace: string, agentId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const now = Date.now();
  const until = timeParam(req, "until", now), since = timeParam(req, "since", (until ?? now) - 30 * DAY);
  if (since === null || until === null || since >= until || until - since > MAX_WINDOW) {
    apiError(res, 400, "since and until are dates (YYYY-MM-DD) or epoch milliseconds, since before until, at most 366 days apart");
    return;
  }
  const { buildMonitoringReport } = await import("../lifecycle/monitoringReport.js");
  try {
    const report = await buildMonitoringReport({ workspace, agentId, since, until });
    answer(res, { signed: false, report: { ...report, sessions: { ...report.sessions, records: capped(report.sessions.records) },
      approvals: { ...report.approvals, records: capped(report.approvals.records) }, incidents: capped(report.incidents), killSwitches: capped(report.killSwitches),
      suites: capped(report.suites), driftChecks: capped(report.driftChecks), budgetRefusals: capped(report.budgetRefusals),
      canary: report.canary === undefined ? null : { changes: capped(report.canary.changes), driftReports: capped(report.canary.driftReports) },
      gaps: { ...report.gaps, unverified: capped(report.gaps.unverified), noData: capped(report.gaps.noData) } } });
  } catch {
    apiError(res, 409, `The report could not be built. See why with: amc audit monitoring report --agent ${agentId} --since <date> --until <date>`);
  }
}

export async function consoleMonitoringRoute(rest: string, req: IncomingMessage, res: ServerResponse, workspace: string): Promise<boolean> {
  const match = /^\/monitoring\/agents\/([^/]+)(\/post-market)?$/.exec(rest);
  if (!match) return false;
  const agentId = decodeURIComponent(match[1]!);
  if (!AGENT_ID.test(agentId)) { apiError(res, 400, "not an agent id"); return true; }
  if (match[2]) await postMarket(workspace, agentId, req, res);
  else await monitoringState(workspace, agentId, res);
  return true;
}
