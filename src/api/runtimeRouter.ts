import { basename, dirname, resolve } from "node:path";
import { assertRegularFileIfPresent, recordDirectory } from "../utils/containedFs.js";
import { isRecordName, isWithin } from "../utils/pathSafety.js";
import { requestContextOf } from "./requestContext.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { apiError, apiRequestError, apiSuccess, bodyJson, queryParam } from "./apiHelpers.js";
import {
  appendRuntimeRunEvent,
  cancelRuntimeRun,
  completeRuntimeRun,
  createRuntimeRun,
  exportRuntimeRunEvents,
  inspectRuntimeRun,
  listRuntimeRuns,
  markRuntimeRunDegraded,
  resumeRuntimeRun,
  runtimeRunStatus,
  RuntimeRunAlreadyExistsError,
  type RuntimeRunEventType,
  type RuntimeRunSeverity,
  type RuntimeRunSource
} from "../runtime/runManager.js";
import { resolveAgentId } from "../fleet/paths.js";
import { parseWindowToMs } from "../utils/time.js";
import { KeyProviderError } from "../keys/provider.js";
import { observedRates, readObservedRows } from "../watch/observedTraffic.js";
import { reasonHint, stopReason } from "./stopInput.js";
import { assertPersonLifts } from "../drift/freezeEngine.js";
import { KillRefusal, activateKillSwitch, killSwitchStatus, releaseKillSwitch, type KillSwitchRecord } from "../runtime/killSwitch.js";
import { ADMIN_TOKEN_REFUSED_CODE, ADMIN_TOKEN_STATEMENT_REFUSED } from "../approvals/adminTokenApproval.js";

function numericLimit(value: unknown, fallback: number): number {
  const parsed = Number.parseInt(String(value ?? fallback), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseSource(value: unknown): RuntimeRunSource {
  if (
    value === "cli" ||
    value === "studio" ||
    value === "api" ||
    value === "gateway" ||
    value === "bridge" ||
    value === "sdk" ||
    value === "watch" ||
    value === "fleet" ||
    value === "firewall"
  ) {
    return value;
  }
  return "api";
}

function parseSeverity(value: unknown): RuntimeRunSeverity {
  if (value === "info" || value === "low" || value === "medium" || value === "high" || value === "critical") {
    return value;
  }
  return "info";
}

function parseEventType(value: unknown): RuntimeRunEventType {
  const allowed: RuntimeRunEventType[] = [
    "run.started",
    "stage.changed",
    "trace.received",
    "score.updated",
    "policy.decision",
    "alert.raised",
    "receipt.written",
    "candidate.proposed",
    "commit.applied",
    "rollback.applied",
    "run.resumed",
    "run.degraded",
    "run.canceled",
    "run.completed"
  ];
  if (typeof value === "string" && allowed.includes(value as RuntimeRunEventType)) {
    return value as RuntimeRunEventType;
  }
  throw new Error(`event type must be one of: ${allowed.join(", ")}`);
}

function exportPath(workspace: string, requested: unknown): string {
  const root = resolve(workspace);
  const raw = typeof requested === "string" && requested.trim().length > 0
    ? requested.trim()
    : ".amc/runtime-runs/events.jsonl";
  const out = resolve(root, raw);
  if (out === root || !isWithin(root, out) || !isRecordName(basename(out))) {
    throw new Error("export path must stay inside the workspace");
  }
  if (dirname(out) !== root) recordDirectory(root, dirname(out));
  assertRegularFileIfPresent(out);
  return out;
}

export async function handleRuntimeRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd()
): Promise<boolean> {
  if (!pathname.startsWith("/api/v1/runtime")) return false;

  if (pathname === "/api/v1/runtime/status" && method === "GET") {
    const agentId = queryParam(req.url ?? "", "agentId") ?? undefined;
    apiSuccess(res, runtimeRunStatus(workspace, agentId));
    return true;
  }

  // Read-only: tool-call decision, error and refusal counts and rates from rows AMC recorded (src/watch/observedTraffic.ts).
  if (pathname === "/api/v1/runtime/tool-rates" && method === "GET") {
    try {
      const agentId = resolveAgentId(workspace, queryParam(req.url ?? "", "agentId") || undefined);
      const windowMs = parseWindowToMs(queryParam(req.url ?? "", "window") ?? "24h");
      if (windowMs > 90 * 24 * 3_600_000) throw new Error("window must be 90 days or less");
      const untilTs = Date.now(), sinceTs = untilTs - windowMs;
      const { rows, truncated } = readObservedRows(workspace, { agentId, sinceTs, untilTs });
      apiSuccess(res, { agentId, sinceTs, untilTs, rowsRead: rows.length, truncated, ...observedRates(rows) });
    } catch (err) {
      apiError(res, err instanceof KeyProviderError ? err.status : 400, err instanceof Error ? err.message : "could not read tool rates");
    }
    return true;
  }

  if (pathname === "/api/v1/runtime/runs" && method === "GET") {
    try {
      const agentId = queryParam(req.url ?? "", "agentId") ?? undefined;
      const limit = numericLimit(queryParam(req.url ?? "", "limit"), 25);
      const redacted = queryParam(req.url ?? "", "redacted") !== "false";
      const runs = listRuntimeRuns({ workspace, agentId, limit, redacted });
      apiSuccess(res, { runs, total: runs.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : "could not list runtime runs");
    }
    return true;
  }

  if (pathname === "/api/v1/runtime/runs" && method === "POST") {
    try {
      const body = await bodyJson<{
        agentId?: string;
        runId?: string;
        episodeId?: string;
        lifecycleRunId?: string;
        source?: RuntimeRunSource;
        stage?: string;
        message?: string;
      }>(req);
      const created = createRuntimeRun({
        workspace,
        agentId: body.agentId,
        runId: body.runId,
        episodeId: body.episodeId,
        lifecycleRunId: body.lifecycleRunId,
        source: parseSource(body.source ?? "api"),
        stage: body.stage,
        message: body.message
      });
      apiSuccess(res, created, 201);
    } catch (err) {
      apiError(res, err instanceof RuntimeRunAlreadyExistsError ? 409 : 400, err instanceof Error ? err.message : "could not create runtime run");
    }
    return true;
  }

  if (pathname === "/api/v1/runtime/events/export" && method === "POST") {
    try {
      const body = await bodyJson<{
        agentId?: string;
        runId?: string;
        outputPath?: string;
        format?: "json" | "jsonl";
        redacted?: boolean;
        limit?: number;
        stage?: string;
        receiptId?: string;
      }>(req);
      if (!body.runId) {
        apiError(res, 400, "runId is required");
        return true;
      }
      const out = exportRuntimeRunEvents({
        workspace,
        agentId: body.agentId,
        runId: body.runId,
        outputPath: exportPath(workspace, body.outputPath),
        format: body.format === "json" ? "json" : "jsonl",
        redacted: body.redacted ?? true,
        limit: numericLimit(body.limit, 100),
        stage: body.stage,
        receiptId: body.receiptId
      });
      apiSuccess(res, out, 201);
    } catch (err) {
      apiRequestError(res, err, "Could not export runtime events. Check the run and use a regular file inside the workspace.");
    }
    return true;
  }

  const actionMatch = pathname.match(/^\/api\/v1\/runtime\/runs\/([^/]+)\/(events|resume|cancel|degrade|complete)$/);
  if (actionMatch && method === "POST") {
    const runId = decodeURIComponent(actionMatch[1] ?? "");
    const action = actionMatch[2];
    try {
      const body = await bodyJson<{
        agentId?: string;
        episodeId?: string;
        lifecycleRunId?: string;
        source?: RuntimeRunSource;
        type?: RuntimeRunEventType;
        stage?: string;
        severity?: RuntimeRunSeverity;
        message?: string;
        payload?: unknown;
        payloadRef?: string;
        links?: Record<string, string | null>;
        reason?: string;
      }>(req);
      if (action === "events") {
        const written = appendRuntimeRunEvent({
          workspace,
          runId,
          agentId: body.agentId,
          episodeId: body.episodeId,
          lifecycleRunId: body.lifecycleRunId,
          source: parseSource(body.source ?? "api"),
          type: parseEventType(body.type ?? "trace.received"),
          stage: body.stage,
          severity: parseSeverity(body.severity),
          message: body.message,
          payload: body.payload,
          payloadRef: body.payloadRef,
          links: body.links ?? {}
        });
        apiSuccess(res, written, 201);
        return true;
      }
      const common = { workspace, runId, agentId: body.agentId, source: parseSource(body.source ?? "api") };
      const written = action === "resume"
        ? resumeRuntimeRun({ ...common, stage: body.stage, message: body.message })
        : action === "cancel"
          ? cancelRuntimeRun({ ...common, reason: body.reason ?? body.message })
          : action === "degrade"
            ? markRuntimeRunDegraded({ ...common, reason: body.reason ?? body.message })
            : completeRuntimeRun({ ...common, reason: body.reason ?? body.message });
      apiSuccess(res, written, 201);
    } catch (err) {
      apiError(res, 400, err instanceof Error ? err.message : `could not ${action} runtime run`);
    }
    return true;
  }

  const runMatch = pathname.match(/^\/api\/v1\/runtime\/runs\/([^/]+)$/);
  if (runMatch && method === "GET") {
    try {
      const runId = decodeURIComponent(runMatch[1] ?? "");
      const agentId = queryParam(req.url ?? "", "agentId") ?? undefined;
      const limit = numericLimit(queryParam(req.url ?? "", "limit"), 100);
      const redacted = queryParam(req.url ?? "", "redacted") !== "false";
      const includeEvents = queryParam(req.url ?? "", "events") !== "false";
      const run = inspectRuntimeRun({ workspace, runId, agentId, includeEvents, limit, redacted });
      apiSuccess(res, run);
    } catch (err) {
      apiError(res, 404, err instanceof Error ? err.message : "runtime run not found");
    }
    return true;
  }

  apiError(res, 404, `Runtime route not found: ${method} ${pathname}`);
  return true;
}

/**
 * GET /api/v1/runtime/kill-switch (status, any human role), POST /api/v1/runtime/kill-switch { scope, mode, reason,
 * incidentId } and POST /api/v1/runtime/kill-switch/release { killId, incidentId, reason? } (OWNER, accessPolicy.ts). The issuer
 * and releaser are the authenticated principal, never a body field. The admin token may stop but never release: a release
 * lifts a safety stop and is signed in the releaser's name, and the token is a shared secret, not a person.
 */
export async function handleKillSwitchRoute(
  pathname: string, method: string, req: IncomingMessage, res: ServerResponse, workspace: string, principal: string | undefined,
  adminToken = false
): Promise<boolean> {
  if (pathname === "/api/v1/runtime/kill-switch" && method === "GET") {
    const ended = queryParam(req.url ?? "", "ended");
    if (ended !== undefined && !/^(?:[1-9]\d?|100)$/.test(ended)) {
      apiError(res, 400, "Choose between 1 and 100 past stops.", "KILL_HISTORY_LIMIT");
      return true;
    }
    try {
      const status = killSwitchStatus(workspace, ended === undefined ? undefined : Number(ended));
      apiSuccess(res, { ...status, unverifiable: status.unverifiable.length });
    } catch { apiError(res, 503, "AMC could not check whether everything is stopped.", "KILL_UNAVAILABLE"); }
    return true;
  }
  if (method !== "POST" || (pathname !== "/api/v1/runtime/kill-switch" && pathname !== "/api/v1/runtime/kill-switch/release")) return false;
  if (!principal) {
    apiError(res, 403, "the kill switch needs an authenticated OWNER principal");
    return true;
  }
  if (adminToken && pathname.endsWith("/release")) {
    apiError(res, 403, ADMIN_TOKEN_STATEMENT_REFUSED, ADMIN_TOKEN_REFUSED_CODE);
    return true;
  }
  const body = await bodyJson<Record<string, unknown>>(req);
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  if (!body || (body.reason !== undefined && !stopReason.safeParse(body.reason).success)) {
    apiError(res, 400, reasonHint, "KILL_REASON_REQUIRED");
    return true;
  }
  try {
    if (pathname.endsWith("/release")) {
      assertPersonLifts(workspace);
      const release = await releaseKillSwitch({ workspace, releasedBy: principal, killId: text(body.killId), incidentId: text(body.incidentId),
        ...(body.reason === undefined ? {} : { reason: text(body.reason) }) });
      requestContextOf(res)?.emitOrgEvent?.("KILL_SWITCH_RELEASED");
      apiSuccess(res, release, 201);
      return true;
    }
    if (body.reason === undefined) {
      apiError(res, 400, reasonHint, "KILL_REASON_REQUIRED");
      return true;
    }
    const scope = (body.scope ?? { kind: "workspace", id: "workspace" }) as KillSwitchRecord["scope"];
    apiSuccess(res, await activateKillSwitch({ workspace, issuedBy: principal,
      onPublished: () => requestContextOf(res)?.emitOrgEvent?.("KILL_SWITCH_ACTIVATED"), scope: { kind: scope.kind, id: text(scope.id) },
      mode: text(body.mode) as KillSwitchRecord["mode"], reason: text(body.reason),
      incidentId: typeof body.incidentId === "string" ? body.incidentId : null }), 201);
  } catch (error) {
    if (error instanceof KillRefusal) {
      const message = error.code === "KILL_NOT_ACTIVE" ? "This stop is no longer active. Check the list again."
        : error.code === "KILL_INVALID" ? error.message
        : error.code === "KILL_REPORT_MISMATCH" ? "Choose the report for this stop."
        : "AMC cannot sign a release. Open a workspace with signing enabled.";
      apiError(res, 400, message, error.code);
    } else if ((error as { code?: string })?.code === "PERSON_REQUIRED") {
      apiError(res, 403, "Start AMC outside the agent and sign in as an owner.", "PERSON_REQUIRED");
    } else if (error instanceof KeyProviderError) {
      apiError(res, error.status, "AMC could not sign the change. Check the keys and the current stops.", "KILL_NOT_SIGNED");
    } else if (error instanceof Error && error.message.startsWith("kill switch refused:")) {
      apiError(res, 400, error.message, "KILL_INVALID");
    } else apiError(res, 503, "AMC could not finish recording the change. Check which stops are active.", "KILL_UNAVAILABLE");
  }
  return true;
}
